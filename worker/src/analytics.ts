// 計測（Phase 9.5）: Workers Analytics Engine。
// KVではなくAnalytics Engineを使う（ホットキー・書き込み課金の問題を回避）。

export type AnalyticsEvent =
  | "analysis_requested"
  | "analysis_completed"
  | "analysis_failed"
  | "survey_response"
  | "cta_click"
  | "page_view"
  | "ai_referral"
  | "mcp_call"
  | "monitor_run"
  | "gsc_report";

export interface AnalyticsEnv {
  ANALYTICS?: AnalyticsEngineDataset;
}

export function writeEvent(
  env: AnalyticsEnv,
  event: AnalyticsEvent,
  attr = ""
): void {
  try {
    env.ANALYTICS?.writeDataPoint({
      blobs: [event, attr],
      doubles: [1],
      indexes: [event],
    });
  } catch {
    // 計測失敗で本処理を止めない
  }
}
