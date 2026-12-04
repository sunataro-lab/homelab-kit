---
description: Notion の台帳（と、手元の端末なら実機）からネットワークの構成を集め、diagrams/network.json を作り直して、見やすい構成図（SVG / PNG / なぞると強調される HTML）を描き、Notion の「ネットワーク構成図（自動生成）」ページに載せる。台帳と実機、台帳どうしの食い違いは一覧にしてユーザーに見せ、推測では埋めない。
when_to_use: 「構成図を作り直して」「ネットワーク図を最新にして」「Notion の構成図が古い」「図で全体を見たい」と言われたとき。ゲストの追加や削除、VLAN・ポート・フィルタの変更、移設のあと（/new-guest、/rtx-change、/ledger-audit の後始末）にも使う。台帳だけで描くならクラウドセッションでも動く。実機と突き合わせるのは手元の端末のセッションだけ。
argument-hint: [ledger|live]
---

# ネットワーク構成図を作り直す

図は**台帳の写し**である。正は Notion の台帳で、図はそこから機械的に描く。図を手で直さない。

| ファイル | 役割 |
|---|---|
| `diagrams/network.json` | 構成のデータ（台帳から作る写し）。書式は `diagrams/README.md`。リポジトリに入っているのは架空の見本で、最初の実行で自分の構成に置き換える |
| `diagrams/render_network.py` | network.json から `network.svg` と `network.html` を描く（Python の標準ライブラリだけ） |
| `diagrams/to_png.js` | `network.svg` を PNG にする（Playwright が要る） |
| Notion「ネットワーク構成図（自動生成）」 | 載せる先。「🖥️ 自宅鯖」ページの下。無ければ最初の実行で作る（ユーザーに確かめてから） |

引数が `ledger` なら台帳だけで描く。`live` なら実機とも突き合わせる（手元の端末のみ）。無ければ、動いている場所で決める（下の 0）。

## 0. どこで動いているか

- `uname` が Linux で `/c/Windows/System32/OpenSSH/ssh.exe` も `site/site.json` の ssh も届かない → **クラウドセッション**。台帳だけで描く。実機の値を推測で足さない。図の注記と Notion のページに「実機との突き合わせ: 未実施」と書く
- 手元の端末 → 実機とも突き合わせられる（2 の手順）
  - `python3`（Windows は `py -3`）と Node.js の Playwright があるかを先に確かめる。無ければ、突き合わせの結果で network.json を直すところまで手元でやり、描画と Notion への掲載はクラウドセッションで行う

## 1. 台帳を読む（どこで動いていても行う）

データベースは名前で `notion-search` して見つけ、fetch してスキーマを確かめる。

- **ネットワーク台帳**: VLAN、サブネット、ゲートウェイ、DHCP の範囲、ポート、フィルタ
- **構成台帳**: ホスト・VM・LXC の状態、IP、VMID、つながるブリッジ。状態が「廃止」と「撤去済み（復元可）」の行は図に載せない
- **「🖥️ 自宅鯖」ページ**: 構成の要約、手で描いた図があればそれも
- **データベース「未確認のこと」**: 分類「ネットワーク・回線」で状態「未確認」の行
- **作業ログ**: network.json の `generated_at` より後の行で、ネットワーク・ゲスト・ファイアウォールに触れたもの。台帳への反映が漏れている変更を拾うため
- **`CLAUDE.md` の既知の罠と `site/SITE.md`**: フィルタの順番、pve-firewall、NAT のブリッジの firewall=1 など

同じことが 2 か所に書いてあって食い違うときは、新しい日付の記録を図に使う。そのうえで、食い違いとして報告する（3）。黙ってどちらかに寄せない。

**台帳はプロパティだけでなく、本文の日付つきの節まで読む。** プロパティの長い文を書き換えずに、本文に「〇〇の記述はこの日より前の記録」という節を足して直していることがある。プロパティだけを見ると古い記述を拾う。

## 2. 実機と突き合わせる（手元の端末、`live` のときだけ）

`pve-inspector` に読み取りだけで頼む。全文を持ち込まず、表に要る値だけを返させる。

| 対象 | 見るもの（例） |
|---|---|
| PVE のホスト | `ip -br link` と `ip -br addr`（NIC 名と IP）、`/etc/network/interfaces` のブリッジと bridge-ports、`ethtool <nic>` の Speed と Link detected、`qm list` と `pct list`（状態）、各ゲストの `net0` 行（ブリッジ、IP、firewall=1 の有無）、`pve-firewall status`、Tailscale を使っていれば `tailscale status` の自分の行と広告している経路 |
| PBS のホスト | `ip -br addr`、`ethtool <nic>` の Speed |
| ルータ | RTX なら `/rtx-backup` の**伏せ字版**（`logs/` の最新の `*.masked.txt`）を読む。原本は開かない。`lan type lan1` の port-based-option、`vlan port mapping`、`ip vlanN address`、`ip vlanN secure filter in` の順番、`dhcp scope`。ほかの機種は、ユーザーに画面か設定の該当部分（認証情報を除く）を見せてもらう |

