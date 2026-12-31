/**
 * sitemap.xml 生成スクリプト
 *
 * public/ 配下の HTML ファイル（ディレクトリの index.html と、ファイルベースの詳細 *.html）を
 * 走査して sitemap.xml を生成する。<meta name="robots" content="noindex"> のページは除外する。
 * 一覧のページ送りのページ（ページネーション付き list レシピの 2 ページ目以降。例 /news/page/2.html）も
 * 既定で除外する（入口の 1 ページ目は載せる）。--include-paged-lists / SITEMAP_INCLUDE_PAGED_LISTS=1 で載せる。
 *
 * lastmod はページ内の meta から取る。記事は更新日（<meta property="article:modified_time">）を第一に使い、
 * 更新日が無いページだけ公開日（article:published_time）を使う。記事以外のページ（トップ・一覧・固定ページ）は
 * <meta name="dcterms.modified"> を読む（優先順は LASTMOD_META_PRIORITY）。
 * どちらも無い・値が日時として読めないページには lastmod を出さない（ビルドした時刻や Git の記録は使わない。issue #495）。
 * 日時はテンプレートがデータから書き出す（docs/frelio/page-meta.md）。
 *
 * 基準 URL の優先順: --base-url > 環境変数 SITE_BASE_URL > admin/config.json の productionUrl。
 * 本番向けのデプロイ（promote-production / _deploy）が自動で実行する（staging プレビューでは生成しない）。
 *
 * @example
 * npx tsx scripts/generate-sitemap.ts                      # admin/config.json の productionUrl を使う
 * npx tsx scripts/generate-sitemap.ts --base-url https://example.com
 * npx tsx scripts/generate-sitemap.ts --include-paged-lists # 一覧の 2 ページ目以降も載せる
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { parseArgs } from 'util'

const HTML_ROOT = 'public'
const OUTPUT_PATH = 'public/sitemap.xml'
const CONFIG_PATH = 'admin/config.json'
const RECIPE_PATH = 'frelio-data/admin/recipes/build-data-recipe.json'

/** admin/config.json の productionUrl を読む（無い・読めない・空なら空文字） */
export function readProductionUrl(configPath: string = CONFIG_PATH): string {
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { productionUrl?: unknown }
    return typeof config.productionUrl === 'string' ? config.productionUrl.trim() : ''
  } catch {
    return ''
  }
}

/** 基準 URL を決める（末尾スラッシュは落とす）。--base-url > SITE_BASE_URL > productionUrl */
export function resolveBaseUrl(cliValue: string | undefined, envValue: string | undefined, productionUrl: string): string {
  return (cliValue || envValue || productionUrl || '').trim().replace(/\/+$/, '')
}

/** 一覧のページ送りのページの判定用パターン（ページネーション付き list レシピ 1 件ぶん） */
export interface PagedListPattern {
  /** public/ からの相対パス（.html）に一致する正規表現。1 つ目のキャプチャがページ番号 */
  regex: RegExp
  /**
   * pagination.startPath の出力 HTML（public/ からの相対パス）。無ければ null。
   * あれば 1 ページ目はそちらに出るため、パターンに一致する HTML はすべて（startPath 自身を除き）除外する。
   */
  startHtml: string | null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * list レシピの outputPath（例 news/page/{$page}.json）から、出力 HTML（news/page/2.html）に一致する正規表現を作る。
 * {$page} は数字列、それ以外のリプレーサー（{$this.xxx} 等）は任意の 1 セグメント内の文字列に一致させる。
 */
function toRelativeHtml(outputPath: string): string {
  return outputPath
    .replace(/\/+/g, '/')
    .replace(/^\//, '')
    .replace(/\/$/, '')
    .trim()
    .replace(/\.json$/, '.html')
}

export function outputPathToPagedRegex(outputPath: string): RegExp {
  const source = toRelativeHtml(outputPath)
    .split(/(\{\$[^}]+\})/)
    .map((part) => {
      if (part === '{$page}') return '(\\d+)'
      if (/^\{\$[^}]+\}$/.test(part)) return '[^/]+'
      return escapeRegExp(part)
    })
    .join('')
  return new RegExp(`^${source}$`)
}

