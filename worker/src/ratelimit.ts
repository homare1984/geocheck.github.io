// レート制限（§15.3）
// - バースト防御: Rate Limiting binding（存在すれば）
// - 日次クォータ: KVカウンタ quota:{ip}:{yyyy-mm-dd(JST)}
//   ※KVは結果整合性のため競合し得るがMVPでは許容
// - クォータ消費はLLM解析実行時のみ（キャッシュヒットは消費しない）

import { DAILY_QUOTA, GLOBAL_DAILY_QUOTA } from "../../shared/constants";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function jstDate(now = Date.now()): string {
  return new Date(now + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 次のJST 0:00までの秒数（Retry-After用） */
export function secondsUntilNextJstDay(now = Date.now()): number {
  const jst = new Date(now + JST_OFFSET_MS);
  const nextMidnightJst = Date.UTC(
    jst.getUTCFullYear(),
    jst.getUTCMonth(),
    jst.getUTCDate() + 1
  );
  return Math.max(0, Math.ceil((nextMidnightJst - JST_OFFSET_MS - now) / 1000));
}

export function quotaKey(ip: string): string {
  return `quota:${ip}:${jstDate()}`;
}

export interface QuotaStatus {
  allowed: boolean;
  used: number;
  limit: number;
  retryAfterSec: number;
}

export async function checkQuota(
  kv: KVNamespace,
  ip: string
): Promise<QuotaStatus> {
  const used = parseInt((await kv.get(quotaKey(ip))) ?? "0", 10) || 0;
  return {
    allowed: used < DAILY_QUOTA,
    used,
    limit: DAILY_QUOTA,
    retryAfterSec: used >= DAILY_QUOTA ? secondsUntilNextJstDay() : 0,
  };
}

export async function consumeQuota(
  kv: KVNamespace,
  ip: string
): Promise<void> {
  const key = quotaKey(ip);
  const used = parseInt((await kv.get(key)) ?? "0", 10) || 0;
  // TTLは翌JST日まで + 猶予1時間
  await kv.put(key, String(used + 1), {
    expirationTtl: secondsUntilNextJstDay() + 3600,
  });
}

export function globalQuotaKey(): string {
  return `quota:global:${jstDate()}`;
}

/** LLMコストの天井: 全IP合計の日次上限 */
export async function checkGlobalQuota(
  kv: KVNamespace
): Promise<QuotaStatus> {
  const used = parseInt((await kv.get(globalQuotaKey())) ?? "0", 10) || 0;
  return {
    allowed: used < GLOBAL_DAILY_QUOTA,
    used,
    limit: GLOBAL_DAILY_QUOTA,
    retryAfterSec: used >= GLOBAL_DAILY_QUOTA ? secondsUntilNextJstDay() : 0,
  };
}

export async function consumeGlobalQuota(kv: KVNamespace): Promise<void> {
  const key = globalQuotaKey();
  const used = parseInt((await kv.get(key)) ?? "0", 10) || 0;
  await kv.put(key, String(used + 1), {
    expirationTtl: secondsUntilNextJstDay() + 3600,
  });
}

/** バースト防御（Rate Limiting binding。未バインド環境ではスキップ） */
export async function checkBurst(
  env: { RATE_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> } },
  ip: string
): Promise<boolean> {
  try {
    const res = await env.RATE_LIMITER?.limit({ key: ip });
    return res?.success !== false;
  } catch {
    return true; // バインディング障害時は通す（fail-open）
  }
}
