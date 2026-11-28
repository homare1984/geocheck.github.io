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

export async function analyze(
  url: string,
  turnstileToken: string
): Promise<AnalysisResult> {
  const res = await fetch(`${API_BASE}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, turnstileToken }),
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

export async function sendSurvey(answer: "yes" | "no"): Promise<void> {
  await fetch(`${API_BASE}/api/survey`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer }),
  }).catch(() => {});
}
