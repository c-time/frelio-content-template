/**
 * テンプレート焼き込み（bake）スクリプト（issue #168）
 *
 * 各ページテンプレを gentl で1パス処理し、`data-gen-include`（共通クローム）と
 * `data-gen-repeat`（実サンプルデータ）を解決した結果を **テンプレート自身へ書き戻す**。
 * 焼き込み後のテンプレはサーバー無し（file://）でもクローム＋実データが見えるプレビューになる。
 *
 * gentl 出力は `<template data-gen-*>` ソースを保持する（ブラウザでは不可視）ため、
 * 焼き込み済みテンプレを再ビルド・再 bake できる（冪等）。
 *
 * 前提: 先に `npm run generate`（data-json 生成）を実行しておくこと。
 *
 * @example
 * npx tsx scripts/bake-templates.ts                 # 焼き込み実行（latest 代表）→ 差分があればコミット（push はしない）
 * npx tsx scripts/bake-templates.ts --no-commit     # 焼き込むだけ（コミットしない。確認用）
 * npx tsx scripts/bake-templates.ts --pick first     # 先頭コンテンツを代表に
 * npx tsx scripts/bake-templates.ts --dry-run        # 書き込まず結果のみ表示
 * npx tsx scripts/bake-templates.ts --check          # 冪等性検証（差分で非0終了）
 * npx tsx scripts/bake-templates.ts --check --warn-only  # 差分があっても警告だけ出して 0 で終わる（npm run check 用）
 *
 * 焼き込みはコミットまで込み（issue #495）: テンプレートの変更履歴をページの更新日（templateModifiedTime）に使うため、
 * 焼き込みのコミットには目印 `Frelio-Lastmod: skip` を付けて数えないようにする。git リポジトリで、
 * テンプレートのフォルダに焼き込み以外の未コミットの変更（ステージ済み・未ステージ・未追跡）がある・git の作者が
 * 未設定なら、焼き込む前に止まる。差分が出たらテンプレートのフォルダだけをコミットする（scripts/lib/bake-commit.ts）。
 * --check / --dry-run / --no-commit は git に触れない。git リポジトリでなければ書き込むだけ。
 *
 * 注意: 焼き込みテンプレは `/styles/...`・`/scripts/...` を絶対パス参照するため、
 * file:// 直開きでは CSS/JS は読み込まれない（構造＋クローム＋実データは見える・無スタイル）。
 */

import {
  bakeTemplates,
  NodeFileSystem,
  selectLatestRepresentative,
  selectFirstRepresentative,
  type GenerateHtmlOptions,
} from '@c-time/frelio-gentl'
import type { FrelioDataJson } from '@c-time/frelio-data-json'
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs'
import { dirname, join, extname } from 'path'
import { parseArgs } from 'util'
import { bakeAndCommit, createGitRunner, describeBakeCommitOutcome } from './lib/bake-commit.js'

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    // --check と一緒に使う。差分があっても標準エラーへ警告を出すだけで、終了コードは 0 にする。
    // bake:check はビルド・デプロイを止めない（警告どまり）ため、npm run check はこれを付けて呼ぶ（issue #495）
    'warn-only': { type: 'boolean', default: false },
    // 焼き込むだけでコミットしない（確認用）。既定は焼き込みの差分をコミットする（issue #495）
    'no-commit': { type: 'boolean', default: false },
    pick: { type: 'string', default: 'latest' },
    'log-level': { type: 'string', default: 'info' },
  },
})

const options: GenerateHtmlOptions = {
  logLevel: values['log-level'] as 'debug' | 'info' | 'quiet',
}

const DATA_JSON_ROOT = 'frelio-data/site/data/data-json'
const TEMPLATE_ROOT = 'frelio-data/site/templates'
const REPORT_PATH = 'frelio-data/site/data/bake-report.json'

