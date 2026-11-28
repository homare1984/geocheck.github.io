export const PROMPT_VERSION = "v2";
export const SCHEMA_VERSION = "1";

export const MAX_BODY_CHARS = 20_000;
export const MAX_FETCH_BYTES = 2 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 10_000;
export const LLM_TIMEOUT_MS = 18_000;
export const MAX_REDIRECTS = 3;
export const DAILY_QUOTA = 3;
export const GLOBAL_DAILY_QUOTA = 200;
export const CACHE_TTL_SEC = 6 * 60 * 60;

export const RULE_THRESHOLDS = {
  titleMin: 30,
  titleMax: 60,
  titleWarnMax: 120,
  metaMin: 70,
  metaMax: 160,
  metaWarnMax: 250,
  navFooterChars: 1500,
  navFooterOrgChars: 3000,
  spaBodyMinChars: 500,
} as const;

export const ORG_NAME_PATTERN =
  /株式会社|合同会社|有限会社|一般社団法人|株式会社|Corporation|Corp\.|Inc\.|LLC|Ltd\.|Limited|GmbH|Co\.,/i;

export const STANDARD_SCHEMA_TYPES = [
  "Organization",
  "WebSite",
  "WebPage",
  "Article",
  "Product",
  "Service",
  "BreadcrumbList",
  "FAQPage",
] as const;
