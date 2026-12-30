/**
 * 差分ビルドの範囲（`--diff-range`、既定 `origin/main...HEAD`）の前提を調べる（Issue #495）。
 *
 * 新しく clone した直後や main を push する前は `origin/main` が無く、差分ビルドが git のエラーで落ちる。
 * 範囲の両端の ref が実在するかを確かめ、無ければ呼び出し側がフルビルドに切り替えられるようにする。
 * 純粋関数（git の呼び出しは refExists として外から渡す）。
 */

/** `A...B` / `A..B` / `A` から ref を取り出す（空の側は HEAD 扱いなので含めない） */
export function diffRangeRefs(range: string): string[] {
  const parts = range.includes('...') ? range.split('...') : range.split('..')
  return parts.map((p) => p.trim()).filter((p) => p.length > 0)
}

/** 実在しない ref（無ければ空配列） */
export function missingDiffRangeRefs(range: string, refExists: (ref: string) => boolean): string[] {
  return diffRangeRefs(range).filter((ref) => !refExists(ref))
}