- **物理のつながり（どのポートに何が挿さっているか）は、実機の設定からは分からない**。リンクの有無と速度までしか分からない。ポートの対応はユーザーに目で見てもらうか、台帳のままにする

## 3. 食い違いを見せる

表にしてユーザーに見せる。

| 項目 | 台帳 | 実機（または別の台帳） | 図にどちらを使ったか |
|---|---|---|---|

- 台帳を直すかはユーザーに聞く。直すのは、ユーザーが確かめた項目だけ。`ledger-updater` に頼む（手順は `/ledger-audit` と同じ）
- 実機のほうが意図せず変わっていることもある（設定が戻った、ゲストが止まったまま など）。台帳が古いと決めつけない
- 分からないことは network.json の `unknowns` に書き、Notion のデータベース「未確認のこと」にも分類「ネットワーク・回線」で 1 行足す（ネットワークに関するものだけ。どちらにも同じ文を書く）

## 4. network.json を直す

- 書式は `diagrams/README.md`。機器の追加は `nodes`、つながりは `uplink`（物理機器）か `host` と `bridge`（ゲスト）。ハイパーバイザの拡張スロットと BMC は `hw`
- 初回は、見本を消して自分の構成で書き直す。見本の `id`（`pve1` など）は `site/SITE.md` の別名に合わせる
- `generated_at` を今日に、`generated_by` に「どこで・何から作ったか・実機と突き合わせたか」を書く。`sources` の `checked` も今日に
- **認証情報を書かない**（`CLAUDE.md` 絶対ルール 1）。鍵のフィンガープリント、トークン、パスワードの保管場所の中身も書かない
- 値が分からない項目は空にし、`unknowns` に回す。もっともらしい値で埋めない
- このリポジトリを公開しているなら、自分の network.json を push しない（`.gitignore` に足すか、private のリポジトリで使う）

## 5. 描いて、目で確かめる

```bash
python3 diagrams/render_network.py
```

```bash
node diagrams/to_png.js
```

- `diagrams/network.png` を `Read` で開いて、文字と線の重なり、はみ出し、カードの抜けを目で見る。機器を足すと列の高さや線の通り道が変わるので、毎回見る
- 操作できる版の試験: `node diagrams/test_html.js`（見本の構成を前提にした試験。自分の構成に置き換えたら、期待値を合わせて直すか、見本で流す）
- 崩れていたら `render_network.py` を直す（network.json に描き方のための値を足さない）
- `to_png.js` が Playwright を見つけられないときは PNG を作らずに進め、Notion には HTML だけを載せる
- ラック図のアプリ（`apps/rack/`）を使っているなら、アプリ用の写しも作り直す: `python3 apps/rack/build_data.py`（`apps/rack/homelab-network.js` ができる）

## 6. Notion に載せる

1. `notion-create-file-upload` を 2 回呼ぶ（`network-YYYY-MM-DD.html` と `network-YYYY-MM-DD.png`）。返ってきた `upload_url` に、`upload_headers` を付けて `curl -F file=@...` で POST する
   - `upload_headers` の値は短時間だけ使える認証情報。ファイルやログに書かない。コマンドに直接渡して、その場で使い切る
   - `notion-create-attachment` の `content` に HTML の全文を渡すこともできる（200 KiB まで）が、会話が重くなるのでファイルのアップロードを使う
2. 「ネットワーク構成図（自動生成）」ページを `notion-fetch` で読み、`update_content` で次を差し替える（ページが無ければ、ユーザーに確かめてから「🖥️ 自宅鯖」の下に作る）
   - `<embed source=...>` を新しい HTML に、`<image source=...>` を新しい PNG に
   - 冒頭の注意書きの「最終生成」の日付と、「実機との突き合わせ」（実施 / 未実施）
   - 「今回の生成で気づいたこと」を今回の 3 の内容に（古い内容は消してよい。作業ログに残すため）
3. 「🖥️ 自宅鯖」ページに手で描いた図があれば消さない。大きく食い違ってきたら、直すかどうかをユーザーに聞く

## 7. 記録する

- `diagrams/network.json`、`diagrams/network.svg`（と、使っていれば `apps/rack/homelab-network.js`）をコミットする（`network.html` と `network.png` は作り直せるので入れない。`diagrams/.gitignore`）
- コミットの前に `bash .githooks/pre-commit` を流す（クラウドのコンテナでは hook が自動では効かない）
- 作業ログに 1 行: 分類「調査・検証」。何から描いたか、実機と突き合わせたか、見つけた食い違い、Notion のページの URL
- 台帳を直したときは、その作業ログも別に 1 行（`ledger-updater` が書く）

## ラック図のアプリとの関係

`apps/rack/` のアプリは、物理の置き場所（ラックの何 U 目か）と配線を扱う。network.json を読み込むと、機器と既知のケーブルを「未設置」の棚に並べる。物理の置き場所は台帳に無いので、アプリの側で決める。アプリで決めた置き場所が実態になったら、構成台帳の備考に書くかをユーザーに聞く。
