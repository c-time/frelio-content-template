/**
 * テンプレートの変更履歴から、ページの更新日（templateModifiedTime）を求める（issue #495）
 *
 * 各テンプレートの日付 = そのテンプレートのファイルを変えたコミットのうち、
 * コミットメッセージに `Frelio-Lastmod: skip` のトレーラーが無い最新のものの日時（author date・ISO 8601）。
 * 焼き込み（npm run bake）のコミットはこの目印を自動で付けるので数えない。誤字の直しなど、
 * 更新日に数えたくないコミットには人が手で付けてもよい（値の大文字小文字・前後の空白は問わない）。
 *
 * - git はテンプレートのフォルダに対して 1 回だけ呼ぶ（テンプレートごとには呼ばない）
 * - 改名・移動（git log -M）をたどる。マージコミットそのものは数えない（取り込まれた元のコミットが数えられる）
 * - git が無い／git リポジトリでない／浅い取得（shallow clone。全ページが同じ日付になる）／git log の失敗のときは
 *   値を出さない（空の対応表）。そのテンプレートを変えたコミットが目印つきしか無い・未コミットの新規ファイルも値なし
 *
 * 依存は node 標準のみ（解析は純粋関数。git の呼び出しは readTemplateModifiedTimes に閉じる）。
 */

import { spawnSync } from 'node:child_process'

/** 除外の目印のトレーラーのキー（`Frelio-Lastmod: skip`） */
export const LASTMOD_TRAILER_KEY = 'Frelio-Lastmod'

/** data-json の data に足すキー */
export const TEMPLATE_MODIFIED_KEY = 'templateModifiedTime'

const RECORD_SEP = '\x1e'
const FIELD_SEP = '\x1f'

/**
 * git log の書式。コミットごとに「\x1e ハッシュ \x1f author date \x1f 目印の値（1 行に 1 つ）」の見出しのあと、
 * -z の NUL 区切りで変更の一覧（状態, パス[, 改名後のパス]）が続く。
 * `%(trailers:key=…,valueonly)` は git 2.22 以降（ubuntu-latest・macOS の git で使える）。
 */
export const TEMPLATE_LOG_FORMAT = `%x1e%H%x1f%aI%x1f%(trailers:key=${LASTMOD_TRAILER_KEY},valueonly)`

/** `git log` に渡す引数（テンプレートのフォルダを cwd にして実行する。パスはそこからの相対になる） */
export const TEMPLATE_LOG_ARGS: readonly string[] = [
  '-c',
  'core.quotePath=false',
  'log',
  '-z',
  '-M',
  '--relative',
  '--name-status',
  `--format=${TEMPLATE_LOG_FORMAT}`,
  '--',
  '.',
]

/** 目印の値（改行区切り・複数可）に skip があるか。大文字小文字・前後の空白は問わない */
export function isLastmodSkip(trailerValues: string): boolean {
  return trailerValues
    .split(/[\n,]/)
    .some((v) => v.trim().toLowerCase() === 'skip')
}

/** テンプレートのパスの表記ゆれをそろえる（`\` → `/`、先頭の `./` と `/` を除く） */
export function normalizeTemplatePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
}

type LogEntry = { status: string; paths: string[] }
type LogCommit = { hash: string; date: string; skip: boolean; entries: LogEntry[] }

/** git log の出力（TEMPLATE_LOG_ARGS）をコミットの並び（新しい順）に読む */
export function parseTemplateLogCommits(raw: string): LogCommit[] {
  const commits: LogCommit[] = []
  for (const chunk of raw.split(RECORD_SEP)) {
    if (chunk === '') continue
    const headerEnd = chunk.indexOf('\0')
    const header = headerEnd === -1 ? chunk : chunk.slice(0, headerEnd)
    const [hash = '', date = '', trailers = ''] = header.split(FIELD_SEP)
    if (!hash.trim()) continue
    const entries: LogEntry[] = []
    if (headerEnd !== -1) {
      // 見出しの NUL の直後は改行（git の出力の区切り）。そこから NUL 区切りで「状態, パス[, パス]」が続く
      const tokens = chunk.slice(headerEnd + 1).replace(/^\n/, '').split('\0')
      let i = 0
      while (i < tokens.length) {
        const status = tokens[i]
        if (!status) {
          i++
          continue
        }
        const two = status[0] === 'R' || status[0] === 'C'
        const paths = tokens.slice(i + 1, i + (two ? 3 : 2))
        entries.push({ status, paths })
        i += two ? 3 : 2
      }
    }
    commits.push({ hash: hash.trim(), date: date.trim(), skip: isLastmodSkip(trailers), entries })
  }
  return commits
}

/**
 * git log の出力から「テンプレートのパス（今の名前）→ 目印の無い最新のコミットの日時」を求める。
 * 新しいコミットから古い方へ進みながら、「その時点の名前 → 今の名前（無くなったものは null）」の対応を持つ。
 * 改名（R）は今の名前の変更として数え、古い名前を今の名前へつなぐ。削除（D）された名前のそれより古い変更は数えない。
 */
