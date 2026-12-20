// GEOcheck 軽量計測ビーコン（全ページ共通・依存なし）
// - AI流入検知: document.referrer が既知のAIサービスなら ai_referral（セッション1回）
// - CTAクリック: 主要ボタンのクリックを cta_click として送信
// 送信先は Workers Analytics Engine（クォータ・Turnstile対象外）
(function () {
  var API_BASE =
    location.hostname === "localhost" || location.hostname === "127.0.0.1"
      ? "http://localhost:8787"
      : "https://geo-analyzer.homare1984.workers.dev";

  function send(event, attr) {
    try {
      var payload = JSON.stringify({ event: event, attr: attr || "" });
      var blob = new Blob([payload], { type: "text/plain" });
      if (!navigator.sendBeacon(API_BASE + "/api/event", blob)) {
        fetch(API_BASE + "/api/event", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: payload,
          keepalive: true,
        }).catch(function () {});
      }
    } catch (e) {
      /* 計測失敗は無視 */
    }
  }

  // AIサービスからの流入（Search Console等では分離困難なため独自計測）
  var AI_HOSTS = [
    "chatgpt.com",
    "chat.openai.com",
    "perplexity.ai",
    "copilot.microsoft.com",
    "gemini.google.com",
    "claude.ai",
    "you.com",
    "grok.com",
    "x.ai",
  ];
  try {
    if (document.referrer && !sessionStorage.getItem("gc_ai_ref")) {
      var refHost = new URL(document.referrer).hostname;
      for (var i = 0; i < AI_HOSTS.length; i++) {
        var h = AI_HOSTS[i];
        if (refHost === h || refHost.endsWith("." + h)) {
          send("ai_referral", refHost + " -> " + location.pathname);
          sessionStorage.setItem("gc_ai_ref", "1");
          break;
        }
      }
    }
  } catch (e) {}

  // ページ閲覧（/partners等の新規ページ計測用。セッション・ページごとに1回）
  try {
    var pvKey = "gc_pv_" + location.pathname;
    if (!sessionStorage.getItem(pvKey)) {
      send("page_view", location.pathname);
      sessionStorage.setItem(pvKey, "1");
    }
  } catch (e) {}

  // 主要CTAのクリック計測
  var CTA_SELECTORS =
    "#analyze-btn, #reanalyze-btn, #nav-cta, .nav-cta, #cta-banner-btn, .cta-simple-btn, .plan-cta-top, #report-cta-btn, #partners-trial-btn, .article-cta a, .col-back";
  document.addEventListener(
    "click",
    function (e) {
      var t = e.target && e.target.closest ? e.target.closest(CTA_SELECTORS) : null;
      if (!t) return;
      send("cta_click", t.id || t.className.split(" ")[0] || t.tagName);
    },
    true
  );
})();
