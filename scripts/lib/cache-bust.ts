/**
 * scripts/lib/cache-bust — 公開 HTML の CSS/JS の参照に「中身のハッシュ」のクエリを付ける（issue #447）
 *
 * CSS/JS は固定のファイル名（`/common/styles/index.css` など）で出力・参照される。ブラウザや途中の
 * キャッシュが古いファイルを持っていると「CSS を直したのに表示が変わらない」が起きる。そこで参照に
 * `?v=<中身のハッシュ 8 桁>` を付け、中身が変わったファイルだけ URL が変わるようにする。
 * テンプレートは今までどおり固定パスで書けばよい。`scripts/cache-bust.ts` がビルドの最後に
 * public/ の全 HTML へ適用する。詳細は docs/frelio/build-config.md。
 *
 * 書き換えるのは次の属性の値だけで、それ以外の文字は 1 文字も変えない（DOM で書き出し直さない）:
 *   - `<link rel="stylesheet" href>` / `<link rel="modulepreload" href>`
 *   - `<script src>`
 * 対象になる値:
 *   - `/` で始まるルート相対のパス（`//` で始まるもの・`https://` などの外部 URL は対象外）
 *   - 拡張子が .css / .js / .mjs
 *   - クエリが無い、または以前この処理が付けた `?v=<16 進 8 桁>` だけ（張り替える）。それ以外のクエリ付きは対象外
 *   - 実在するファイル（ハッシュを返せないものは対象外。値はそのまま）
 * `#...` は残す。コメント・script / style の中身は読み飛ばす（中の文字列を書き換えない）。
 * `<template>` の中の link / script も同じ規則で書き換える。
 *
 * 依存なしの純粋関数（Node の API も使わない）。1 文字 = 1 バイトで読んだ文字列（latin1）を渡すと、
 * 文字コードによらずバイト単位で同じ結果になる（判定に使う文字はすべて ASCII のため）。
 */

/** この処理が付けるクエリ（`?v=` + 16 進 8 桁）。張り替えの判定にも使う */
export const VERSION_PARAM = 'v'
export const VERSION_LENGTH = 8
const OWN_QUERY = new RegExp(`^${VERSION_PARAM}=[0-9a-f]{${VERSION_LENGTH}}$`)
const TARGET_EXT = /\.(css|js|mjs)$/i

/** link の rel のうち、対象にするもの */
const TARGET_RELS = new Set(['stylesheet', 'modulepreload'])

/** 対応する終了タグまで中身をタグとして読まない要素 */
const RAW_TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'title',
  'textarea',
])

export type AssetReference = {
  /** 属性値の範囲（引用符を含まない。start 以上 end 未満） */
  start: number
  end: number
  /** 属性値そのまま */
  value: string
}

export type RewriteResult = {
  html: string
  /** 値を書き換えた参照の数 */
  changed: number
  /** `?v=` を付けた状態になっている参照の数（書き換えなかった＝既に同じ値のものも含む） */
  stamped: number
}

function isWhitespace(c: number): boolean {
  return c === 9 || c === 10 || c === 12 || c === 13 || c === 32
}

function isAsciiAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32))
}

type Attr = { name: string; value: string; start: number; end: number }
type ParsedTag = { name: string; attrs: Attr[]; end: number }

/** `<` の直後（タグ名の先頭）から、タグ名と属性（値の位置つき）を読む。閉じていなければ end は -1 */
function parseTag(html: string, nameStart: number): ParsedTag {
  const len = html.length
  let i = nameStart
  while (i < len) {
    const c = html.charCodeAt(i)
    if (isWhitespace(c) || c === 47 /* / */ || c === 62 /* > */) break
    i++
  }
  const name = asciiLower(html.slice(nameStart, i))
  const attrs: Attr[] = []
  while (i < len) {
    let c = html.charCodeAt(i)
    if (isWhitespace(c) || c === 47) {
      i++
      continue
    }
    if (c === 62) return { name, attrs, end: i + 1 }
    const attrStart = i
    i++
    while (i < len) {
      c = html.charCodeAt(i)
      if (isWhitespace(c) || c === 47 || c === 62 || c === 61 /* = */) break
      i++
    }
    const attrName = asciiLower(html.slice(attrStart, i))
    while (i < len && isWhitespace(html.charCodeAt(i))) i++
    if (i >= len || html.charCodeAt(i) !== 61) {
      attrs.push({ name: attrName, value: '', start: -1, end: -1 })
      continue
    }
    i++
    while (i < len && isWhitespace(html.charCodeAt(i))) i++
    if (i >= len) break
    c = html.charCodeAt(i)
    if (c === 34 /* " */ || c === 39 /* ' */) {
      const close = html.indexOf(String.fromCharCode(c), i + 1)
      if (close === -1) return { name, attrs, end: -1 }
      attrs.push({ name: attrName, value: html.slice(i + 1, close), start: i + 1, end: close })
      i = close + 1
    } else {
      const valueStart = i
      while (i < len) {
        c = html.charCodeAt(i)
        if (isWhitespace(c) || c === 62) break
        i++
      }
      attrs.push({ name: attrName, value: html.slice(valueStart, i), start: valueStart, end: i })
    }
  }
  return { name, attrs, end: -1 }
}

