# GEO Analyzer

URLを1つ入力すると、GEO/AEO観点で **解析 → 問題検出 → 根拠提示 → 改善提案 → 実装可能なコード生成** を返すWebサービス。

仕様書: `GEO.v2.1.md`

## アーキテクチャ

```
GitHub Pages (web/, Vite + TS)
    ↓ POST /api/analyze (CORS: Pagesオリジンのみ)
Cloudflare Worker (worker/, Hono)
    ├ Turnstile検証 → バースト制限 → 日次クォータ(KV)
    ├ KVキャッシュ → SSRFガード(DoH事前解決) → 対象取得
    ├ 前処理(linkedom) → Rule Engine(決定論的)
    ├ DeepSeek(JSON mode, type選定のみ)
    └ JSON-LD/改善HTML生成(決定論的) → Analytics Engine
```

重要: LLMはHTML/JSON-LD本文を生成しない。生成物はすべて決定論的変換。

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

## テスト

```bash
npm test   # Vitest + @cloudflare/vitest-plugin (workerd上で実行)
```

テストは miniflare 環境で動き、外向きfetchはグローバルスタブでモックされる。
fixtures/ のHTML 6種（意図的欠陥込み）を使用。

## デプロイ

```bash
npm run deploy        # Worker → https://geo-analyzer.<account>.workers.dev
npm run deploy:web    # web/ をbuild → gh-pagesブランチへ
```

フロントの環境変数（`.env` or Pages secretsに相当）:
- `VITE_API_BASE` — Worker URL (例: `https://geo-analyzer.<account>.workers.dev`)
- `VITE_TURNSTILE_SITEKEY` — Turnstileサイトキー（未設定時はCloudflareテストキー）

`wrangler.toml` の `FRONTEND_ORIGIN` はPagesオリジンに合わせること（CORSで使用）。

## 制限値一覧（shared/constants.ts）

| 項目 | 値 |
|---|---|
| 取得タイムアウト | 10s |
| LLMタイムアウト | 18s（wall clock 30s予算内） |
| 取得サイズ上限 | 2MB（ストリーム読み込み中に強制打ち切り） |
| LLM投入本文上限 | 20,000文字（超過はトランケート＋warning） |
| リダイレクト | 最大3回（各ホップでSSRF再検証） |
| 日次クォータ | 3回/日/IP（JST基準日、キャッシュヒットは消費しない） |
| バースト | 10 req/min/IP（Rate Limiting binding） |
| キャッシュTTL | 6時間 |

## プロンプト版管理

- `PROMPT_VERSION`: プロンプトを変更したら必ずバンプ（キャッシュキーに含まれる）
- `SCHEMA_VERSION`: `AnalysisResult` の形を変えたら必ずバンプ
- キャッシュキー: `cache:{PROMPT_VERSION}:{SCHEMA_VERSION}:{normalizedUrl}`

## 既知の残存リスク（許容事項）

1. **DNSリバインディング**: Workersの`fetch`はDNS解決を隠蔽するため、
   DoHで検査したIPと実際に接続するIPの一致は保証されない。
   MVPでは緩和策（DoH検査＋レート制限＋サイズ上限）のみ実施。
2. **KVの結果整合性**: 日次クォータのKVカウンタは競合し得る。
   厳密性が必要になればDurable Objectsに移行する。
3. **robots.txt非考慮**: ユーザー発動の単発取得を前提としクロールは行わない。

## 課金モデル（Phase 10・未実装）

「診断は無料、修正コードは有料」。Free=1日3回・診断のみ（コード出力マスク）。
詳細は仕様書 §23。Phase 9.5の計測（有料意向アンケート）でGO判断後に着手。
