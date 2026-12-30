# ビルド設定（ページ別エントリ・frelio.build.json）

> AI コーディングアシスタント向け文書の一部。入口（必ず守るルールと索引）はリポジトリ直下の `AGENTS.md`。

`npm run build` は 2 段で動く。

1. `scripts/copy-static-assets.ts` — ビルドしないディレクトリ（既定は `images/`）を `public/` へそのままコピー
2. `vite build` — ページ別エントリ（`scripts/index.ts` と、そこから import した SCSS）をバンドル

どちらも `scripts/lib/build-config.ts` を共有し、サイト直下の **`frelio.build.json`**（任意）で挙動を変えられる。
よくあるカスタムはスクリプトを書き換えずにこのファイルで済ませること。スクリプトを編集しなければ
`frelio update` で新版のスクリプトをそのまま取り込める（編集したスクリプトは update で保持され、上がらなくなる）。

## ページ別エントリは自動で拾われる

`frelio-data/site/templates/` 配下の **`scripts/index.ts`（または `scripts/index.js`）** を深さを問わず拾い、
同じ相対パスへ出力する。**ページを足しても `vite.config.ts` は編集しない。**

| テンプレート | 出力 |
|---|---|
| `scripts/index.ts`（トップ） | `public/scripts/index.js` |
| `about/scripts/index.ts` | `public/about/scripts/index.js` |
| `service/detail/scripts/index.ts` | `public/service/detail/scripts/index.js` |
| （`scripts/index.ts` が import した `../styles/index.scss`） | `public/<page>/styles/index.css` |

- 対象外: `_parts/`・`node_modules/`・`.` で始まるディレクトリ・`staticDirs` に挙げたディレクトリの中。
- `scripts/index.ts` 以外（`common/scripts/features/*.ts` 等）はエントリにならない。エントリから import して使う。
- 同じ `scripts/` に `index.ts` と `index.js` の両方があるとエラー（どちらか 1 つにする）。
- 新しいページを足す手順: `<page>/index.html` と `<page>/scripts/index.ts`（先頭で `import '../styles/index.scss'`）・
  `<page>/styles/index.scss` を置き、テンプレートから `/<page>/scripts/index.js`・`/<page>/styles/index.css` を読み込む。
  JS が要らないページはエントリを作らず、共通バンドル（`common/`）だけで済ませてもよい。

## frelio.build.json

無ければ既定（従来どおり）。**このファイルはサイトのもの**で、`frelio update` は作らない・上書きしない
（スクリプト群の `.frelio/manifest.json` にも載らない）。`init` も作らないので、必要になったら自分で置く。

```json
{
  "entries": {
    "exclude": ["legacy/scripts/index", "old/"],
    "extra": { "lp/app": "lp/src/main.ts" }
  },
  "staticDirs": ["images", "js"]
}
```

| キー | 意味 | 既定 |
|---|---|---|
| `entries.exclude` | 自動で拾ったエントリから外すエントリ名。`/` で終わる値は前方一致（`"old/"` は `old/` 配下すべて） | `[]` |
| `entries.extra` | 追加するエントリ。`"エントリ名": "テンプレート相対のファイルパス"`。出力は `public/<エントリ名>.js` | `{}` |
| `staticDirs` | ビルドせず `public/` の同じ位置へそのままコピーするディレクトリ名（パスではなく名前）。**指定すると既定を置き換える**ので `images` も書く | `["images"]` |
| `cacheBusting` | ビルドの最後に、HTML の CSS/JS の参照へ中身のハッシュのクエリ（`?v=xxxxxxxx`）を付けるか（下の「CSS/JS の参照に ?v= が付く」） | `true` |
| `production.emptyTemplateContent` | 本番デプロイの直前に、HTML に残る `<template data-gen-scope>` の中身を空にするか。サイトの JS が実行時に gentl の template の中身を読む場合だけ `false` にする（`docs/frelio/template-bake.md`） | `true` |

- エントリ名はテンプレート相対パスから拡張子を除いたもの（例 `about/scripts/index`）。
- `extra` の名前が自動で拾うエントリと重なるとエラー。置き換えたいときは同じ名前を `exclude` にも入れる。
- `staticDirs` に挙げたディレクトリは、既定では中を探さない `scripts` / `styles` でもコピーし、
  その中のファイルはエントリにしない。`_parts`・`node_modules`・パス（`/` を含む）・`.` 始まりは指定できない。
- 未知のキー・型違いはエラーになる（キー名がメッセージに出る）。黙って無視はしない。
- 検証と解決結果の確認: `npx tsx scripts/lib/build-config.ts`（バンドルするエントリ一覧とコピー対象を表示）。

### 例: 移行サイトの素の JS をそのまま公開する

既存サイトから持ってきた JS を `js/` に置いてビルドせず配信する:

```json
{ "staticDirs": ["images", "js"] }
```

`about/js/app.js` → `public/about/js/app.js`。テンプレートからは `/about/js/app.js` を読む。

