---
description: このキットを自分の自宅鯖に合わせる初期設定。手元の道具を確かめ、ホスト（ssh の別名と役割）を聞いて読み取りだけで確かめ、site/SITE.md と site/site.json を作り、Notion に台帳（構成・ネットワーク・作業ログ・TODO・未確認のこと）を作るか既存のものとつなぐ。最後にガードの試験と、台帳の初期埋めの案内まで。
when_to_use: 初めてこのリポジトリで Claude Code を起動したとき（site/SITE.md が無いとき）。「初期設定をしたい」「自分の環境に合わせて」「ホストを足した・変えた」「site.json を作り直して」と言われたとき。ホストや任意の部品（PBS・ルータ・RAID・監視）が増減したときにも、やり直してよい。手元の端末（自宅サーバに届く端末）で使う。
argument-hint: [やり直す項目（hosts / notion / all）]
---

# 初期設定（/setup）

このキットは、環境ごとの値をすべて `site/` に置き、ほかのファイル（CLAUDE.md・スキル・ガード）は共通にしてある。`/setup` は `site/` を作り、Notion の台帳を用意する。

**実機には変更を加えない。** ホストに入るのは読み取りのコマンドだけ。Notion へのページ・データベースの作成は、作る前に一覧を見せて確認を取る。

やり直し（引数 `hosts` / `notion`）のときは、該当する節だけ行い、既存の `site/` を上書きする前に差分を見せる。

## 0. 前提を確かめる

1. `bash tools/doctor.sh` を流す。「不足」があれば、出ているコマンドをユーザーに `!` で打ってもらう（Claude は入れない）。shfmt が無いとガードが Bash を全部止めるので、最初に解決する
2. `git config core.hooksPath` が `.githooks` でなければ、`git config core.hooksPath .githooks` を提案して打つ（認証情報のコミット止め）
3. Notion が `/mcp` に出ているか（claude.ai のコネクタ）。出ていなければ、claude.ai の「設定 > コネクタ」で Notion をつなぎ、`/status` で claude.ai のアカウントでログインしていることを確かめてもらう。`ANTHROPIC_API_KEY` が環境にあるとコネクタは読み込まれない
4. クラウドセッション（`uname` が Linux で `~/.ssh/config` が無い）なら、1〜2 節（実機の確認）は飛ばし、ユーザーから聞いた値だけで下書きを作り「実機で未確認」と書く

## 1. ホストを聞く

AskUserQuestion か会話で聞く。**推測で埋めない。**

- **ssh の別名**: `~/.ssh/config` に定義した名前（例: pve1 / pbs1 / router1）。まだ無ければ、README の「SSH の準備」を案内して、ユーザーが作るのを待つ（鍵は Claude が作らない・読まない）
- **役割**: `pve`（Proxmox VE）/ `pbs`（Proxmox Backup Server）/ `router`（ssh でコマンドを渡せないルータ）/ `guest`（ssh で直接入る VM / LXC）/ `linux`（ほかの Linux）
- **機種・メモ**（任意）: SITE.md の表に書く。シリアル番号やグローバル IP は書かない
- **ルータの機種**: YAMAHA RTX なら `/rtx-change`・`/rtx-backup` を使える。ほかの機種なら、その 2 つは使わない（SITE.md の「任意の部品」に書く）
- **手元の端末**: `hostname` と OS、どこの LAN にいるか、どのホストに届くか
- **認証情報の保管場所の名前**（任意）: 例「パスワードマネージャの自宅鯖フォルダ」。値は聞かない

`~/.ssh/config` に別名があるかは `ssh -G <別名>` の `hostname` 行で確かめてよい（`identityfile` の行は表示しない。`| grep -E '^(hostname|user|port) '` で絞る）。

## 2. 読み取りだけで確かめる

ガードが許可する読むだけの ssh で、1 台ずつ確かめる（Windows は `/c/Windows/System32/OpenSSH/ssh.exe`、Mac / Linux は `/usr/bin/ssh`）。**`site/site.json` を作る前は、読むだけの ssh も確認（ask）になる**ので、ユーザーに承認してもらうか、先に 3 節の `site/site.json` だけ作ってから流す。

PVE（役割 `pve`）:

| 確かめること | コマンド |
|---|---|
| 届くか・名前 | `hostname` |
| 版 | `pveversion` |
| クラスタか | `pvecm status`（失敗したら「クラスタを組んでいない」） |
| ストレージの種類 | `pvesm status` |
| ZFS を使っているか | `zpool list`（コマンドが無い・プールが無いなら使っていない） |
| ハードウェア RAID | `lspci` を手元で `grep -i raid`。MegaRAID なら `/opt/MegaRAID/storcli/storcli64 /c0 show` |
| vzdump の保存先 | `pvesm status` の `dir` / `nfs` / `cifs` 型で backup を置くもの。パスは `pvesh get /storage --output-format json`（手元で `jq '.[] | {storage, type, path, content}'` に絞る。`encryption-key` などの値は出さない） |
| ゲストの一覧 | `qm list` / `pct list`（台帳の初期埋めに使う。SITE.md には書き写さない） |

