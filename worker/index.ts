/**
 * コンテンツ配信 Worker（Cloudflare Workers / Static Assets）
 *
 * 役割:
 *   - 静的アセット（SSG 出力 public/）を [assets] バインディング（ASSETS）から配信
 *   - /storage/* を R2 から配信
 *   - サイト公開状態（siteMode）に応じた holding page の制御
 *   - プレビューのホスト（*.workers.dev）では X-Robots-Tag: noindex を付ける（issue #355）
 *
 * ルーティング（wrangler.content.toml の [assets] と対応）:
 *   - run_worker_first = ["/storage/*"] のとき /storage/* のみ本 Worker を経由し R2 から配信。
 *     静的ページは Worker を経由せず直接配信する（live 時の通常運用）。
 *   - 非 live 時は wrangler 側で run_worker_first = true とし、本 Worker が全リクエストを受けて
 *     holding page を返す。
 *
 * siteMode は ./site-mode.ts の SITE_MODE 定数で制御する（`frelio-cli set-mode` 後の再デプロイで反映）。
 */

import { SITE_MODE } from './site-mode.js'

interface Env {
  ASSETS: Fetcher
  R2: R2Bucket
  /**
   * プレビュー版にだけ付くこの Worker の名前（issue #515）。staging のワークフローが
   * `wrangler versions upload --var FRELIO_PREVIEW_WORKER_NAME:<名前>` で渡す。本番の `wrangler deploy` では付かない。
   * 未設定なら siteMode をプレビューでも従来どおり適用する（安全側）。
   */
  FRELIO_PREVIEW_WORKER_NAME?: string
}

type SiteModeDecision = { action: 'serve' } | { action: 'block'; status: number }

/**
 * siteMode に基づく配信可否を判定する。
 *   live        : 常に配信
 *   prelaunch   : /storage 以外を 403（/storage は CMS のサムネ/プレビュー用に配信継続）
 *   maintenance : /storage 以外を 503（/storage は配信継続）
 *   closed      : storage 含め全遮断（503・キルスイッチ）
 *   未知の値     : 安全側で配信
 */
export function decideSiteMode(mode: string, pathname: string): SiteModeDecision {
  if (mode === 'live') return { action: 'serve' }

  const isStorage = pathname === '/storage' || pathname.startsWith('/storage/')

  if (mode === 'closed') return { action: 'block', status: 503 }
  if (mode === 'prelaunch') {
    return isStorage ? { action: 'serve' } : { action: 'block', status: 403 }
  }
  if (mode === 'maintenance') {
    return isStorage ? { action: 'serve' } : { action: 'block', status: 503 }
  }

  return { action: 'serve' }
}

/**
 * siteMode（prelaunch / maintenance）を無視して中身を見せてよいプレビューのホストか（issue #515）。
 *
 * Cloudflare のプレビュー URL は `<alias>-<worker名>.<subdomain>.workers.dev`（`--preview-alias`）と
 * `<バージョン ID 先頭 8 桁>-<worker名>.<subdomain>.workers.dev`（バージョンごと）。本番を workers.dev で出すサイトの
 * 本番は `<worker名>.<subdomain>.workers.dev`。Worker は自分の名前を知らないため、ホスト名だけでは
 * 「worker `staging-site` の本番」と「worker `site` の staging エイリアス」を区別できない。そこで名前を
 * env（FRELIO_PREVIEW_WORKER_NAME。プレビュー版にだけ付く）で受け取り、
 * 先頭のラベルが `<1 文字以上>-<worker名>` で、ちょうど `<label>.<subdomain>.workers.dev` の形のときだけ true。
 * 名前が無い（本番版・古いワークフロー）・独自ドメイン・本番の workers.dev（ラベル＝worker名）は false。
 */
export function isSiteModeBypassHost(hostname: string, workerName: string | undefined): boolean {
  const name = (workerName ?? '').trim().toLowerCase()
  if (!name) return false
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.')
  if (labels.length !== 4 || labels[2] !== 'workers' || labels[3] !== 'dev') return false
  if (!labels[1]) return false
  const first = labels[0]
  const suffix = `-${name}`
  if (!first.endsWith(suffix)) return false
  const prefix = first.slice(0, -suffix.length)
  return /^[a-z0-9][a-z0-9-]*$/.test(prefix)
}

