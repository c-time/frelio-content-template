/**
 * scripts/lib/build-config — ビルド設定（frelio.build.json）とページ別エントリの自動検出
 *
 * `vite.config.ts`（バンドルするエントリ）と `scripts/copy-static-assets.ts`（そのままコピーする
 * ディレクトリ）が共有する。設定を変えるときはスクリプトを書き換えず、サイト直下の
 * `frelio.build.json` を置く（無ければ既定＝従来どおりの挙動）。詳細は docs/frelio/build-config.md。
 *
 * ```json
 * {
 *   "entries": {
 *     "exclude": ["legacy/scripts/index", "old/"],
 *     "extra": { "lp/app": "lp/src/main.ts" }
 *   },
 *   "staticDirs": ["images", "js"],
 *   "production": { "emptyTemplateContent": false },
 *   "cacheBusting": false
 * }
 * ```
 *
 * - エントリの自動検出: テンプレート（frelio-data/site/templates/）配下の `scripts/index.ts`（または
 *   `scripts/index.js`）を深さを問わず拾う。エントリ名はテンプレート相対パスから拡張子を除いたもの
 *   （例: `about/scripts/index` → public/about/scripts/index.js）。`_parts`・`node_modules`・
 *   `.` で始まるディレクトリ・`staticDirs` に挙げたディレクトリの中は見ない。
 * - `entries.exclude`: 自動検出から外すエントリ名（`/` で終わる値は前方一致）。
 * - `entries.extra`: 追加するエントリ（エントリ名 → テンプレート相対のファイルパス）。
 * - `staticDirs`: ビルドせず public/ へそのままコピーするディレクトリ名（既定 `["images"]`。指定すると置き換え）。
 * - `production.emptyTemplateContent`: 本番デプロイの直前に、HTML に残る gentl テンプレート
 *   （`<template data-gen-scope>`）の中身を空にするか（既定 true。`scripts/empty-template-content.ts` が読む）。
 *   サイトの JS が実行時に template の中身を読む場合だけ false にする。
 * - `cacheBusting`: ビルドの最後に、HTML の CSS/JS の参照へ中身のハッシュのクエリ（`?v=xxxxxxxx`）を付けるか
 *   （既定 true。`scripts/cache-bust.ts` が読む・issue #447）。参照の URL を変えたくない場合だけ false にする。
 *
 * 単体で実行すると設定を検証し、解決したエントリとコピー対象を表示する:
 *   npx tsx scripts/lib/build-config.ts
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { isAbsolute, join, resolve } from 'path'
import { fileURLToPath } from 'url'

/** サイト直下の設定ファイル名 */
export const BUILD_CONFIG_FILE = 'frelio.build.json'
/** テンプレートのルート（サイト相対） */
export const TEMPLATES_DIR = 'frelio-data/site/templates'
/** staticDirs の既定値 */
export const DEFAULT_STATIC_DIRS: readonly string[] = ['images']

/** エントリとして拾うファイル名（同じディレクトリでは先にあるものを優先しない＝両方あればエラー） */
const ENTRY_FILE_NAMES = ['index.ts', 'index.js'] as const
/** エントリを探すディレクトリ名 */
const ENTRY_DIR_NAME = 'scripts'
/** 検出・コピーの対象外（staticDirs にも指定できない） */
const ALWAYS_SKIP_DIRS = new Set(['_parts', 'node_modules'])

export type BuildConfig = {
  entries: {
    exclude: string[]
    extra: Record<string, string>
  }
  staticDirs: string[]
  production: {
    /** 本番デプロイの直前に data-gen-scope の template の中身を空にするか（issue #438） */
    emptyTemplateContent: boolean
  }
  /** HTML の CSS/JS の参照に中身のハッシュのクエリ（?v=）を付けるか（issue #447） */
  cacheBusting: boolean
}

/** frelio.build.json の内容が不正 */
export class BuildConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BuildConfigError'
  }
}

export function defaultBuildConfig(): BuildConfig {
  return {
    entries: { exclude: [], extra: {} },
    staticDirs: [...DEFAULT_STATIC_DIRS],
    production: { emptyTemplateContent: true },
    cacheBusting: true,
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function checkKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new BuildConfigError(
        `${where} に未知のキー "${key}" があります（使えるキー: ${allowed.join(', ')}）`,
      )
    }
  }
}

function checkStringArray(v: unknown, where: string): string[] {
  if (!Array.isArray(v)) throw new BuildConfigError(`${where} は文字列の配列にしてください`)
  v.forEach((item, i) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new BuildConfigError(`${where}[${i}] は空でない文字列にしてください`)
    }
  })
  return v as string[]
}