function skipComment(html: string, open: number): number {
  const bodyStart = open + 4
  if (html.startsWith('>', bodyStart)) return bodyStart + 1
  if (html.startsWith('->', bodyStart)) return bodyStart + 2
  const a = html.indexOf('-->', bodyStart)
  const b = html.indexOf('--!>', bodyStart)
  if (a === -1 && b === -1) return html.length
  if (b === -1 || (a !== -1 && a < b)) return a + 3
  return b + 4
}

function skipToGt(html: string, from: number): number {
  const gt = html.indexOf('>', from)
  return gt === -1 ? html.length : gt + 1
}

function findRawTextEnd(html: string, lower: string, from: number, name: string): number {
  const needle = `</${name}`
  let i = from
  for (;;) {
    const at = lower.indexOf(needle, i)
    if (at === -1) return html.length
    const after = at + needle.length
    if (after >= html.length) return at
    const c = html.charCodeAt(after)
    if (isWhitespace(c) || c === 47 || c === 62) return at
    i = after
  }
}

/** 同じ名前の属性が複数あるときは最初のものが有効（HTML の仕様どおり） */
function firstAttr(tag: ParsedTag, name: string): Attr | undefined {
  return tag.attrs.find((a) => a.name === name)
}

/** link / script の、CSS/JS を指す属性値を出現順に集める（値の中身はまだ判定しない） */
export function findAssetReferences(html: string): AssetReference[] {
  const len = html.length
  const refs: AssetReference[] = []
  let lower: string | null = null
  let i = 0
  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    const next = lt + 1 < len ? html.charCodeAt(lt + 1) : -1
    if (next === 33 /* ! */) {
      i = html.startsWith('<!--', lt) ? skipComment(html, lt) : skipToGt(html, lt + 2)
      continue
    }
    if (next === 63 /* ? */) {
      i = skipToGt(html, lt + 2)
      continue
    }
    if (next === 47 /* / */) {
      const after = lt + 2 < len ? html.charCodeAt(lt + 2) : -1
      if (isAsciiAlpha(after)) {
        const tag = parseTag(html, lt + 2)
        if (tag.end === -1) break
        i = tag.end
      } else {
        i = after === -1 ? len : after === 62 ? lt + 3 : skipToGt(html, lt + 2)
      }
      continue
    }
    if (!isAsciiAlpha(next)) {
      i = lt + 1
      continue
    }
    const tag = parseTag(html, lt + 1)
    if (tag.end === -1) break
    i = tag.end

    if (tag.name === 'link') {
      const rel = firstAttr(tag, 'rel')
      const href = firstAttr(tag, 'href')
      const rels = rel ? asciiLower(rel.value).split(/[\t\n\f\r ]+/) : []
      if (href && href.start !== -1 && rels.some((r) => TARGET_RELS.has(r))) {
        refs.push({ start: href.start, end: href.end, value: href.value })
      }
    } else if (tag.name === 'script') {
      const src = firstAttr(tag, 'src')
      if (src && src.start !== -1) refs.push({ start: src.start, end: src.end, value: src.value })
    }

    if (RAW_TEXT_ELEMENTS.has(tag.name)) {
      lower ??= asciiLower(html)
      i = findRawTextEnd(html, lower, tag.end, tag.name)
    } else if (tag.name === 'plaintext') {
      break
    }
  }
  return refs
}

/**
 * 属性値を「ファイルのパス」と「付け直すための前後」に分ける。対象外なら null。
 * 返す path は属性値に書かれたままのパス（`/` 始まり・クエリと # を除いたもの）。
 */
export function parseAssetUrl(value: string): { path: string; fragment: string } | null {
  if (!value.startsWith('/') || value.startsWith('//')) return null
  // 文字参照（&amp; など）や空白・バックスラッシュを含む値は触らない
  if (/[&\s\\]/.test(value)) return null
  const hashAt = value.indexOf('#')
  const fragment = hashAt === -1 ? '' : value.slice(hashAt)
  const beforeFragment = hashAt === -1 ? value : value.slice(0, hashAt)
  const queryAt = beforeFragment.indexOf('?')
  const path = queryAt === -1 ? beforeFragment : beforeFragment.slice(0, queryAt)
  if (queryAt !== -1 && !OWN_QUERY.test(beforeFragment.slice(queryAt + 1))) return null
  if (!TARGET_EXT.test(path)) return null
  return { path, fragment }
}

/**
 * CSS/JS の参照に `?v=<ハッシュ>` を付けた HTML を返す（純粋関数・冪等）。
 * versionOf は、属性値に書かれたパス（`/common/styles/index.css`）から中身のハッシュを返す。
 * ファイルが無いなど、付けられないときは null を返す（その参照は変更しない）。
 */
export function rewriteAssetReferences(
  html: string,
  versionOf: (path: string) => string | null,
): RewriteResult {
  const refs = findAssetReferences(html)
  let out = ''
  let last = 0
  let changed = 0
  let stamped = 0
  for (const ref of refs) {
    const parsed = parseAssetUrl(ref.value)
    if (!parsed) continue
    const version = versionOf(parsed.path)
    if (!version) continue
    const next = `${parsed.path}?${VERSION_PARAM}=${version}${parsed.fragment}`
    stamped++
    if (next === ref.value) continue
    out += html.slice(last, ref.start) + next
    last = ref.end
    changed++
  }
  if (changed === 0) return { html, changed, stamped }
  return { html: out + html.slice(last), changed, stamped }
}
