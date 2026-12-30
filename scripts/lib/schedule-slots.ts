/**
 * 予約反映（schedule-queue.json）の期限到来スロットを適用する（scripts/process-schedule.ts から使う）。
 *
 * ファイルの書き込みはしない（書き込む内容を返すだけ。I/O は呼び出し側）。
 * スロットは「全部適用する／何も適用しない」のどちらか（Issue #495）:
 * スロットの途中のアクションで失敗したら、そのスロットで先に適用したアクションの変更も捨てて failed にする。
 * 以前は先のアクションの変更が残ったまま failed になり、一部だけが公開・非公開になっていた。
 */

import {
  applyScheduledTransition,
  type ContentStorePort,
  type ScheduleQueue,
  type ScheduleSlot,
} from '@c-time/frelio-content-ops'

/** 書き込む内容（path → 文字列。null は削除） */
export type PendingWrites = Map<string, string | null>

export type ProcessDueSlotsResult = {
  /** 書き込む内容（成功したスロットの変更だけ。キュー自体は含まない） */
  writes: PendingWrites
  /** 期限到来だったスロットの数 */
  dueCount: number
  /** 適用したアクションの数（成功したスロットの分だけ） */
  processedActions: number
  /** この実行で done にしたスロットの scheduledAt（finalize ジョブの差し戻し対象） */
  processedKeys: string[]
  /** この実行で failed にしたスロットの scheduledAt */
  failedKeys: string[]
}

/** pending かつ scheduledAt が現在以前のスロットか */
export function isDueSlot(slot: ScheduleSlot, nowEpoch: number): boolean {
  if (slot.status !== 'pending') return false
  const at = Date.parse(slot.scheduledAt)
  if (Number.isNaN(at)) return false
  return at <= nowEpoch
}

/** 書き込み予定を先に見て、無ければ base を読むストア */
function overlayStore(base: ContentStorePort, layers: PendingWrites[]): ContentStorePort {
  return {
    async readJson<T>(path: string): Promise<T | null> {
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]!
        if (layer.has(path)) {
          const v = layer.get(path)!
          return v === null ? null : (JSON.parse(v) as T)
        }
      }
      return base.readJson<T>(path)
    },
  }
}

/**
 * 期限到来スロットを順に適用する。queue のスロットの status / executedAt / error は書き換える。
 * 同じ実行の後のスロット・後のアクションは、先に成功した変更を読んだうえで計算する。
 */
export async function processDueSlots(params: {
  store: ContentStorePort
  queue: ScheduleQueue
  now: Date
  saveTimezone: string
  /** 進み具合のログ（任意） */
  log?: (message: string) => void
}): Promise<ProcessDueSlotsResult> {
  const { store, queue, saveTimezone } = params
  const log = params.log ?? (() => {})
  const now = params.now.toISOString()
  const nowEpoch = params.now.getTime()

  const writes: PendingWrites = new Map()
  const dueSlots = queue.slots.filter((s) => isDueSlot(s, nowEpoch))
  let processedActions = 0
  const processedKeys: string[] = []
  const failedKeys: string[] = []

  for (const slot of dueSlots) {
    // このスロットの変更は別の層に置き、全アクションが成功したときだけ writes へ移す
    const slotWrites: PendingWrites = new Map()
    const slotStore = overlayStore(store, [writes, slotWrites])
    try {
      for (const action of slot.actions) {
        const changes = await applyScheduledTransition(slotStore, {
          action,
          updatedBy: slot.createdBy || 'scheduled-publish',
          now,
          saveTimezone,
        })
        // 直後のアクションが参照できるよう、都度スロットの層へ反映
        for (const c of changes) slotWrites.set(c.path, c.delete ? null : c.content)
        log(`applied ${action.action}: ${action.contentTypeId}/${action.contentId}`)
      }
    } catch (err) {
      slot.status = 'failed'
      slot.executedAt = now
      slot.error = err instanceof Error ? err.message : String(err)
      failedKeys.push(slot.scheduledAt)
      log(`slot failed @${slot.scheduledAt}: ${slot.error}（このスロットの変更はすべて取り消した）`)
      continue
    }
    for (const [path, content] of slotWrites) writes.set(path, content)
    processedActions += slot.actions.length
    slot.status = 'done'
    slot.executedAt = now
    slot.error = null
    processedKeys.push(slot.scheduledAt)
  }

  return { writes, dueCount: dueSlots.length, processedActions, processedKeys, failedKeys }
}
