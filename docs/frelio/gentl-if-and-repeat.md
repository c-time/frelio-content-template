# gentl の条件分岐（data-gen-if）と繰り返し（data-gen-repeat）の挙動

> AI コーディングアシスタント向け文書の一部。入口（必ず守るルールと索引）はリポジトリ直下の `AGENTS.md`。

テンプレートエンジン `@c-time/gentl` **1.4.0 以降**の挙動をまとめる。1.4.0 で、空配列の判定と繰り返しの失敗時の
扱いが gentl 本体の README どおりに直った。サイトに入っている版は `npm ls @c-time/gentl` で確認でき、
1.3.x のままなら `npm update @c-time/gentl` で上げる（1.3.x での違いは末尾の「1.3.x との違い」）。

## data-gen-if の真偽判定

配列は件数で、それ以外は JavaScript の真偽値で判定する。

| 値 | 判定 |
|---|---|
| 未定義（キーが無い）・`null`・`false`・`0`・`""` | 偽（出さない） |
| **空配列 `[]`** | **偽（出さない）** |
| 1 件以上の配列 | 真（出す） |
| 空オブジェクト `{}` | 真（出す） |
| 文字列 `"false"`・`"0"` | 真（出す） |

### 0 件のとき見出しごと出さない

配列そのものを `data-gen-if` に渡す。未定義・`null`・空配列のどれでも偽になり、警告も出ない:

```html
<template data-gen-scope="" data-gen-if="relatedItems">
  <section class="related">
    <h2>関連記事</h2>
    <ul>
      <template data-gen-scope="" data-gen-repeat="relatedItems" data-gen-repeat-name="item">
        <li data-gen-text="item.title">関連記事タイトル</li>
      </template>
    </ul>
  </section>
</template>
```

- `data-gen-if="relatedItems.length"` でも判定できる（`0` は偽）。ただし `relatedItems` が未定義・`null` のときは
  偽になるうえにデータ参照の警告がレポートに出るので、配列そのものを渡すほうがよい。
- 判定は外側の `<template>` に付ける。要素（`<section data-gen-if="relatedItems">`）に付けても見出しは消えるが、
  要素の `data-gen-if` は中の `<template>` を展開したあとに評価されるため、未定義・`null` のとき内側の繰り返しが
  警告を出す（次節）。

## data-gen-repeat が描画できないときはスキップして警告する

次の場合、gentl は**その繰り返しだけを描画せず、警告を出して続行する**（ページは生成される）。警告は
`generate:html` のレポートに出る。

| 状況 | 警告メッセージ |
|---|---|
| 繰り返す対象が配列でない（未定義・`null`・文字列・オブジェクト） | `Repeat skipped: "<data-gen-repeat の値>" is not array (<型>)` |
| `data-gen-repeat-name` が無い・空 | `Repeat skipped: data-gen-repeat-name is missing` |

空配列 `[]` は警告にならず、0 回繰り返す（何も出ない）。

### 任意項目の配列は `<template>` 自身に data-gen-if を付ける

未入力の記事がありうる配列（任意のタグ・関連リンク等）は、**繰り返す `<template>` 自身**に
`data-gen-if` を付ける。`<template>` の `data-gen-if` は繰り返しより先に評価されるので、未定義・`null`・空配列なら
繰り返しごとスキップされ、警告も出ない:

```html
<ul>
  <template data-gen-scope="" data-gen-if="tags" data-gen-repeat="tags" data-gen-repeat-name="tag">
    <li data-gen-text="tag.name">タグ</li>
  </template>
</ul>
```

**外側の要素に付けた `data-gen-if` では警告を防げない。** 要素の `data-gen-if` はその中の `<template>` を
展開したあとに評価されるため、先に繰り返しが評価される:

```html
<!-- tags が未定義だと、div は消えるが、内側の繰り返しが「Repeat skipped」の警告を出す -->
<div data-gen-if="tags">
  <template data-gen-scope="" data-gen-repeat="tags" data-gen-repeat-name="tag">…</template>
</div>
```

見出しごと消したい場合は、前節のとおり外側の `<template>` に `data-gen-if` を付ける。

### data-gen-scope は入れ子の `<template>` にも必要

gentl が処理するのは `data-gen-scope` 属性を持つ `<template>` だけ。入れ子の `<template>` も含め、
`data-gen-repeat` / `data-gen-if` / `data-gen-include` を付けた `<template>` には必ず `data-gen-scope=""` も付ける。
付け忘れるとエラーにもならず、その `<template>` は**何も描画されない**。

## 処理順

`<template data-gen-scope>` 単位と、その中の要素単位で順序が異なる。

**`<template>` 単位**（`<template>` 1 つにつき）:

1. `data-gen-if` — 偽ならこの `<template>` を丸ごとスキップ（中身は評価されない）
2. `data-gen-comment` — 付いていればスキップ
3. `data-gen-include` — 付いていれば取り込んで描画し、ここで終わる（同じ `<template>` の `data-gen-repeat` は使われない）
4. `data-gen-repeat` — `data-gen-repeat-name` の有無 → 対象が配列か、を確認（満たさなければ警告してスキップ）し、要素ごとに下の「要素単位」を実行

**要素単位**（`<template>` の中身。繰り返しなら 1 件ごと。`data-gen-include` で取り込んだ中身も 2.〜7. の順）:

1. `data-gen-comment` の要素を削除
2. 入れ子の `<template data-gen-scope>` を展開（上の「`<template>` 単位」を再帰）
3. `data-gen-text`
4. `data-gen-html`
5. `data-gen-json`
6. `data-gen-attrs`
7. `data-gen-if` — 偽ならその要素を削除（中の入れ子 `<template>` は 2. で既に評価済み）

## 1.3.x との違い

`@c-time/gentl` 1.3.x では次の点が異なる。1.3.x 向けに書いたテンプレートは 1.4.0 でも同じ出力になるので、
書き直す必要はない。

| | 1.3.x | 1.4.0 以降 |
|---|---|---|
| `data-gen-if` に空配列 `[]` | 真（出す） | 偽（出さない） |
| `data-gen-repeat` の対象が配列でない／`data-gen-repeat-name` が無い | 例外。そのページが生成されない（`RENDER_ERROR`） | その繰り返しだけスキップして警告 |
| データパスの途中が `null`（`items` が `null` のときの `items.length` など） | 例外。そのページが生成されない | 値なし（偽）として扱い警告 |

1.3.x で 0 件の見出しを消すには、外側の `<template data-gen-if="items">` で値の有無を、内側の要素の
`data-gen-if="items.length"` で件数を判定する 2 段の書き方が必要だった。
