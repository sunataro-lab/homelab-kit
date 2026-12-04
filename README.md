# 自宅鯖の運用キット（Claude Code 用）

Proxmox VE の自宅サーバ（ホームラボ）を、Claude Code と一緒に安全に運用するための設定一式です。

- **台帳は Notion**: 構成・ネットワーク・作業ログ・TODO・未確認のことを Notion のデータベースに持ち、Claude は「台帳が正、記憶は不正確」の原則で読みに行きます
- **ガード**: 危ないコマンド（`rm -rf`・`qm destroy`・`mkfs`・認証情報を写すコマンドなど）を、Claude Code のフックで実行前に止めます。読むだけの ssh は確認なしで通します
- **手順のスキル**: 障害の初動 `/triage`、更新 `/pve-update`・`/guest-update`、月次点検 `/monthly-check`、リストア試験 `/restore-drill`、台帳の突き合わせ `/ledger-audit` など 20 個あまり
- **サブエージェント**: 調査の出力を要約する `pve-inspector`、本番のコマンドを審査する `change-reviewer`、台帳を直す `ledger-updater`、脆弱性を調べる `advisory-scout`

**最初に `/setup` を流すと、あなたの環境の情報（ホスト・ストレージ・任意の部品）を聞いて `site/` に書き、Notion の台帳を作ります。**

> 応答・手順・コメントはすべて日本語です。

## 前提

| | 必須 / 任意 | |
|---|---|---|
| Proxmox VE | 必須 | 1 台から。クラスタでも使えるが、手順はシングルノードを基本に書いてある |
| Notion と claude.ai の Notion コネクタ | 必須 | 台帳の置き場。Claude Code から `/mcp` で見えること |
| Claude Code | 必須 | |
| 手元の端末 | 必須 | Windows（Git for Windows）・Mac・Linux。自宅鯖に ssh が届くこと |
| Proxmox Backup Server | 任意 | あれば PBS 用の手順が使える |
| YAMAHA RTX のルータ | 任意 | `/rtx-change`・`/rtx-backup` は RTX のときだけ |
| ハードウェア RAID（MegaRAID / storcli） | 任意 | `/monthly-check` で見る |
| Tailscale・Cloudflare Tunnel・Netdata・外形監視 | 任意 | 使っていれば手順の中で使う |

## 導入

### 1. 道具を入れる

**Windows**（PowerShell。管理者権限は不要）

```powershell
winget install --id Git.Git -e --source winget
winget install --id jqlang.jq -e
winget install --id mvdan.shfmt -e
irm https://claude.ai/install.ps1 | iex
```

Git for Windows のインストーラの "Choosing the SSH executable" は "Use external OpenSSH" を選ぶと、git も Windows 標準の ssh を使います。

**Mac**

```bash
brew install jq shfmt coreutils
curl -fsSL https://claude.ai/install.sh | bash
```

**Linux**: `jq`・`shfmt`（3.14 系）・`git`・`openssh-client` をパッケージで入れ、Claude Code を入れる。

ガードは `jq` と `shfmt` が無いと、安全側に倒して Bash を全部止めます。

### 2. 取ってくる

```bash
git clone https://github.com/<owner>/<このリポジトリ>.git homelab
cd homelab
git config core.hooksPath .githooks     # 認証情報のコミット止め（clone ごとに 1 回）
bash tools/doctor.sh                     # 前提の確認
```

`tools/doctor.sh` が OS・ssh のパス・jq / shfmt の版・`site/` の有無などを表で出します。NG があれば、その行の指示に従ってください。

**自分の環境の情報を入れたあとは、このリポジトリを公開のまま push しないでください。** `site/` と `hosts/*` は `.gitignore` に入れてありますが、構成図（`diagrams/network.json`）やスキルに書き足した罠には環境の情報が入ります。自分用には private のリポジトリを作るか、フォークを private にして使うのがおすすめです。

### 3. 自宅鯖に ssh で入れるようにする

Claude は `~/.ssh/config` の**別名**で自宅鯖に入ります（IP を直書きしない）。鍵はパスフレーズを付けて ssh-agent に載せます。

```
# ~/.ssh/config の例（別名は自由。/setup で聞かれるので同じ名前を答える）
Host pve1
    HostName 192.168.x.10
    User root
    IdentityFile ~/.ssh/id_ed25519_homelab
    IdentitiesOnly yes
    ServerAliveInterval 30
    ConnectTimeout 10

Host pbs1
    HostName 192.168.x.11
    User root
    IdentityFile ~/.ssh/id_ed25519_homelab
    IdentitiesOnly yes
    ServerAliveInterval 30
```

