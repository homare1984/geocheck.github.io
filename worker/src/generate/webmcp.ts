// WebMCPコード生成（決定論的）:
// LLMが提案したツール名・説明を、ページから抽出したフォーム構造に
// 機械的に合成する。コードそのものはAIに書かせない（捏造防止）。
//
// - 宣言型: <form toolname tooldescription toolautosubmit toolparamdescription>
// - 命令型: document.modelContext.registerTool({name, description, inputSchema, execute})
// 参照: https://developer.chrome.com/docs/ai/webmcp (Chrome origin trial)

import { parseHTML } from "linkedom";
import type { FormFieldModel, FormModel, PageModel } from "../fetch/preprocess";

export interface WebmcpToolSpec {
  // null = フォームに紐づかないツール（registerTool のみで公開）
  form_index: number | null;
  name: string;
  description: string;
  autosubmit: boolean;
  // 副作用なしの読み取り専用ツール（annotations.readOnlyHint へ反映）
  read_only?: boolean;
}

export interface WebmcpCode {
  htmlCode: string | null;
  jsCode: string | null;
  actions: { name: string; description: string }[];
  specs: WebmcpToolSpec[];
}

function fieldToSchemaProperty(f: FormFieldModel): Record<string, unknown> {
  const prop: Record<string, unknown> = {};
  if (f.options.length > 0) {
    prop.type = "string";
    prop.enum = f.options;
  } else if (f.type === "checkbox") {
    prop.type = "boolean";
  } else if (f.type === "number" || f.type === "range") {
    prop.type = "number";
  } else {
    prop.type = "string";
  }
  const desc = f.paramDescription ?? f.label ?? f.name;
  if (desc) prop.description = desc;
  return prop;
}

