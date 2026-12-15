/**
 * public/ の HTML が読み込む CSS/JS の参照に、中身のハッシュのクエリ（?v=xxxxxxxx）を付ける（issue #447）
 *
 * CSS/JS は固定のファイル名で出力されるので、ブラウザや途中のキャッシュに古いファイルが残ると
 * 「CSS を直したのに表示が変わらない」が起きる。参照の URL に中身のハッシュを付けておくと、
 * 中身が変わったファイルだけ URL が変わり、強制リロードをお願いしなくても新しいファイルが読まれる。
 * テンプレートは今までどおり固定パス（/common/styles/index.css など）で書けばよい。
 *
 * ビルド（staging・本番）のワークフローが、HTML の生成と `npm run build` の後に自動で実行する。
 * 差分ビルドでは CSS だけ変えても HTML は作り直されないため、毎回 public/ の全 HTML を調べ、
 * 既に付いている ?v= も今の中身に合わせて張り替える。書き換えるのは値が変わったファイルだけ。
 * npm run dev（ローカルのプレビュー）では実行しない。
 *
 * 対象・対象外の規則は scripts/lib/cache-bust.ts を参照。止めるには frelio.build.json に
 * `{ "cacheBusting": false }` を書く。詳細は docs/frelio/build-config.md。
 *
 * @example
 * npx tsx scripts/cache-bust.ts            # public/ を書き換える
 * npx tsx scripts/cache-bust.ts --dry-run  # 件数だけ表示し、書き換えない
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { BuildConfigError, BUILD_CONFIG_FILE, loadBuildConfig } from './lib/build-config.js'
import { rewriteAssetReferences, VERSION_LENGTH } from './lib/cache-bust.js'

const DEFAULT_DIR = 'public'

export type CacheBustSummary = {
  /** 調べた HTML の数 */
  scanned: number
  /** 書き換えた（--dry-run では書き換える予定の）HTML の数 */
  changed: number
  /** 値を書き換えた参照の数 */
  references: number
  /** ?v= が付いた状態の参照の数（今回変えなかったものも含む） */
  stamped: number
  /** 参照されていた CSS/JS の数（ハッシュを計算したファイル数） */
  assets: number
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
 * URL のパス（/common/styles/index.css）から、root 配下の実ファイルの中身のハッシュを返す関数を作る。
 * root の外を指すパス・存在しないパス・ディレクトリは null。結果はパスごとに覚えておく。
 */
export function createVersionResolver(root: string): {
  versionOf: (urlPath: string) => string | null
  resolvedCount: () => number
} {
  const rootAbs = path.resolve(root)
  const cache = new Map<string, string | null>()
  const versionOf = (urlPath: string): string | null => {
    const cached = cache.get(urlPath)
    if (cached !== undefined) return cached
    let version: string | null = null
    try {
      const decoded = decodeURIComponent(urlPath)
      const file = path.resolve(rootAbs, `.${decoded}`)
      const inside = file === rootAbs || file.startsWith(rootAbs + path.sep)
      if (inside && !decoded.includes('\0') && fs.statSync(file).isFile()) {
        version = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, VERSION_LENGTH)
      }
    } catch {
      version = null
    }
    cache.set(urlPath, version)
    return version
  }
  return {
    versionOf,
    resolvedCount: () => [...cache.values()].filter((v) => v !== null).length,
  }
}

/**
 * root 配下の全 HTML の CSS/JS 参照に ?v= を付ける。dryRun なら書き換えない。
 * ファイルはバイト列のまま（latin1 で 1 バイト = 1 文字として）扱うため、文字コードによらず
 * 対象の属性値以外のバイトは変わらない。
 */
export function cacheBustDir(root: string, options: { dryRun?: boolean } = {}): CacheBustSummary {
  const summary: CacheBustSummary = { scanned: 0, changed: 0, references: 0, stamped: 0, assets: 0 }
  const resolver = createVersionResolver(root)
  for (const rel of collectHtmlFiles(root)) {
    const file = path.join(root, rel)
    const source = fs.readFileSync(file).toString('latin1')
    summary.scanned++
    const result = rewriteAssetReferences(source, resolver.versionOf)
    summary.stamped += result.stamped
    if (result.changed === 0) continue
    summary.changed++
    summary.references += result.changed
    if (!options.dryRun) fs.writeFileSync(file, Buffer.from(result.html, 'latin1'))
  }
  summary.assets = resolver.resolvedCount()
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
    // 旧版の scripts/lib/build-config.ts（cacheBusting を知らない）でも動くよう、無ければ既定の true
    enabled = (loadBuildConfig(process.cwd()) as { cacheBusting?: boolean }).cacheBusting ?? true
  } catch (e) {
    if (e instanceof BuildConfigError) {
      console.error(`エラー: ${e.message}`)
      process.exit(1)
    }
    throw e
  }
  if (!enabled) {
    console.log(`${BUILD_CONFIG_FILE} の cacheBusting が false のため、CSS/JS の参照はそのままにします（何もしません）`)
    return
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`エラー: ${dir}/ がありません（先に HTML を生成してください）`)
    process.exit(1)
  }

  const s = cacheBustDir(dir, { dryRun })
  const head = dryRun ? '[dry-run] 書き換えません。' : ''
  console.log(
    `${head}${dir}/ の HTML ${s.scanned} 件を調べ、CSS/JS ${s.assets} ファイルへの参照 ${s.stamped} か所に ?v= が付いた状態です` +
      `（今回${dryRun ? '書き換える' : '書き換えた'}のは ${s.changed} 件の HTML・${s.references} か所）`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
