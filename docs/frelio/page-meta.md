# ページごとの title / description / OGP / canonical の作り方

> AI コーディングアシスタント向け文書の一部。入口（必ず守るルールと索引）はリポジトリ直下の `AGENTS.md`。

検索結果の説明文や SNS で共有したときのカード表示は、各ページの `<head>` に書く
`<title>` / `<meta name="description">` / OGP（`og:*`）/ `<link rel="canonical">` で決まる。
雛形には次の手本が入っている。

| ページ | 手本 | 作り方 |
|-------|------|-------|
| 記事詳細 | `news/_detail/index.html` | レシピの customField で記事ごとに組み立てる |
| 固定ページ | `index.html` / `about/index.html` | 文言は静的に書き、絶対 URL だけ customField で組み立てる |
| 一覧ページ | `news/index.html` / `faq/index.html` | 静的に書く（canonical / og:url は下記の制約を参照） |

## 前提: gentl はテンプレート内で文字列を連結できない

`data-gen-attrs="content:xxx"` は**データの値をそのまま**属性に入れるだけ。
「記事タイトル | サイト名」や「本番 URL + パス」はテンプレート側で作れないので、
**レシピ（`frelio-data/admin/recipes/build-data-recipe.json`）の customField で連結した値**をバインドする。

サイト名・本番 URL は `admin/config.json`（CMS の「基本設定」）の値を `{$site.title}` / `{$site.url}` で参照する
（`{$site.url}` は末尾スラッシュなし）。レシピにサイト名や URL を直書きしない。
テンプレートから `site.title` を直接使うときはレシピに `"include": { "site": true }` を付ける。
詳細は `docs/frelio/build-recipe.md` の「サイト設定を参照する」。

## 前提: template には data-gen-insert-before を付ける

gentl は `<template data-gen-scope>` をそのまま残し、描画結果を `data-gen-cloned` 付きの兄弟要素として出力する。
出力する位置は、既定では `<template>` の直後で、`<template>` に `data-gen-insert-before=""` を付けると直前になる。

LINE など一部のクローラーは、`<template>` の中の `<title>` / `<meta>` / `<h1>` も通常のタグとして読む。
既定のままだと `<template>` の中のダミー（「記事タイトル | サイト名」など）が本物より先に現れるため、
リンクプレビューにダミーが出ることがある。そこで、**`data-gen-scope` の `<template>` には、head・body とも
`data-gen-insert-before=""` を付けて、本物を先に出す。**

```html
<!-- 描画前 -->
<template data-gen-scope="" data-gen-insert-before="">
  <title data-gen-text="pageTitle">記事タイトル | サイト名</title>
</template>

<!-- 描画後: 本物が template より前に出る -->
<title data-gen-cloned="">本物の記事タイトル | 本物のサイト名</title>
<template data-gen-scope="" data-gen-insert-before="">
  <title data-gen-text="pageTitle">記事タイトル | サイト名</title>
</template>
```

- 繰り返し（`data-gen-repeat`）でも並び順は変わらない。1 件目から順に `<template>` の前に並ぶ。
- 入れ子の `<template>` は描画のあとに取り除かれるので、付けても付けなくても出力は同じになる。
  規則をそろえるため、雛形では入れ子にも付けている。
- `data-gen-include` の `<template>` は中身が空でダミーを持たないので付けない（CMS の共通パーツ編集は、
  描画結果が include の直後にある前提で動く）。
- `npm run validate:templates` は、`data-gen-insert-before` の無い `data-gen-scope` の `<template>` を WARN にする。
- 本番にデプロイする HTML では、`data-gen-scope` の `<template>` の中身が空になる（タグと属性は残る）。
  staging プレビューには中身が残る。並び順は変わらないので、次の節の CSS の注意は本番でも同じ
  （詳細は `docs/frelio/template-bake.md` の「本番の HTML では template の中身を空にする」）。

### 並び順に依存する CSS への影響

`data-gen-insert-before` を付けると、描画結果が先に並び、`<template>` はその後ろに来る。繰り返しの親要素
（`<ul>` など）では、最後の子が `<template>` になる。`<template>` は表示されないが、セレクタでは 1 個の子として数えられる。

