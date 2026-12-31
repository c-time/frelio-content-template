/**
 * 焼き込み（bake）のコミット（issue #495）
 *
 * 焼き込みはコミットまで込みにする。テンプレートの変更履歴をページの更新日（templateModifiedTime）に使うため、
 * 焼き込みのコミットには目印のトレーラー `Frelio-Lastmod: skip` を付けて、更新日に数えないようにする。
 *
 * 1. git リポジトリで、テンプレートのフォルダに未コミットの変更（ステージ済み・未ステージ・未追跡）があれば、
 *    焼き込む前に止まる（焼き込みとほかの変更を 1 つのコミットに混ぜない）。判定はテンプレートのフォルダだけ
 * 2. git の作者（user.name / user.email）が無ければ、焼き込む前に止まる（焼き込んだあとにコミットできず、
 *    テンプレートに未コミットの変更だけが残る状態を作らない）
 * 3. 焼き込む
 * 4. テンプレートのフォルダに差分が出たら、そのフォルダだけをコミットする（ほかの場所でステージ済みの変更は
 *    巻き込まない）。差分が無ければコミットしない。push はしない
 * git が無い・git リポジトリでないときは、焼き込むだけ（従来どおり）。
 *
 * 雛形の scripts/lib/bake-commit.ts と CLI の packages/cli/src/core/bake-commit.ts は同じ内容
 * （雛形のスクリプトは CLI を import できないため 2 か所に置く。テストで同じ内容であることを確かめている）。
 * 依存は node 標準のみ。
 */

import { spawnSync } from 'node:child_process'

/** 焼き込みのコミットの 1 行目 */
export const BAKE_COMMIT_SUBJECT = 'chore: テンプレートを焼き込み'

/** 焼き込みのコミットに付ける目印（ページの更新日に数えない） */
export const BAKE_COMMIT_TRAILER = 'Frelio-Lastmod: skip'

/** 焼き込みのコミットのメッセージ（1 行目・空行・目印） */
export const BAKE_COMMIT_MESSAGE = `${BAKE_COMMIT_SUBJECT}\n\n${BAKE_COMMIT_TRAILER}\n`

export type GitResult = { status: number | null; stdout: string; stderr: string; error?: Error }
export type GitRunner = (args: string[]) => GitResult

/** cwd で git を呼ぶ GitRunner を作る（env はテスト用。既定は process.env） */
export function createGitRunner(cwd: string, env?: Record<string, string | undefined>): GitRunner {
  return (args) => {
    const r = spawnSync('git', args, {
      cwd,
      env: env ?? process.env,
      encoding: 'utf-8',
      maxBuffer: 512 * 1024 * 1024,
    })
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error }
  }
}

/** `git status --porcelain=v1 -z` の出力からパスを読む（改名は新旧の両方） */
export function parsePorcelainZ(raw: string): string[] {
  const tokens = raw.split('\0')
  const paths: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.length < 4) continue
    const xy = token.slice(0, 2)
    paths.push(token.slice(3))
    // 改名・コピーは次のトークンが元のパス
    if (xy[0] === 'R' || xy[0] === 'C') {
      const from = tokens[i + 1]
      if (from) paths.push(from)
      i++
    }
  }
  return [...new Set(paths)]
}

/** テンプレートのフォルダの未コミットの変更（ステージ済み・未ステージ・未追跡）。パスはリポジトリのルートから */
export function listUncommittedChanges(git: GitRunner, templateRoot: string): string[] | { error: string } {
  const r = git(['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', templateRoot])
  if (r.error || r.status !== 0) return { error: (r.stderr || String(r.error ?? '')).trim() }
  return parsePorcelainZ(r.stdout)
}

/** コミットの作者・コミッターが決まっているか（設定 user.name / user.email、または環境変数 GIT_AUTHOR_* 等） */
export function hasCommitIdentity(git: GitRunner, env: Record<string, string | undefined> = process.env): boolean {
  const config = (key: string): string => {
    const r = git(['config', '--get', key])
    return r.status === 0 ? r.stdout.trim() : ''
  }
  const name = config('user.name')
  const email = config('user.email')
  for (const role of ['AUTHOR', 'COMMITTER']) {
    if (!(env[`GIT_${role}_NAME`]?.trim() || name)) return false
    if (!(env[`GIT_${role}_EMAIL`]?.trim() || email)) return false
  }
  return true
}

export type BakeCommitOutcome<T> =
  /** git が無い・git リポジトリでない。焼き込みだけ行った */
  | { kind: 'no-git'; bakeResult: T }
  /** テンプレートのフォルダに未コミットの変更がある。焼き込んでいない */
  | { kind: 'dirty'; files: string[] }
  /** git の作者が未設定。焼き込んでいない */
  | { kind: 'no-identity' }
  /** git の状態を読めなかった。焼き込んでいない */
  | { kind: 'git-error'; message: string }
  /** 焼き込んだが差分が無かった。コミットしていない */
  | { kind: 'clean'; bakeResult: T }
  /** 焼き込んでコミットした */
  | { kind: 'committed'; bakeResult: T; shortHash: string; files: string[] }
  /** 焼き込んだが、コミットに失敗した（テンプレートには焼き込みの変更が残っている） */
  | { kind: 'commit-failed'; bakeResult: T; files: string[]; message: string; templateRoot: string }

