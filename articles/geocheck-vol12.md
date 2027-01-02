---
title: "ChatGPTからの流入はSearch Consoleに出ない — AIリファラ計測を自作した話"
emoji: "🔍"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: false
---

:::message
本記事は [GEOcheck](https://geocheck.tech/column/vol12.html) の転載です。
:::

GEO対策を始めて最初にぶつかる壁が、「**効果が測れない**」です。ChatGPTやPerplexityの回答にサイトが引用され、そこからクリックされても、Google Search Consoleの検索パフォーマンスには一切現れません。測れないものは改善できないので、GEOcheckではAIサービス経由の流入を独自に計測する仕組みを作りました。この記事ではその実装を、ビーコンのコードから集計SQLまで公開します。

    
## AI流入が既存の計測から漏れる理由

    
まず前提の整理です。なぜ既存のツールでは見えないのか。

    

      - **Search ConsoleはGoogle検索専用** — 計測対象はGoogleの検索結果ページだけです。chatgpt.comやperplexity.ai上の回答からのクリックは、そもそもGoogle検索を経由していないため1件も記録されません。AI検索の利用が伸びるほど、GSCの数字と実態が乖離します

      - **GA4はデフォルトのチャネル分類に埋もれる** — GA4でもreferrer自体は記録されますが、標準のチャネルグループには「AI検索」という区分がなく、Organic SearchやReferralに混ざってしまいます。カスタムチャネルを作れば分離できますが、設定していない限り誰も見ていないのが実情です

      - **サーバログは人間とクローラーが混在する** — アクセスログを引くとGPTBotやClaudeBotのクロールは見えますが、これは後述するように人間の流入とは別物です。生ログから「AI経由で来た人間」だけを抽出するのはかなり大変です

    

    
つまり「AIに引用されているか」「そこから人が来ているか」を分離して継続的に見るには、自分で計測を仕込むのが一番速いという結論になります。

    
## 「AIボットのクロール」と「AI経由の人間の流入」は別物

    
混同しがちな2つのアクセスを分けて考えるのが重要です。

    

      - **クローラーのアクセス**：GPTBot・ClaudeBot・PerplexityBotなどが学習や索引のためにページを取得しに来るもの。User-Agentで判別できるが、**JavaScriptを実行しない**のでビーコン型の計測では一切見えない

      - **AI経由の人間の流入**：人間がChatGPTなどの回答内のリンクをクリックして訪れるもの。ブラウザが遷移するのでreferrerが付き、JSも実行される。こちらがビーコンで計測できる対象

    

    
ビジネス的に意味があるのは後者です。クローラーが何回来ても売上には直結しませんが、「回答を読んだ人間がサイトに来た」というのは流入そのものです。この記事の計測は後者にフォーカスします。クローラー側はCloudflareを使っていればダッシュボードのBot分析や Workers のログで別途観測するのが現実的です。

    
## 実装：40行の計測ビーコン

    
実装は驚くほど薄く、全ページに敷いている計測JSに数十分で追加できます。GEOcheckで運用中のコードをそのまま抜粋します。

    
```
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
```

    
設計のポイントは3つあります。

    

      - **document.referrerのホスト名だけを見る** — 「refHost -> 遷移先パス」の文字列だけを送り、クエリや個人を特定しうる情報は送りません。Cookieにも触りません

      - **sessionStorageでセッション1回に抑制** — 同一タブ内でページを遷移するたびにイベントが積み上がるのを防ぎます。「流入セッション数」に近い指標になります

      - **navigator.sendBeaconで送る** — ページ遷移やタブを閉じるタイミングでも送信が欠けにくい方式です。失敗時はfetchのフォールバックを入れ、それもだめなら諦めます。計測が本処理を邪魔しない設計です

    

    
ホストのリストは随時更新しています。新しいAIサービスが出たら1行足すだけです。

    
## Worker側：Analytics Engineに書き込む

    
受け側はCloudflare Workersです。イベントを受けてWorkers Analytics Engineに書き込みます。

    
```
env.ANALYTICS?.writeDataPoint({
  blobs: [event, attr],    // ["ai_referral", "chatgpt.com -> /column/vol5.html"]
  doubles: [1],
  indexes: [event],
});
```

    
永続化にKVやD1ではなくAnalytics Engineを選んだのは、**書き込み課金とホットキーの問題を回避するため**です。ページビュー系のイベントは地味に書き込み量が多く、KVに1イベントずつ書く設計はすぐコストと競合の問題を起こします。Analytics Engineは書き込みが安く大量のデータポイントを受け付ける設計なので、この用途に向いています。

    
もう1つの設計判断として、このエンドポイントは診断APIとは違って**レートリミットもTurnstile（ボット判定）もかけていません**。計測イベントを厳格な防御で弾くと正常な計測自体が欠けるためで、代わりに「書き込まれても害がない」イベント専用のエンドポイントとして分離しています。

    
## 集計クエリと読み方

    
Analytics EngineはSQLで集計できます。例えば直近30日のAI流入をサービス別に集計するクエリはこのような形です。

    
```
SELECT
  blob2 AS referral,
  SUM(double1 * _sample_interval) AS count
FROM geo_analyzer
WHERE blob1 = 'ai_referral'
  AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY referral
ORDER BY count DESC
```

    
これで「どのAIサービスから、どのページに、どれくらい流入があるか」が出ます。GEO対策を打ったページで流入が増えたか、引用されやすいコラムと実際に流入があるページが一致しているか — といった検証が、GSCとは独立した系として回せるようになります。

    
読み方のコツとして、**絶対値ではなく傾向を見る**のが重要です。後述の理由でreferrerは欠損するので、計測値は実際の流入の下限と考えるべきです。「先月より増えたか」「どのサービスの比率が高いか」という相対比較には十分使えます。

    
## 計測の落とし穴と注意点

    
運用してわかった注意点も正直に書いておきます。

    

      - **referrerは欠損する** — プライバシー重視のブラウザや拡張機能、Referrer-Policyの厳しいサイト経由ではreferrerが付きません。AIサービス側のアプリ内ブラウザからの遷移でも落ちることがあります。計測値は常に過少側に振れます

      - **「引用されたが流入ゼロ」はありえる** — AIの回答内で情報が完結するとクリックされません。引用監視（どのクエリで引用されているか）と流入計測は別の系で見る必要があります。GEOcheckでは引用監視をcronの別系統で回しています

      - **セッション単位のカウントは厳密ではない** — sessionStorageはタブ単位なので、別タブで来ると別カウントになります。正確なユニーク数ではなく「だいたいの流入シグナル」として使うのが正直な運用です

      - **個人情報を送らない設計にする** — referrerのクエリやURL全文を送ると個人情報を拾うリスクがあります。ホスト名と遷移先パスだけに絞ることで、プライバシー上の問題を構造的に排除しています

    

    
完璧な計測ではありませんが、「何も見えない」状態とは決定的に違います。GEO対策は打った施策の効果が従来のSEOツールでは追えないので、最低限の計測を先に敷くことをおすすめします。実装はこの記事のコードをほぼそのまま持っていける程度には薄いので、ぜひ試してみてください。
