import { analyze, ApiRequestError } from "./api";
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
  setTimeout(() => urlInput.focus(), 500);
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

let lastHtml = "";
let lastJsonLd = "";

const steps = ["取得中…", "解析中…", "診断中…", "コード生成中…"];
form.addEventListener("submit", async (e) => {
  e.preventDefault();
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
    loading.hidden = true;
    showError("turnstile_pending", "");
    return;
  }

  btn.disabled = true;
  loading.hidden = false;

  let stepIdx = 0;
  loadingStep.textContent = steps[0];
  const timer = setInterval(() => {
    stepIdx = Math.min(stepIdx + 1, steps.length - 1);
    loadingStep.textContent = steps[stepIdx];
  }, 3000);

  try {
    const result = await analyze(urlInput.value.trim(), token);
    renderResult(result);
    lastHtml = result.improvedHtml ?? "";
    lastJsonLd = result.jsonLd ? JSON.stringify(result.jsonLd, null, 2) : "";
  } catch (err) {
    if (err instanceof ApiRequestError) showError(err.code, err.message);
    else showError("internal_error", String(err));
  } finally {
    clearInterval(timer);
    loading.hidden = true;
    btn.disabled = false;
  }
});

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
document.getElementById("download-html")!.addEventListener("click", () => {
  const blob = new Blob([lastHtml], { type: "text/html" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "improved.html";
  a.click();
  URL.revokeObjectURL(a.href);
});


