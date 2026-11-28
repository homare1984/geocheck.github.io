import { analyze, sendSurvey, ApiRequestError } from "./api";
import { renderResult, showError } from "./ui/render";

declare const turnstile:
  | { render(el: HTMLElement, opts: Record<string, unknown>): string; getResponse(id?: string): string }
  | undefined;

const form = document.getElementById("analyze-form") as HTMLFormElement;
const urlInput = document.getElementById("url-input") as HTMLInputElement;
const btn = document.getElementById("analyze-btn") as HTMLButtonElement;
const loading = document.getElementById("loading")!;
const loadingStep = document.getElementById("loading-step")!;
const errorBox = document.getElementById("error-box")!;

// Turnstile: 未設定時はCloudflareのテスト用サイトキー（常にpass）を使用
const SITEKEY =
  import.meta.env.VITE_TURNSTILE_SITEKEY || "1x00000000000000000000AA";

let widgetId: string | undefined;
function initTurnstile(): void {
  const w = document.getElementById("turnstile-widget");
  if (typeof turnstile !== "undefined" && w) {
    try {
      widgetId = turnstile.render(w, { sitekey: SITEKEY });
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
  errorBox.hidden = true;
  document.getElementById("result")!.hidden = true;
  btn.disabled = true;
  loading.hidden = false;

  let stepIdx = 0;
  loadingStep.textContent = steps[0];
  const timer = setInterval(() => {
    stepIdx = Math.min(stepIdx + 1, steps.length - 1);
    loadingStep.textContent = steps[stepIdx];
  }, 3000);

  try {
    const token =
      typeof turnstile !== "undefined" && widgetId !== undefined
        ? turnstile.getResponse(widgetId)
        : "dev-no-widget";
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

for (const answer of ["yes", "no"] as const) {
  document.getElementById(`survey-${answer}`)!.addEventListener("click", async () => {
    await sendSurvey(answer);
    document.getElementById("survey-yes")!.setAttribute("disabled", "true");
    document.getElementById("survey-no")!.setAttribute("disabled", "true");
    document.getElementById("survey-thanks")!.hidden = false;
  });
}
