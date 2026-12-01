export type Severity = "critical" | "warning" | "improvement";
export type Category =
  | "technical"
  | "structured_data"
  | "entity"
  | "content"
  | "trust"
  | "ai_readability"
  | "agent_readiness";

export type PageType =
  | "corporate"
  | "service"
  | "product"
  | "article"
  | "faq"
  | "other";

export interface RuleResult {
  id: string;
  category: Category;
  status: "pass" | "warn" | "fail";
  evidence: string;
}

export interface Issue {
  category: Category;
  severity: Severity;
  issue: string;
  evidence: string;
  why_it_matters: string;
  recommendation: string;
  automatically_fixable: boolean;
}

export interface AnalysisResult {
  url: string;
  finalUrl: string;
  fetchedAt: string;
  pageType: PageType;
  rules: RuleResult[];
  afterRules: RuleResult[]; // 改善HTML+JSON-LD適用後の再評価結果
  issues: Issue[];
  missingInformation: string[];
  recommendedSchema: string[];
  jsonLd: Record<string, unknown> | null;
  improvedHtml: string | null;
  htmlDiff: string | null;   // 元HTML→improvedHtml のunified diff
  improvements: { change: string; reason: string; effect: string }[];
  agentReadiness: {
    summary: string;
    actions: { name: string; description: string }[];
    htmlCode: string | null;
    jsCode: string | null;
  } | null;
  warnings: string[];
  partial: boolean;
  cached: boolean;
  promptVersion: string;
}

export type ApiErrorCode =
  | "invalid_url"
  | "invalid_input"
  | "turnstile_failed"
  | "blocked_target"
  | "waf_blocked"
  | "unsupported_content_type"
  | "payload_too_large"
  | "rate_limited"
  | "capacity_exceeded"
  | "upstream_error"
  | "upstream_timeout"
  | "internal_error";

export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}
