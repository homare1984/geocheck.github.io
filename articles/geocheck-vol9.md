---
title: "フォームに属性を4個足すだけでAI対応完了？ — toolname全仕様の解剖"
emoji: "🧩"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: false
---

:::message
本記事は [GEOcheck](https://geocheck.tech/column/vol9.html) の転載です。
:::

「フォームに属性をいくつか書くだけでAIエージェント対応になる」— WebMCPの宣言型API（Declarative API）は確かにそういう手軽さを持っています。ただし「完了」と言えるかは、サイトが提供する操作の範囲次第です。全仕様を解剖し、どこまでが属性でカバーできるのかを整理します。

    
## 4つの属性の全仕様

    
宣言型APIで使う属性はこの4つです（すべて`<form>`関連のみ。他要素への適用は仕様にありません）。

    

      - **`toolname`**（form）：ツールの一意な名前。ページ内で重複してはいけません。英小文字snake_case（例：`site_search`、`contact_request`）が安全です。

      - **`tooldescription`**（form）：エージェントが「いつこのツールを使うべきか」を判断する説明文。操作の副作用（送信・登録など）がある場合は明記します。

      - **`toolparamdescription`**（input/select/textarea）：各入力欄の意味説明。ラベルがない・分かりにくい欄への補完として機能します。

      - **`toolautosubmit`**（form・真偽属性）：付けるとエージェントが入力→送信まで完結。付けなければ入力までで送信はユーザーの確認に委ねます。

    

    
```
<form action="/contact" method="post"
      toolname="contact_request"
      tooldescription="お問い合わせを送信します。氏名・メール・内容が必要です">
  <input name="name"  toolparamdescription="お名前">
  <input name="email" type="email" toolparamdescription="メールアドレス">
  <textarea name="body" toolparamdescription="お問い合わせ内容"></textarea>
  <button type="submit">送信</button>
</form>
```

    
## Before/After：属性を足すと何が起きるか

    
**Before**：ラベルの薄い検索フォームが2つ（ヘッダー・フッター）あるだけの企業サイトでは、エージェントは「2つの同じ形の入力欄」の区別がつきません。同名ツールの衝突や、どちらがサイト内検索かの誤認が起きます。

    
**After**：それぞれに `toolname="site_search"` / `toolname="site_search_footer"` のように一意な名前と、目的の説明（tooldescription）を付けると、エージェントは「サイト内を検索するツール」として正しく呼び出せるようになります。

    
また `toolparamdescription` は「ラベルがある欄」にも付けられますが、不要な重複は避け、ラベル・placeholderが不十分な欄に絞るのが綺麗な実装です。

    
## 知っておくべき3つの制約

    

      - **対象は<form>だけ**：ボタン・リンク・任意のJS操作を宣言型でツール化する方法は仕様上ありません。それらは命令型 `registerTool()`（[vol.8参照](https://geocheck.tech/column/vol8.html)）でカバーします。

      - **仕様は流動的**：宣言型APIは一度、仕様草案から削除され、現在はChromeのorigin trialのみで動く状態です。将来変更される可能性を前提に、命令型を主ルート・宣言型を補助と考えるのが堅実です。

      - **名前の一意性**：同一toolnameが複数フォームに存在すると衝突します。大規模サイトは命名規則（`機能_用途`形式など）を先に決めておくと安全です。

    

    
## 宣言型で足りるケース、命令型が要るケース

    

      - **宣言型で足りる**：問い合わせ・検索・資料請求など、フォーム送信が中心のサイト。CMSのテンプレートに属性を仕込めば全ページ一括対応も現実的です。

      - **命令型が要る**：ログイン・カート操作・絞り込み・SPAの状態遷移・非フォームUI。フォームがないLPでも、主要アクションは命令型でツール化できます。

      - **併用**：フォームは宣言型＋非フォーム操作は命令型、という併用が最も手堅い構成です。当サイトもこの形で実装しています（診断フォームにtoolname、検索補助にregisterTool）。

    

    
属性を4個足すだけで完了するのは「フォーム主体のサイトの、フォーム部分まで」です。残りを命令型で埋めて初めて「対応完了」と言えます。GEOcheckの診断は、フォームへの宣言型属性と非フォーム操作のregisterToolコードの両方を自動生成します。
