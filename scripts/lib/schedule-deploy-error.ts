/**
 * 予約反映のデプロイが成功しなかったときに、スロットへ残す理由の文言（issue #509）。
 *
 * deploy ジョブの result（failure / cancelled / skipped など）ごとに文言を分ける。
 * 以前はどの結果でも「Cloudflare の一時的な障害の可能性」と書いていたため、取り消しでも障害に見えた。
 * 純粋関数（依存なし）。
 */

export function buildScheduleDeployErrorMessage(deployResult: string, runUrl: string): string {
  let base: string
  switch (deployResult) {
    case 'cancelled':
      base =
        '本番化（デプロイ）が途中で取り消されました（手動の取り消しなど）。' +
        '「予約反映」から再試行してください。'
      break
    case 'skipped':
      base =
        '本番化（デプロイ）が実行されませんでした（前の処理が失敗した可能性があります）。' +
        '実行の記録を確認し、「予約反映」から再試行してください。'
      break
    default:
      base =
        '本番化（デプロイ）に失敗しました。Cloudflare の一時的な障害の可能性があります。' +
        '時間をおいて「予約反映」から再試行してください。'
  }
  return runUrl ? `${base}（詳細: ${runUrl}）` : base
}
