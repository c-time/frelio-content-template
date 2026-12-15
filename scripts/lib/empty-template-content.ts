/**
 * scripts/lib/empty-template-content — 本番の HTML から gentl テンプレートの中身を取り除く（issue #438）
 *
 * 生成した HTML には `<template data-gen-scope ...>`（gentl のテンプレート）が残る。LINE など一部の
 * クローラーは template の中の title・meta・h1 を通常の要素として読むため、本番に出す HTML だけは
 * template の中身を空にする（タグと属性は残す）。`scripts/empty-template-content.ts` が本番デプロイの
 * 直前に public/ の HTML へ適用する。詳細は docs/frelio/template-bake.md。
 *
 * HTML を DOM に読み込んで書き出し直すことはしない（本番の HTML が、無関係な箇所まで整形し直されるため）。
 * 開始タグの直後から対応する終了タグの直前までの範囲を切り取るだけで、それ以外の文字は 1 文字も変えない。
 * 範囲の判定には HTML の字句解析の要点だけを実装している:
 *   - 属性値の引用符の中の `>` はタグの終わりとみなさない
 *   - コメント（<!-- ... -->）・<!DOCTYPE>・<?...> の中は読み飛ばす
 *   - script / style などの生テキスト要素、title / textarea の中は、対応する終了タグまで読み飛ばす
 *     （中に `<template` や `</template>` という文字列があっても数えない）
 *   - template の入れ子は template タグだけを数えて対応を取る（タグ名・属性名の大文字小文字は区別しない）
 * 対象は data-gen-scope 属性を持つ template のうち、別の template の中に無いもの。
 * data-gen-scope の無い template（サイトが自前の JS で使う template など）は、中身も含めて変更しない。
 * 中に入れ子の template があっても、外側の中身ごと消える。
 * 閉じていない template があるときは、末尾まで消してしまわないよう、その HTML を変更せずに報告する。
 *
 * 依存なしの純粋関数（Node の API も使わない）。1 文字 = 1 バイトで読んだ文字列（latin1）を渡すと、
 * 文字コードによらずバイト単位で同じ結果になる（判定に使う文字はすべて ASCII のため）。
 */

/** 中身を空にする範囲（start 以上 end 未満の文字位置） */
export type TemplateContentRange = { start: number; end: number }

export type FindTemplateRangesResult = {
  /** 中身を空にする範囲（出現順・重なりなし）。中身がもともと空の template も含む（start === end） */
  ranges: TemplateContentRange[]
  /** 閉じていない template の開始タグの位置（無ければ null）。このとき ranges は空 */
  unclosedAt: number | null
}

export type EmptyTemplateContentResult = {
  html: string
  /** 中身を取り除いた template の数（中身がもともと空のものは数えない） */
  emptied: number
  /** 取り除いた文字数（latin1 で読んだ文字列ならバイト数） */
  removed: number
  /** 閉じていない template の開始タグの位置（このとき html は入力のまま） */
  unclosedAt: number | null
}

/** 本番で中身を空にする template を見分ける属性 */
export const GEN_SCOPE_ATTR = 'data-gen-scope'

/** 対応する終了タグまで中身をタグとして読まない要素（生テキスト・RCDATA・noscript） */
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

function isWhitespace(c: number): boolean {
  // TAB, LF, FF, CR, SPACE
  return c === 9 || c === 10 || c === 12 || c === 13 || c === 32
}

function isAsciiAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

/** ASCII の英大文字だけを小文字にする（latin1 の文字を変えない） */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32))
}

type ParsedTag = {
  /** タグ名（小文字） */
  name: string
  /** 属性名（小文字） */
  attrs: Set<string>
  /** タグの直後の位置（閉じていなければ -1） */
  end: number
}

/**
 * `<` または `</` の直後（タグ名の先頭）から、タグ名と属性を読んで `>` の直後までを返す。
 * HTML の字句解析と同じく、引用符の中の `>` ではタグを閉じない。
 */
function parseTag(html: string, nameStart: number): ParsedTag {
  const len = html.length
  let i = nameStart
  while (i < len) {
    const c = html.charCodeAt(i)
    if (isWhitespace(c) || c === 47 /* / */ || c === 62 /* > */) break
    i++
  }
  const name = asciiLower(html.slice(nameStart, i))
  const attrs = new Set<string>()
  while (i < len) {
    let c = html.charCodeAt(i)
    if (isWhitespace(c) || c === 47 /* / */) {
      i++
      continue
    }
    if (c === 62 /* > */) return { name, attrs, end: i + 1 }
    // 属性名（先頭の = は名前の一部として扱う。HTML の仕様どおり）
    const attrStart = i
    i++
    while (i < len) {
      c = html.charCodeAt(i)
      if (isWhitespace(c) || c === 47 || c === 62 || c === 61 /* = */) break
      i++
    }
    attrs.add(asciiLower(html.slice(attrStart, i)))
    while (i < len && isWhitespace(html.charCodeAt(i))) i++
    if (i >= len || html.charCodeAt(i) !== 61 /* = */) continue
    i++
    while (i < len && isWhitespace(html.charCodeAt(i))) i++
    if (i >= len) break
    c = html.charCodeAt(i)
    if (c === 34 /* " */ || c === 39 /* ' */) {
      const close = html.indexOf(String.fromCharCode(c), i + 1)
      if (close === -1) return { name, attrs, end: -1 }
      i = close + 1
    } else {
      while (i < len) {
        c = html.charCodeAt(i)
        if (isWhitespace(c) || c === 62) break
        i++
      }
    }
  }
  return { name, attrs, end: -1 }
}

