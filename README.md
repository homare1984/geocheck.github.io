# GEOcheck

URLまたはHTMLソースを入力すると、**AI検索対策（GEO）＋ AIエージェント対策（WebMCP）** の観点で
**解析 → 問題検出 → 根拠提示 → 改善提案 → 実装可能なコード生成** を返すWebサービス。

https://geocheck.tech/

仕様書: `GEO.v2.1.md`（v3.0追補にWebMCPピボットの差分を記載）

## 主な機能

- **2つの入力方式**: URL直接取得 / HTMLソース貼り付け（Cloudflare等のWAFや未公開環境向け。D&D対応）
- **GEO診断**: 20項目以上のルールチェック＋LLM評価のハイブリッドスコア
- **Agent Readiness診断（WebMCP）**: `toolname`等の宣言型属性・`registerTool`実装・フォーム構造品質を検査
- **コード自動生成**: JSON-LD、改善済みHTML（WebMCP対応統合済み）、宣言型属性スニペット、`registerTool` JSを出力
- **WAFフォールバック**: 403/503・`cf-mitigated`検出時は `waf_blocked` を返し、フロントがHTML貼り付けタブへ自動遷移

## アーキテクチャ

```
GitHub Pages (web/, Vite + TS)
    ↓ POST /api/analyze {type:"url"|"html", url, html, turnstileToken}
Cloudflare Worker (worker/, Hono)
    ├ Turnstile検証 → バースト制限 → 日次クォータ(KV)
    ├ KVキャッシュ（url:正規化URL / html:sha256）
    ├ type=url: SSRFガード(DoH事前解決) → 対象取得 → WAF検出
    ├ type=html: 貼り付けHTMLをサニタイズ（script/style/svg除去・form構造保持）
    ├ 前処理(linkedom) → Rule Engine(決定論的, GEO + agent_readiness)
    ├ DeepSeek(JSON mode: 評価・type選定・ツール名提案のみ)
    ├ JSON-LD/改善HTML生成(決定論的)
    ├ WebMCP生成(決定論的): 宣言型属性 + registerTool JS → 改善HTMLへ統合注入
    └ Analytics Engine
```

重要: LLMはHTML/JSON-LD/WebMCPコード本文を生成しない。生成物はすべて決定論的変換。

## セットアップ

```bash
npm install
npx wrangler kv namespace create CACHE   # 出力されたidをwrangler.tomlに記入
npx wrangler secret put DEEPSEEK_API_KEY
npx wrangler secret put TURNSTILE_SECRET
```

ローカル開発:
```bash
npm run dev:worker   # Worker (TURNSTILE_SECRET未設定時はTurnstile検証スキップ)
npm run dev          # フロント (Vite)
```

ローカルの日次クォータ/キャッシュをリセットする場合:
```bash
sqlite3 .wrangler/state/v3/kv/miniflare-KVNamespaceObject/*.sqlite \
  "DELETE FROM _mf_entries WHERE key LIKE 'quota:%' OR key LIKE 'cache:%';"
```

## テスト

```bash
npm test   # Vitest + @cloudflare/vitest-plugin (workerd上で実行)
```

テストは miniflare 環境で動き、外向きfetchはグローバルスタブでモックされる。
fixtures/ のHTML（意図的欠陥込み）＋ worker/test/ の単体テストを使用。

## デプロイ

```bash
git push            # → GitHub Actions が web/ をPagesへデプロイ
npx wrangler deploy # Worker → https://geo-analyzer.<account>.workers.dev
```

フロントの環境変数（`.env`）:
- `VITE_API_BASE` — Worker URL (例: `https://geo-analyzer.<account>.workers.dev`、ローカルは `http://localhost:8787`)
- `VITE_TURNSTILE_SITEKEY` — Turnstileサイトキー（未設定時はCloudflareテストキー）

`wrangler.toml` の `FRONTEND_ORIGIN` はPagesオリジンに合わせること（CORSで使用）。

## 制限値一覧（shared/constants.ts）

| 項目 | 値 |
|---|---|
| 取得タイムアウト | 10s |
| LLMタイムアウト | 18s（wall clock 30s予算内） |
| 取得サイズ上限 | 2MB（ストリーム読み込み中に強制打ち切り。貼り付けHTMLも同上限） |
| LLM投入本文上限 | 20,000文字（超過はトランケート＋warning） |
| リダイレクト | 最大3回（各ホップでSSRF再検証） |
| 日次クォータ | 3回/日/IP（JST基準日、キャッシュヒットは消費しない） |
| グローバル日次クォータ | 200回/日 |
| バースト | 10 req/min/IP（Rate Limiting binding） |
| キャッシュTTL | 6時間 |

## WebMCP生成コードの方針

- **宣言型**（`<form>` の `toolname`/`tooldescription`/`toolautosubmit`/`toolparamdescription`）: form専用API
- **命令型**（`document.modelContext.registerTool`）: フォーム以外の操作もカバーする正規ルート（`form_index: null`）
- 生成JSは `if ("modelContext" in document)` で機能検出ガード（未対応ブラウザでTypeError防止）
- GETフォームは `annotations.readOnlyHint: true` を付与
- `injectWebmcp` が改善HTMLに宣言型属性＋registerToolスクリプトを統合し、Afterスコアが改善を反映
- LLMはツール名・説明・`form_index`・`autosubmit`・`read_only` の提案のみ。コード組み立ては決定論的

## プロンプト版管理

- `PROMPT_VERSION`: プロンプトを変更したら必ずバンプ（キャッシュキーに含まれる）
- `SCHEMA_VERSION`: `AnalysisResult` の形を変えたら必ずバンプ
- キャッシュキー: `cache:{PROMPT_VERSION}:{SCHEMA_VERSION}:{normalizedUrl|html:sha256}`

## 既知の残存リスク（許容事項）

1. **DNSリバインディング**: Workersの`fetch`はDNS解決を隠蔽するため、
   DoHで検査したIPと実際に接続するIPの一致は保証されない。
   MVPでは緩和策（DoH検査＋レート制限＋サイズ上限）のみ実施。
2. **KVの結果整合性**: 日次クォータのKVカウンタは競合し得る。
   厳密性が必要になればDurable Objectsに移行する。
3. **robots.txt非考慮**: ユーザー発動の単発取得を前提としクロールは行わない。
4. **WebMCPは実験仕様**: Chromeのorigin trial段階。宣言型APIは仕様草案から
   一旦削除されており、仕様変更の可能性がある（生成コードは影響を局所化済み）。

## 課金モデル（未実装）

現在は全機能無料（1日3回）。有料化時は `/tokushoho/`（特定商取引法表記・
住所等は未定）の整備・リンク復帰が必要。ターゲットはWeb制作会社・代理店・
フリーランスのため「診断サイト数無制限」が自然な有料売り。