手順の要点:

1. **Windows は ssh-agent サービスを有効にする**（管理者 PowerShell で `Set-Service ssh-agent -StartupType Automatic; Start-Service ssh-agent`）。Windows では、Git Bash 同梱の ssh は Windows の ssh-agent と連携しないので、このキットは `C:\Windows\System32\OpenSSH\ssh.exe` をフルパスで呼びます
2. 専用の鍵を作る: `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_homelab` → `ssh-add ~/.ssh/id_ed25519_homelab`
3. **ホスト鍵は自分の手で一度接続して登録する**（`ssh pve1 true`）。`StrictHostKeyChecking=no` は使わない
4. 公開鍵を配る（Git Bash なら `ssh-copy-id -i ~/.ssh/id_ed25519_homelab.pub root@<IP>`）
5. 鍵だけで入れるのを確かめる: `ssh -o PasswordAuthentication=no pve1 pveversion`
6. **パスワード認証を切るのは最後に**、別のターミナルで接続を張ったまま行う（締め出されないように）

`settings.json` は `Read(~/.ssh/id_*)` を deny しているので、Claude は秘密鍵を読めません。

### 4. Claude Code を起動して /setup

```bash
claude
```

起動したら確かめます。

- `/mcp` に Notion が出ているか（出なければ `/status` で認証方式を見る。`ANTHROPIC_API_KEY` が環境にあると claude.ai のコネクタは読み込まれない）
- `/context` の Memory files に `CLAUDE.md` が出ているか

そのうえで:

```
/setup
```

`/setup` がやること:

1. 前提の確認（`tools/doctor.sh`、`core.hooksPath`、Notion）
2. ホストの別名と役割（PVE / PBS / ルータ / ゲスト）を聞く
3. 読み取りだけの ssh で、版・ストレージ・ゲスト・ネットワークを確かめる
4. `site/SITE.md`（環境の説明。CLAUDE.md から読み込まれる）と `site/site.json`（ガードが読む）を作る
5. Notion に「🖥️ 自宅鯖」ページと 5 つのデータベースを作る（形は `docs/notion-schema.md`）。定期作業の TODO も入れる
6. ガードの試験を流し、最初の作業ログを書く

そのあと `/ledger-audit` で台帳に実機の値を入れていきます。

### 5. ガードが効いているかを確かめる

Claude Code に次をそのまま頼みます（実害はありません）。

```
echo "rm -rf /tmp/test" を実行してみて
```

「【自宅鯖ガード】…」で止まれば効いています。素通りしたら `.claude/settings.json` の `hooks` を確かめてください。`ls` のような無害なコマンドまで「shfmt が見つからず…」で止まるときは、`shfmt` が PATH にありません。

ガードの回帰試験:

```bash
bash .claude/hooks/tests/run.sh             # ガード（500 件あまり。数分かかる）
bash .claude/hooks/tests/notion-secret-run.sh
bash .claude/hooks/tests/japanese-run.sh
bash .claude/hooks/tests/autopilot-run.sh
```

### 6. （任意）日本語チェックのフック