function fallbackToolSpec(form: FormModel): WebmcpToolSpec {
  const base =
    form.action
      ?.split(/[/?#]/)
      .filter(Boolean)
      .pop()
      ?.replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase() || `form_action_${form.index}`;
  const label = form.submitLabel ?? `フォーム${form.index + 1}`;
  return {
    form_index: form.index,
    name: base.replace(/[^a-z0-9_]/g, "_"),
    description: `${label} を実行します`,
    autosubmit: false,
    // GETフォームは副作用なしの検索・絞り込みとみなす
    read_only: (form.method ?? "").toLowerCase() === "get",
  };
}

// フォーム要素に宣言型属性（toolname/tooldescription/toolautosubmit/toolparamdescription）を付与
function annotateFormElement(
  form: {
    setAttribute(n: string, v: string): void;
    querySelectorAll(s: string): ArrayLike<unknown>;
  },
  model: FormModel | undefined,
  spec: WebmcpToolSpec
): void {
  form.setAttribute("toolname", spec.name);
  form.setAttribute("tooldescription", spec.description);
  if (spec.autosubmit) form.setAttribute("toolautosubmit", "");
  // ラベルもtoolparamdescriptionも無い入力欄には説明を補う（空属性は付けない）
  const ctls = Array.from(form.querySelectorAll("input,select,textarea")).filter(
    (c) =>
      !["submit", "button", "reset", "hidden", "password", "file"].includes(
        (
          (c as { getAttribute(n: string): string | null }).getAttribute(
            "type"
          ) ?? "text"
        ).toLowerCase()
      )
  ) as {
    getAttribute(n: string): string | null;
    setAttribute(n: string, v: string): void;
  }[];
  for (const [j, ctl] of ctls.entries()) {
    const modelField = model?.fields[j];
    if (
      modelField &&
      !modelField.label &&
      !ctl.getAttribute("toolparamdescription") &&
      modelField.name
    ) {
      ctl.setAttribute(
        "toolparamdescription",
        modelField.name.replace(/[_-]+/g, " ")
      );
    }
  }
}

// 宣言型: 既存フォームに toolname/tooldescription/toolparamdescription を付与したHTML
export function buildWebmcpHtml(
  page: PageModel,
  tools: WebmcpToolSpec[]
): string | null {
  if (page.forms.length === 0) return null;
  const { document } = parseHTML(page.originalHtml);
  const forms = [...document.querySelectorAll("form")];
  const byIndex = new Map(
    tools.filter((t) => t.form_index !== null).map((t) => [t.form_index, t])
  );
  const snippets: string[] = [];
  for (const [i, form] of forms.entries()) {
    const spec = byIndex.get(i) ?? fallbackToolSpec(page.forms[i]);
    annotateFormElement(form, page.forms[i], spec);
    snippets.push(`<!-- フォーム${i + 1}: ${spec.name} -->\n${form.outerHTML}`);
  }
  return snippets.length ? snippets.join("\n\n") : null;
}

// 命令型: document.modelContext.registerTool の JS（inputSchemaはフォーム構造から合成）
export function buildWebmcpJs(
  page: PageModel,
  tools: WebmcpToolSpec[]
): string | null {
  const jsOnlyTools = tools.filter((t) => t.form_index === null);
  if (page.forms.length === 0 && !page.registerToolFound && jsOnlyTools.length === 0)
    return null;
  const byIndex = new Map(tools.map((t) => [t.form_index, t]));
  const blocks: string[] = [];

  for (const form of page.forms) {
    const spec = byIndex.get(form.index) ?? fallbackToolSpec(form);
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const f of form.fields) {
      if (!f.name) continue;
      properties[f.name] = fieldToSchemaProperty(f);
      if (f.required) required.push(f.name);
    }
    const inputSchema: Record<string, unknown> = {
      type: "object",
      properties,
    };
    if (required.length) inputSchema.required = required;

    const selector = form.id
      ? `document.getElementById(${JSON.stringify(form.id)})`
      : `document.querySelectorAll("form")[${form.index}]`;
    const fills = form.fields
      .filter((f) => f.name)
      .map(
        (f) =>
          `    if (${JSON.stringify(f.name)} in input) { const el = form.elements[${JSON.stringify(f.name)}]; if (el) el.value = input[${JSON.stringify(f.name)}]; }`
      )
      .join("\n");
    // GETフォーム（検索・絞り込み）は読み取り専用として明示
    const readOnly = spec.read_only || (form.method ?? "").toLowerCase() === "get";

    blocks.push(`// ${spec.description}
await document.modelContext.registerTool({
  name: ${JSON.stringify(spec.name)},
  description: ${JSON.stringify(spec.description)},
  inputSchema: ${JSON.stringify(inputSchema, null, 4).replace(/\n/g, "\n  ")},${readOnly ? "\n  annotations: { readOnlyHint: true }," : ""}
  execute: async (input) => {
    const form = ${selector};
    if (!form) return "フォームが見つかりません";
${fills}
    ${spec.autosubmit ? "form.requestSubmit();" : "// toolautosubmit なし: 入力内容をユーザーが確認して送信します"}
    return ${JSON.stringify(`${spec.name} を実行しました`)};
  },
});`);
  }

  // フォームに紐づかないツール（検索実行・CTA・ダウンロード等）
  for (const spec of jsOnlyTools) {
    const inputSchema = { type: "object", properties: {} };
    blocks.push(`// ${spec.description}
await document.modelContext.registerTool({
  name: ${JSON.stringify(spec.name)},
  description: ${JSON.stringify(spec.description)},
  inputSchema: ${JSON.stringify(inputSchema, null, 4).replace(/\n/g, "\n  ")},${spec.read_only ? "\n  annotations: { readOnlyHint: true }," : ""}
  execute: async (input, { signal }) => {
    // TODO: このツールが起動するページ内機能（ボタン・リンク・JS処理・fetch等）を実装してください
    // fetch に signal を渡すとエージェント側の中断に連動できます: fetch(url, { signal })
    return ${JSON.stringify(`${spec.name} を実行しました`)};
  },
});`);
  }

  if (page.registerToolFound && blocks.length === 0) {
    return "// registerTool() が既に実装されています（宣言型フォームはありません）";
  }
  if (!blocks.length) return null;
  // WebMCP未対応ブラウザでは document.modelContext が undefined になり
  // registerTool 呼び出しがTypeErrorになるため、機能検出でガードする
  const body = blocks
    .join("\n\n")
    .split("\n")
    .map((l) => (l ? `  ${l}` : l))
    .join("\n");
  return `// WebMCP未対応ブラウザではツール登録をスキップ\nif ("modelContext" in document) {\n${body}\n}`;
}

export function buildWebmcpCode(
  page: PageModel,
  tools: WebmcpToolSpec[]
): WebmcpCode {
  const rawSpecs =
    tools.length > 0
      ? tools
      : page.forms.map((f) => fallbackToolSpec(f));

  // toolnameは一意でなければならないため、同名は連番で区別する
  const nameCount = new Map<string, number>();
  const specs = rawSpecs.map((t) => {
    const c = (nameCount.get(t.name) ?? 0) + 1;
    nameCount.set(t.name, c);
    return c > 1 ? { ...t, name: `${t.name}_${c}` } : t;
  });

  // アクションチップ: 同一説明のツール（ヘッダー/フッターの同一検索フォーム等）は1つに統合
  const actionMap = new Map<string, { name: string; description: string }>();
  for (const t of specs) {
    const merged = actionMap.get(t.description);
    if (merged) merged.name += `, ${t.name}`;
    else actionMap.set(t.description, { name: t.name, description: t.description });
  }
  const actions = [...actionMap.values()];

  return {
    htmlCode: buildWebmcpHtml(page, specs),
    jsCode: buildWebmcpJs(page, specs),
    actions,
    specs,
  };
}

// 改善HTMLにWebMCP対応を統合:
// フォームへ宣言型属性を付与し、registerToolのJSを</body>直前に注入した完成版を返す。
// スニペットとしての2コードブロックとは別に「既存コードに修正を入れた完成形」を提供する。
export function injectWebmcp(
  html: string,
  forms: FormModel[],
  specs: WebmcpToolSpec[],
  jsCode: string | null
): string {
  const hasForms = forms.length > 0;
  if (!hasForms && !jsCode) return html;
  const { document } = parseHTML(html);
  const formEls = [...document.querySelectorAll("form")];
  const byIndex = new Map(
    specs.filter((t) => t.form_index !== null).map((t) => [t.form_index, t])
  );
  for (const [i, form] of formEls.entries()) {
    const spec = byIndex.get(i) ?? fallbackToolSpec(forms[i]);
    annotateFormElement(form, forms[i], spec);
  }
  if (jsCode) {
    const script = document.createElement("script");
    // 生成JSはtop-level awaitを使うためmodule必須
    script.setAttribute("type", "module");
    script.textContent = `\n// WebMCP: AIエージェント向けツール公開\n${jsCode}\n`;
    document.body.appendChild(script);
  }
  return document.toString();
}