- `:last-child` / `:nth-last-child()` / `:only-child` は、最後の描画結果に当たらなくなる。
  `:last-of-type` か、`:nth-last-child(1 of .p-xxx__item)` のようにクラスで絞って書く。
- `:first-child` / `:nth-child()` は、`<template>` が先頭に無くなるので、描画結果を 1 番目から数えられる
  （`data-gen-insert-before` が無い場合は `<template>` が 1 番目になり、1 つずれる）。
- 隣接セレクタ（`+` / `~`）は、`<template>` をはさむと当たらない場合がある。
- 既存のサイトでテンプレートに `data-gen-insert-before` を足すときは、このような CSS が無いかを確認してから足す。
  雛形の CSS には並び順に依存するセレクタは無い。

## 記事詳細（detail）

レシピ:

```json
{
  "type": "detail",
  "outputPath": "news/{$this.slug}/index.json",
  "templatePath": "news/_detail/index.html",
  "include": { "site": true },
  "customFields": [
    { "field": "pageTitle", "source": "{$this.title} | {$site.title}", "type": "string" },
    { "field": "metaDescription", "source": "{$this.excerpt}", "type": "truncate", "length": 120 },
    { "field": "canonicalUrl", "source": "{$site.url}/news/{$this.slug}/", "type": "string" },
    { "field": "ogImage", "source": "{$site.url}/storage/{$this.eyecatch.url}", "type": "string" }
  ]
}
```

テンプレート（`<head>` 内）:

```html
<template data-gen-scope="" data-gen-insert-before="">
  <title data-gen-text="pageTitle">記事タイトル | サイト名</title>
  <link rel="canonical" data-gen-if="site.url" data-gen-attrs="href:canonicalUrl" href="https://example.com/news/slug/">
  <meta property="og:type" content="article">
  <meta property="og:title" data-gen-attrs="content:title" content="記事タイトル">
  <meta property="og:url" data-gen-if="site.url" data-gen-attrs="content:canonicalUrl" content="https://example.com/news/slug/">
  <meta property="og:site_name" data-gen-if="site.title" data-gen-attrs="content:site.title" content="サイト名">
  <meta name="twitter:card" content="summary_large_image">
</template>
<template data-gen-scope="" data-gen-if="metaDescription" data-gen-insert-before="">
  <meta name="description" data-gen-attrs="content:metaDescription" content="記事の概要">
  <meta property="og:description" data-gen-attrs="content:metaDescription" content="記事の概要">
</template>
<template data-gen-scope="" data-gen-if="eyecatch" data-gen-insert-before="">
  <meta property="og:image" data-gen-if="site.url" data-gen-attrs="content:ogImage" content="https://example.com/storage/eyecatch.webp">
</template>
```

- `canonicalUrl` のパスは detail レシピの `outputPath`（`news/{$this.slug}/index.json` → `/news/{slug}/`）と一致させる。
- description の元は概要フィールド（雛形は `excerpt`）。未入力なら `data-gen-if` でタグごと出さない。
  本文から作りたい場合は `"source": "{$this.body}", "type": "stripHtml"` の customField を先に置き、それを `truncate` する。
- `og:image` は**絶対 URL** が必要。画像は `/storage/` 配下で配信されるので `{$site.url}/storage/` を前置する。
- **本番 URL・サイト名が未設定のときはタグごと出さない。** `productionUrl` が空だと `{$site.url}` が空文字になり、
  canonical / og:url / og:image が `/news/slug/` のような相対 URL になる（canonical の相対 URL は誤り、og:image は
  絶対 URL でないと使われない）。そのため各タグに `data-gen-if="site.url"`（og:site_name は `data-gen-if="site.title"`）を
  付けている。`<template data-gen-scope>` の中の**要素**に付けた `data-gen-if` は効く（効かないのは入れ子の `<template>`）。
- `<title>` は gentl に否定条件が無くテンプレート側で区切りを出し分けられないため、`siteTitle` が空だと
  `記事タイトル | ` になる。**公開前に CMS の「基本設定」でサイト名（siteTitle）を設定すること。**
- **`data-gen-if` の `<template>` は入れ子にせず `<head>` 直下に並べる**（`<template data-gen-scope>` の直下に置いた
  `<template>` は描画されない）。