/** gentl（happy-dom）出力は DOCTYPE を含まないため、file:// 直開き用に再付与する */
function ensureDoctype(html: string): string {
  return /^\s*<!doctype/i.test(html) ? html : `<!DOCTYPE html>\n${html}`
}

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
  if (!existsSync(TEMPLATE_ROOT)) {
    console.error(`Template directory not found: ${TEMPLATE_ROOT}`)
    process.exit(1)
  }
  if (!existsSync(DATA_JSON_ROOT)) {
    console.error(`Data JSON directory not found: ${DATA_JSON_ROOT}`)
    console.error('先に `npm run generate`（data-json 生成）を実行してください。')
    process.exit(1)
  }

  const jsonFiles = collectJsonFiles(DATA_JSON_ROOT)
  if (jsonFiles.length === 0) {
    console.log('No data JSON files found. 先に `npm run generate` を実行してください。')
    return
  }

  const dataJsons: FrelioDataJson[] = jsonFiles.map((filePath) => {
    return JSON.parse(readFileSync(filePath, 'utf-8'))
  })

  if (values.pick !== 'latest' && values.pick !== 'first') {
    console.error(`Invalid --pick value: "${values.pick}"（latest | first）`)
    process.exit(1)
  }
  const selectRepresentative =
    values.pick === 'first' ? selectFirstRepresentative : selectLatestRepresentative

  console.log(`Found ${dataJsons.length} data JSON files`)

  const bakeOnce = () =>
    bakeTemplates({
      dataJsons,
      templateRootPath: TEMPLATE_ROOT,
      fileSystem: new NodeFileSystem(),
      options,
      selectRepresentative,
    })

  let result = await bakeOnce()

  // 書き戻し / dry-run / check
  const drift: string[] = []
  const writtenPaths = new Set<string>()
  let commitLines: { ok: boolean; lines: string[] } | null = null
  if (values.check) {
    for (const output of result.outputs) {
      const fullPath = join(TEMPLATE_ROOT, output.templatePath)
      const current = existsSync(fullPath) ? readFileSync(fullPath, 'utf-8') : ''
      if (current !== ensureDoctype(output.html)) drift.push(output.templatePath)
    }
  } else if (!values['dry-run']) {
    // data-gen-insert-before 付きの template は、焼き込み 1 回目と 2 回目で空白（インデント）だけが
    // 変わることがある（gentl は描画結果を消すときに直前の空白も消すため）。1 回の `npm run bake` で
    // bake:check が通るように、差分がなくなるまで焼き直す（最大 3 回・issue #435）。
    const writeBaked = async (): Promise<void> => {
      for (let pass = 0; pass < 3; pass++) {
        let changed = 0
        for (const output of result.outputs) {
          const fullPath = join(TEMPLATE_ROOT, output.templatePath)
          // テンプレートは既存ファイル。ディレクトリは作らない（パス不一致＝設定ミスを検出）
          if (!existsSync(fullPath)) {
            if (pass === 0) console.error(`Template not found (skipped write): ${fullPath}`)
            continue
          }
          const baked = ensureDoctype(output.html)
          if (readFileSync(fullPath, 'utf-8') === baked) continue
          writeFileSync(fullPath, baked)
          writtenPaths.add(output.templatePath)
          changed++
        }
        if (changed === 0) break
        result = await bakeOnce()
      }
    }
    if (values['no-commit']) {
      await writeBaked()
    } else {
      // 焼き込みはコミットまで込み。前提を満たさなければ焼き込む前に止まる（issue #495）
      const outcome = await bakeAndCommit({ git: createGitRunner(process.cwd()), templateRoot: TEMPLATE_ROOT, bake: writeBaked })
      commitLines = describeBakeCommitOutcome(outcome, { rerun: 'npm run bake', noCommit: 'npm run bake -- --no-commit' })
      if (!commitLines.ok) {
        console.error('')
        for (const line of commitLines.lines) console.error(line)
        process.exit(1)
      }
    }
  }
  const written = writtenPaths.size

  mkdirSync(dirname(REPORT_PATH), { recursive: true })
  writeFileSync(REPORT_PATH, JSON.stringify(result.report, null, 2))

  const { stats } = result.report
  console.log(`\n=== Bake Summary (pick: ${values.pick}) ===`)
  for (const output of result.outputs) {
    console.log(`  ${output.templatePath}  ← 代表1件 / ${output.sourceCount}件`)
  }
  console.log(`Templates: ${result.outputs.length}`)
  console.log(`Errors: ${stats.errors}`)

  if (values.check) {
    if (drift.length > 0) {
      const mark = values['warn-only'] ? '⚠️ 警告:' : '❌'
      console.error(`\n${mark} 焼き込みが最新ではありません（${drift.length}件のテンプレに差分）:`)
      for (const p of drift) console.error(`  - ${p}`)
      console.error('`npm run bake` を実行して差分をコミットしてください。')
      if (values['warn-only']) {
        console.error('（警告のみ。ビルドは止めません）')
        return
      }
      process.exit(1)
    }
    console.log('\n✅ 焼き込みは最新です（差分なし）。')
    return
  }

  if (values['dry-run']) {
    console.log('\n(dry-run: テンプレートへの書き戻しは行っていません)')
  } else {
    console.log(`\nWrote ${written} template(s).`)
    if (commitLines) for (const line of commitLines.lines) console.log(line)
    else console.log('（--no-commit: コミットはしていません）')
  }
}

main().catch((error) => {
  console.error('Fatal error:', error)
  if (values.check && values['warn-only']) {
    console.error('（--check --warn-only のため、警告にとどめて続けます）')
    return
  }
  process.exit(1)
})
