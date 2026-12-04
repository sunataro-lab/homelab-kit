---
description: ラック図のアプリで保存したレイアウト（rack-<名前>-<年月日>-<時分秒>.json）を、リポジトリの apps/rack/layouts/<名前>.json に取り込んで commit・push し、GitHub Actions が作った 3D（STL）と絵を取り込むまでを行う。中身は apps/rack/tools/push_layout.sh を動かすだけ。
when_to_use: 「ラック図を push して」「配置を GitHub に上げて」「3D 図を最新にして」「保存したレイアウトを反映して」と言われたとき。アプリの「保存・読込」→「ファイルに保存」のあとに使う。ダウンロードのフォルダを読むので手元の端末のセッションで使う。
argument-hint: [ファイル | --watch]
---

# ラック図のレイアウトを push する

アプリ（`apps/rack/index.html`）の「ファイルに保存」は、`rack-<名前>-<年月日>-<時分秒>.json` という名前でダウンロードのフォルダに保存する（例: `rack-home-20260101-145800.json`）。このスキルは、それをリポジトリに取り込んで GitHub に上げる。

| もの | 場所 |
|---|---|
| 取り込み先 | `apps/rack/layouts/<名前>.json`（名前ごとに 1 つ。履歴は git に残る） |
| 描き直し | `.github/workflows/rack-render.yml`（既定でオフ。リポジトリの変数 `RACK_RENDER` が `on` のときだけ、push で GitHub Actions が動く） |
| 見る場所 | GitHub の `apps/rack/layouts/render/<名前>/`（README に絵、`<名前>.stl` を開くと回して見られる） |
| 手順の本体 | `apps/rack/tools/push_layout.sh` |

## 0. どこで動いているか

- 手元の端末（Git Bash など）: そのまま 1 へ
- クラウドセッション（`uname` が Linux で `/c/Windows/System32/OpenSSH/ssh.exe` が無い）: ダウンロードのフォルダが無い。ユーザーが JSON を貼ったときだけ、`/tmp/rack-<名前>-<年月日>-<時分秒>.json` に書いてから、そのパスを引数にして 1 を行う（push 先はこのセッションのブランチになる）

## 1. 動かす

引数が無ければ、ダウンロードのフォルダでいちばん新しいレイアウトを取り込む。

```bash
bash apps/rack/tools/push_layout.sh
```

- 引数にファイルを渡せば、そのファイルを取り込む
- `--watch` は、保存されるたびに自動で取り込む（止めるまで動き続ける。Claude のセッションの中ではなく、ユーザーが Git Bash の窓で動かすものとして案内する）
- `--dry-run` で、何をするかだけを見られる。迷ったら先にこれ

スクリプトがやること（読んでおく。ここに書いてあること以外はしない）:

1. ファイル名の形と中身（`"schema": "homelab-rack/2"`、JSON として読めるか、5 MB 以下）を確かめる
2. `git pull --rebase --autostash`（GitHub Actions が足したコミットを先に取り込む）
3. 同じ内容なら何もしない。リポジトリのほうが新しく保存したもの（`savedAt`）なら止める（上書きは `--force`）
4. `apps/rack/layouts/<名前>.json` に写し、そのファイルだけを `git add`
5. `.githooks/pre-commit`（認証情報の検査）を通してから、そのファイルだけをコミット
6. いまのブランチに push（失敗したら取り込み直して 3 回まで）
7. `--wait` を付けたとき（または手元で `RACK_RENDER=on`）だけ、GitHub Actions のコミットを最大 5 分待ち、`git pull` で絵と STL を取り込む。描き直しを入れているかは `gh variable get RACK_RENDER` で見られる

## 2. 結果を伝える

- push したコミットと、GitHub の URL（絵と 3D）を伝える
- 取り込んだ `apps/rack/layouts/render/<名前>/3d.png` があれば、見せる
- 止まったときは、スクリプトが出した理由をそのまま伝える。`--force` や `--no-verify` を勝手に付けて動かし直さない
  - 「認証情報の検査で止まった」: レイアウトのメモ欄などに鍵やパスワードが入っている。中身をユーザーに確かめてもらう（値を会話に出さない）
  - 「のほうが新しい」: ほかの端末で新しく保存したものが入っている。どちらを残すかユーザーに聞く

## 3. 作業ログ

- レイアウトの push そのものは、リポジトリの図の更新なので作業ログは要らない
- 実物の配置や配線を変えた（機器を動かした・ケーブルを差し替えた・電源をつなぎ替えた）ことを図に反映したのなら、その**実物の変更**を「変更履歴・作業ログ」に 1 行残す（分類は「設定変更」、対象の機器、変えたこと、レイアウトのコミット）

## 前提と、分からないこと

- ダウンロードのフォルダは、Windows のユーザーの `Downloads`（`$USERPROFILE/Downloads`）を見る。ダウンロードの場所を変えている（OneDrive など）なら `RACK_DOWNLOADS=/c/Users/<名前>/<フォルダ>` を付けて動かす
- push は、いまいるブランチに行う。main 以外なら、絵もそのブランチにできる
- GitHub Actions の描き直しは既定でオフ。入れているときは 1 分ほど
