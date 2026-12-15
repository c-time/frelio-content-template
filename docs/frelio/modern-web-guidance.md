# モダンな HTML / CSS / JS の書き方（Modern Web Guidance の参照）

> AI コーディングアシスタント向け文書の一部。入口（必ず守るルールと索引）はリポジトリ直下の `AGENTS.md`。

[Modern Web Guidance](https://developer.chrome.com/docs/modern-web-guidance)（以下 MWG）は、Chrome チームが
AI コーディングエージェント向けに公開している Web の書き方ガイド集。フォーム・ダイアログ・カルーセル・レイアウト・
パフォーマンス・アクセシビリティなど 200 本以上あり、内容は随時更新される。

このリポジトリには MWG を同梱しない。**該当する作業の前に、Web 上の最新のガイドを読みに行く。**
ただし MWG の推奨にはこのリポジトリの規則とぶつかるものがある。そのときは下の
「[MWG より Frelio の規則を優先する項目](#mwg-より-frelio-の規則を優先する項目)」に従う。

## いつ読むか

次の作業を**新規に書く前**に、該当するガイドを探して読む。

- UI 部品: ダイアログ・モーダル・メニュー・ツールチップ・アコーディオン・タブ・カルーセル・ナビゲーション
- フォーム: 入力欄・バリデーション・autocomplete・送信の挙動
- レイアウト・レスポンシブ: グリッド・フレックス・流体タイポグラフィ・コンテナクエリ
- 動き: ページ遷移・スクロール連動・出現／消滅のアニメーション
- 表示速度: 画像・スクリプト・フォントの読み込み方
- アクセシビリティ・セキュリティに関わる実装

既存コードの軽い修正（文言・色・余白の調整など）では読まなくてよい。

## 読み方

1. ガイド一覧を取得する: `https://developer.chrome.com/docs/modern-web-guidance/guides/llms.txt`
2. 一覧から作業に合うガイドを選ぶ（複数あれば複数）。
3. ガイド本文を取得する。URL は
   `https://developer.chrome.com/docs/modern-web-guidance/guides/<カテゴリ>/<ガイドID>.md.txt`
   （例: `.../guides/ui-components/dialog.md.txt`）。
4. 読んだ内容を、下の優先項目と突き合わせてから実装する。

Web を取得できない環境では、このリポジトリの規則だけで実装し、MWG を参照できなかったことを作業報告に書く。

## Baseline ターゲット

**This project's Baseline target is Baseline Widely available.**

MWG のガイドは Baseline ターゲットによって推奨が変わる（ポリフィルの要否など）。案件で別のターゲットを使う場合は、
`AGENTS.md` ではなく案件固有のメモに書いて上書きする。

## MWG より Frelio の規則を優先する項目

`AGENTS.md` の「CSS 記法ルール（FLOCSS 亜種）」「テンプレート規約」は MWG より常に優先する。
MWG のサンプルコードはそのまま貼らず、次のとおり書き換える。

| MWG の推奨 | このリポジトリでの扱い |
|---|---|
| BEM 命名を持ち込まない | **適用しない。** 命名は `l-` / `c-` / `p-` / `e-` ＋ `__` ＋ `--` のまま |
| `@layer` / `@scope` で詳細度を管理する | **導入しない。** 1 class ルールで詳細度は平らに保たれている |
| ユーティリティクラス（視覚的に隠すクラスなど） | **使わない。** `foundation/_mixins.scss` に `@mixin` を定義して各クラスで `@include` する |
| サンプルが複数クラス・状態クラス（`.is-open` 等）を使う | class 属性は 1 クラスのみ。状態は `aria-*`・`data-*` 属性・擬似クラス（`:open`・`:popover-open`・`:user-invalid` 等）で表す |
| デザイントークンを `:root` のカスタムプロパティで階層化する | 値の定義は `foundation/_variables.scss` の Sass 変数。カスタムプロパティは**実行時に値が変わるもの**（テーマ切替・JS やインライン `style` から渡す値）だけに使う |
| グローバルな `*` リセットをしない | `foundation/_reset.scss` は現状のまま使う |
| クリティカル CSS を `<head>` にインライン化する | **しない。** CSS はページ別の `styles/index.scss` をビルドして読み込む |
| ネイティブの `@function --name()` | **使わない。** 対応ブラウザが限られる（MWG 自身も、他のブラウザに対応するなら Sass を使うよう書いている）。Sass の `@function` / `@mixin` を使う |

次の書き方は規則と両立するので、MWG のとおりに使ってよい。

- **`@container`（コンテナクエリ）**: 部品の幅に応じた切り替えに使ってよい。その部品のパーシャルに直接書く。
  ビューポート幅での切り替えは従来どおり `@mixin`（`tablet` / `desktop`）を使う。
- **ネスト**: `&:hover`・`&::before`・`&:has(...)` のような擬似クラス／擬似要素は可。`&__child`・`&--variant` のように
  **クラス名を `&` で接続するのは禁止**のまま。
- **ポリフィルが実行時に付けるクラス**（popover のポリフィルの `.\:popover-open` 等）は 1 class ルールの対象外
  （ルールの対象はテンプレートに書く class 属性）。
- セマンティックな HTML・`<dialog>`・`popover`・`inert`・`<search>`・`<details name>`、フォームの `autocomplete`、
  画像の `width` / `height` / `loading` / `fetchpriority`、`clamp()`・論理プロパティ・`dvh`、標準の JS API。

新しい CSS 構文を使ったら `npm run build` が通ること、出力された CSS に構文がそのまま残っていることを確認する
（Sass が解釈を変える場合がある）。

## gentl と併用するときの注意

gentl は `data-gen-scope` を持つ `<template>` と `data-gen-*` 属性だけを処理する。それ以外の `<template>`
（宣言的 Shadow DOM の `<template shadowrootmode>` を含む）・`data-*` 属性・`popover` 等の属性はそのまま出力される。
MWG の書き方で gentl の記法を変える必要はない。次の 3 点だけ注意する。

1. **兄弟を数える CSS**: 公開 HTML には `<template data-gen-scope>` のタグが残り、描画結果はその直前に兄弟として並ぶ
   （`<template>` に `data-gen-insert-before` を付けるため。付けないと直後。`docs/frelio/page-meta.md`）。
   本番では template の中身だけが空になり、タグは残る（`docs/frelio/template-bake.md`）。
   `:last-child`・`:nth-last-child()`・隣接セレクタ `+` / `~`・`sibling-count()` / `sibling-index()` はこの `<template>` も
   1 個と数える。`:last-of-type`・`:nth-last-child(1 of .c-xxx__item)` のように対象を絞るか、繰り返しを専用の親要素で包む。
2. **JS で `<template>` を取得するとき**: `document.querySelector('template')` のような広い指定は gentl のソースを拾う。
   実行時に複製する `<template>` には `data-gen-scope` を付けずに `id` を付けて特定する。gentl の `<template>` の中身は
   本番では空になるので、JS から読まない（読む必要があるときのオプトアウトは `docs/frelio/template-bake.md`）。
3. **ページの `<h1>`**: 各ページのテンプレートに 1 つ置く。`_parts/header.htm` には `<h1>` を置かない
   （全ページで重複する）。モーダル（`<dialog>`）内の見出しの扱いは MWG のガイドに従う。