/**
 * ビルドレシピから、ページネーション付き list（outputPath に {$page} を含む）のパターンを集める。
 * レシピが無い・読めない・形が違うときは空配列（＝何も除外しない）。
 */
export function readPagedListPatterns(recipePath: string = RECIPE_PATH): PagedListPattern[] {
  let recipe: unknown
  try {
    recipe = JSON.parse(readFileSync(recipePath, 'utf-8'))
  } catch {
    return []
  }
  const contentTypes = (recipe as { contentTypes?: unknown } | null)?.contentTypes
  if (!contentTypes || typeof contentTypes !== 'object') return []
  const patterns: PagedListPattern[] = []
  for (const ct of Object.values(contentTypes as Record<string, unknown>)) {
    const lists = (ct as { lists?: unknown } | null)?.lists
    if (!Array.isArray(lists)) continue
    for (const list of lists) {
      const { outputPath, pagination } = (list ?? {}) as { outputPath?: unknown; pagination?: unknown }
      if (typeof outputPath !== 'string' || !outputPath.includes('{$page}')) continue
      if (!pagination || typeof pagination !== 'object') continue
      const startPath = (pagination as { startPath?: unknown }).startPath
      patterns.push({
        regex: outputPathToPagedRegex(outputPath),
        startHtml: typeof startPath === 'string' && startPath.trim() !== '' ? toRelativeHtml(startPath) : null,
      })
    }
  }
  return patterns
}

/**
 * 一覧のページ送りのページ（2 ページ目以降）か。htmlPath は public/ 配下のパス（public/ 付きでも可）。
 * startPath が無い list では 1 ページ目もパターンに一致するが、それは入口なので除外しない。
 */
