import { describe, it, expect } from "vitest";
import { preprocess, sanitizePastedHtml } from "../src/fetch/preprocess";
import { webmcpRules } from "../src/rules/webmcp";
import { buildWebmcpCode, injectWebmcp } from "../src/generate/webmcp";

const URL_ = "https://example.com/contact";

const plainForm = `<!DOCTYPE html><html><head><title>contact</title></head><body>
<form id="contact" action="/contact" method="post">
  <label for="n">お名前</label><input id="n" name="name" type="text">
  <input name="email" type="email">
  <button type="submit">送信</button>
</form></body></html>`;

const webmcpForm = `<!DOCTYPE html><html><head><title>contact</title></head><body>
<form id="contact" action="/contact" method="post"
      toolname="submit_contact" tooldescription="お問い合わせを送信する" toolautosubmit>
  <label for="n">お名前</label><input id="n" name="name" type="text" toolparamdescription="お問い合わせ者の氏名">
  <button type="submit">送信</button>
</form>
<script>document.modelContext.registerTool({name:"x",description:"y",inputSchema:{},execute(){return "ok"}})</script>
</body></html>`;

const noForm = `<!DOCTYPE html><html><head><title>x</title></head><body><p>hello</p></body></html>`;

const ruleById = (page: ReturnType<typeof preprocess>, id: string) =>
  webmcpRules(page).find((r) => r.id === id)!;

describe("preprocess: フォーム抽出", () => {
  it("form属性・フィールド・送信ボタンを抽出する", () => {
    const page = preprocess(plainForm, URL_);
    expect(page.forms.length).toBe(1);
    const f = page.forms[0];
    expect(f.action).toContain("/contact");
    expect(f.method).toBe("post");
    expect(f.fields.map((x) => x.name)).toEqual(["name", "email"]);
    expect(f.fields[0].label).toBe("お名前");
    expect(f.submitLabel).toBe("送信");
  });

  it("toolname/tooldescription/toolautosubmitを検出する", () => {
    const page = preprocess(webmcpForm, URL_);
    const f = page.forms[0];
    expect(f.toolname).toBe("submit_contact");
    expect(f.tooldescription).toContain("問い合わせ");
    expect(f.toolautosubmit).toBe(true);
    expect(f.fields[0].paramDescription).toContain("氏名");
  });

  it("script内のregisterToolを検出する", () => {
    const page = preprocess(webmcpForm, URL_);
    expect(page.registerToolFound).toBe(true);
    const page2 = preprocess(plainForm, URL_);
    expect(page2.registerToolFound).toBe(false);
  });
});

describe("sanitizePastedHtml", () => {
  it("script/style/svgを除去しフォーム構造を保持する", () => {
    const dirty = `<html><head><style>body{color:red}</style></head><body>
      <script>alert(1)</script><svg><circle/></svg>
      <form action="/x" method="post"><input name="q"><button>go</button></form>
      <img src="data:image/png;base64,AAAA">
      </body></html>`;
    const clean = sanitizePastedHtml(dirty);
    expect(clean).not.toContain("alert(1)");
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("<svg");
    expect(clean).not.toContain("data:image");
    const page = preprocess(clean, URL_);
    expect(page.forms.length).toBe(1);
    expect(page.forms[0].fields[0].name).toBe("q");
  });
});

describe("webmcpRules", () => {
  it("未対応フォーム: declarative_tools/imperative が fail", () => {
    const page = preprocess(plainForm, URL_);
    const rules = webmcpRules(page);
    expect(rules.every((r) => r.category === "agent_readiness")).toBe(true);
    expect(ruleById(page, "agent.forms").status).toBe("pass");
    expect(ruleById(page, "agent.declarative_tools").status).toBe("fail");
    expect(ruleById(page, "agent.imperative").status).toBe("fail");
    expect(ruleById(page, "agent.field_names").status).toBe("pass");
  });

  it("WebMCP対応フォーム: declarative/imperative/autosubmit が pass", () => {
    const page = preprocess(webmcpForm, URL_);
    expect(ruleById(page, "agent.declarative_tools").status).toBe("pass");
    expect(ruleById(page, "agent.imperative").status).toBe("pass");
    expect(ruleById(page, "agent.autosubmit").status).toBe("pass");
    expect(ruleById(page, "agent.field_descriptions").status).toBe("pass");
  });

  it("フォームなし: agent.forms が warn（registerToolで代替可能なためfailではない）", () => {
    const page = preprocess(noForm, URL_);
    expect(ruleById(page, "agent.forms").status).toBe("warn");
    expect(ruleById(page, "agent.imperative").status).toBe("fail");
  });

  it("フォーム非依存ツール（form_index null）: JSのみ生成される", () => {
    const page = preprocess(noForm, URL_);
    const code = buildWebmcpCode(page, [
      { form_index: null, name: "download_catalog", description: "資料をダウンロードする", autosubmit: false },
    ]);
    expect(code.htmlCode).toBeNull();
    expect(code.jsCode).toContain("download_catalog");
    expect(code.actions[0].name).toBe("download_catalog");
  });
});

