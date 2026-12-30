# テンプレート焼き込み（bake / サーバー無しプレビュー）

> AI コーディングアシスタント向け文書の一部。入口（必ず守るルールと索引）はリポジトリ直下の `AGENTS.md`。

共通クローム（header/footer/head）を `_parts/*.htm` に切り出し `data-gen-include` で取り込むと
保守性は上がるが、テンプレートを素のブラウザ（file://）で直接開いてもクロームが解決されず表示されない
（include はビルド/サーバーが解決するため）。

**焼き込み（bake）** はこれを解決する。各ページテンプレを gentl で1パス処理し、`data-gen-include`
（共通クローム）と `data-gen-repeat`（実サンプルデータ）を解決した結果を **テンプレート自身へ書き戻す**。

```bash
npm run generate     # 先に data-json を生成（bake はこれを入力にする）
npm run bake         # テンプレを焼き込み（パーツ変更後に実行して全ページへ伝播）
npm run bake:dry-run # 書き込まず結果のみ確認
npm run bake:check   # 冪等性検証（焼き込みが最新でなければ非0終了）
```

- **bake:check はビルド・デプロイを止めない**: CI（staging のビルド・直接デプロイ／予約反映）でも実行するが、
  `admin/config.json` の `buildChecks` に関係なく警告どまり（`docs/frelio/branch-and-deploy.md`）。
  `npm run check` の中でも `--warn-only` 付きで呼ぶので、警告を標準エラーに出して validate まで進む。
  終了コードで合否を見たいときは `npm run bake:check` を単体で実行する。

- **使いどころ**: `_parts/*.htm` を変更したら `npm run bake` で全ページへ伝播し、焼き込み済みテンプレを
  file:// で開いてクローム＋実データを確認する。
- **冪等**: gentl 出力は `<template data-gen-*>` ソースを保持する（ブラウザでは不可視）。描画結果は
  `data-gen-cloned` 兄弟として追記されるため、焼き込み済みテンプレも再ビルド・再 bake できる
  （`npm run bake` を2回流すと差分なし）。`data-gen-insert-before` 付きの `<template>` は 1 回目と 2 回目で
  空白（インデント）だけが変わることがあるので、`npm run bake` は差分がなくなるまで（最大 3 回）焼き直してから終わる。
- **生成した HTML にも `<template>` が残るのは仕様**: 実ビルド（`generate:html`）の `public/` 出力にも
  `<template data-gen-*>` の原文と `data-gen-*` 属性がそのまま残る。不具合ではないので、gentl やテンプレート側で
  消す処理を足さないこと。本番に出す HTML だけは、デプロイの直前に template の**中身**を空にする（次の節）。
- **代表データ**: detail テンプレ（多数の記事が共有）は代表1件を焼き込む。既定は最新（`--pick latest`）、
  `--pick first` で先頭に切替可。実ビルド（`generate:html`）は各記事分を正しく生成するので影響しない。
- **アセット**: 焼き込みテンプレは `/styles/...`・`/scripts/...` を絶対パスで参照するため、file:// 直開きでは
  CSS/JS は読み込まれない（構造＋クローム＋実データは見える・無スタイル）。スタイル込みの確認は `npm run dev`
  のライブプレビューを使う。

## 本番の HTML では template の中身を空にする

LINE など一部のクローラーは、`<template>` の中の `<title>` / `<meta>` / `<h1>` も通常のタグとして読む。
`data-gen-insert-before`（`docs/frelio/page-meta.md`）で本物を先に出していても、template の中のダミーは
クローラーから見え続ける。そこで、**本番にデプロイする HTML だけ**、`data-gen-scope` の `<template>` の中身を空にする。

```html
<!-- staging プレビュー・bake・npm run dev（中身が残る） -->
<title data-gen-cloned="">本物の記事タイトル | サイト名</title>
<template data-gen-scope="" data-gen-insert-before="">
  <title data-gen-text="pageTitle">記事タイトル | サイト名</title>
</template>

<!-- 本番（タグと属性は残り、中身だけが空になる） -->
<title data-gen-cloned="">本物の記事タイトル | サイト名</title>
<template data-gen-scope="" data-gen-insert-before=""></template>
```

- 本番デプロイ（`promote-production.yml`、直接デプロイ／予約反映の `_deploy.yml`、`rollback-production.yml`）が、
  デプロイの直前に `scripts/empty-template-content.ts` を実行する。手元では `npm run empty-templates:dry-run` で
  件数だけ確かめられる（`npm run empty-templates` は `public/` を書き換えるので、ローカルで試した後は
  `npm run generate:html` で作り直す）。package.json にこの npm script が無い古いサイトは
  `npx tsx scripts/empty-template-content.ts --dry-run`（`frelio-cli update` は package.json を書き換えない）。