/** git リポジトリの中か（git が無いときも false） */
export function isInsideGitWorkTree(git: GitRunner): boolean {
  const r = git(['rev-parse', '--is-inside-work-tree'])
  return !r.error && r.status === 0 && r.stdout.trim() === 'true'
}

/**
 * 焼き込みをコミットまで行う。bake は「テンプレートへ書き戻す」処理（呼ぶのは前提を満たしたときだけ）。
 * templateRoot は git の cwd からの相対パス（例 frelio-data/site/templates）。
 */
export async function bakeAndCommit<T>(input: {
  git: GitRunner
  templateRoot: string
  bake: () => Promise<T> | T
  env?: Record<string, string | undefined>
}): Promise<BakeCommitOutcome<T>> {
  const { git, templateRoot, bake } = input
  if (!isInsideGitWorkTree(git)) return { kind: 'no-git', bakeResult: await bake() }

  const before = listUncommittedChanges(git, templateRoot)
  if (!Array.isArray(before)) return { kind: 'git-error', message: before.error }
  if (before.length > 0) return { kind: 'dirty', files: before }
  if (!hasCommitIdentity(git, input.env)) return { kind: 'no-identity' }

  const bakeResult = await bake()

  const after = listUncommittedChanges(git, templateRoot)
  if (!Array.isArray(after)) return { kind: 'commit-failed', bakeResult, files: [], message: after.error, templateRoot }
  if (after.length === 0) return { kind: 'clean', bakeResult }

  // テンプレートのフォルダだけをコミットする（--only: ほかの場所でステージ済みの変更はステージに残したまま）
  const add = git(['add', '--', templateRoot])
  if (add.error || add.status !== 0) {
    return { kind: 'commit-failed', bakeResult, files: after, message: (add.stderr || String(add.error ?? '')).trim(), templateRoot }
  }
  const commit = git(['commit', '--only', '-q', '-m', BAKE_COMMIT_MESSAGE, '--', templateRoot])
  if (commit.error || commit.status !== 0) {
    return { kind: 'commit-failed', bakeResult, files: after, message: (commit.stderr || commit.stdout || String(commit.error ?? '')).trim(), templateRoot }
  }
  const head = git(['rev-parse', '--short', 'HEAD'])
  return { kind: 'committed', bakeResult, shortHash: head.stdout.trim(), files: after }
}

/**
 * 止まったとき・終わったときの案内（標準出力・標準エラーへそのまま出す行）。
 * rerun は焼き込みをやり直すコマンド（例 `npm run bake`）、noCommit はコミットしない版（例 `npm run bake -- --no-commit`）。
 */
export function describeBakeCommitOutcome(
  outcome: BakeCommitOutcome<unknown>,
  commands: { rerun: string; noCommit: string },
): { ok: boolean; lines: string[] } {
  switch (outcome.kind) {
    case 'no-git':
      return { ok: true, lines: ['git リポジトリではないため、焼き込みだけ行いました（コミットはしていません）。'] }
    case 'dirty':
      return {
        ok: false,
        lines: [
          'テンプレートのフォルダに、焼き込み以外の未コミットの変更があります。焼き込みは行っていません。',
          ...outcome.files.map((f) => `  - ${f}`),
          `先にこれらをコミットするか取り消してから、\`${commands.rerun}\` をやり直してください（焼き込みのコミットとほかの変更を混ぜないため）。`,
          `確認のために書き込むだけなら \`${commands.noCommit}\`（コミットしない）を使ってください。`,
        ],
      }
    case 'no-identity':
      return {
        ok: false,
        lines: [
          'git の作者（user.name / user.email）が設定されていないため、焼き込みのコミットを作れません。焼き込みは行っていません。',
          '次のように設定してから、やり直してください:',
          '  git config user.name "あなたの名前"',
          '  git config user.email "you@example.com"',
          `コミットせずに書き込むだけなら \`${commands.noCommit}\` を使ってください。`,
        ],
      }
    case 'git-error':
      return { ok: false, lines: [`git の状態を読めませんでした。焼き込みは行っていません: ${outcome.message}`] }
    case 'clean':
      return { ok: true, lines: ['焼き込みの差分はありませんでした（コミットはしていません）。'] }
    case 'committed':
      return {
        ok: true,
        lines: [`焼き込みのコミットを作りました（${outcome.shortHash}・${outcome.files.length} ファイル・${BAKE_COMMIT_TRAILER}）。push はご自身で行ってください。`],
      }
    case 'commit-failed':
      return {
        ok: false,
        lines: [
          `焼き込みのコミットに失敗しました: ${outcome.message}`,
          'テンプレートには焼き込みの変更が残っています。次のようにして手でコミットしてください（目印のトレーラーを付けます）:',
          `  git commit -m "${BAKE_COMMIT_SUBJECT}" -m "${BAKE_COMMIT_TRAILER}" -- ${outcome.templateRoot}`,
        ],
      }
  }
}
