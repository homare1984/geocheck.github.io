---
title: "サイトをMCPサーバ化する — Cloudflare WorkersでAIエージェントにツールを公開した実装録"
emoji: "🤖"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: true
published_at: 2026-12-19
---

:::message
本記事は [GEOcheck](https://geocheck.tech/column/vol11.html) の転載です。
:::

このコラムではこれまで、ブラウザ内でサイトをツール化するWebMCP（宣言型API＋registerTool）を扱ってきました。今回はその対になる話 — **サイトの機能をネットワーク経由のMCPサーバとして公開する**実装です。GEOcheckは実際に解析APIを `POST /mcp` として公開し、Claude Codeなどのエージェントから「analyze_website」ツールとして呼べる状態にしています。使用したのはCloudflare Workers + Hono。実装した全ノウハウを公開します。

    
## WebMCPとMCPサーバは何が違うのか

    
同じ「サイトをツール化」でも、実現する場所が違います。

    

      - **WebMCP（宣言型API / registerTool）**：エージェントがサイトを**ブラウザ内で操作**するときの契約。フォームやJSの関数をツールとして宣言する。エージェントはページを開いて初めてツールを発見する

      - **MCPサーバ**：エージェントが**ネットワーク経由で直接呼ぶ**ツール。エンドポイントのURLさえ知っていれば、ブラウザでページを開かなくても呼べる。JSON-RPC 2.0で会話する

    

    
GEOcheckの例で言うと、WebMCPは「geocheck.techのページ上で診断フォームをツール化する」、MCPサーバは「geo-analyzer.workers.devの/mcpにPOSTすれば、どこからでも解析が呼べる」。両方実装すると、ブラウザ経由でもAPI経由でも同じ解析機能を提供できます。WebMCPに対応しないエージェント（Cursor・Claude Code・ChatGPT等）にも届くのがMCPサーバの強みです。

    
## JSON-RPC 2.0の最小実装

    
MCPはJSON-RPC 2.0をStreamable HTTP上で話します。最低限必要なのはこの4メソッドだけです。

    

      - `initialize`：ハンドシェイク。プロトコルバージョン・サーバ情報・capabilities（何ができるか）を返す

      - `ping`：生存確認。空のresultを返すだけ

      - `tools/list`：公開ツールの一覧（名前・説明・inputSchema）を返す

      - `tools/call`：ツール実行。引数を受けて結果をcontent[]で返す

    

    
加えて、**通知（idフィールドがないリクエスト）は202を返す**というだけのルール。これだけでClaude Codeなどが「MCPサーバ」として認識します。セッション管理も不要なステートレス実装で成立します。

    
## 実際のコード（Workers + Hono）

    
実際に運用中のコードを抜粋します。まずツール定義 — inputSchemaとannotationsが重要です。

    
```
const TOOLS = [{
  name: "analyze_website",
  description:
    "Analyze a website for GEO (AI-search citability) and " +
    "WebMCP (AI-agent operability) readiness. Returns scores, " +
    "detected issues, and auto-generated improvement code.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "URL of the page to analyze" },
      html: { type: "string", description: "Raw HTML to analyze instead" },
      refresh: { type: "boolean", description: "Bypass result cache" },
    },
  },
  annotations: { readOnlyHint: true },  // ← 読み取り専用を宣言
}];
```

    
エンドポイントはHonoのハンドラでJSON-RPCをディスパッチします。

    
```
export async function handleMcp(c: Context) {
  let req = await c.req.json();

  // 通知（idなし）は202で受理して終わり
  if (req.id === undefined || req.id === null) return c.body(null, 202);

  switch (req.method) {
    case "initialize":
      return c.json(rpcResult(req.id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "geocheck", version: "1.0.0" },
        instructions: "Call analyze_website with a URL or raw HTML.",
      }));
    case "ping":
      return c.json(rpcResult(req.id, {}));
    case "tools/list":
      return c.json(rpcResult(req.id, { tools: TOOLS }));
    case "tools/call": {
      // ツール実行（下記sec4でクォータチェックを挟む）
      const result = await runAnalysis(env, args);
      return c.json(rpcResult(req.id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      }));
    }
    default:
      return c.json(rpcError(req.id, -32601, `method not found`));
  }
}
```

    
Workerのルーティングに `app.post("/mcp", handleMcp)` を足すだけで公開完了です。既存の解析パイプライン（runAnalysis）はそのまま共有 — UI用の /api/analyze とMCPで同じ処理を使い回せるのが、この設計の一番の利点です。

    
## 認証なし公開を可能にする防御設計

    
ツールを全世界に公開する場合、コストとセキュリティの対策は必須です。GEOcheckのMCPサーバではこの3層を敷いています。

    

      - **専用の日次クォータ**：MCP経由の呼び出しはサイトUIのIP制限とは別系統で、`quota:mcp:` のKVカウンタで日次30回に制限。超えたらJSON-RPCの-32000エラーをHTTP 429で返します。LLM呼び出しコストを「日30回」にキャップできるので、DoS的な連打でも被害が止まります。

      - **readOnlyHintで読み取り専用を宣言**：エージェントに「このツールは副作用なし」を伝えるメタ情報。危険操作と読み取りを区別し、エージェント側の自動実行許可判定を通りやすくします。

      - **エラーをresult内で返す**：解析失敗（取得不能・解析エラー）はHTTPエラーではなく、`{ content: [...], isError: true }` としてJSON-RPC resultで返します。エージェントは「失敗した理由」を読んで次の行動を取れるので、429/4xxをそのまま投げるより親切です。

    

    
ツールが書き込み系（予約・送信など）なら、これに加えてOAuth等の認証が必須になります。今回は「解析するだけ」のツールなので、クォータ＋readOnlyHintの組み合わせで済ませられました。

    
## エージェントからの接続

    
Claude CodeからはURLを登録するだけでツールが見えます。

    
```
claude mcp add --transport http geocheck https://geo-analyzer.homare1984.workers.dev/mcp
```

    
登録後、Claude Codeから「https://example.com を診断して」と言うだけで `analyze_website` が呼ばれ、スコアと改善コードが返ります。接続を試したい場合は上記URLに直接POSTしても動きます — `{"jsonrpc":"2.0","id":1,"method":"tools/list"}` を送ればツール定義が返ってきます。

    
## 公開してわかったこと

    

      - **実装は思ったより薄い** — 「MCPサーバ」というと重厚そうですが、POST 1本・switch 4ケースで成立します。Workersの無料枠で十分回ります

      - **dogfoodingとしての効果が大きい** — 「自社サイトの解析をAIエージェントから呼べる」というのは、GEOcheckの製品価値そのものの実証になっています

      - **descriptionの質が呼ばれやすさを決める** — エージェントはdescriptionを読んで「このツールを使うべきか」を判断します。何を返すか・どんな入力を取るかを具体的に書くと呼ばれやすくなります

      - **クォータは「上限を決めて公開」が正解** — 認証なしの公開APIに枠を設けた設計にしておくと、悪用されても被害が上限内に留まり、安心して公開を維持できます

    

    
WebMCPが「エージェントがサイトに来たとき」への対応だとしたら、MCPサーバは「サイトがエージェントに出向く」仕組みです。両方あると、サイトの機能がエージェント経由の流入の両面をカバーできます。実装コストは想像よりずっと低いので、ツールとして公開できる機能があるサービスは試す価値があります。