describe("buildWebmcpCode", () => {
  it("宣言型HTMLとregisterTool JSを生成する", () => {
    const page = preprocess(plainForm, URL_);
    const code = buildWebmcpCode(page, [
      { form_index: 0, name: "submit_contact", description: "お問い合わせ送信", autosubmit: true },
    ]);
    expect(code.htmlCode).toContain('toolname="submit_contact"');
    expect(code.htmlCode).toContain("tooldescription");
    expect(code.jsCode).toContain("document.modelContext.registerTool");
    expect(code.jsCode).toContain('"name"');
    expect(code.jsCode).toContain('"email"');
    expect(code.actions[0].name).toBe("submit_contact");
    // WebMCP未対応ブラウザでTypeErrorにならないよう機能検出でガードする
    expect(code.jsCode).toContain('"modelContext" in document');
    expect(code.jsCode).not.toContain("navigator.modelContext");
  });

  it("GETフォームは readOnlyHint、POSTフォームは付与しない", () => {
    const twoForms = `<!DOCTYPE html><html><head><title>x</title></head><body>
      <form action="/search" method="get"><input name="q"><button type="submit">検索</button></form>
      <form action="/contact" method="post"><input name="email"><button type="submit">送信</button></form>
      </body></html>`;
    const page = preprocess(twoForms, URL_);
    const code = buildWebmcpCode(page, []);
    // GET（検索）→ 読み取り専用、POST（送信）→ 副作用ありで注釈なし
    expect(code.specs[0].read_only).toBe(true);
    expect(code.specs[1].read_only).toBe(false);
    expect(code.jsCode!.match(/readOnlyHint: true/g)?.length).toBe(1);
  });

  it("LLMツール提案なしでもフォールバック名で生成する", () => {
    const page = preprocess(plainForm, URL_);
    const code = buildWebmcpCode(page, []);
    expect(code.htmlCode).toContain("toolname=");
    expect(code.jsCode).toContain("registerTool");
  });

  it("フォームなしはnullを返す", () => {
    const page = preprocess(noForm, URL_);
    const code = buildWebmcpCode(page, []);
    expect(code.htmlCode).toBeNull();
    expect(code.jsCode).toBeNull();
    expect(code.actions.length).toBe(0);
  });

  it("同名ツールは連番化され、アクションチップは説明が同一なら統合される", () => {
    const twoForms = `<!DOCTYPE html><html><head><title>x</title></head><body>
      <form action="/search"><input name="q"></form>
      <form action="/search"><input name="q"></form>
      </body></html>`;
    const page = preprocess(twoForms, URL_);
    const code = buildWebmcpCode(page, [
      { form_index: 0, name: "site_search", description: "検索する", autosubmit: false },
      { form_index: 1, name: "site_search", description: "検索する", autosubmit: false },
    ]);
    const names = code.specs.map((t) => t.name);
    expect(names).toEqual(["site_search", "site_search_2"]);
    // 説明が同一 → チップは1つ
    expect(code.actions.length).toBe(1);
    // HTML上のtoolnameはそれぞれ一意
    expect(code.htmlCode).toContain('toolname="site_search"');
    expect(code.htmlCode).toContain('toolname="site_search_2"');
  });
});

describe("injectWebmcp", () => {
  it("改善HTMLに宣言型属性とregisterToolスクリプトを統合する", () => {
    const page = preprocess(plainForm, URL_);
    const code = buildWebmcpCode(page, [
      { form_index: 0, name: "submit_contact", description: "お問い合わせ送信", autosubmit: false },
    ]);
    const improved = `<!DOCTYPE html><html><head><title>contact</title></head><body>
      <form id="contact" action="/contact" method="post">
      <input name="name"><button type="submit">送信</button></form>
      </body></html>`;
    const out = injectWebmcp(improved, page.forms, code.specs, code.jsCode);
    expect(out).toContain('toolname="submit_contact"');
    expect(out).toContain("tooldescription=");
    expect(out).toContain("document.modelContext.registerTool");
    expect(out).toContain('type="module"');
  });

  it("フォームもJSも無ければ元のHTMLをそのまま返す", () => {
    const out = injectWebmcp("<html><body>hi</body></html>", [], [], null);
    expect(out).toBe("<html><body>hi</body></html>");
  });
});
