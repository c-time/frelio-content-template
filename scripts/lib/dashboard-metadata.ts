/**
 * ダッシュボードメタデータ（_dashboard.json）を、実際のコンテンツファイルから数え直す（Issue #495）。
 *
 * rebuild-indexes.ts と watch-content.ts で共有する純粋関数（ファイル I/O は呼び出し側）。
 * 管理画面の保存・削除（calcMetadataOnSave / calcMetadataOnDelete）が保つ値と同じものになるようにする:
 * - totalCount / draftCount / publishedCount はコンテンツの実数
 * - seqCounter（管理番号の採番）は減らさない。既存の値とコンテンツの seq の最大のうち大きい方
 * - コンテンツが 0 件のタイプも消さない（件数 0 で残す）
 * - そのほかのキーは既存の値を保つ
 */

import type { ContentTypeMetadata, DashboardMetadata } from '@c-time/frelio-types'

/** 数え直しに使うコンテンツの項目 */
export type ContentForMetadata = {
  status?: string
  updatedAt?: string
  updatedBy?: string
  seq?: unknown
}

/** 最後の更新（指定が無ければ既存の値・無ければコンテンツの updatedAt が最も新しいもの） */
export type LastUpdated = { at: string; by: string }

function latestOf(contents: ContentForMetadata[]): LastUpdated | null {
  let latest: LastUpdated | null = null
  for (const c of contents) {
    if (typeof c.updatedAt !== 'string' || !c.updatedAt) continue
    if (!latest || c.updatedAt > latest.at) latest = { at: c.updatedAt, by: c.updatedBy ?? '' }
  }
  return latest
}

/** 1 つのコンテンツタイプのメタデータを数え直す */
export function recountContentTypeMetadata(
  prev: ContentTypeMetadata | undefined,
  contents: ContentForMetadata[],
  lastUpdated?: LastUpdated,
): ContentTypeMetadata {
  const maxSeq = contents.reduce(
    (max, c) => (typeof c.seq === 'number' && Number.isFinite(c.seq) && c.seq > max ? c.seq : max),
    0,
  )
  const latest = latestOf(contents)
  const last: LastUpdated =
    lastUpdated ??
    (prev?.lastUpdatedAt && (!latest || prev.lastUpdatedAt >= latest.at)
      ? { at: prev.lastUpdatedAt, by: prev.lastUpdatedBy ?? '' }
      : (latest ?? { at: prev?.lastUpdatedAt ?? '', by: prev?.lastUpdatedBy ?? '' }))

  const next: ContentTypeMetadata = {
    ...prev,
    lastUpdatedAt: last.at,
    lastUpdatedBy: last.by,
    totalCount: contents.length,
    draftCount: contents.filter((c) => c.status === 'draft').length,
    publishedCount: contents.filter((c) => c.status === 'published').length,
  }
  const seqCounter = Math.max(prev?.seqCounter ?? 0, maxSeq)
  if (seqCounter > 0) next.seqCounter = seqCounter
  return next
}

/**
 * 全コンテンツタイプのメタデータを作り直す。
 * 一覧（content_types.json）に無いタイプは落とす（従来どおり）。
 */
export function rebuildDashboardMetadata(
  existing: DashboardMetadata | null,
  perType: { contentTypeId: string; contents: ContentForMetadata[] }[],
): DashboardMetadata {
  const contentTypes: Record<string, ContentTypeMetadata> = {}
  for (const { contentTypeId, contents } of perType) {
    contentTypes[contentTypeId] = recountContentTypeMetadata(
      existing?.contentTypes?.[contentTypeId],
      contents,
    )
  }
  return { ...existing, contentTypes }
}