export function isPagedListPage(htmlPath: string, patterns: PagedListPattern[]): boolean {
  const relative = htmlPath.replace(/\\/g, '/').replace(/^public\//, '')
  return patterns.some(({ regex, startHtml }) => {
    const match = regex.exec(relative)
    if (!match) return false
    if (startHtml !== null) return relative !== startHtml
    return Number(match[1]) !== 1
  })
}

/** 一覧の 2 ページ目以降も載せるか（--include-paged-lists または SITEMAP_INCLUDE_PAGED_LISTS=1/true） */
export function shouldIncludePagedLists(cliValue: boolean | undefined, envValue: string | undefined): boolean {
  if (cliValue) return true
  const env = (envValue ?? '').trim().toLowerCase()
  return env === '1' || env === 'true'
}

interface UrlEntry {
  loc: string
  lastmod: string | null
}

export function htmlPathToUrlPath(htmlPath: string): string {
  const relative = htmlPath
    .replace(/\\/g, '/')
    .replace(/^public\//, '')
    .replace(/\/index\.html$/, '/')
  return relative === 'index.html' ? '/' : '/' + relative
}

export function hasNoindexMeta(html: string): boolean {
  return /<meta\s[^>]*name\s*=\s*["']robots["'][^>]*content\s*=\s*["'][^"']*noindex[^"']*["'][^>]*>/i.test(html)
    || /<meta\s[^>]*content\s*=\s*["'][^"']*noindex[^"']*["'][^>]*name\s*=\s*["']robots["'][^>]*>/i.test(html)
}

/**
 * lastmod に使う meta（property / name のどちらでも可）と、その優先順。**優先順を変えるのはここだけ。**
 * 先頭から順に見て、読める値がある最初のものを使う（同じ meta が複数あれば一番新しい日時）。
 * - article:modified_time … 記事が最後に変更された日時（lastmod の意味＝「ページが最後に変更された日」と同じ）
 * - dcterms.modified … ページが変更された日（Dublin Core の用語。記事以外のページ＝トップ・一覧・固定ページ用）
 * - article:published_time … 記事が最初に公開された日時（変更された日が無いページだけ、代わりに使う）
 * 記事ページ（article:* だけを書くページ）は「更新日 → 公開日」の順のまま。
 */
export const LASTMOD_META_PRIORITY: readonly string[] = ['article:modified_time', 'dcterms.modified', 'article:published_time']

/** 入れ子も含めて <template>…</template> を取り除く（中身はダミー。描画結果は template の外に出る） */
function stripTemplates(html: string): string {
  const tagRe = /<template\b[^>]*>|<\/template\s*>/gi
  let out = ''
  let depth = 0
  let last = 0
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const isClose = match[0][1] === '/'
    if (!isClose) {
      if (depth === 0) out += html.slice(last, match.index)
      depth++
    } else if (depth > 0) {
      depth--
      if (depth === 0) last = match.index + match[0].length
    }
  }
  return depth === 0 ? out + html.slice(last) : out
}

function readAttr(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : null
}

/**
 * 日時の文字列を sitemap の lastmod（W3C Datetime）として出せる形に整える。読めない値は null。
 * - 日付だけ（YYYY-MM-DD）はそのまま
 * - 日時＋オフセット（Z / ±hh:mm / ±hhmm）は秒未満を落とし、オフセットを ±hh:mm にそろえる
 * - 時刻があるのにオフセットが無い値は、日付だけにする（オフセットの無い時刻は検索エンジンが無効として扱うため）
 */
export function toLastmod(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value.trim())
  if (!match) return null
  const [, y, mo, d, h, mi, sec, offset] = match
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)))
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) return null
  const day = `${y}-${mo}-${d}`
  if (h === undefined) return day
  if (Number(h) > 23 || Number(mi) > 59 || (sec !== undefined && Number(sec) > 59)) return null
  if (offset === undefined) return day
  let tz = 'Z'
  if (offset.toUpperCase() !== 'Z') {
    const digits = offset.replace(':', '')
    if (Number(digits.slice(1, 3)) > 14 || Number(digits.slice(3, 5)) > 59) return null
    tz = `${digits.slice(0, 3)}:${digits.slice(3, 5)}`
  }
  return `${day}T${h}:${mi}${sec !== undefined ? `:${sec}` : ''}${tz}`
}

function lastmodToTime(lastmod: string): number {
  return Date.parse(lastmod.length === 10 ? `${lastmod}T00:00:00Z` : lastmod)
}

/**
 * ページの HTML から lastmod に使う日時を読む（<head> の meta。LASTMOD_META_PRIORITY の順＝更新日 → 公開日）。
 * template の中（ダミー）とコメントの中は読まない。どれも無い・読めないときは null。
 */
export function readPageModified(html: string): string | null {
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html.replace(/<!--[\s\S]*?-->/g, ''))
  if (!headMatch) return null
  const head = stripTemplates(headMatch[1])
  const newestByKey = new Map<string, string>()
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (readAttr(tag, 'property') ?? readAttr(tag, 'name') ?? '').trim().toLowerCase()
    if (!LASTMOD_META_PRIORITY.includes(key)) continue
    const lastmod = toLastmod(readAttr(tag, 'content') ?? '')
    const newest = newestByKey.get(key)
    if (lastmod && (newest === undefined || lastmodToTime(lastmod) > lastmodToTime(newest))) newestByKey.set(key, lastmod)
  }
  for (const key of LASTMOD_META_PRIORITY) {
    const lastmod = newestByKey.get(key)
    if (lastmod) return lastmod
  }
  return null
}

/** ディレクトリの index.html とファイルベースの詳細（news/foo.html 等）の *.html をすべて集める */
export function collectHtmlFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectHtmlFiles(fullPath))
    } else if (entry.name.endsWith('.html')) {
      files.push(fullPath)
    }
  }
  return files
}

