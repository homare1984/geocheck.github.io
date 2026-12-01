import { analyze, ApiRequestError, type AnalyzeInput } from "./api";
import { renderResult, showError } from "./ui/render";

declare const turnstile:
  | {
      render(el: HTMLElement, opts: Record<string, unknown>): string;
      getResponse(id?: string): string;
      execute(id?: string): void;
      reset(id?: string): void;
    }
  | undefined;

const form = document.getElementById("analyze-form") as HTMLFormElement;
const urlInput = document.getElementById("url-input") as HTMLInputElement;
const htmlInput = document.getElementById("html-input") as HTMLTextAreaElement;
const htmlUrlInput = document.getElementById("html-url-input") as HTMLInputElement;
const formError = document.getElementById("form-error")!;
const btn = document.getElementById("analyze-btn") as HTMLButtonElement;
const loading = document.getElementById("loading")!;
const loadingStep = document.getElementById("loading-step")!;
const errorBox = document.getElementById("error-box")!;
const landing = document.getElementById("landing")!;
const report = document.getElementById("report")!;

function showReport(): void {
  landing.hidden = true;
  report.hidden = false;
  window.scrollTo({ top: 0 });
}
function showLanding(): void {
  report.hidden = true;
  landing.hidden = false;
  window.scrollTo({ top: 0 });
}
document.getElementById("back-to-landing")!.addEventListener("click", showLanding);
document.getElementById("report-cta-btn")!.addEventListener("click", () => {
  showLanding();
  scrollToForm();
});
const scrollToForm = (): void => {
  window.scrollTo({ top: 0, behavior: "smooth" });
  setTimeout(
    () => (activeTab === "url" ? urlInput : htmlInput).focus(),
    500
  );
};
document.getElementById("nav-cta")!.addEventListener("click", scrollToForm);
document.getElementById("cta-banner-btn")!.addEventListener("click", scrollToForm);
for (const b of document.querySelectorAll(".plan-cta-top")) {
  b.addEventListener("click", scrollToForm);
}
document.getElementById("brand-link")!.addEventListener("click", (e) => {
  e.preventDefault();
  showLanding();
});

// ===== 入力タブ（URL / HTMLソース） =====
const tabUrlBtn = document.getElementById("tab-url")!;
const tabHtmlBtn = document.getElementById("tab-html")!;
const paneUrl = document.getElementById("pane-url")!;
const paneHtml = document.getElementById("pane-html")!;
let activeTab: "url" | "html" = "url";

function switchInputTab(tab: "url" | "html"): void {
  activeTab = tab;
  tabUrlBtn.classList.toggle("active", tab === "url");
  tabHtmlBtn.classList.toggle("active", tab === "html");
  tabUrlBtn.setAttribute("aria-selected", String(tab === "url"));
  tabHtmlBtn.setAttribute("aria-selected", String(tab === "html"));
  paneUrl.hidden = tab !== "url";
  paneHtml.hidden = tab !== "html";
  formError.hidden = true;
}
tabUrlBtn.addEventListener("click", () => switchInputTab("url"));
tabHtmlBtn.addEventListener("click", () => switchInputTab("html"));

// HTMLファイルのドラッグ&ドロップ読み込み
htmlInput.addEventListener("dragover", (e) => e.preventDefault());
htmlInput.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (file.size > 1_500_000) {
    formError.textContent = "ファイルが大きすぎます（1.5MBまで）。HTMLソースを直接貼り付けてください。";
    formError.hidden = false;
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    htmlInput.value = String(reader.result ?? "");
  };
  reader.readAsText(file);
});

function showFormError(message: string): void {
  formError.textContent = message;
  formError.hidden = false;
}

// レポート表示中にフッターのページ内リンクを押した場合はlandingに戻してからスクロール
for (const a of document.querySelectorAll<HTMLAnchorElement>('.site-footer a[href^="#"]')) {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    const target = document.querySelector(a.getAttribute("href")!);
    showLanding();
    target?.scrollIntoView({ behavior: "smooth" });
  });
}

// スクロール出現アニメーション
const revealObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("revealed");
        revealObserver.unobserve(entry.target);
      }
    }
  },
  { threshold: 0.12 }
);
for (const el2 of document.querySelectorAll(".lp-section, .trusted, .cta-banner-wrap")) {
  el2.classList.add("reveal");
  revealObserver.observe(el2);
}

// Turnstile: 未設定時はCloudflareのテスト用サイトキー（常にpass）を使用
const SITEKEY =
  import.meta.env.VITE_TURNSTILE_SITEKEY || "1x00000000000000000000AA";

let widgetId: string | undefined;
function initTurnstile(): void {
  const w = document.getElementById("turnstile-widget");
  if (typeof turnstile !== "undefined" && w) {
    try {
      widgetId = turnstile.render(w, {
        sitekey: SITEKEY,
        execution: "execute",
      });
    } catch {
      widgetId = undefined;
    }
  }
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTurnstile);
} else {
  initTurnstile();
}

// WebMCP命令型API: 本サイト自体もエージェントからツールとして操作可能にする
// （Chrome origin trial の実験仕様。未対応環境ではmodelContext自体が存在しない）
const modelContext = (
  document as {
    modelContext?: {
      registerTool(tool: {
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
        execute(input: Record<string, unknown>): Promise<string>;
      }): Promise<unknown>;
    };
  }
).modelContext;
void modelContext
  ?.registerTool({
    name: "analyze_website",
    description:
      "サイトのAI検索対策（GEO）とAIエージェント対応（WebMCP）を診断し、スコアと改善コードを表示する",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "診断対象サイトのURL（https://〜）",
        },
      },
      required: ["url"],
    },
    execute: async (input: Record<string, unknown>) => {
      urlInput.value = String(input.url ?? "");
      form.requestSubmit();
      return "診断を開始しました";
    },
  })
  .catch(() => {});

