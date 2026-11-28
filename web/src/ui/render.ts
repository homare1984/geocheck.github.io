import type { AnalysisResult, RuleResult } from "../../../shared/types";
import { computeEngineScores, scoreColor } from "./engineScores";

function el(tag: string, className?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SEV_ORDER = { critical: 0, warning: 1, improvement: 2 } as const;

export function renderResult(r: AnalysisResult): void {
  // 3. サマリ
  const summary = document.getElementById("summary")!;
  summary.replaceChildren();
  const counts = { critical: 0, warning: 0, improvement: 0 };
  let fixable = 0;
  for (const i of r.issues) {
    counts[i.severity]++;
    if (i.automatically_fixable) fixable++;
  }
  summary.append(
    el("h2", undefined, r.partial ? "解析結果（部分）" : "解析結果"),
    chip(`重大: ${counts.critical}`, "sev-critical"),
    chip(`警告: ${counts.warning}`, "sev-warning"),
    chip(`改善余地: ${counts.improvement}`, "sev-improvement"),
    chip(`自動修正可能: ${fixable}`, "sev-fixable"),
    r.cached ? chip("キャッシュ", "sev-cached") : ""
  );
  summary.append(
    el("p", "meta", `ページタイプ: ${r.pageType} / 最終URL: ${r.finalUrl} / プロンプト: ${r.promptVersion}`)
  );

  // 3.5 AIエンジン別スコアバー
  const engineBars = document.getElementById("engine-bars")!;
  engineBars.replaceChildren();
  for (const { engine, score } of computeEngineScores(r.rules)) {
    const row = el("div", "engine-row");
    const label = el("span", "engine-name", engine);
    const track = el("div", "engine-track");
    const fill = el("div", "engine-fill");
    fill.style.width = `${score}%`;
    fill.style.background = scoreColor(score);
    track.append(fill);
    const num = el("span", "engine-score", `${score}`);
    num.style.color = scoreColor(score);
    row.append(label, track, num);
    engineBars.append(row);
  }

  // 4. カテゴリ別 ✓△×
  const catTable = document.getElementById("category-table")!;
  catTable.replaceChildren();
  const byCat = new Map<string, { pass: number; warn: number; fail: number }>();
  for (const rule of r.rules) {
    const c = byCat.get(rule.category) ?? { pass: 0, warn: 0, fail: 0 };
    c[rule.status]++;
    byCat.set(rule.category, c);
  }
  const table = el("table");
  const thead = el("thead");
  thead.append(row("th", ["カテゴリ", "✓", "△", "×"]));
  table.append(thead);
  const tbody = el("tbody");
  for (const [cat, c] of byCat) {
    tbody.append(row("td", [cat, String(c.pass), String(c.warn), String(c.fail)]));
  }
  table.append(tbody);
  catTable.append(table);

  // ルール詳細（展開式）
  const details = el("details", "rules-detail");
  details.append(el("summary", undefined, "全チェック結果"));
  const ul = el("ul");
  for (const rule of r.rules) ul.append(ruleItem(rule));
  details.append(ul);
  catTable.append(details);

  // 5. Issues
  const list = document.getElementById("issues-list")!;
  list.replaceChildren();
  const sorted = [...r.issues].sort(
    (a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]
  );
  if (sorted.length === 0) list.append(el("p", undefined, "検出された問題はありません"));
  for (const issue of sorted) {
    const d = el("details", `issue sev-${issue.severity}`);
    const sevLabel = { critical: "重大", warning: "警告", improvement: "改善余地" }[issue.severity];
    d.append(el("summary", undefined, `[${sevLabel}] ${issue.issue}`));
    const body = el("div", "issue-body");
    body.append(
      field("根拠", issue.evidence),
      field("重要な理由", issue.why_it_matters),
      field("改善方法", issue.recommendation),
      el("p", "meta", `カテゴリ: ${issue.category} / 自動修正可能: ${issue.automatically_fixable}`)
    );
    d.append(body);
    list.append(d);
  }

  // 6. Schema + JSON-LD
  const schemaBody = document.getElementById("schema-body")!;
  schemaBody.replaceChildren();
  if (r.recommendedSchema.length) {
    schemaBody.append(el("p", undefined, `推奨Schema: ${r.recommendedSchema.join(", ")}`));
  }
  const code = document.querySelector<HTMLElement>("#jsonld-code code")!;
  code.textContent = r.jsonLd ? JSON.stringify(r.jsonLd, null, 2) : "(生成なし)";

  // 7. 生成HTML
  const preview = document.getElementById("html-preview") as HTMLIFrameElement;
  preview.srcdoc = r.improvedHtml ?? "";
  document.querySelector<HTMLElement>("#html-code code")!.textContent =
    r.improvedHtml ?? "(生成なし)";
  document.querySelector<HTMLElement>("#html-diff code")!.textContent =
    r.htmlDiff ?? "(差分なし)";

  // 8. improvements
  const impTable = document.getElementById("improvements-table")!;
  impTable.replaceChildren();
  if (r.improvements.length === 0) {
    impTable.append(el("p", undefined, "改善提案はありません"));
  } else {
    const t = el("table");
    const h = el("thead");
    h.append(row("th", ["変更項目", "変更理由", "期待される効果"]));
    t.append(h);
    const b = el("tbody");
    for (const i of r.improvements) {
      b.append(row("td", [i.change, i.reason, i.effect]));
    }
    t.append(b);
    impTable.append(t);
  }

  // 9. missing information
  const missingList = document.getElementById("missing-list")!;
  missingList.replaceChildren();
  document.getElementById("missing")!.hidden = r.missingInformation.length === 0;
  for (const m of r.missingInformation) {
    missingList.append(el("li", undefined, m));
  }

  // 10. warnings
  const warnList = document.getElementById("warnings-list")!;
  warnList.replaceChildren();
  document.getElementById("warnings")!.hidden = r.warnings.length === 0;
  for (const w of r.warnings) {
    warnList.append(el("li", undefined, w));
  }

  document.getElementById("result")!.hidden = false;
}

function chip(text: string, cls: string): HTMLElement | string {
  return text ? el("span", `chip ${cls}`, text) : "";
}

function row(cellTag: string, cells: string[]): HTMLElement {
  const tr = el("tr");
  for (const c of cells) tr.append(el(cellTag, undefined, c));
  return tr;
}

function field(label: string, value: string): HTMLElement {
  const div = el("div", "field");
  div.append(el("strong", undefined, label + ": "), document.createTextNode(value));
  return div;
}

function ruleItem(rule: RuleResult): HTMLElement {
  const icon = rule.status === "pass" ? "✓" : rule.status === "warn" ? "△" : "×";
  return el("li", `rule-${rule.status}`, `${icon} ${rule.id} — ${rule.evidence}`);
}

export function showError(code: string, message: string): void {
  const box = document.getElementById("error-box")!;
  const messages: Record<string, string> = {
    invalid_url: "URLが正しくありません。https://から始まるURLを入力してください。",
    turnstile_failed: "認証に失敗しました。ページを再読み込みしてください。",
    blocked_target: "このURLは解析対象にできません（内部アドレス等）。",
    unsupported_content_type: "対象がHTMLページではありません。",
    payload_too_large: "ページが大きすぎます（2MB超）。",
    rate_limited: "1日の解析回数上限に達しました。明日（JST 0時以降）再度お試しください。",
    upstream_error: "対象サイトにアクセスできませんでした。",
    upstream_timeout: "対象サイトの応答がタイムアウトしました。",
    internal_error: "内部エラーが発生しました。",
  };
  box.textContent = `${messages[code] ?? message} (${code})`;
  box.hidden = false;
}
