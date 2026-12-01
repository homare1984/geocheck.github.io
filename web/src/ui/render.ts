import type { AnalysisResult, RuleResult } from "../../../shared/types";
import { computeEngineScores, scoreColor } from "./engineScores";

function el(tag: string, className?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SEV_ORDER = { critical: 0, warning: 1, improvement: 2 } as const;
const SEV_LABEL = { critical: "重大", warning: "警告", improvement: "改善余地" } as const;
const CAT_LABEL: Record<string, string> = {
  technical: "技術基盤",
  structured_data: "構造化データ",
  entity: "エンティティ",
  content: "コンテンツ",
  trust: "信頼性",
  ai_readability: "AI可読性",
  agent_readiness: "エージェント操作",
};

// 円形リングSVG（MVのダッシュボードと同じスタイル）
function ringSvg(score: number, size: number, stroke: number, color: string): string {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const off = c * (1 - score / 100);
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
    <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(15,18,34,0.12)" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
      stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"
      transform="rotate(-90 ${size / 2} ${size / 2})"/>
  </svg>`;
}

export function renderResult(r: AnalysisResult): void {
  const engineScores = computeEngineScores(r.rules);
  const overall = Math.round(
    engineScores.reduce((a, s) => a + s.score, 0) / engineScores.length
  );

  // ===== サマリ: 総合スコアリング + 重大度カウントカード =====
  const summary = document.getElementById("summary")!;
  summary.replaceChildren();

  const counts = { critical: 0, warning: 0, improvement: 0 };
  let fixable = 0;
  for (const i of r.issues) {
    counts[i.severity]++;
    if (i.automatically_fixable) fixable++;
  }

  const hero = el("div", "score-hero");
  const ringWrap = el("div", "score-ring-wrap");
  ringWrap.innerHTML = `${ringSvg(overall, 140, 12, scoreColor(overall))}<span class="score-num">${overall}</span>`;
  hero.append(ringWrap);

  const scoreMeta = el("div", "score-meta");
  scoreMeta.append(
    el("h2", undefined, r.partial ? "解析結果（部分）" : "解析結果"),
    el("p", "score-caption", "AI対応総合スコア（GEO＋エージェント）")
  );
  if (r.cached) scoreMeta.append(chip("キャッシュ", "sev-cached"));
  hero.append(scoreMeta);

  // Before→After: 改善HTML+JSON-LD適用後の再評価スコア（ステータスバー比較）
  const afterEngineScores = computeEngineScores(r.afterRules ?? []);
  const afterOverall = Math.round(
    afterEngineScores.reduce((a, s) => a + s.score, 0) /
      Math.max(afterEngineScores.length, 1)
  );
  const delta = afterOverall - overall;
  const afterWrap = el("div", "score-after");
  const deltaHtml =
    delta > 0
      ? `<span class="after-delta">+${delta} 改善</span>`
      : delta === 0
        ? `<span class="after-delta flat">変化なし</span>`
        : `<span class="after-delta flat">${delta}</span>`;
  afterWrap.innerHTML = `
    <div class="ba-head"><span class="ba-title">改善コード適用後のスコア（推定）</span>${deltaHtml}</div>
    <div class="ba-row"><span class="ba-label">現状</span><div class="ba-bar"><i class="before" style="width:${overall}%"></i></div><b>${overall}</b></div>
    <div class="ba-row"><span class="ba-label">適用後</span><div class="ba-bar"><i style="width:${afterOverall}%"></i></div><b>${afterOverall}</b></div>`;
  hero.append(afterWrap);
  summary.append(hero);
  summary.append(
    el(
      "p",
      "after-note",
      "※ 改善適用後スコアは、生成された改善HTML＋JSON-LDを適用した場合のルール再評価値です。実際の引用率を保証するものではありません。"
    )
  );

  const sevCards = el("div", "sev-cards");
  sevCards.append(
    sevCard(counts.critical, "重大", "sev-critical"),
    sevCard(counts.warning, "警告", "sev-warning"),
    sevCard(counts.improvement, "改善余地", "sev-improvement"),
    sevCard(fixable, "自動修正可能", "sev-fixable")
  );
  summary.append(sevCards);
  summary.append(
    el(
      "p",
      "meta",
      `ページタイプ: ${r.pageType} / 最終URL: ${r.finalUrl} / プロンプト: ${r.promptVersion}`
    )
  );

  // ===== AIエンジン別スコア: MVと同じ円形リング =====
  const engineWrap = document.getElementById("engine-bars")!;
  engineWrap.replaceChildren();
  for (const { engine, score } of engineScores) {
    const ring = el("div", "ering-report");
    ring.innerHTML = `${ringSvg(score, 104, 10, scoreColor(score))}<b>${score}</b>`;
    ring.append(el("span", undefined, engine));
    const after = afterEngineScores.find((s) => s.engine === engine);
    const d = after ? after.score - score : 0;
    if (d !== 0)
      ring.append(el("span", "eng-delta", d > 0 ? `+${d}` : `${d}`));
    engineWrap.append(ring);
  }

  // ===== カテゴリ別サマリ =====
  const catTable = document.getElementById("category-table")!;
  catTable.replaceChildren();
  const byCat = new Map<string, { pass: number; warn: number; fail: number }>();
  for (const rule of r.rules) {
    const c = byCat.get(rule.category) ?? { pass: 0, warn: 0, fail: 0 };
    c[rule.status]++;
    byCat.set(rule.category, c);
  }
  const catGrid = el("div", "cat-grid");
  for (const [cat, c] of byCat) {
    const card = el("div", "cat-card");
    card.append(el("div", "cat-name", CAT_LABEL[cat] ?? cat));
    const stats = el("div", "cat-stats");
    stats.append(
      catStat("✓", c.pass, "ok"),
      catStat("△", c.warn, "warn"),
      catStat("×", c.fail, "fail")
    );
    card.append(stats);
    catGrid.append(card);
  }
  catTable.append(catGrid);

  // ルール詳細（展開式）
  const details = el("details", "rules-detail");
  details.append(el("summary", undefined, `全チェック結果（${r.rules.length}件）`));
  const ul = el("ul");
  for (const rule of r.rules) ul.append(ruleItem(rule));
  details.append(ul);
  catTable.append(details);

  // ===== AIアクション認識 + WebMCPコード =====
  const arSection = document.getElementById("agent-readiness")!;
  const ar = r.agentReadiness;
  document.getElementById("agent-summary")!.textContent =
    ar?.summary || "（AIによるアクション認識サマリーはありません）";
  const actionsWrap = document.getElementById("agent-actions")!;
  actionsWrap.replaceChildren();
  if (ar && ar.actions.length > 0) {
    for (const a of ar.actions) {
      const chipEl = el("span", "action-chip", a.description || a.name);
      chipEl.title = a.name;
      actionsWrap.append(chipEl);
    }
  } else {
    actionsWrap.append(
      el(
        "p",
        "meta",
        "操作可能な要素が検出されませんでした。フォーム設置またはregisterTool()による操作のツール化をご検討ください。"
      )
    );
  }
  const htmlNote = document.getElementById("webmcp-html-note")!;
  const jsNote = document.getElementById("webmcp-js-note")!;
  if (ar?.htmlCode) {
    htmlNote.textContent =
      "既存フォームに toolname / tooldescription 属性を付与した改善コード（宣言型APIはフォーム操作向けの方式）。";
  } else {
    htmlNote.textContent =
      "宣言型APIはフォームに属性を付与する方式です。フォームが検出されなかったため宣言型コードはありません — 命令型JSでページの操作をツール化してください。";
  }
  if (ar?.jsCode) {
    jsNote.textContent =
      "document.modelContext.registerTool() でページの操作をAIツールとして公開するコード。フォーム送信だけでなく、検索・資料請求・購入など任意の操作をツール化できます。";
  } else {
    jsNote.textContent =
      "操作可能な要素が検出されなかったため、生成コードはありません。";
  }
  document.querySelector<HTMLElement>("#webmcp-html code")!.textContent =
    ar?.htmlCode || "(宣言型コードなし — フォーム未検出)";
  document.querySelector<HTMLElement>("#webmcp-js code")!.textContent =
    ar?.jsCode || "(生成コードなし)";
  arSection.hidden = false;

  // ===== 検出された問題 =====
  const issuesSection = document.getElementById("issues")!;
  const list = document.getElementById("issues-list")!;
  list.replaceChildren();
  const sorted = [...r.issues].sort(
    (a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]
  );
  issuesSection.querySelector("h2")!.textContent = `検出された問題（${sorted.length}件）`;

  if (sorted.length === 0) {
    list.append(el("p", "no-issues", "検出された問題はありません"));
  }
  for (const issue of sorted) {
    const card = el("details", `issue sev-${issue.severity}`);
    const head = el("summary");
    head.append(
      el("span", `sev-badge sev-badge-${issue.severity}`, SEV_LABEL[issue.severity]),
      el("span", "issue-title", issue.issue)
    );
    card.append(head);

    const body = el("div", "issue-body");
    body.append(
      field("根拠", issue.evidence),
      field("重要な理由", issue.why_it_matters),
      field("改善方法", issue.recommendation)
    );
    if (issue.automatically_fixable) {
      body.append(el("p", "fixable-note", "✓ この問題は生成コードで自動修正済みです"));
    } else {
      body.append(el("p", "meta", `カテゴリ: ${CAT_LABEL[issue.category] ?? issue.category}`));
    }
    card.append(body);
    list.append(card);
  }

  // ===== Schema + JSON-LD =====
  const schemaBody = document.getElementById("schema-body")!;
  schemaBody.replaceChildren();
  if (r.recommendedSchema.length) {
    schemaBody.append(el("p", undefined, `推奨Schema: ${r.recommendedSchema.join(", ")}`));
  }
  const code = document.querySelector<HTMLElement>("#jsonld-code code")!;
  code.textContent = r.jsonLd ? JSON.stringify(r.jsonLd, null, 2) : "(生成なし)";

  // ===== 生成HTML =====
  const preview = document.getElementById("html-preview") as HTMLIFrameElement;
  preview.srcdoc = r.improvedHtml ?? "";
  document.querySelector<HTMLElement>("#html-code code")!.textContent =
    r.improvedHtml ?? "(生成なし)";
  document.querySelector<HTMLElement>("#html-diff code")!.textContent =
    r.htmlDiff ?? "(差分なし)";

  // ===== Before / After: 変化したチェック + 変更一覧 =====
  const impTable = document.getElementById("improvements-table")!;
  impTable.replaceChildren();

  const afterById = new Map((r.afterRules ?? []).map((x) => [x.id, x]));
  const changed = r.rules
    .map((before) => ({ before, after: afterById.get(before.id) }))
    .filter(
      (x): x is { before: RuleResult; after: RuleResult } =>
        x.after !== undefined && x.after.status !== x.before.status
    );

  if (changed.length > 0) {
    impTable.append(
      el("p", "ba-lead", `改善コードを適用すると ${changed.length} 件のチェックが改善されます`)
    );
    const diffList = el("div", "ba-diff");
    for (const { before, after } of changed) {
      const rowEl = el("div", "ba-diff-row");
      rowEl.append(
        el("span", `st st-${before.status}`, statusIcon(before.status)),
        el("span", "st-arrow", "→"),
        el("span", `st st-${after.status}`, statusIcon(after.status)),
        el("span", "st-name", before.id),
        el("span", "st-ev", before.evidence)
      );
      diffList.append(rowEl);
    }
    impTable.append(diffList);
  } else {
    impTable.append(
      el("p", "ba-lead", "自動修正で変化するチェックはありません")
    );
  }

  if (r.improvements.length > 0) {
    impTable.append(el("h3", "ba-sub", "適用・推奨される変更の内訳"));
  }
  if (r.improvements.length === 0 && changed.length === 0) {
    impTable.append(el("p", undefined, "改善提案はありません"));
  } else if (r.improvements.length > 0) {
    const t = el("table");
    const h = el("thead");
    const labels = ["変更項目", "変更理由", "期待される効果"];
    h.append(row("th", labels));
    t.append(h);
    const b = el("tbody");
    for (const i of r.improvements) {
      const tr = el("tr");
      [i.change, i.reason, i.effect].forEach((v, idx) => {
        const td = el("td", undefined, v);
        td.dataset.label = labels[idx];
        tr.append(td);
      });
      b.append(tr);
    }
    t.append(b);
    impTable.append(t);
  }

  // ===== missing information =====
  const missingList = document.getElementById("missing-list")!;
  missingList.replaceChildren();
  document.getElementById("missing")!.hidden = r.missingInformation.length === 0;
  for (const m of r.missingInformation) {
    missingList.append(el("li", undefined, m));
  }

  // ===== warnings =====
  const warnList = document.getElementById("warnings-list")!;
  warnList.replaceChildren();
  document.getElementById("warnings")!.hidden = r.warnings.length === 0;
  for (const w of r.warnings) {
    warnList.append(el("li", undefined, w));
  }

  document.getElementById("result")!.hidden = false;
}

function sevCard(num: number, label: string, cls: string): HTMLElement {
  const card = el("div", `sev-card ${cls}`);
  card.append(el("b", undefined, String(num)), el("span", undefined, label));
  return card;
}

function catStat(icon: string, num: number, cls: string): HTMLElement {
  return el("span", `cat-stat cat-${cls}`, `${icon} ${num}`);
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
  div.append(
    el("span", "field-label", label),
    document.createTextNode(value)
  );
  return div;
}

function statusIcon(status: RuleResult["status"]): string {
  return status === "pass" ? "✓" : status === "warn" ? "△" : "×";
}

function ruleItem(rule: RuleResult): HTMLElement {
  return el(
    "li",
    `rule-${rule.status}`,
    `${statusIcon(rule.status)} ${rule.id} — ${rule.evidence}`
  );
}

export function showError(code: string, message: string): void {
  const box = document.getElementById("error-box")!;
  const messages: Record<string, string> = {
    invalid_url: "URLが正しくありません。https://から始まるURLを入力してください。",
    turnstile_failed: "認証に失敗しました。ページを再読み込みしてください。",
    turnstile_blocked: "ボット対策がブラウザの保護機能でブロックされています。Braveご利用の場合はShieldsをOFFにするか、別のブラウザでお試しください。",
    turnstile_pending: "認証を確認しています。数秒待ってから再度お試しください。",
    invalid_input: "入力が正しくありません。URLまたはHTMLソースを確認してください。",
    blocked_target: "このURLは解析対象にできません（内部アドレス等）。",
    waf_blocked:
      "対象サイトのセキュリティ制限（Cloudflare等のWAF・ボット対策）により自動取得できませんでした。「HTMLソースで診断」タブに切り替えました — ブラウザでページを開き「ページのソースを表示」からHTMLをコピーして貼り付けてください。",
    unsupported_content_type: "対象がHTMLページではありません。",
    payload_too_large: "ページが大きすぎます（2MB超）。",
    rate_limited: "1日の解析回数上限に達しました。明日（JST 0時以降）再度お試しください。",
    upstream_error: "対象サイトにアクセスできませんでした。Cloudflare等のセキュリティ設定（WAF・ボット対策）でブロックされている可能性があります。URLをご確認のうえ再試行するか、サイト管理者に当ツールのUser-Agent（GEOcheckBot）の許可をご依頼ください。",
    upstream_timeout: "対象サイトの応答がタイムアウトしました。サーバーが混雑しているか、海外IPからのアクセスを制限している可能性があります。時間をおいて再度お試しください。",
    internal_error: "内部エラーが発生しました。",
  };
  box.textContent = `${messages[code] ?? message} (${code})`;
  box.hidden = false;
}