/** エントリ名（出力パス）が public/ の外へ出ないか・形が妥当か */
function checkEntryName(name: string, where: string): void {
  const segments = name.split('/')
  if (
    name.trim() === '' ||
    name.startsWith('/') ||
    name.includes('\\') ||
    segments.some((s) => s === '' || s === '.' || s === '..')
  ) {
    throw new BuildConfigError(
      `${where} のエントリ名 "${name}" は不正です（"lp/app" のような / 区切りの相対名にしてください）`,
    )
  }
}

/**
 * 純粋関数: JSON を解釈済みの値を検証して BuildConfig にする。不正なら BuildConfigError。
 * 未知のキー・型違いは黙って無視せずエラーにする（設定したつもりで効いていない、を防ぐ）。
 */
export function parseBuildConfig(raw: unknown, source = BUILD_CONFIG_FILE): BuildConfig {
  const config = defaultBuildConfig()
  if (!isPlainObject(raw)) throw new BuildConfigError(`${source} はオブジェクト（{ ... }）にしてください`)
  checkKeys(raw, ['entries', 'staticDirs', 'production', 'cacheBusting'], source)

  if (raw.entries !== undefined) {
    if (!isPlainObject(raw.entries)) {
      throw new BuildConfigError(`${source} の "entries" はオブジェクトにしてください`)
    }
    checkKeys(raw.entries, ['exclude', 'extra'], `${source} の "entries"`)
    if (raw.entries.exclude !== undefined) {
      config.entries.exclude = checkStringArray(raw.entries.exclude, `${source} の "entries.exclude"`)
    }
    if (raw.entries.extra !== undefined) {
      const extra = raw.entries.extra
      if (!isPlainObject(extra)) {
        throw new BuildConfigError(
          `${source} の "entries.extra" は { "エントリ名": "ファイルパス" } の形にしてください`,
        )
      }
      for (const [name, file] of Object.entries(extra)) {
        checkEntryName(name, `${source} の "entries.extra"`)
        if (typeof file !== 'string' || file.trim() === '') {
          throw new BuildConfigError(
            `${source} の "entries.extra.${name}" はファイルパス（テンプレート相対の文字列）にしてください`,
          )
        }
        config.entries.extra[name] = file
      }
    }
  }

  if (raw.staticDirs !== undefined) {
    const dirs = checkStringArray(raw.staticDirs, `${source} の "staticDirs"`)
    for (const dir of dirs) {
      if (/[\\/]/.test(dir) || dir.startsWith('.')) {
        throw new BuildConfigError(
          `${source} の "staticDirs" の "${dir}" は不正です（"images" のようなディレクトリ名だけを書いてください。パスや . で始まる名前は不可）`,
        )
      }
      if (ALWAYS_SKIP_DIRS.has(dir)) {
        throw new BuildConfigError(`${source} の "staticDirs" に "${dir}" は指定できません`)
      }
    }
    config.staticDirs = [...new Set(dirs)]
  }

  if (raw.production !== undefined) {
    if (!isPlainObject(raw.production)) {
      throw new BuildConfigError(`${source} の "production" はオブジェクトにしてください`)
    }
    checkKeys(raw.production, ['emptyTemplateContent'], `${source} の "production"`)
    const empty = raw.production.emptyTemplateContent
    if (empty !== undefined) {
      if (typeof empty !== 'boolean') {
        throw new BuildConfigError(
          `${source} の "production.emptyTemplateContent" は true か false にしてください`,
        )
      }
      config.production.emptyTemplateContent = empty
    }
  }

  if (raw.cacheBusting !== undefined) {
    if (typeof raw.cacheBusting !== 'boolean') {
      throw new BuildConfigError(`${source} の "cacheBusting" は true か false にしてください`)
    }
    config.cacheBusting = raw.cacheBusting
  }
  return config
}

/**
 * サイト直下の frelio.build.json を読む。無ければ既定値。
 * JSON として壊れている・内容が不正なら BuildConfigError。
 */
export function loadBuildConfig(projectRoot: string): BuildConfig {
  const file = join(projectRoot, BUILD_CONFIG_FILE)
  if (!existsSync(file)) return defaultBuildConfig()
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'))
  } catch (e) {
    throw new BuildConfigError(`${BUILD_CONFIG_FILE} を JSON として読めません（${(e as Error).message}）`)
  }
  return parseBuildConfig(raw)
}

/** テンプレート相対パス（/ 区切り）からエントリ名（拡張子なし）を作る */
function toEntryName(relFile: string): string {
  return relFile.replace(/\.[^./]+$/, '')
}

/**
 * テンプレート配下の `scripts/index.ts` / `scripts/index.js` を拾う。
 * 戻り値はエントリ名 → 絶対パス（名前の昇順）。staticDirs のディレクトリの中は見ない
 * （そこはビルドせずコピーする場所なので）。
 */