let lastHtml = "";
let lastJsonLd = "";
let lastInput: AnalyzeInput | null = null;

const steps = ["取得中…", "解析中…", "診断中…", "コード生成中…"];
const reanalyzeBtn = document.getElementById("reanalyze-btn") as HTMLButtonElement;

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  formError.hidden = true;

  // 入力検証（タブに応じてpayloadを組み立てる）
  let input: AnalyzeInput;
  if (activeTab === "url") {
    const url = urlInput.value.trim();
    if (!/^https?:\/\/\S+$/.test(url)) {
      showFormError("https://から始まるURLを入力してください。");
      urlInput.focus();
      return;
    }
    input = { type: "url", url };
  } else {
    const html = htmlInput.value;
    if (!html.trim()) {
      showFormError("HTMLソースを貼り付けてください。");
      htmlInput.focus();
      return;
    }
    if (new TextEncoder().encode(html).length > 1_500_000) {
      showFormError("HTMLソースが上限（1.5MB）を超えています。");
      return;
    }
    const pageUrl = htmlUrlInput.value.trim();
    input = { type: "html", html, url: pageUrl || undefined };
  }

  lastInput = input;
  await executeAnalysis(input);
});

// 再診断: キャッシュをバイパスして最新データで解析し直す（クォータ消費）
reanalyzeBtn.addEventListener("click", async () => {
  if (!lastInput) return;
  await executeAnalysis({ ...lastInput, refresh: true });
});

async function executeAnalysis(input: AnalyzeInput): Promise<void> {
  showReport();
  errorBox.hidden = true;
  document.getElementById("result")!.hidden = true;

  if (typeof turnstile === "undefined") {
    showError("turnstile_blocked", "");
    return;
  }
  let token = "";
  if (widgetId !== undefined) {
    btn.disabled = true;
    reanalyzeBtn.disabled = true;
    loading.hidden = false;
    loadingStep.textContent = "認証確認中…";
    // トークンは使い切りのため毎回リセット→実行→発行待ち
    try {
      turnstile.reset(widgetId);
      turnstile.execute(widgetId);
    } catch {
      // noop: 既に実行中の場合がある
    }
    for (let i = 0; i < 40 && !token; i++) {
      await new Promise((r) => setTimeout(r, 250));
      token = turnstile.getResponse(widgetId);
    }
  }
  if (!token) {
    btn.disabled = false;
    reanalyzeBtn.disabled = false;
    loading.hidden = true;
    showError("turnstile_pending", "");
    return;
  }

  btn.disabled = true;
  reanalyzeBtn.disabled = true;
  loading.hidden = false;

  let stepIdx = 0;
  loadingStep.textContent = steps[0];
  const timer = setInterval(() => {
    stepIdx = Math.min(stepIdx + 1, steps.length - 1);
    loadingStep.textContent = steps[stepIdx];
  }, 3000);

  try {
    const result = await analyze(input, token);
    renderResult(result);
    lastHtml = result.improvedHtml ?? "";
    lastJsonLd = result.jsonLd ? JSON.stringify(result.jsonLd, null, 2) : "";
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === "waf_blocked") {
      // WAFブロック: HTML貼り付けタブへ自動誘導（入力済みURLを引き継ぐ）
      showLanding();
      switchInputTab("html");
      if (input.type === "url" && input.url) htmlUrlInput.value = input.url;
      showFormError(
        "対象サイトのセキュリティ制限（Cloudflare等）により自動取得できませんでした。ブラウザでページを開き「ページのソースを表示」からHTMLをコピーして貼り付けると、そのまま診断できます。"
      );
      scrollToForm();
    } else if (err instanceof ApiRequestError) {
      showError(err.code, err.message);
    } else {
      showError("internal_error", String(err));
    }
  } finally {
    clearInterval(timer);
    loading.hidden = true;
    btn.disabled = false;
    reanalyzeBtn.disabled = false;
  }
}

// タブ切替
for (const tab of document.querySelectorAll<HTMLElement>(".tab")) {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.tab;
    document.getElementById("html-preview")!.hidden = target !== "preview";
    document.getElementById("html-code")!.hidden = target !== "code";
    document.getElementById("html-diff")!.hidden = target !== "diff";
  });
}

document.getElementById("copy-jsonld")!.addEventListener("click", async (e) => {
  await navigator.clipboard.writeText(lastJsonLd);
  (e.target as HTMLElement).textContent = "Copied!";
});
document.getElementById("copy-html")!.addEventListener("click", async (e) => {
  await navigator.clipboard.writeText(lastHtml);
  (e.target as HTMLElement).textContent = "Copied!";
});
for (const [btnId, preId] of [
  ["copy-webmcp-html", "webmcp-html"],
  ["copy-webmcp-js", "webmcp-js"],
] as const) {
  document.getElementById(btnId)!.addEventListener("click", async (e) => {
    await navigator.clipboard.writeText(
      document.querySelector<HTMLElement>(`#${preId} code`)!.textContent ?? ""
    );
    (e.target as HTMLElement).textContent = "Copied!";
  });
}
document.getElementById("download-html")!.addEventListener("click", () => {
  const blob = new Blob([lastHtml], { type: "text/html" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "improved.html";
  a.click();
  URL.revokeObjectURL(a.href);
});


