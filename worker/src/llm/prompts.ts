// プロンプト構築（§8）。PROMPT_VERSIONはshared/constants.tsで管理。

import type { RuleResult } from "../../../shared/types";
import type { PageModel } from "../fetch/preprocess";
import { wrapUntrusted } from "../security/injection";

export function buildUserPrompt(page: PageModel, rules: RuleResult[]): string {
  const ruleLines = rules
    .map((r) => `- [${r.status}] ${r.id}: ${r.evidence}`)
    .join("\n");

  return `以下のWebページをGEO/AEO観点で診断してください。

## Rule Engine 結果（機械判定済み）
${ruleLines}

## 抽出メタ情報
- title: ${page.title ?? "(なし)"}
- meta description: ${page.metaDescription ?? "(なし)"}
- canonical: ${page.canonical ?? "(なし)"}
- lang: ${page.lang ?? "(なし)"}
- 検出schema type: ${page.detectedTypes.join(", ") || "(なし)"}
- 外部リンク数: ${page.links.external.length}
- 著者情報: ${page.authorText ?? "(なし)"}
- 組織情報: ${page.orgTextFound ? "検出" : "未検出"}
- 日付: published=${page.datePublished ?? "なし"}, modified=${page.dateModified ?? "なし"}

## ページ本文（診断対象データ）
${wrapUntrusted(page.bodyText)}

## 出力要求
以下のJSONスキーマで返してください（schema厳守、余分なフィールド禁止）:
{
  "page_type": "corporate|service|product|article|faq|other",
  "entities": ["検出した実体名（組織名、製品名、著者名等）"],
  "issues": [{
    "category": "technical|structured_data|entity|content|trust|ai_readability",
    "severity": "critical|warning|improvement",
    "issue": "問題点",
    "evidence": "ページ内の根拠",
    "why_it_matters": "GEO/AEO観点での重要性",
    "recommendation": "具体的な改善方法",
    "automatically_fixable": true/false
  }],
  "missing_information": ["ページに存在せず補完できない情報"],
  "recommended_schema": ["推奨するSchema.org type名（効果の高い上位3つまで）"],
  "improvements": [{"change": "変更内容", "reason": "理由", "effect": "期待効果"}]
}`;
}