export function discoverEntries(
  templatesRoot: string,
  staticDirs: readonly string[] = DEFAULT_STATIC_DIRS,
): Record<string, string> {
  const found: Record<string, string> = {}
  const statics = new Set(staticDirs)
  const walk = (dir: string, rel: string) => {
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.') || ALWAYS_SKIP_DIRS.has(name) || statics.has(name)) continue
      const full = join(dir, name)
      if (!statSync(full).isDirectory()) continue
      const relDir = rel ? `${rel}/${name}` : name
      if (name === ENTRY_DIR_NAME) {
        const hits = ENTRY_FILE_NAMES.filter((f) => existsSync(join(full, f)))
        if (hits.length > 1) {
          throw new BuildConfigError(
            `${TEMPLATES_DIR}/${relDir}/ に ${hits.join(' と ')} の両方があります（エントリ名が重なるため、どちらか 1 つにしてください）`,
          )
        }
        if (hits.length === 1) found[toEntryName(`${relDir}/${hits[0]}`)] = join(full, hits[0])
      }
      walk(full, relDir)
    }
  }
  walk(templatesRoot, '')
  return sortRecord(found)
}

function sortRecord<T>(rec: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

export function isExcluded(name: string, exclude: readonly string[]): boolean {
  return exclude.some((p) => (p.endsWith('/') ? name.startsWith(p) : name === p))
}

export type ResolvedEntries = {
  /** エントリ名 → 絶対パス（名前の昇順） */
  entries: Record<string, string>
  /** 設定はあるが効いていないもの（どのエントリにも一致しない exclude など） */
  warnings: string[]
}

/**
 * 自動検出 − exclude ＋ extra で、ビルドするエントリを決める。
 * extra のファイルが無い・自動検出と名前が重なる場合は BuildConfigError。
 */
export function resolveEntries(templatesRoot: string, config: BuildConfig): ResolvedEntries {
  const discovered = discoverEntries(templatesRoot, config.staticDirs)
  const warnings: string[] = []
  const entries: Record<string, string> = {}
  for (const [name, file] of Object.entries(discovered)) {
    if (!isExcluded(name, config.entries.exclude)) entries[name] = file
  }
  for (const p of config.entries.exclude) {
    if (!Object.keys(discovered).some((name) => isExcluded(name, [p]))) {
      warnings.push(`${BUILD_CONFIG_FILE} の entries.exclude "${p}" に一致するエントリがありません`)
    }
  }
  for (const [name, rel] of Object.entries(config.entries.extra)) {
    if (entries[name]) {
      throw new BuildConfigError(
        `${BUILD_CONFIG_FILE} の entries.extra "${name}" は自動で拾われるエントリと同じ名前です（置き換えるなら entries.exclude にも "${name}" を入れてください）`,
      )
    }
    const file = isAbsolute(rel) ? rel : resolve(templatesRoot, rel)
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new BuildConfigError(
        `${BUILD_CONFIG_FILE} の entries.extra "${name}" のファイル "${rel}" がありません（${TEMPLATES_DIR}/ からの相対パスで書いてください）`,
      )
    }
    entries[name] = file
  }
  return { entries: sortRecord(entries), warnings }
}

// 単体実行: 設定の検証と解決結果の表示（npx tsx scripts/lib/build-config.ts）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = process.cwd()
  try {
    const config = loadBuildConfig(projectRoot)
    const { entries, warnings } = resolveEntries(resolve(projectRoot, TEMPLATES_DIR), config)
    const exists = existsSync(join(projectRoot, BUILD_CONFIG_FILE))
    console.log(exists ? `${BUILD_CONFIG_FILE}: OK` : `${BUILD_CONFIG_FILE}: なし（既定値で動作）`)
    console.log(`バンドルするエントリ（${Object.keys(entries).length}）:`)
    for (const [name, file] of Object.entries(entries)) {
      console.log(`  ${name}  ← ${file.slice(projectRoot.length + 1).split('\\').join('/')}`)
    }
    console.log(`そのままコピーするディレクトリ名: ${config.staticDirs.join(', ') || '（なし）'}`)
    console.log(
      `本番の HTML で template の中身を空にする: ${config.production.emptyTemplateContent ? 'する（既定）' : 'しない'}`,
    )
    console.log(`CSS/JS の参照に ?v=（中身のハッシュ）を付ける: ${config.cacheBusting ? '付ける（既定）' : '付けない'}`)
    for (const w of warnings) console.warn(`警告: ${w}`)
  } catch (e) {
    console.error(`エラー: ${(e as Error).message}`)
    process.exit(1)
  }
}
