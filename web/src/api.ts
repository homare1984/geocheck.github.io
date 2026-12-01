import type { AnalysisResult, ApiError } from "../../shared/types";

const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

export class ApiRequestError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface AnalyzeInput {
  type: "url" | "html";
  url?: string;
  html?: string;
  /** true でキャッシュをバイパスして再取得（クォータは消費する） */
  refresh?: boolean;
}

export async function analyze(
  input: AnalyzeInput,
  turnstileToken: string
): Promise<AnalysisResult> {
  const res = await fetch(`${API_BASE}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...input, turnstileToken }),
  });
  const body = await res.json();
  if (!res.ok) {
    const e = body as ApiError;
    throw new ApiRequestError(
      res.status,
      e.error?.code ?? "internal_error",
      e.error?.message ?? `HTTP ${res.status}`
    );
  }
  return body as AnalysisResult;
}