export function parseTemplateLog(raw: string): Map<string, string> {
  const result = new Map<string, string>()
  // その時点の名前 → 今の名前（null = 今は無い）。対応が無い名前は「今も同じ名前」
  const alias = new Map<string, string | null>()
  const resolve = (p: string): string | null => (alias.has(p) ? (alias.get(p) as string | null) : p)

  for (const commit of parseTemplateLogCommits(raw)) {
    // このコミットより古い時点の名前の対応（「無い」を先に当て、改名元の対応で上書きする）
    const gone: string[] = []
    const renamed: [string, string | null][] = []
    for (const { status, paths } of commit.entries) {
      const kind = status[0]
      if (kind === 'R' && paths.length === 2) {
        const [from, to] = paths.map(normalizeTemplatePath)
        const current = resolve(to)
        renamed.push([from, current])
        // 改名より前、改名後の名前はまだ無い（別のファイルだった）。同じコミットで別のファイルから改名されていれば上書きされる
        if (from !== to) gone.push(to)
        if (current && !commit.skip && !result.has(current)) result.set(current, commit.date)
        continue
      }
      // C（コピー）は -C を付けないので出ない。出たら追加として扱う
      const target = normalizeTemplatePath(paths[paths.length - 1] ?? '')
      if (!target) continue
      const current = resolve(target)
      // 削除はそのファイルが無くなった変更なので数えない（今あるファイルの日付にならない）
      if (kind !== 'D' && current && !commit.skip && !result.has(current)) result.set(current, commit.date)
      // 追加より前・削除より前のその名前は、今のファイルとは別のもの
      if (kind === 'A' || kind === 'C' || kind === 'D') gone.push(target)
    }
    // 1 つのコミットの中の入れ替え（a→b, b→a）で取り違えないよう、対応はコミットの最後に更新する
    for (const p of gone) alias.set(p, null)
    for (const [from, to] of renamed) alias.set(from, to)
  }
  return result
}

export type ReadTemplateModifiedOptions = {
  /** 1 行のログ（値を出さない理由）。既定は何も出さない */
  log?: (message: string) => void
  /** git に渡す環境変数（テスト用。既定は process.env） */
  env?: Record<string, string | undefined>
}

function runGit(cwd: string, args: readonly string[], env?: Record<string, string | undefined>) {
  return spawnSync('git', args as string[], {
    cwd,
    env: env ?? process.env,
    encoding: 'utf-8',
    maxBuffer: 512 * 1024 * 1024,
  })
}

/**
 * テンプレートのフォルダ（例 frelio-data/site/templates）の git 履歴から、各テンプレートの日付を求める。
 * キーはテンプレートのルートからの相対パス（data-json の template と同じ形）。値を出さないときは空の対応表。
 */
export function readTemplateModifiedTimes(
  templateRoot: string,
  opts: ReadTemplateModifiedOptions = {},
): Map<string, string> {
  const log = opts.log ?? (() => {})
  const empty = new Map<string, string>()
  const prefix = 'テンプレートの更新日（templateModifiedTime）:'

  const inside = runGit(templateRoot, ['rev-parse', '--is-inside-work-tree'], opts.env)
  if (inside.error) {
    log(`${prefix} git が見つからないため使いません`)
    return empty
  }
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    log(`${prefix} git リポジトリではないため使いません`)
    return empty
  }
  const shallow = runGit(templateRoot, ['rev-parse', '--is-shallow-repository'], opts.env)
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false') {
    log(`${prefix} 浅い取得（shallow clone）では全ページが同じ日付になるため使いません（checkout の fetch-depth: 0 で全履歴を取ってください）`)
    return empty
  }
  const result = runGit(templateRoot, TEMPLATE_LOG_ARGS, opts.env)
  if (result.error || result.status !== 0) {
    // コミットが 1 つも無いリポジトリでも git log は失敗する
    log(`${prefix} git log が失敗したため使いません（${(result.stderr || String(result.error ?? '')).trim().split('\n')[0]}）`)
    return empty
  }
  // %(trailers…) を知らない古い git は書式をそのまま出す。目印を読めないので使わない
  if (result.stdout.includes('%(trailers')) {
    log(`${prefix} この git は %(trailers) の書式に対応していないため使いません（git 2.22 以降が必要）`)
    return empty
  }
  return parseTemplateLog(result.stdout)
}

/**
 * data-json の data へ templateModifiedTime を足す（純粋関数。元の配列・オブジェクトは変えない）。
 * - キーは data-json の template（テンプレートのルートからの相対パス）
 * - data に既に templateModifiedTime があれば上書きしない（サイトがレシピで自前の値を入れている）
 * - 値が無いテンプレート・data を持たない data-json（type: 'delete' など）には何も足さない
 */
export function injectTemplateModifiedTime<T extends { type?: unknown; template?: unknown; data?: unknown }>(
  dataJsons: readonly T[],
  times: ReadonlyMap<string, string>,
): T[] {
  return dataJsons.map((dataJson) => {
    if (times.size === 0 || dataJson.type === 'delete') return dataJson
    if (typeof dataJson.template !== 'string') return dataJson
    const data = dataJson.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) return dataJson
    if (Object.prototype.hasOwnProperty.call(data, TEMPLATE_MODIFIED_KEY)) return dataJson
    const time = times.get(normalizeTemplatePath(dataJson.template))
    if (time === undefined) return dataJson
    return { ...dataJson, data: { ...(data as Record<string, unknown>), [TEMPLATE_MODIFIED_KEY]: time } }
  })
}
