# apps/rack/layouts/ — ラック図のレイアウト

ラック図のアプリ（`apps/rack/`）で書き出した JSON の置き場所。実物に合わせた配置ができたら、ここに保存してコミットし、push する。

描き直しを入れていれば、push すると GitHub Actions（`.github/workflows/rack-render.yml`）が **`render/<名前>/`** を作り直して、同じブランチにコミットする。**描き直しは既定でオフ。** 使うときは、リポジトリの Settings > Secrets and variables > Actions > Variables に `RACK_RENDER` = `on` を足す（Actions の画面の Run workflow で 1 回だけ動かすこともできる）。

- `render/<名前>/README.md` … 色つきの絵（立体・正面・背面・左右の側面）、機器の一覧、確認の結果
- `render/<名前>/<名前>.stl` … 3D。GitHub でこのファイルを開くと、画面の中でドラッグして回し、ホイールで拡大できる（色は付かない）
- `render/README.md` … レイアウトの一覧

自分の配置を置くリポジトリは private にする。GitHub Pages のような外に公開するものは使わない（IP やフィルタの規則が入っているため）。

## 手順

1. アプリで配置を作る（`apps/rack/index.html`、または claude.ai のアーティファクト）
2. 「保存・読込」→「書き出す」で、レイアウトの名前（英数字と `_` `-`、既定は `home`）を入れて「ファイルに保存」。ダウンロードのフォルダに次の形の名前で保存される

   **`rack-<名前>-<年月日>-<時分秒>.json`**（例: `rack-home-20261031-145800.json`。時刻は保存した端末の時計。JSON の中にも `layoutName` と `savedAt` が入る）

3. 手元の端末の Git Bash で、リポジトリのフォルダから次を動かす。いちばん新しいレイアウトを `apps/rack/layouts/<名前>.json` に取り込み、commit・push するまでを自動で行う。描き直しを入れているなら `--wait` を付けると、描き直しを待って取り込む（Claude には「ラック図を push して」＝ `/rack-push`）

   ```bash
   bash apps/rack/tools/push_layout.sh
   ```

   保存するたびに自動で push したいときは、Git Bash の窓をもう 1 つ開いて、見張りを動かしておく（Ctrl+C で止める）

   ```bash
   bash apps/rack/tools/push_layout.sh --watch
   ```

4. GitHub で `apps/rack/layouts/render/<名前>/` を開く（スクリプトが URL を出す）

`push_layout.sh` は、取り込むファイル以外の変更をコミットに入れない。リポジトリのほうが新しく保存したもの（ほかの端末から push したもの）なら止まる（上書きは `--force`）。認証情報の検査（`.githooks/pre-commit`）も通す。何をするかだけ見たいときは `--dry-run`。

ダウンロードのフォルダは Windows のユーザーの `Downloads` を見る。場所を変えているなら `RACK_DOWNLOADS=/c/Users/<名前>/<フォルダ>` を付ける。

手で push するときは、Actions がブランチにコミットを足すので、**push する前に `git pull --rebase`** する。

## 手元で作るとき（Node.js と Playwright がある環境）

```bash
node apps/rack/tools/render_layouts.js
```

Playwright が無ければ `--no-png` で STL と README だけを作る。1 つのファイルだけを STL にするなら `node apps/rack/tools/export_stl.js <レイアウト.json> <出力.stl>`。

## いま置いてあるもの

- まだ無い。アプリを開くと台帳（`diagrams/network.json`）から自動で並べるので、実物に合わせて直して「ファイルに保存」し、`/rack-push` で取り込む
