/**
 * 本番用: public/ の HTML から gentl テンプレート（`<template data-gen-scope>`）の中身を取り除く（issue #438）
 *
 * 生成した HTML には gentl のテンプレートが残る。LINE など一部のクローラーは template の中の
 * title・meta・h1 を通常の要素として読み、リンクプレビューにダミーの値を出してしまう。
 * そこで本番に出す HTML だけ、template の中身を空にする（タグと属性は残す）。
 * staging プレビュー・個人プレビュー・bake・npm run dev では実行しない（template が必要なため）。
 *
 * 本番デプロイ（promote-production / _deploy / rollback-production）がデプロイの直前に自動で実行する。
 * 変更するのは中身があった template の範囲だけで、HTML のそれ以外のバイトはそのまま（DOM での書き出し直しはしない）。
 * 書き換えるのは変化があったファイルだけ。もう一度実行しても何も変わらない。
 *
 * サイトの JS が実行時に template の中身を読む場合は、frelio.build.json に
 * `{ "production": { "emptyTemplateContent": false } }` を書くと何もしない。詳細は docs/frelio/template-bake.md。
 *
 * @example
 * npx tsx scripts/empty-template-content.ts            # public/ を書き換える
 * npx tsx scripts/empty-template-content.ts --dry-run  # 件数だけ表示し、書き換えない
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { BuildConfigError, BUILD_CONFIG_FILE, loadBuildConfig } from './lib/build-config.js'
import { emptyGenTemplateContent, lineColumnAt } from './lib/empty-template-content.js'

const DEFAULT_DIR = 'public'

export type EmptyTemplatesSummary = {
  /** 調べた HTML の数 */
  scanned: number
  /** 中身を取り除いた（--dry-run では取り除く予定の）HTML の数 */
  changed: number
  /** 中身を取り除いた template の数 */
  templates: number
  /** 取り除いたバイト数 */
  bytesRemoved: number
  /** 閉じていない template があり、変更しなかった HTML（root からの相対パスと位置） */
  unclosed: { file: string; line: number; column: number }[]
}

/** root 配下の .html を再帰的に集める（root 相対・/ 区切り・昇順） */
export function collectHtmlFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relPath)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) out.push(relPath)
    }
  }
  if (fs.existsSync(root)) walk(root, '')
  return out
}

/**
 * root 配下の HTML から data-gen-scope の template の中身を取り除く。dryRun なら書き換えない。
 * ファイルはバイト列のまま（latin1 で 1 バイト = 1 文字として）扱うため、文字コードによらず
 * template の中身以外のバイトは変わらない。
 */
export function emptyTemplatesInDir(root: string, options: { dryRun?: boolean } = {}): EmptyTemplatesSummary {
  const summary: EmptyTemplatesSummary = { scanned: 0, changed: 0, templates: 0, bytesRemoved: 0, unclosed: [] }
  for (const rel of collectHtmlFiles(root)) {
    const file = path.join(root, rel)
    const source = fs.readFileSync(file).toString('latin1')
    summary.scanned++
    const result = emptyGenTemplateContent(source)
    if (result.unclosedAt !== null) {
      summary.unclosed.push({ file: rel, ...lineColumnAt(source, result.unclosedAt) })
      continue
    }
    if (result.emptied === 0) continue
    summary.changed++
    summary.templates += result.emptied
    summary.bytesRemoved += result.removed
    if (!options.dryRun) fs.writeFileSync(file, Buffer.from(result.html, 'latin1'))
  }
  return summary
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      dir: { type: 'string', default: DEFAULT_DIR },
    },
  })
  const dryRun = values['dry-run'] === true
  const dir = values.dir ?? DEFAULT_DIR

  let enabled: boolean
  try {
    // 旧版の scripts/lib/build-config.ts（production を知らない）でも動くよう、無ければ既定の true
    enabled = loadBuildConfig(process.cwd()).production?.emptyTemplateContent ?? true
  } catch (e) {
    if (e instanceof BuildConfigError) {
      console.error(`エラー: ${e.message}`)
      process.exit(1)
    }
    throw e
  }
  if (!enabled) {
    console.log(
      `${BUILD_CONFIG_FILE} の production.emptyTemplateContent が false のため、template の中身は残します（何もしません）`,
    )
    return
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`エラー: ${dir}/ がありません（先に HTML を生成してください）`)
    process.exit(1)
  }

  const s = emptyTemplatesInDir(dir, { dryRun })
  const head = dryRun ? '[dry-run] 書き換えません。' : ''
  console.log(
    `${head}${dir}/ の HTML ${s.scanned} 件を調べ、${s.changed} 件で template ${s.templates} 個の中身を` +
      `${dryRun ? '取り除けます' : '取り除きました'}（${s.bytesRemoved} バイト）`,
  )
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  for (const u of s.unclosed) {
    const message = `閉じていない <template> があるため、このファイルは変更していません（${u.line} 行 ${u.column} 列）`
    if (inActions) console.log(`::warning file=${dir}/${u.file},line=${u.line},col=${u.column}::${message}`)
    else console.warn(`警告: ${dir}/${u.file}: ${message}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