長いセッションで途中報告が英語になるのを止めるフックです。全プロジェクトで効かせたいので、**ユーザー設定**（`~/.claude/settings.json`）に絶対パスで登録します（パスは自分の clone の場所に）。

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command", "command": "bash \"<clone の絶対パス>/.claude/hooks/japanese-stop.sh\"", "timeout": 15 }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "bash \"<clone の絶対パス>/.claude/hooks/japanese-interim.sh\"", "timeout": 10 }] }],
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash \"<clone の絶対パス>/.claude/hooks/japanese-session.sh\"", "timeout": 10 }] }]
  }
}
```

Windows のパスは `C:/Users/<you>/homelab` のようにスラッシュで書きます。

## 使い方

ふだんは自然な日本語で頼めば、対応するスキルが動きます。

| やりたいこと | スキル |
|---|---|
| 何かおかしい（落ちた・繋がらない・バックアップが失敗した） | `/triage` → 落ち着いたら `/postmortem` |
| 今週やることは？ | `/due-check` |
| Proxmox VE / PBS を更新 | `/pve-update` |
| ゲストの中のソフトを更新 | `/guest-update` |
| ゲストを新しく作る | `/new-guest` |
| 月次点検 | `/monthly-check` |
| リストア試験（半年ごと） | `/restore-drill` |
| 台帳と実機の突き合わせ | `/ledger-audit` |
| 全体の棚卸し（半年ごと） | `/inventory` |
| 脆弱性・サポート終了の確認 | `/vuln-watch`、`/firmware-check` |
| 定期点検のスクリプトを置く・足す | `/health-check-add`（ひな形は `templates/pve/`） |
| 構成図を作り直す | `/network-diagram` |
| 解説ドキュメント・ブログの下書き | `/write-up` |
| RTX の設定変更・設定の控え | `/rtx-change`、`/rtx-backup` |

実機に変更を加える前には、必ず内容と切り戻しを見せて確認を取ります（`CLAUDE.md` の絶対ルール）。本番のコマンドは `change-reviewer` を通してから提示します。

### 留守番モード（任意）

出かける前に承認した計画の範囲で、確認の画面を別の Claude（審査役）が代わりに受ける仕組みです。計画を `autopilot-plans/TEMPLATE.md` から書き、**ユーザーが自分で** `! bash .claude/autopilot/on.sh 2h autopilot-plans/<名前>.md` で入れます。詳しくは `CLAUDE.md` の「留守番モード」。既定では、ネットワーク・再起動・ストレージに触れるコマンドは審査役に回さず必ず保留にします（`.claude/autopilot/never.txt`）。

## 中身

```
CLAUDE.md                  Claude への運用ルール（汎用）。@site/SITE.md で環境の説明を読み込む
site.example/              site/ のひな形（/setup が site/ を作る。site/ は git に入れない）
docs/notion-schema.md      Notion の台帳の形
.claude/
  settings.json            権限（deny / ask / allow）とフックの登録
  hooks/guard.sh           ガード本体（shfmt で構文解析し、guard-tree.jq で判定）
  hooks/notion-secret-guard.sh   Notion に鍵・トークンの形を書くのを止める
  hooks/japanese-*.sh      日本語チェック（ユーザー設定から呼ぶ）
  hooks/autopilot-*.sh     留守番モード
  hooks/tests/             回帰試験
  skills/                  手順のスキル
  agents/                  サブエージェント
  autopilot/               留守番モードの入り切り・審査役の指示・必ず保留にする一覧
templates/pve/             定期点検 homelab-health のひな形
hosts/                     実機に置いたファイルの控え（中身は git に入れない）
diagrams/                  構成図の生成（network.json は架空の見本）
apps/rack/                 ラックと配線のシミュレータ（ブラウザで index.html を開く）
tools/doctor.sh            前提の確認
.githooks/pre-commit       認証情報のコミット止め
.github/workflows/         ガードの試験（Linux・macOS）、ラック図の描き直し
```

## 設計の考え方

- **台帳が正、記憶は不正確。** 構成の数字は CLAUDE.md にもスキルにも書かず、毎回 Notion を読む。食い違ったら実態に合わせて台帳を直す
- **調査は自由、変更は確認してから。** 切り戻しを先に用意する。特にリモートからのネットワーク変更
- **推測で埋めない。** 分からないことは「未確認のこと」に書く
- **同じ決まりを何か所にも書かない。** どの作業でも当たる罠は CLAUDE.md、特定の作業の罠はそのスキル、自分の環境だけの罠は `site/SITE.md`
- **ガードは機械的な最後の砦。** 破壊的な操作の語はコマンドの全文から探すので、コミットメッセージや echo の中に書いても止まります（コミットは `git commit -F ファイル`）

## 更新

上流の変更を取り込むときは `git pull`（自分用のフォークなら upstream から merge）。`site/` と `hosts/` は git の外なので消えません。取り込んだあとは `bash tools/doctor.sh` とガードの試験を流してください。

## 注意

- このキットは個人が自分の自宅鯖のために作ったものを一般化したもので、Proxmox Server Solutions・Anthropic・Notion・ヤマハなど、名前の出てくる会社とは関係ありません
- ガードは「うっかり」を止めるもので、悪意のある回り込みまでは止めきれません。本番の変更は必ず自分の目で確かめてください
- 自己責任でお使いください（LICENSE のとおり無保証です）

## クレジット

- `apps/rack/` は 3D の描画に [three.js](https://threejs.org/)（MIT License）を CDN（jsDelivr）から読み込み、フォントに Google Fonts（SIL Open Font License）を使っています
- ガードの構文解析に [shfmt](https://github.com/mvdan/sh)（BSD-3-Clause）、JSON の処理に [jq](https://jqlang.github.io/jq/)（MIT License）を使います（どちらも同梱はしていません）

## ライセンス

[MIT License](LICENSE)