- 元の `<template>` 内の `content` / `href` は、素のブラウザで開いたときのダミー。実際の値は描画時に差し替わる。
  ダミーもクローラーに読まれうるので、実在のサイト名などは書かず「サイト名」「記事タイトル」のような仮の文言にする。

## 固定ページ（static）

文言はページごとに決まっているので**静的に書く**。絶対 URL（canonical / og:url）とサイト名だけデータから入れる。

```json
{
  "type": "static",
  "outputPath": "about/index.json",
  "templatePath": "about/index.html",
  "include": { "site": true },
  "customFields": [{ "field": "canonicalUrl", "source": "{$site.url}/about/", "type": "string" }]
}
```

```html
<title>会社概要 | サイト名</title>
<meta name="description" content="会社概要のページです。">
<meta property="og:type" content="website">
<meta property="og:title" content="会社概要 | サイト名">
<meta property="og:description" content="会社概要のページです。">
<template data-gen-scope="" data-gen-insert-before="">
  <link rel="canonical" data-gen-if="site.url" data-gen-attrs="href:canonicalUrl" href="https://example.com/about/">
  <meta property="og:url" data-gen-if="site.url" data-gen-attrs="content:canonicalUrl" content="https://example.com/about/">
  <meta property="og:site_name" data-gen-if="site.title" data-gen-attrs="content:site.title" content="サイト名">
</template>
```

固定ページの `<title>` もサイト名を config から取りたい場合は、customField
`{ "field": "pageTitle", "source": "会社概要 | {$site.title}", "type": "string" }` を足して
`<template data-gen-scope="" data-gen-insert-before=""><title data-gen-text="pageTitle">…</title></template>` にする。

## 一覧ページ（list）

`description` / `og:title` などは静的に書く（`news/index.html` を参照）。

一覧レシピの `customFields` は**各アイテムに**適用されるもので、ページ全体の値（canonical 用の絶対 URL）は作れない。
一覧ページの canonical / og:url が必要なら、当面は本番 URL を静的に書く。

## 公開日・更新日の meta と sitemap.xml の lastmod

記事のページには、公開日と更新日を meta で書き出す（どちらも Open Graph の article の項目。`og:type` が `article` のページ用）。

| meta | 意味 | 雛形での元の値 |
|---|---|---|
| `article:published_time` | 記事が最初に公開された日時 | レシピの customField `publishedTime`（`publishDate` をタイムゾーンつきの日時にしたもの） |
| `article:modified_time` | 記事が最後に変更された日時 | データの `updatedAt`（記事を最後に保存した日時。保存タイムゾーンつき） |

`sitemap.xml` の `<lastmod>` は「ページが最後に変更された日」を伝える欄なので、**更新日を第一に使い、更新日が無いページだけ公開日を使う**。
**どちらも無いページには lastmod が出ない**（sitemap はビルドした時刻や Git の記録を直接は使わない。読むのはページの meta だけ。
記事を直していないのに日付だけ新しくなるのを避けるため）。テンプレートの変更履歴は、ビルドがページの meta に書き出す（下の「テンプレートの日付」）。
優先順は `scripts/generate-sitemap.ts` の `LASTMOD_META_PRIORITY` の 1 か所で決めている。

- 値は ISO 8601。日付だけ（`2026-06-01`）か、オフセットつきの日時（`2026-06-01T23:05:09+09:00`）。
  時刻があってオフセットが無い値は日付だけに丸める。日時として読めない値は無視する（次の候補を見る）。
- 雛形の記事詳細（`news/_detail/index.html`）には両方入っている。

```html
<template data-gen-scope="" data-gen-insert-before="">
  <meta property="og:type" content="article">
  <meta property="article:published_time" data-gen-if="publishedTime" data-gen-attrs="content:publishedTime" content="2026-01-01T09:00:00+09:00">
  <meta property="article:modified_time" data-gen-if="updatedAt" data-gen-attrs="content:updatedAt" content="2026-01-01T09:00:00+09:00">
</template>
```

```json
{ "field": "publishedTime", "source": "{$this.publishDate}", "type": "date", "format": "YYYY-MM-DD[T]HH:mm:ssZ" },
{ "field": "publishDate", "source": "{$this.publishDate}", "type": "date", "format": "YYYY-MM-DD" }
```