/**
 * プレビュー（staging の preview-alias / バージョンプレビュー）のホストか（issue #355）。
 *
 * コンテンツ Worker は wrangler.content.toml で workers_dev = false（本番は独自ドメインのみ）かつ
 * preview_urls = true のため、*.workers.dev で届くリクエストはプレビュー URL
 * （<alias>-<worker>.<subdomain>.workers.dev）に限られる。よってホスト名で判定する
 * （本番＝admin/config.json の productionUrl は独自ドメインで、workers.dev にはならない）。
 */
export function isPreviewHost(hostname: string): boolean {
  return hostname.toLowerCase().endsWith('.workers.dev')
}

/** プレビューのホストなら X-Robots-Tag: noindex を付けた Response を返す（本番はそのまま） */
function withPreviewNoindex(response: Response, hostname: string): Response {
  if (!isPreviewHost(hostname)) return response
  const res = new Response(response.body, response)
  res.headers.set('X-Robots-Tag', 'noindex')
  return res
}

function holdingPage(status: number): string {
  const title = status === 403 ? '公開準備中' : 'メンテナンス中'
  const message =
    status === 403
      ? 'このサイトは現在準備中です。公開までしばらくお待ちください。'
      : 'ただいまメンテナンス中です。しばらく経ってから再度アクセスしてください。'
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; min-height: 100vh; margin: 0; align-items: center; justify-content: center; background: #f5f5f5; color: #333; }
  .box { text-align: center; padding: 2rem; }
  h1 { font-size: 1.5rem; margin-bottom: 0.5rem; }
  p { color: #666; }
</style>
</head>
<body>
  <div class="box"><h1>${title}</h1><p>${message}</p></div>
</body>
</html>
`
}

/** <img>/<video> 等でインライン表示しても同一オリジンでスクリプト実行できない安全な型。 */
const INLINE_SAFE_CONTENT_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
  'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon',
  'video/mp4', 'video/webm', 'video/ogg',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm',
  'font/woff', 'font/woff2', 'font/ttf', 'font/otf',
  'application/pdf',
])

/**
 * R2 オブジェクトの配信ヘッダを組み立てる。
 *
 * アップロード者は Content-Type を任意に指定できる（file-upload Worker は
 * クライアント指定の MIME をそのまま R2 に保存する）。保存値を無検証で
 * そのまま返すと、`text/html` や `image/svg+xml` が公開サイトと同一オリジンで
 * アクティブなドキュメントとして実行され得る（stored XSS）。
 *
 * サブリソース読み込み（`<img src>` 等）は Content-Disposition を無視するため
 * インライン画像は壊さず、トップレベルで直接開かれたときだけ無害化する。
 */
export function buildStorageHeaders(object: Pick<R2Object, 'httpMetadata' | 'httpEtag'>): Headers {
  const headers = new Headers()
  headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  headers.set('ETag', object.httpEtag)
  // MIME スニッフィングによる型昇格を常に禁止する。
  headers.set('X-Content-Type-Options', 'nosniff')

  const stored = (object.httpMetadata?.contentType || '').split(';')[0].trim().toLowerCase()

  if (INLINE_SAFE_CONTENT_TYPES.has(stored)) {
    headers.set('Content-Type', stored)
    return headers
  }

  if (stored === 'image/svg+xml') {
    // SVG は <img> では描画できるが、直接ナビゲーションではスクリプトが走り得る。
    // 型は維持しつつ attachment＋sandbox でドキュメントとしての実行を封じる。
    headers.set('Content-Type', 'image/svg+xml')
    headers.set('Content-Disposition', 'attachment')
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
    return headers
  }

  // text/html・XML・不明な型はアクティブ化させない（octet-stream + 強制ダウンロード）。
  headers.set('Content-Type', 'application/octet-stream')
  headers.set('Content-Disposition', 'attachment')
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
  return headers
}

/**
 * /storage/* を R2 から配信する。
 * Range（単一範囲 → 206 / 範囲外 → 416）と If-None-Match（一致 → 304）に対応する（issue #515。
 * iPhone の Safari は動画を Range で読む）。
 */
async function serveStorage(request: Request, pathname: string, env: Env): Promise<Response> {
  const raw = pathname.slice('/storage/'.length)
  let key = raw
  try {
    key = decodeURIComponent(raw)
  } catch {
    // 不正なエンコードはそのまま扱う
  }

  if (!key) {
    return new Response('Not Found', { status: 404 })
  }

  // Frelio 内部メタ（インデックス等）は公開配信しない（issue #264）。
  if (isInternalStorageKey(key)) {
    return new Response('Not Found', { status: 404 })
  }

  return serveR2Object(request, env.R2, key)
}

/**
 * R2 のオブジェクトを、Range・If-None-Match・HEAD を考慮して返す（issue #515）。
 * 条件つきでない GET は従来どおり get 1 回。Range・If-None-Match・HEAD のときは先に head でサイズと ETag を見る。
 */
export async function serveR2Object(request: Request, bucket: R2Bucket, key: string): Promise<Response> {
  const isHead = request.method === 'HEAD'
  const rangeSpec = parseRangeHeader(request.headers.get('Range'))
  const ifNoneMatch = request.headers.get('If-None-Match')

  if (!isHead && !rangeSpec && !ifNoneMatch) {
    const object = await bucket.get(key)
    if (!object) return new Response('Not Found', { status: 404 })
    return new Response(object.body, { status: 200, headers: fullHeaders(object) })
  }

  const meta = await bucket.head(key)
  if (!meta) return new Response('Not Found', { status: 404 })

  if (ifNoneMatchMatches(ifNoneMatch, meta.httpEtag)) {
    // 304 は本文なし。ETag・Cache-Control などは 200 と同じものを返す
    const headers = buildStorageHeaders(meta)
    headers.set('Accept-Ranges', 'bytes')
    return new Response(null, { status: 304, headers })
  }

  const range = resolveRange(rangeSpec, meta.size)
  if (range.kind === 'unsatisfiable') {
    const headers = buildStorageHeaders(meta)
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Content-Range', `bytes */${meta.size}`)
    return new Response(null, { status: 416, headers })
  }

  if (range.kind === 'full') {
    if (isHead) return new Response(null, { status: 200, headers: fullHeaders(meta) })
    const object = await bucket.get(key)
    if (!object) return new Response('Not Found', { status: 404 })
    return new Response(object.body, { status: 200, headers: fullHeaders(object) })
  }

  const partialHeaders = buildStorageHeaders(meta)
  partialHeaders.set('Accept-Ranges', 'bytes')
  partialHeaders.set('Content-Range', `bytes ${range.offset}-${range.end}/${meta.size}`)
  partialHeaders.set('Content-Length', String(range.length))
  if (isHead) return new Response(null, { status: 206, headers: partialHeaders })

  // head と get の間に差し替えられたら（ETag 不一致）範囲がずれるので、全体を 200 で返す
  const object = await bucket.get(key, {
    range: { offset: range.offset, length: range.length },
    onlyIf: { etagMatches: meta.etag },
  })
  if (!object) return new Response('Not Found', { status: 404 })
  if (!('body' in object) || !object.body) {
    const latest = await bucket.get(key)
    if (!latest) return new Response('Not Found', { status: 404 })
    return new Response(latest.body, { status: 200, headers: fullHeaders(latest) })
  }
  return new Response(object.body, { status: 206, headers: partialHeaders })
}

/** 全体を返すときのヘッダー（buildStorageHeaders ＋ Accept-Ranges・Content-Length） */
function fullHeaders(object: Pick<R2Object, 'httpMetadata' | 'httpEtag' | 'size'>): Headers {
  const headers = buildStorageHeaders(object)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Content-Length', String(object.size))
  return headers
}

// ---------------------------------------------------------------------------
// /storage/* の Range・If-None-Match の解釈（issue #515。純粋関数）
// 管理画面 Worker（apps/cms-admin/worker/storage-range.ts）と同じ実装。update で届くのは
// worker/index.ts だけなので、別ファイルに分けずここに置く。
// ---------------------------------------------------------------------------

/** `bytes=` の 1 範囲（サイズに依存しない形） */
export type ByteRangeSpec =
  | { kind: 'from'; start: number; end?: number } // a-b / a-
  | { kind: 'suffix'; length: number } // -n

/** サイズを当てはめた結果 */
export type ResolvedRange =
  | { kind: 'full' } // Range なし・解釈できない・複数範囲 → 全体を 200
  | { kind: 'partial'; offset: number; length: number; end: number } // 206
  | { kind: 'unsatisfiable' } // 416

/**
 * Range ヘッダーを解釈する。`bytes=` の単一範囲だけを扱い、無い・形が不正・単位違い・複数範囲は null
 * （RFC 9110 では解釈できない Range は無視して全体を返してよい）。
 */
export function parseRangeHeader(header: string | null | undefined): ByteRangeSpec | null {
  if (!header) return null
  const m = /^\s*bytes\s*=\s*(.*)$/i.exec(header)
  if (!m) return null
  const set = m[1].trim()
  if (set === '' || set.includes(',')) return null
  const r = /^(\d*)\s*-\s*(\d*)$/.exec(set)
  if (!r) return null
  const [, a, b] = r
  if (a === '' && b === '') return null
  if (a === '') return { kind: 'suffix', length: Number(b) }
  const start = Number(a)
  if (b === '') return { kind: 'from', start }
  const end = Number(b)
  if (end < start) return null // 不正な範囲は無視
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null
  return { kind: 'from', start, end }
}

/** 解釈した範囲にオブジェクトのサイズを当てはめる */
export function resolveRange(spec: ByteRangeSpec | null, size: number): ResolvedRange {
  if (!spec) return { kind: 'full' }
  if (spec.kind === 'suffix') {
    if (spec.length === 0 || size === 0) return { kind: 'unsatisfiable' }
    const length = Math.min(spec.length, size)
    return { kind: 'partial', offset: size - length, length, end: size - 1 }
  }
  if (spec.start >= size) return { kind: 'unsatisfiable' }
  const end = spec.end === undefined ? size - 1 : Math.min(spec.end, size - 1)
  return { kind: 'partial', offset: spec.start, length: end - spec.start + 1, end }
}

/** Range ヘッダーとサイズから応答の形を決める（parseRangeHeader + resolveRange） */
export function resolveRangeHeader(header: string | null | undefined, size: number): ResolvedRange {
  return resolveRange(parseRangeHeader(header), size)
}

/**
 * If-None-Match が ETag に一致するか（一致なら 304）。`*`・カンマ区切りの複数・弱い比較（`W/` を無視）に対応。
 * etag は引用符つき（R2 の httpEtag）。
 */
export function ifNoneMatchMatches(header: string | null | undefined, etag: string): boolean {
  if (!header) return false
  const strip = (t: string) => t.trim().replace(/^W\//i, '')
  const target = strip(etag)
  return header.split(',').some((t) => {
    const v = t.trim()
    return v === '*' || (v !== '' && strip(v) === target)
  })
}

/**
 * Frelio 内部メタ（インデックス等）の予約キーか。`/storage/*` で公開配信しない（issue #264）。
 *  - `_` 始まり（`_meta/index.<year>.json` / `_meta/unmanaged.json` 等の予約プレフィックス）
 *  - 旧年インデックス `<year>/files.json`（後方互換で残存し得る）
 */
function isInternalStorageKey(key: string): boolean {
  return key.startsWith('_') || /^\d{4}\/files\.json$/.test(key)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    return withPreviewNoindex(await handle(request, url, env), url.hostname)
  },
}

/**
 * 本 Worker が受けたリクエストの処理。
 * 注: live 時の静的ページは Worker を経由しない（run_worker_first=["/storage/*"]）ため、
 * プレビューの静的ページへの X-Robots-Tag は build-staging が書くプレビュー専用 public/_headers で付ける。
 */
async function handle(request: Request, url: URL, env: Env): Promise<Response> {
  // siteMode ゲート（焼き込み定数）。非 live のときのみ holding page を返す。
  // live 時は wrangler の run_worker_first=["/storage/*"] により本 Worker はページに介在しない。
  const decision = decideSiteMode(SITE_MODE, url.pathname)
  // プレビューの URL では公開前・メンテナンス中でも中身を見せる（issue #515。closed＝キルスイッチは止める）
  const bypass =
    (SITE_MODE === 'prelaunch' || SITE_MODE === 'maintenance') &&
    isSiteModeBypassHost(url.hostname, env.FRELIO_PREVIEW_WORKER_NAME)
  if (decision.action === 'block' && !bypass) {
    return new Response(holdingPage(decision.status), {
      status: decision.status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    })
  }

  // /storage/* は R2 から配信（run_worker_first で本 Worker に到達する）
  if (url.pathname === '/storage' || url.pathname.startsWith('/storage/')) {
    return serveStorage(request, url.pathname, env)
  }

  // それ以外は静的アセット（SSG 出力）を配信
  return env.ASSETS.fetch(request)
}