### 例: scripts/ をバンドルせずすべてそのままコピーする

```json
{ "staticDirs": ["images", "scripts"] }
```

`scripts/` 配下は 1 つもバンドルされず、そのままコピーされる。SCSS は `scripts/index.ts` から import されて
初めてビルドされるため、この設定では CSS もビルドされない。CSS は素の `.css` を置いたディレクトリ
（例 `css`）を `staticDirs` に足して配信する。

### エントリが 0 件でも build は通る

すべて `exclude` した・`staticDirs` に `scripts` を入れた等でエントリが 0 件になっても、`npm run build` は成功する
（コピーは行い、バンドルは省略。`public/` には何も足さない）。

`production` は `scripts/empty-template-content.ts` が読む（本番デプロイの直前に実行される。`npm run build` は読まない）。
`production` キーは、このキーを知っている `scripts/lib/build-config.ts`（issue #438 以降）で使う。旧版の
`build-config.ts` は未知のキーとしてエラーにする（`npm run build` も止まる）ので、書く前に `npx tsx scripts/lib/build-config.ts`
で通ることを確かめる。

## CSS/JS の参照に ?v= が付く（キャッシュ対策）

CSS/JS は固定のファイル名（`/common/styles/index.css` など）で出力される。そのままだと、ブラウザや途中の
キャッシュに古いファイルが残って「CSS を直したのに表示が変わらない」が起きる。そこでビルドの最後に
`scripts/cache-bust.ts` が `public/` の全 HTML を調べ、参照に**中身のハッシュ**を付ける。

```html
<link rel="stylesheet" href="/common/styles/index.css?v=3f9a1c2e">
<script type="module" src="/news/scripts/index.js?v=b71d04aa"></script>
```

**テンプレートは今までどおり固定パスで書く**（`?v=` を自分で書かない）。中身が変わったファイルだけ URL が変わるので、
公開後に「強制リロードしてください」とお願いする必要がなくなる。

- 対象: `<link rel="stylesheet" href>`・`<link rel="modulepreload" href>`・`<script src>` のうち、`/` で始まり、
  `public/` に実在する `.css` / `.js` / `.mjs`。
- 対象外（そのまま）: 外部 URL（`https://...`・`//...`）、相対パス、自分でクエリを付けた参照（`?ver=2` など）、
  実在しないパス、CSS の中の `url()`（背景画像・フォント）、`<img>` などの画像。
- 実行されるのは staging・本番のビルド（GitHub Actions）。HTML の生成と `npm run build` の後に走る。
  差分ビルドで CSS だけ変えた場合も、その CSS を読む全ページの `?v=` が張り替わる。`npm run dev` では付かない。
- 手元で確かめる: `npm run cache-bust:dry-run`（件数だけ表示）。`npm run cache-bust` は `public/` を書き換える。
  package.json にこの npm script が無い古いサイトは `npx tsx scripts/cache-bust.ts --dry-run`（`frelio-cli update` は package.json を書き換えない）。
- 止める: `frelio.build.json` に `{ "cacheBusting": false }`。このキーは、キーを知っている
  `scripts/lib/build-config.ts`（issue #447 以降）で使う（旧版は未知のキーとしてエラーにする）。
- 書き換えるのは対象の属性値だけで、HTML のそれ以外のバイトは変えない。

## 既存サイト（update で一部だけ上がった場合）

この仕組み（3.13.0〜）は `vite.config.ts`・`scripts/copy-static-assets.ts`・`scripts/lib/build-config.ts` の 3 つで動く。
`frelio update` はスクリプト群をファイルごとに判定する（未編集は更新・編集ありは保持）ため、一部だけ新しくなることがある。

| 状態 | 挙動 |
|---|---|
| 3 つとも新版 | 自動検出＋`frelio.build.json` がすべて効く |
| `vite.config.ts` が旧版（ページ追加のために編集した等で保持） | エントリは旧版の手書きのまま（新しいページは手で足す）。`entries` は効かない。`staticDirs` のコピーは効く。build は壊れない |
| `copy-static-assets.ts` が旧版 | コピーは `images/` だけ（`staticDirs` は効かない）。エントリの自動検出は効く。build は壊れない |
| 新しい `vite.config.ts` / `copy-static-assets.ts` があるのに `scripts/lib/build-config.ts` が無い | **build が失敗する**（`Could not resolve "./scripts/lib/build-config"`）。`--script scripts/lib/build-config.ts=update` で取り込む |

`npx @c-time/frelio-cli doctor`（と `update` の最後）が、上の「設定が効かない」「lib が無い」組み合わせを警告する。
手書きのエントリを足すために `vite.config.ts` を編集していたサイトは、追加したページが自動で拾われるので、
`npx @c-time/frelio-cli update --templates-only --script vite.config.ts=update` で新版に戻してよい
（旧ファイルは `vite.config.ts.frelio-bak` に退避される。エントリ以外の編集があれば新版へ移してから）。
