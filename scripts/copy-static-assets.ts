/**
 * テンプレート配下の「ビルドしないディレクトリ」を public/ へそのままコピーする（npm run build の前段）。
 *
 * コピーするディレクトリ名は frelio.build.json の `staticDirs`（既定 `["images"]`）。
 * 例: 既存サイトの移行で素の JS を `js/` に置いているなら `"staticDirs": ["images", "js"]`。
 * 詳細は docs/frelio/build-config.md。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BuildConfigError, DEFAULT_STATIC_DIRS, loadBuildConfig, TEMPLATES_DIR } from './lib/build-config.js'

const OUTPUT_DIR = 'public'
/** 中を探さないディレクトリ（ただし staticDirs に挙げた名前はコピーする） */
const SKIP_DIRS = new Set(['_parts', 'scripts', 'styles', 'node_modules'])

/** srcDir 配下で名前が staticDirs に含まれるディレクトリを destDir の同じ位置へコピーする。コピーした数を返す */
export function copyStaticAssets(
  srcDir: string,
  destDir: string,
  staticDirs: readonly string[] = DEFAULT_STATIC_DIRS,
): number {
  let count = 0
  if (!fs.existsSync(srcDir)) return count
  const statics = new Set(staticDirs)

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue

    const srcPath = path.join(srcDir, entry.name)
    const destPath = path.join(destDir, entry.name)

    if (statics.has(entry.name)) {
      fs.cpSync(srcPath, destPath, { recursive: true })
      count++
    } else if (!SKIP_DIRS.has(entry.name)) {
      count += copyStaticAssets(srcPath, destPath, staticDirs)
    }
  }
  return count
}

function main(): void {
  let staticDirs: string[]
  try {
    staticDirs = loadBuildConfig(process.cwd()).staticDirs
  } catch (e) {
    if (e instanceof BuildConfigError) {
      console.error(`エラー: ${e.message}`)
      process.exit(1)
    }
    throw e
  }
  const count = copyStaticAssets(TEMPLATES_DIR, OUTPUT_DIR, staticDirs)
  if (count > 0) {
    console.log(
      `Copied ${count} static director${count === 1 ? 'y' : 'ies'} (${staticDirs.join(', ')}) to ${OUTPUT_DIR}/`,
    )
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