function parseSitemap(xml: string): Map<string, UrlEntry> {
  const entries = new Map<string, UrlEntry>()
  const urlBlockRe = /<url>([\s\S]*?)<\/url>/g
  const locRe = /<loc>([\s\S]*?)<\/loc>/
  const lastmodRe = /<lastmod>([\s\S]*?)<\/lastmod>/
  let match: RegExpExecArray | null
  while ((match = urlBlockRe.exec(xml)) !== null) {
    const block = match[1]
    const locMatch = locRe.exec(block)
    if (!locMatch) continue
    const loc = locMatch[1].trim()
    const lastmodMatch = lastmodRe.exec(block)
    entries.set(loc, { loc, lastmod: lastmodMatch ? lastmodMatch[1].trim() : null })
  }
  return entries
}

export function buildSitemapXml(entries: Map<string, UrlEntry>): string {
  const sorted = [...entries.values()].sort((a, b) => a.loc.localeCompare(b.loc))
  const urlElements = sorted.map((entry) => {
    const lastmodLine = entry.lastmod ? `\n    <lastmod>${entry.lastmod}</lastmod>` : ''
    return `  <url>\n    <loc>${entry.loc}</loc>${lastmodLine}\n  </url>`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urlElements,
    '</urlset>',
    '',
  ].join('\n')
}

function createEntry(baseUrl: string, htmlPath: string): UrlEntry | null {
  const html = readFileSync(htmlPath, 'utf-8')
  if (hasNoindexMeta(html)) return null
  return { loc: baseUrl + htmlPathToUrlPath(htmlPath), lastmod: readPageModified(html) }
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'base-url': { type: 'string' },
      'diff-range': { type: 'string', default: 'origin/main...HEAD' },
      'full-rebuild': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'log-level': { type: 'string', default: 'info' },
      'include-paged-lists': { type: 'boolean', default: false },
    },
  })

  const baseUrl = resolveBaseUrl(values['base-url'], process.env.SITE_BASE_URL, readProductionUrl())
  if (!baseUrl) {
    console.error(`Error: 基準 URL がありません。--base-url / SITE_BASE_URL を指定するか、${CONFIG_PATH} の productionUrl を設定してください。`)
    process.exit(1)
  }

  const logLevel = values['log-level'] as 'debug' | 'info' | 'quiet'

  if (logLevel !== 'quiet') {
    console.log(`Base URL: ${baseUrl}`)
    console.log(`Mode: ${values['full-rebuild'] ? 'full-rebuild' : 'incremental'}`)
    console.log(`Dry run: ${values['dry-run']}`)
  }

  const includePagedLists = shouldIncludePagedLists(values['include-paged-lists'], process.env.SITEMAP_INCLUDE_PAGED_LISTS)
  const pagedPatterns = includePagedLists ? [] : readPagedListPatterns()

  const entries = new Map<string, UrlEntry>()
  let pagedExcluded = 0
  const htmlFiles = collectHtmlFiles(HTML_ROOT)
  for (const htmlPath of htmlFiles) {
    if (isPagedListPage(htmlPath, pagedPatterns)) {
      pagedExcluded++
      continue
    }
    const entry = createEntry(baseUrl, htmlPath)
    if (entry) entries.set(entry.loc, entry)
  }

  const xml = buildSitemapXml(entries)

  if (!values['dry-run']) {
    mkdirSync(dirname(OUTPUT_PATH), { recursive: true })
    writeFileSync(OUTPUT_PATH, xml)
  }

  if (logLevel !== 'quiet') {
    console.log(`Total URLs: ${entries.size}`)
    console.log(`With lastmod: ${[...entries.values()].filter((e) => e.lastmod).length}（ページ内の更新日・公開日の meta から）`)
    if (pagedExcluded > 0) console.log(`Excluded paged list pages: ${pagedExcluded}（--include-paged-lists で載せる）`)
    console.log(`Output: ${OUTPUT_PATH}`)
  }
}

// テストから import したときは実行しない（CLI として直接実行されたときだけ main）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
