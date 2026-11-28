// KVキャッシュ（§15.3）: キー = cache:{PROMPT_VERSION}:{SCHEMA_VERSION}:{normalizedUrl}

import {
  CACHE_TTL_SEC,
  PROMPT_VERSION,
  SCHEMA_VERSION,
} from "../../shared/constants";
import type { AnalysisResult } from "../../shared/types";

export function cacheKey(normalizedUrl: string): string {
  return `cache:${PROMPT_VERSION}:${SCHEMA_VERSION}:${normalizedUrl}`;
}

export async function getCached(
  kv: KVNamespace,
  normalizedUrl: string
): Promise<AnalysisResult | null> {
  const cached = await kv.get<AnalysisResult>(cacheKey(normalizedUrl), "json");
  if (!cached) return null;
  return { ...cached, cached: true };
}

export async function putCached(
  kv: KVNamespace,
  normalizedUrl: string,
  result: AnalysisResult
): Promise<void> {
  await kv.put(cacheKey(normalizedUrl), JSON.stringify(result), {
    expirationTtl: CACHE_TTL_SEC,
  });
}