- **中身が残るもの**: staging プレビュー・個人プレビュー（`staging-*`）・本番昇格用の artifact・差分ビルドのキャッシュ・
  bake（テンプレート自身）・`npm run dev`・管理画面のビジュアルエディタと記事プレビュー（どちらもリポジトリの
  テンプレートを読む）。staging で確認した内容と本番の違いは、template の中身の有無だけになる。
- **変わらないもの**: `<template>` のタグは残るので、`:last-child`・`:nth-child()` など並び順に依存する CSS の
  効き方は staging と本番で同じ。描画結果（`data-gen-cloned`）と template の外の HTML は 1 バイトも変えない。
- **対象**: `data-gen-scope` 属性を持つ `<template>`。中にある入れ子の `<template>` も一緒に消える。
  `data-gen-scope` の無い `<template>`（サイトの JS が使う `<template id="...">`・宣言的 Shadow DOM など）は中身も含めて変えない。
- **本番の HTML は bake や再生成の元にできない**: 本番の HTML には template の中身が無いため、そこからテンプレートを
  作り直したり焼き込み直したりはできない。元にするのはリポジトリのテンプレート（`frelio-data/site/templates/`）。
- **止める（オプトアウト）**: サイトの JS が実行時に gentl の template の中身を読んでいる場合（`template.content` を
  複製して描画し直す等）は、本番で動かなくなる。そのサイトだけ、サイト直下の `frelio.build.json` に次を書く。

  ```json
  { "production": { "emptyTemplateContent": false } }
  ```

  既定は空にする（`true`）。JS で複製する `<template>` には `data-gen-scope` を付けず `id` で取得するのが本来の書き方
  （`docs/frelio/modern-web-guidance.md`）で、その場合はオプトアウトは要らない。
- 閉じていない `<template>` がある HTML は、末尾まで消してしまわないよう変更せずに警告だけ出す（Actions の警告に出る）。
  スクリプトが無いサイト（`frelio update` でスクリプトを上げていない）や、処理に失敗したときは、
  中身が残ったまま本番にデプロイされる（従来どおり）。

## 管理画面のビジュアルエディタと bake

管理画面のビジュアルエディタはテンプレートの原文を描画し、`data-gen-include` を自分では展開しない。
そのため **未 bake のテンプレートは、共通パーツ内の CSS（`_parts/head.htm` の共通スタイル）・ヘッダー・
フッターが表示されない**（無スタイル／クローム無しに見える）。移行で原文を流し込んだ直後や、
`frelio init` 直後の雛形はこの状態になりやすい。

エディタは未 bake の include を検知すると、画面上部に「未 bake」の案内を出す。出たら
`npm run generate && npm run bake` を実行してコミットし、`develop` へ push する（エディタは `develop` の
テンプレートを読む）。

同じ場所に、CSS を読み込めないときの案内も出る。切り分けは次のとおり。

| 症状 | 一次原因 | 直し方 |
|---|---|---|
| 共通の CSS・ヘッダー・フッターだけ出ない | 未 bake | `npm run generate && npm run bake` → コミット |
| CSS が全部出ない | プレビューのベース URL が未設定／不達 | 管理画面「基本設定」→「テンプレートプレビュー ベースURL」に staging の URL |
| 一部の CSS だけ出ない | その CSS が staging に未反映／パス誤り | staging へ反映する・パスを直す |

ベース URL は、`staging` へ push して `build-staging.yml` が通ると、空の場合に限り実際の staging URL で
自動補完される（`develop` の `admin/config.json` へコミットされる）。

### プレビューの中で動くサイトの JS（制約）

ビジュアルエディタと記事プレビューは、テンプレートを管理画面と**別のオリジン**（sandbox の iframe）で表示する。
テンプレートや本文に入ったスクリプトが、管理画面のログイン情報に触れないようにするため。そのため、プレビューの中だけ次のようになる（公開サイトは変わらない）。

- `localStorage`・`sessionStorage`・`document.cookie` は、そのプレビューの間だけのメモリ上の代わりになる（読み書きはできるが、ブラウザには残らない）
- YouTube の埋め込みは、動画のサムネイル表示に置き換わる（プレビューでは再生できない）。表示だけの置き換えで、テンプレートや本文には保存されない
- 外部の CSS・JS・フォント・fetch の読み込みは、これまでどおり staging の URL から行われる

> CLI からも実行できる: `npx @c-time/frelio-cli bake`（既存サイト向け。雛形の `npm run bake` と同一処理）。
