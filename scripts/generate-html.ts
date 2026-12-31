/**
 * HTML 生成スクリプト
 *
 * FrelioDataJson → HTML の変換（ビルドパイプライン Phase 2）
 *
 * 描画の直前に、各 data-json の data へテンプレートの日付 templateModifiedTime を足す（メモリ上だけ。
 * data-json のファイルは書き換えない）。値はそのテンプレートを変えたコミットのうち、目印 `Frelio-Lastmod: skip` の
 * 無い最新のものの日時。git が無い・浅い取得のときは足さない（テンプレートは meta ごと出さない）。
 * data に既に templateModifiedTime があれば上書きしない（scripts/lib/template-modified.ts・issue #495）。
 *
 * @example
 * npx tsx scripts/generate-html.ts
 * npx tsx scripts/generate-html.ts --dry-run
 */

import {
  generateHtml,
  NodeFileSystem,
  type GenerateHtmlOptions,
} from '@c-time/frelio-gentl'
import type { FrelioDataJson } from '@c-time/frelio-data-json'
import { readFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync, readdirSync } from 'fs'
import { dirname, join, extname } from 'path'
import { parseArgs } from 'util'
import { injectTemplateModifiedTime, readTemplateModifiedTimes } from './lib/template-modified.js'

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    'log-level': { type: 'string', default: 'info' },
  },
})

const options: GenerateHtmlOptions = {
  logLevel: values['log-level'] as 'debug' | 'info' | 'quiet',
}

const DATA_JSON_ROOT = 'frelio-data/site/data/data-json'
const TEMPLATE_ROOT = 'frelio-data/site/templates'
const OUTPUT_ROOT = 'public'
const REPORT_PATH = 'frelio-data/site/data/html-report.json'

function collectJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectJsonFiles(fullPath))
    } else if (extname(entry.name) === '.json') {
      files.push(fullPath)
    }
  }
  return files
}

async function main(): Promise<void> {
  if (!existsSync(DATA_JSON_ROOT)) {
    console.error(`Data JSON directory not found: ${DATA_JSON_ROOT}`)
    process.exit(1)
  }
  if (!existsSync(TEMPLATE_ROOT)) {
    console.error(`Template directory not found: ${TEMPLATE_ROOT}`)
    process.exit(1)
  }

  const jsonFiles = collectJsonFiles(DATA_JSON_ROOT)
  if (jsonFiles.length === 0) {
    console.log('No data JSON files found. Nothing to generate.')
    return
  }

  const parsedJsons = jsonFiles.map(filePath => ({
    filePath,
    dataJson: JSON.parse(readFileSync(filePath, 'utf-8')) as FrelioDataJson,
  }))
  // テンプレートの変更履歴からページの更新日を足す（ページの <head> の dcterms.modified → sitemap の lastmod）
  const quiet = values['log-level'] === 'quiet'
  const templateTimes = readTemplateModifiedTimes(TEMPLATE_ROOT, { log: quiet ? undefined : (message) => console.log(message) })
  if (!quiet && templateTimes.size > 0) console.log(`Template modified times: ${templateTimes.size} template(s) from git history`)
  const dataJsons: FrelioDataJson[] = injectTemplateModifiedTime(parsedJsons.map(p => p.dataJson), templateTimes)

  console.log(`Found ${dataJsons.length} data JSON files`)

  const result = await generateHtml({
    dataJsons,
    templateRootPath: TEMPLATE_ROOT,
    fileSystem: new NodeFileSystem(),
    options,
  })

  if (!values['dry-run']) {
    mkdirSync(OUTPUT_ROOT, { recursive: true })
    for (const output of result.outputs) {
      if (output.status === 'deleted') {
        const fullPath = join(OUTPUT_ROOT, output.outputPath)
        if (existsSync(fullPath)) unlinkSync(fullPath)
      }
    }
    for (const output of result.outputs) {
      if (output.status === 'created') {
        const fullPath = join(OUTPUT_ROOT, output.outputPath)
        mkdirSync(dirname(fullPath), { recursive: true })
        writeFileSync(fullPath, output.html)
      }
    }
    // delete マーカー data-json を掃除する。
    // 対応する public の HTML は上のループで削除済み。マーカーを残すと data-json が
    // tombstone として蓄積し、毎ビルドで再削除・誤カウントの原因になる（issue #212）。
    for (const { filePath, dataJson } of parsedJsons) {
      if (dataJson.type === 'delete' && existsSync(filePath)) {
        unlinkSync(filePath)
      }
    }
  }

  mkdirSync(dirname(REPORT_PATH), { recursive: true })
  writeFileSync(REPORT_PATH, JSON.stringify(result.report, null, 2))

  const { stats } = result.report
  console.log(`\n=== Summary ===`)
  console.log(`Created: ${stats.created}`)
  console.log(`Deleted: ${stats.deleted}`)
  console.log(`Errors: ${stats.errors}`)
}

main().catch((error) => {
  console.error('Fatal error:', error)
  process.exit(1)
})
