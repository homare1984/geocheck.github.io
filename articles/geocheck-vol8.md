---
title: "AIが勝手にフォームを埋めにくる — registerTool実装パターン集"
emoji: "🔧"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: true
published_at: 2026-12-05
---

:::message
本記事は [GEOcheck](https://geocheck.tech/column/vol8.html) の転載です。
:::

WebMCPの命令型API `document.modelContext.registerTool()` は、サイトの任意の操作をAIエージェントに「ツール」として公開する正規ルートです（[vol.5参照](https://geocheck.tech/column/vol5.html)）。今回は、実装者がそのまま使える4つの実装パターンと、実際に動いている事例・各社の対応状況をまとめます。

    
## 基本形：機能検出＋ツール登録

    
未対応ブラウザでは `document.modelContext` 自体が存在せず、そのまま呼ぶとTypeErrorになります。必ず機能検出でガードしてください。

    
```
if ("modelContext" in document) {
  await document.modelContext.registerTool({
    name: "my_tool",                    // snake_case・一意・用途が分かる名前
    description: "何をするツールか（エージェントが使い分けを判断する説明文）",
    inputSchema: { type: "object", properties: {} },
    execute: async (input, { signal }) => {
      return "実行結果を示す文字列";
    },
  });
}
```

    

      - `name` / `description` はエージェントが「いつ・どう使うか」を判断する唯一の情報。用途・副作用を正直に書く

      - `inputSchema` はJSON Schema。エージェントが渡すべき引数を宣言する（ただし強制ではないので `execute` 内で再検証する — [vol.6参照](https://geocheck.tech/column/vol6.html)）

      - 副作用のないツールには `annotations: { readOnlyHint: true }` を付ける

    

    
## パターン1：検索ツール

    
サイト内検索・一覧取得は最も典型的な読み取り系ツールです。`readOnlyHint: true` を付け、エージェント側の中断に連動できるよう `signal` を `fetch` に渡します。

    
```
await document.modelContext.registerTool({
  name: "search_products",
  description: "キーワードでサイト内の商品を検索し、結果一覧を返します。",
  inputSchema: {
    type: "object",
    properties: {
      q: { type: "string", description: "検索キーワード" },
    },
    required: ["q"],
  },
  annotations: { readOnlyHint: true },
  execute: async ({ q }, { signal }) => {
    const res = await fetch(`/search?q=${encodeURIComponent(q)}`, { signal });
    if (!res.ok) throw new Error(`検索に失敗: ${res.status}`);
    return JSON.stringify(await res.json());
  },
});
```

    
## パターン2：フォーム入力代行

    
最も実用性が高いのが「入力まで代行、送信はユーザー確認」のパターンです。`form.elements` に値を流し込み、`requestSubmit()` は呼びません（`toolautosubmit`を付けないのと同じ思想）。

    
```
await document.modelContext.registerTool({
  name: "contact_request",
  description: "お問い合わせフォームに入力します。送信はユーザーの確認後に行います。",
  inputSchema: {
    type: "object",
    properties: {
      name:  { type: "string", description: "お名前" },
      email: { type: "string", description: "メールアドレス" },
      body:  { type: "string", description: "お問い合わせ内容" },
    },
    required: ["name", "email", "body"],
  },
  execute: async (input) => {
    const form = document.getElementById("contact-form");
    if (!form) return "フォームが見つかりません";
    for (const key of ["name", "email", "body"]) {
      const el = form.elements[key];
      if (el && key in input) el.value = input[key];
    }
    // requestSubmit() は呼ばない：送信はユーザーが確認して行う
    return "フォームに入力しました。内容を確認して送信してください";
  },
});
```

    
## パターン3：状態参照ツール

    
「今のカート内容」「表示中の案件一覧」など、ページ状態を取得する読み取りツールを併設すると、エージェントは状況を把握してから操作でき、精度が上がります。

    
```
await document.modelContext.registerTool({
  name: "get_cart_items",
  description: "現在のショッピングカートに入っている商品一覧を取得します。",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  execute: async () => JSON.stringify(getCartItems()),
});
```

    
## パターン4：SPA・動的UIでの登録解除

    
SPAでは画面遷移に合わせてツールを出し分けたい場合、第2引数に `AbortController` の `signal` を渡し、不要になった時点で `abort()` します。

    
```
const controller = new AbortController();
await document.modelContext.registerTool(tool, {
  signal: controller.signal,
});
// ページ遷移・アンマウント時に解除
controller.abort();
```

    
## 事例と各社の動き

    
「実験仕様」と侮るなかれ — エージェント側の実装はすでに始まっています。

    

      - **OpenAI**：ChatGPTのデスクトップアプリ内蔵ブラウザで、WebMCP準拠のツールを「**Site tools**」として実装済み。ChatGPT WorkやCodexがページのツールを発見して呼び出せます（アドレスバーの「Site tools」から確認可能）。OpenAIは「WebMCP Challenge」という実装コンテストも開催しており、採用を後押ししています。

      - **Google × Microsoft**：WebMCPは両社エンジニアの共同提案で、W3CのWeb Machine Learning Community Groupで仕様化が進行中。Chromeではorigin trialとして動作し、公式の予約デモ（appointment booking demo）が公開されています。

      - **Anthropic**：MCP（Model Context Protocol）の生みの親で、WebMCPはそのブラウザ版と位置づけられます。ただしClaude for Chromeは現状「指示すればツールを実行できるが、自動でのツール検出は未対応」と報告されています。

      - **当サイト**：このGEOcheck自体も`registerTool`で診断ツールを公開しています（dogfooding）。対応エージェントから「analyze_website」ツールとして呼び出せます。

    

    
つまり「対応しても呼ぶ相手がいない」時代はもう終わりつつあります。先にツールを公開したサイトが、エージェント経由の操作導線を先に確保できます。自社サイトにどんなツールを公開すべきかは、GEOcheckの診断がLLMによる提案付きで教えてくれます。
