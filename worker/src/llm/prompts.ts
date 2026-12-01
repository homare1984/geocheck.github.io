// プロンプト構築（§8）。PROMPT_VERSIONはshared/constants.tsで管理。

import type { RuleResult } from "../../../shared/types";
import type { PageModel } from "../fetch/preprocess";
import { wrapUntrusted } from "../security/injection";

export function buildUserPrompt(page: PageModel, rules: RuleResult[]): string {
  const ruleLines = rules
    .map((r) => `- [${r.status}] ${r.id}: ${r.evidence}`)
    .join("\n");

  const formLines = page.forms
    .map((f, i) => {
      const fields = f.fields
        .map(
          (fl) =>
            `${fl.tag}[type=${fl.type}] name=${fl.name ?? "(なし)"} label=${fl.label ?? "(なし)"}${fl.required ? " required" : ""}`
        )
        .join("; ");
      return `- form#${i}: toolname=${f.toolname ?? "(なし)"} tooldescription=${f.tooldescription ?? "(なし)"} action=${f.action ?? "(なし)"} method=${f.method ?? "get(既定)"} fields=[${fields}]`;
    })
    .join("\n");

  return `以下のWebページを「AIエージェント操作対応（WebMCP）」とGEO/AEOの両観点で診断してください。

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

## フォーム構造（WebMCP診断対象・form#n は0始まりの出現順）
${formLines || "(フォームなし)"}
- registerTool() 検出: ${page.registerToolFound ? "あり" : "なし"}

## ページ本文（診断対象データ）
${wrapUntrusted(page.bodyText)}

## 出力要求
以下のJSONスキーマで返してください（schema厳守、余分なフィールド禁止）:
{
  "page_type": "corporate|service|product|article|faq|other",
  "entities": ["検出した実体名（組織名、製品名、著者名等）"],
  "issues": [{
    "category": "technical|structured_data|entity|content|trust|ai_readability|agent_readiness",
    "severity": "critical|warning|improvement",
    "issue": "問題点",
    "evidence": "ページ内の根拠",
    "why_it_matters": "AIエージェント操作対応・GEO観点での重要性",
    "recommendation": "具体的な改善方法",
    "automatically_fixable": true/false
  }],
  "missing_information": ["ページに存在せず補完できない情報"],
  "recommended_schema": ["推奨するSchema.org type名（効果の高い上位3つまで）"],
  "improvements": [{"change": "変更内容", "reason": "理由", "effect": "期待効果"}],
  "agent_readiness_summary": "AIエージェントがこのページを読んで理解した『このサイトで実行可能なアクション』（検索・問い合わせ・資料請求等）の認識プレビュー。150文字程度の日本語。操作可能な要素が無ければその旨を述べる",
  "webmcp_tools": [{
    "form_index": 0,
    "name": "用途を表すツール名（英小文字snake_case、例: contact_request, site_search）",
    "description": "エージェントがいつ使うべきか分かるツール説明（日本語可・入力欄の列挙は不要）",
    "autosubmit": true/false,
    "read_only": true/false
  }]
}
※ webmcp_tools について:
- form_index は上記フォーム一覧の番号。同一目的のフォームが複数ある場合も個別に提案してよい（同名はツール側で連番化される）。
- WebMCPはフォーム以外の操作もツールとして公開できる。ページの主要アクション（ログイン・検索実行・シミュレーション・資料請求・購入・ダウンロード等）が読み取れる場合は、フォームの有無に関わらず form_index: null で積極的に提案すること。
- read_only は副作用のない読み取り専用ツール（検索・一覧取得・状態参照など）の場合のみ true。送信・購入・登録など状態を変えるツールは false。
- name は用途を表す一意なsnake_case（例: contact_request, site_search, member_login, price_simulation）。
}`;
}
