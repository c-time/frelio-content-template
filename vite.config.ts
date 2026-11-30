import { defineConfig, type Plugin } from 'vite'
import { resolve } from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { gentlPreviewPlugin } from './vite-plugins/gentl-preview-plugin'
import { loadBuildConfig, resolveEntries, TEMPLATES_DIR } from './scripts/lib/build-config'

const root = resolve(__dirname, TEMPLATES_DIR)

/**
 * ページ別エントリはテンプレートの配置から自動で拾う（`<page>/scripts/index.ts` → `<page>/scripts/index.js`）。
 * ページを足しても、ここを編集する必要はない。除外・追加・そのままコピーは frelio.build.json で指定する
 * （scripts/lib/build-config.ts・docs/frelio/build-config.md）。
 */
const buildConfig = loadBuildConfig(__dirname)
const { entries, warnings: entryWarnings } = resolveEntries(root, buildConfig)
for (const w of entryWarnings) console.warn(`[frelio.build] ${w}`)

/** エントリが 1 つも無いときの仮エントリ（Rollup は入力 0 件だとエラーになるため） */
const EMPTY_ENTRY_ID = '\0frelio-empty-entry'

/**
 * エントリが 1 つも無い（すべて除外した・staticDirs でコピーに回した等）ときも build を成功させる。
 * 中身の無い仮エントリでビルドを通し、出力からは取り除く（public/ には何も書かない）。
 */
function emptyEntryPlugin(): Plugin {
  return {
    name: 'frelio-empty-entry',
    apply: 'build',
    resolveId(id) {
      return id === EMPTY_ENTRY_ID ? id : null
    },
    load(id) {
      return id === EMPTY_ENTRY_ID ? 'export {}' : null
    },
    buildStart() {
      this.info('バンドルするエントリがありません（バンドルを省略します）')
    },
    onLog(_level, log) {
      // 仮エントリの「空のチャンク」警告は意図どおりなので出さない
      if (log.code === 'EMPTY_BUNDLE') return false
    },
    generateBundle(_, bundle) {
      for (const fileName of Object.keys(bundle)) delete bundle[fileName]
    },
  }
}

/** dev server 起動時にコンテンツ変更監視を自動開始する Vite プラグイン */
function contentWatcherPlugin(): Plugin {
  let watcher: ChildProcess | null = null
  return {
    name: 'content-watcher',
    apply: 'serve',
    configureServer(server) {
      watcher = spawn('npx', ['tsx', 'scripts/watch-content.ts'], {
        cwd: resolve(__dirname),
        stdio: 'inherit',
        shell: true,
      })
      watcher.on('error', (err) => {
        console.error('[content-watcher] Failed to start:', err.message)
      })
      server.httpServer?.on('close', () => {
        watcher?.kill()
      })
    },
    buildEnd() {
      watcher?.kill()
      watcher = null
    },
  }
}

/** ビルド時に CSS を対応する JS チャンクのパスに合わせて styles/ 配下へ配置する */
function cssRelocatePlugin(): Plugin {
  return {
    name: 'css-relocate',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const renames: Array<{ chunkName: string; oldCss: string; newCss: string }> = []

      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.isEntry) continue
        const meta = (chunk as any).viteMetadata as
          | { importedCss?: Set<string> }
          | undefined
        if (!meta?.importedCss?.size) continue

        const newCss = chunk.name.replace(/(^|\/)scripts\//, '$1styles/') + '.css'
        for (const oldCss of meta.importedCss) {
          if (oldCss !== newCss) {
            renames.push({ chunkName: chunk.name, oldCss, newCss })
          }
        }
      }

      for (const { oldCss, newCss } of renames) {
        const asset = bundle[oldCss]
        if (!asset) continue
        delete bundle[oldCss]
        asset.fileName = newCss
        bundle[newCss] = asset
      }

      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.isEntry) continue
        const meta = (chunk as any).viteMetadata as
          | { importedCss?: Set<string> }
          | undefined
        if (!meta?.importedCss) continue
        for (const { oldCss, newCss } of renames) {
          if (meta.importedCss.has(oldCss)) {
            meta.importedCss.delete(oldCss)
            meta.importedCss.add(newCss)
          }
        }
      }
    },
  }
}

export default defineConfig(({ command }) => ({
  root: 'frelio-data/site/templates',
  publicDir: command === 'serve' ? resolve(__dirname, 'public') : false,
  plugins: [
    gentlPreviewPlugin({ projectRoot: __dirname }),
    contentWatcherPlugin(),
    cssRelocatePlugin(),
    ...(Object.keys(entries).length === 0 ? [emptyEntryPlugin()] : []),
  ],
  css: {
    preprocessorOptions: {
      scss: {
        api: 'modern-compiler',
        loadPaths: [resolve(root, 'common/styles')],
      },
    },
  },
  build: {
    outDir: resolve(__dirname, 'public'),
    emptyOutDir: false,
    cssCodeSplit: true,
    rollupOptions: {
      input: Object.keys(entries).length > 0 ? entries : { 'frelio-empty': EMPTY_ENTRY_ID },
      output: {
        entryFileNames: '[name].js',
        assetFileNames: '[name].[ext]',
      },
    },
  },
  server: {
    open: '/',
  },
}))