/** コメント（`<!--` の位置から）の終わりの直後。閉じていなければ末尾 */
function skipComment(html: string, open: number): number {
  const bodyStart = open + 4
  // <!--> と <!---> は空のコメントとして即座に閉じる
  if (html.startsWith('>', bodyStart)) return bodyStart + 1
  if (html.startsWith('->', bodyStart)) return bodyStart + 2
  const a = html.indexOf('-->', bodyStart)
  const b = html.indexOf('--!>', bodyStart)
  if (a === -1 && b === -1) return html.length
  if (b === -1 || (a !== -1 && a < b)) return a + 3
  return b + 4
}

/** `>` の直後まで（無ければ末尾）。<!DOCTYPE> や <?...> などの読み飛ばし用 */
function skipToGt(html: string, from: number): number {
  const gt = html.indexOf('>', from)
  return gt === -1 ? html.length : gt + 1
}

/** 生テキスト要素の中身の終わり（対応する終了タグ `</name` の `<` の位置）。無ければ末尾 */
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

/**
 * 中身を空にする data-gen-scope の template の範囲を探す（純粋関数）。
 * 範囲は「開始タグの直後」から「対応する終了タグの直前」まで。
 */
export function findGenTemplateContentRanges(html: string): FindTemplateRangesResult {
  const len = html.length
  const ranges: TemplateContentRange[] = []
  /** 開いている template の数（data-gen-scope の有無を問わない） */
  let depth = 0
  /** いちばん外側の template が data-gen-scope 付きか */
  let outerIsGen = false
  let outerStart = -1
  let outerContentStart = -1
  /** 生テキスト要素の終了タグを大文字小文字を区別せずに探すための写し（長さは html と同じ） */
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
        if (tag.end === -1) {
          // 終了タグが閉じないまま末尾に達した
          if (depth > 0) return { ranges: [], unclosedAt: outerStart }
          break
        }
        if (tag.name === 'template' && depth > 0) {
          depth--
          if (depth === 0 && outerIsGen) ranges.push({ start: outerContentStart, end: lt })
        }
        i = tag.end
      } else if (after === 62 /* > */) {
        i = lt + 3
      } else {
        // </ の後が英字でなければ、> までを読み飛ばす（不正なコメント扱い）
        i = after === -1 ? len : skipToGt(html, lt + 2)
      }
      continue
    }
    if (isAsciiAlpha(next)) {
      const tag = parseTag(html, lt + 1)
      if (tag.end === -1) {
        // 開始タグが閉じないまま末尾に達した。template の中か、template の開始タグなら閉じていない扱い
        if (depth > 0) return { ranges: [], unclosedAt: outerStart }
        if (tag.name === 'template') return { ranges: [], unclosedAt: lt }
        break
      }
      i = tag.end
      if (tag.name === 'template') {
        if (depth === 0) {
          outerIsGen = tag.attrs.has(GEN_SCOPE_ATTR)
          outerStart = lt
          outerContentStart = tag.end
        }
        depth++
      } else if (RAW_TEXT_ELEMENTS.has(tag.name)) {
        lower ??= asciiLower(html)
        i = findRawTextEnd(html, lower, tag.end, tag.name)
      } else if (tag.name === 'plaintext') {
        break
      }
      continue
    }
    // < の後が英字・! ・/ ・? 以外はただの文字
    i = lt + 1
  }

  if (depth > 0) return { ranges: [], unclosedAt: outerStart }
  return { ranges, unclosedAt: null }
}

/**
 * data-gen-scope の template の中身を空にした HTML を返す（純粋関数・冪等）。
 * 開始タグ・終了タグ・属性と、template の外の文字はそのまま。
 * 閉じていない template があれば、HTML は変更せず unclosedAt に位置を返す。
 */
export function emptyGenTemplateContent(html: string): EmptyTemplateContentResult {
  const { ranges, unclosedAt } = findGenTemplateContentRanges(html)
  if (unclosedAt !== null) return { html, emptied: 0, removed: 0, unclosedAt }
  let out = ''
  let pos = 0
  let emptied = 0
  let removed = 0
  for (const r of ranges) {
    if (r.end === r.start) continue
    out += html.slice(pos, r.start)
    pos = r.end
    emptied++
    removed += r.end - r.start
  }
  if (emptied === 0) return { html, emptied: 0, removed: 0, unclosedAt: null }
  out += html.slice(pos)
  return { html: out, emptied, removed, unclosedAt: null }
}

/** 文字位置を「行:列」（1 始まり）にする（報告用） */
export function lineColumnAt(html: string, index: number): { line: number; column: number } {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < index && i < html.length; i++) {
    if (html.charCodeAt(i) === 10) {
      line++
      lineStart = i + 1
    }
  }
  return { line, column: index - lineStart + 1 }
}
