/**
 * 予約反映（時刻ベースの自動公開/非公開）の実行スクリプト
 *
 * schedule-queue.json の「期限到来（scheduledAt <= now）かつ pending」なスロットを処理し、
 * 各スロットのアクション（publish/unpublish）を作業ツリーへ適用する。
 * 派生ファイル更新（コンテンツ移動・ビューインデックス・ダッシュボードメタデータ）は
 * content-ops の applyScheduledTransition を使い、CMS と同じ結果を再現する。
 *
 * git 操作はしない（呼び出し側のワークフローがコミットする）。
 * 処理したアクション数を $GITHUB_OUTPUT の `processed` に出力する（0 ならデプロイをスキップ）。
 * スロットは全部適用するか何も適用しないか（途中のアクションで失敗したら、そのスロットの変更は捨てて failed）。
 *
 * @example
 *   npx tsx scripts/process-schedule.ts
 *   npx tsx scripts/process-schedule.ts --dry-run
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'fs'
import { dirname } from 'path'
import { parseArgs } from 'util'
import { appendFileSync } from 'fs'
import {
  SCHEDULE_QUEUE_PATH,
  CONFIG_PATH,
  DEFAULT_SCHEDULE_QUEUE,
  type ContentStorePort,
  type ScheduleQueue,
} from '@c-time/frelio-content-ops'
import { processDueSlots, type PendingWrites } from './lib/schedule-slots.js'

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
  },
})
const DRY_RUN = values['dry-run']!

function log(...args: unknown[]) {
  console.log('[schedule]', ...args)
}

/** 作業ツリーのファイルを読むストア */
const fsStore: ContentStorePort = {
  async readJson<T>(path: string): Promise<T | null> {
    if (!existsSync(path)) return null
    try {
      return JSON.parse(readFileSync(path, 'utf-8')) as T
    } catch {
      return null
    }
  },
}

function flush(writes: PendingWrites) {
  for (const [path, content] of writes) {
    if (content === null) {
      if (existsSync(path)) rmSync(path)
    } else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content.endsWith('\n') ? content : content + '\n')
    }
  }
}

async function main() {
  const queue = (await fsStore.readJson<ScheduleQueue>(SCHEDULE_QUEUE_PATH)) ?? DEFAULT_SCHEDULE_QUEUE
  const config = await fsStore.readJson<{ saveTimezone?: string }>(CONFIG_PATH)
  const saveTimezone = config?.saveTimezone ?? ''

  // スロットは全部適用するか何も適用しないか（途中で失敗したスロットの変更は残さない・issue #495）
  const { writes, dueCount, processedActions, processedKeys, failedKeys } = await processDueSlots({
    store: fsStore,
    queue,
    now: new Date(),
    saveTimezone,
    log: (message) => log(message),
  })
  log(`due slots: ${dueCount} / total ${queue.slots.length}`)

  // キューを更新（状態変化を反映）
  writes.set(SCHEDULE_QUEUE_PATH, JSON.stringify(queue, null, 2))

  if (DRY_RUN) {
    log(`dry-run: would process ${processedActions} action(s) in ${dueCount} slot(s)`)
  } else if (dueCount > 0) {
    flush(writes)
    log(`processed ${processedActions} action(s) in ${dueCount} slot(s), failed ${failedKeys.length} slot(s)`)
  } else {
    log('nothing due')
  }

  // ワークフローへ処理件数を伝える（processed が 0 ならデプロイをスキップ）。
  // processed_slots は finalize ジョブがデプロイ失敗時に差し戻す対象の scheduledAt 群（JSON 配列。
  // この実行で done にしたスロットだけ）。failed はこの実行で failed にしたスロットの数
  // （適用が 0 件でも、failed の記録をコミットするために使う）。
  const out = process.env.GITHUB_OUTPUT
  if (out) {
    appendFileSync(out, `processed=${processedActions}\n`)
    appendFileSync(out, `processed_slots=${JSON.stringify(processedKeys)}\n`)
    appendFileSync(out, `failed=${failedKeys.length}\n`)
  }
}

main().catch((error) => {
  console.error('Fatal error:', error)
  process.exit(1)
})