PBS（役割 `pbs`）: `hostname`、`proxmox-backup-manager versions`、`proxmox-backup-manager datastore list`。

ルータ: ssh でコマンドを渡せない機種が多いので、ここでは確かめない（`/rtx-backup` などで別に扱う）。

結果は「確かめた / 確かめられなかった（理由）」で一覧にしてユーザーに見せる。

## 3. site/ を作る

ひな形は `site.example/`。値を埋めて `site/SITE.md` と `site/site.json` を作る。

- `site/site.json`
  - `hosts`: 1 節の別名と役割。`role` が `router` 以外は、ガードが「読むだけの ssh」を許可する接続先になる
  - `backup_dirs`: 2 節で見つけた vzdump の保存先のパス（ディレクトリ型）。無ければ空の配列。PBS だけなら空
- `site/SITE.md`
  - 構成の要約、ホストの表、ストレージ（見るときのコマンド）、手元の端末、認証情報の保管場所の名前
  - **この環境で使ってはいけないコマンド**: 2 節で「使っていない」と分かった仕組みのコマンド（クラスタでなければ `pvecm status`、ZFS でなければ `zpool status` など）
  - **任意の部品**の表: PBS・ルータの機種・ハードウェア RAID・監視の MCP・homelab-health・Docker のゲストの有無
  - 環境固有の罠: 最初は「（まだ無い）」。ユーザーが知っている罠があれば聞いて足す
  - ゲストの一覧・IP・版は書かない（台帳に書く）

作ったら中身を見せ、`bash tools/doctor.sh` で `site/site.json` を読めることを確かめる。

`site/` は `.gitignore` で除いてある（公開のリポジトリから写したまま push しても、環境が漏れないように）。自分の private のリポジトリで複数の端末に同期したいなら、`.gitignore` の `site/` の行を外してよいことを伝える。

## 4. Notion の台帳

形は `docs/notion-schema.md`。まず `notion-search` で「自宅鯖」「構成台帳」などを探し、既存のものがあるかを確かめる。

- **無い**: 作るもの（親ページ「🖥️ 自宅鯖」と 5 つのデータベース、項目と選択肢）を一覧にして確認を取ってから作る。置き場所（どのページの下か、ワークスペースの直下か）はユーザーに聞く。「（環境に合わせる）」の選択肢は 1 節のホスト・機器の名前で作る。リレーションは双方向で張る（構成台帳「変更履歴」⇔ 作業ログ「対象」、作業ログ「関連する TODO」⇔ TODO「関連する作業ログ」）
- **有る**: 項目の名前と種類を `docs/notion-schema.md` と突き合わせ、違いを一覧にする。足りない項目を足すか、名前を直すかはユーザーが決める（データベースの形の変更は承認のまま）
- 親ページ「🖥️ 自宅鯖」の本文に、このリポジトリの CLAUDE.md の「絶対ルール」の要約と、手順書を置く場所であることを書く
- 「メンテナンス・TODO」に、`docs/notion-schema.md` の「/setup が足す定期作業」を足すかを聞く（使わない部品のものは除く）。最終実施日は空、期日は今日から 1 周期後でよいかを聞く
- 最後に「変更履歴・作業ログ」に 1 行: 作業名「初期設定（/setup）」、分類「新規構築」、変更内容に作ったもの、結果「成功」

## 5. 仕上げ

1. `bash .claude/hooks/tests/run.sh` を流す（数分かかる。全部期待どおりで終わるか）
2. 日本語の決まりのフック（任意）: README の「日本語の返答のフック」を案内する（ユーザー設定に入れるもの。Claude は書き換えない）
3. 台帳の初期埋め: `/ledger-audit` で、2 節で見たゲストの一覧を構成台帳に入れていくことを提案する（今やるかはユーザーが決める）
4. ネットワーク構成図が欲しければ `/network-diagram`、ラック図は `apps/rack/index.html`（`apps/rack/README.md`）
5. やったことと残ったこと（確かめられなかったホスト、決めていない部品）をまとめる。残ったことは「未確認のこと」に足す

## しないこと

- ssh の鍵を作る・読む・`~/.ssh/config` を書き換える（ユーザーがやる。README に手順）
- 実機の設定の変更（ファイアウォール・ストレージ・ユーザー作成など）
- `settings.json` の deny / ask を緩める
- 認証情報（パスワード・トークン・鍵）を聞く・書く