- **`publishedTime` は、`publishDate` を表示用に整形して上書きする customField より前に書く。** customField は上から順に適用され、
  後ろに書くと、時刻とタイムゾーンが落ちた `YYYY-MM-DD` から作ってしまう。
- ほかの detail レシピのテンプレートにも同じ行を足せば lastmod が出る（detail のデータには必ず `updatedAt` がある。
  更新日の 1 行だけならレシピの変更は要らない）。
- 見た目の変更だけなど「更新日を進めたくない保存」と区別したいときは、コンテンツタイプに日付のフィールド（例 `modifiedDate`）を作り、
  `publishedTime` と同じ書式の customField で整形して、`updatedAt` の代わりにバインドする。
- **static レシピのページでは `{$this.updatedAt}` を使わない。** static には記事が無く、customField で `{$this.updatedAt}` を参照すると
  ビルドした時刻になる（ビルドのたびに変わる）。固定ページは下の「テンプレートの日付」（`templateModifiedTime`）を使う。
- template の中のダミーの値は読まれない（読むのは描画結果だけ）。

### 記事以外のページ（トップ・一覧・固定ページ）の更新日: dcterms.modified

`article:*` は記事ページ（`og:type` が `article`）用の項目なので、記事以外のページでは Dublin Core の `dcterms.modified`
（「リソースが変更された日」）を使う。`sitemap.xml` はこれも lastmod として読む
（優先順は 記事の更新日 → `dcterms.modified` → 記事の公開日。`og:updated_time` は Open Graph の仕様に無いので読まない）。
`<link rel="schema.dcterms" …>` は `dcterms.` という接頭辞の宣言で、meta とセットで書く。

- **トップ**: 雛形に入っている。`dcterms.modified` を 2 つ書き出し、sitemap は新しいほうを使う（同じ meta が複数あれば一番新しい日時）。
  1 つ目はテンプレートの日付（下の「テンプレートの日付」）。2 つ目は載っている記事の先頭（並び順と同じ `publishDate` が
  一番新しい記事）の公開日で、値はレシピの `latestNews` の customField `publishedTime`（記事詳細と同じ書式）。
  値が無いものは出ない。`<link rel="schema.dcterms">` が二重に出ないよう、link はテンプレートの日付の側にだけ置いている。

```html
<template data-gen-scope="" data-gen-if="templateModifiedTime" data-gen-insert-before="">
  <link rel="schema.dcterms" href="http://purl.org/dc/terms/">
  <meta name="dcterms.modified" data-gen-attrs="content:templateModifiedTime" content="2026-01-01T09:00:00+09:00">
</template>
<template data-gen-scope="" data-gen-if="latestNews.length" data-gen-insert-before="">
  <meta name="dcterms.modified" data-gen-if="latestNews.0.publishedTime" data-gen-attrs="content:latestNews.0.publishedTime" content="2026-01-01T09:00:00+09:00">
</template>
```

- **一覧**: 雛形には入れていない。入れたいときは、list レシピの `customFields` に `publishedTime` を足し
  （`publishDate` を整形する customField より前）、一覧のテンプレートの `<head>` に同じ形で書く（配列の名前は `items`）。
  先頭の記事の日時なので、古い記事を直しただけでは進まない。ページ送りの 2 ページ目以降は sitemap に載らないので影響しない。

```json
{ "field": "publishedTime", "source": "{$this.publishDate}", "type": "date", "format": "YYYY-MM-DD[T]HH:mm:ssZ" }
```

```html
<template data-gen-scope="" data-gen-if="items.length" data-gen-insert-before="">
  <link rel="schema.dcterms" href="http://purl.org/dc/terms/">
  <meta name="dcterms.modified" data-gen-if="items.0.publishedTime" data-gen-attrs="content:items.0.publishedTime" content="2026-01-01T09:00:00+09:00">
</template>
```

- **固定ページ**: 雛形（`about`・`contact`・`faq`）に入っている。テンプレートの日付（下）を書き出す。
  日付をテンプレートに直接書いてもよい（`<meta name="dcterms.modified" content="2026-04-01">`。内容を直したときに手で書き換える）。

### テンプレートの日付（templateModifiedTime）

`npm run generate:html`（`scripts/generate-html.ts`。CI のビルドもこれを使う）は、描画の直前に各ページのデータへ
`templateModifiedTime` を足す。値は **そのページのテンプレートのファイルを変えたコミットのうち、目印
`Frelio-Lastmod: skip` の無い最新のものの日時**（コミットの author date・オフセットつき ISO 8601）。
テンプレートを直してコミットすると、そのページの更新日が進む。

```html
<template data-gen-scope="" data-gen-if="templateModifiedTime" data-gen-insert-before="">
  <link rel="schema.dcterms" href="http://purl.org/dc/terms/">
  <meta name="dcterms.modified" data-gen-attrs="content:templateModifiedTime" content="2026-01-01T09:00:00+09:00">
</template>
```

- **更新日に数えないコミット**: 誤字の直しなど、ページの更新日を進めたくないコミットには、メッセージの最後の段落に
  git のトレーラー `Frelio-Lastmod: skip` を書く（値の大文字小文字・前後の空白は問わない）。
  `npm run bake` の焼き込みのコミットには自動で付く（[template-bake.md](./template-bake.md)）。

  ```bash
  git commit -m "fix: 会社概要の誤字" -m "Frelio-Lastmod: skip"
  ```

- 数えるのはテンプレートのファイル自身の変更だけ（共通パーツ `_parts/*.htm`・CSS・JS・コンテンツの変更では進まない）。
  改名・移動はたどる。マージコミットそのものは数えない（取り込まれた元のコミットの日時になる）。
- 値が無いときは足さない（テンプレートは `data-gen-if` で meta ごと出さない）: git が無い・git リポジトリでない・
  **浅い取得**（`fetch-depth: 1` 等。全ページが同じ日付になるため使わない。雛形のワークフローは `fetch-depth: 0`）・
  そのテンプレートのコミットが目印つきしか無い・未コミットの新規ファイル。管理画面のプレビューにも出ない。
- データに `templateModifiedTime` が既にあれば上書きしない（レシピの customField で自前の値を入れられる）。
- data-json のファイルは書き換えない（メモリ上で足すだけ）。焼き込み（`npm run bake`）では足さない。
- 一覧・記事の詳細には入れていない（記事の詳細は `article:modified_time` が優先される）。
- 仕組みは `scripts/lib/template-modified.ts`。過去の（目印の仕組みより前の）焼き込みのコミットは目印が無いので、
  その日付が出ることがある。

## 雛形のサイト名「Frelio Demo」を書き換える

雛形の静的な `<title>` / `description` / `og:*`（`index.html`・`about/index.html`・`news/index.html`・`faq/index.html`・
`contact/index.html`・`404.html`）には、仮のサイト名「Frelio Demo」が入っている。`frelio-cli init` はテンプレートの
HTML を書き換えないので、サイト名や説明文は手で書き換える。書き換え忘れは `npm run validate:templates` が WARN で知らせる
（`admin/config.json` の `siteTitle` が「Frelio Demo」のときは出さない）。
ヘッダーのロゴ・フッターの著作権表示（`_parts/header.htm`・`_parts/footer.htm`）やトップの見出しにも「Frelio Demo」があるので、
同じく書き換える（こちらは WARN の対象外）。

## 確認のしかた

- `npm run generate:full` → `npm run generate:html`（またはプレビュー）で出力 HTML の `<head>` を確認する。
- `admin/config.json` の `productionUrl` が空のあいだは canonical / og:url / og:image が出力されない（`frelio-cli init` の既定は空）。
  `siteTitle` が空だと og:site_name が出ず、記事の `<title>` が `記事タイトル | ` になる。どちらも公開前に「基本設定」で設定する。
- サイト名・本番 URL を変えたら全ページへ反映するためフルリビルド（`npm run generate:full`）する。
- 出力 HTML で、本物の `<title>` / `<meta>`（`data-gen-cloned` 付き）が `<template>` より前にあることを確かめる。
  後ろにある場合は `data-gen-insert-before` の付け忘れ（`npm run validate:templates` でも見つかる）。
  本番の HTML では `<template>` の中身は空になっている（ダミーの title・meta が残っていないかは本番の HTML で確かめる）。
