# ゲスト内の更新: ソフトごとの既知の罠

`/guest-update` の 5 から参照する表。**特定の作業だけで当たる罠の守り方の正本はここ**（CLAUDE.md「作業のしかた」の正本の決まり）。

- 経緯（いつ何が起きたか）の正本は、Notion「変更履歴・作業ログ」の「学び」。この表は守り方の要約
- どの作業でも当たる罠（認証情報を写すコマンド、ssh の書き方など）の正本は CLAUDE.md の「既知の罠」。ここには 1 行の要約と参照だけを書く
- **自分の環境だけで当たる罠**（特定のゲストの手順、自作のスクリプトなど）は、ここではなく `site/SITE.md` の「環境固有の罠」に書く。このファイルは公開のリポジトリと共通にしておくと、ほかの人の環境にも持っていける
- 使い方: 計画を書く前に、対象のソフトの行と「共通」の行を読む。新しい罠を踏んだら、作業ログの「学び」に書き、ここか `site/SITE.md` に 1 行足す（`/postmortem` を参照）。ソフトの列で並べ、同じソフトの行は隣に置く

| ソフト | 罠 |
|---|---|
| Node.js のアプリ | マイナー更新でもアプリの Node.js の最低要件が上がることがある。CHANGELOG と `package.json` の `engines` を見る。逆に、Node.js だけを上げると古いアプリが動かなくなることがある（例: `import ... assert { type: 'json' }` は Node.js 22 以降で動かない） |
| Node.js のアプリ（pnpm） | `packageManager` の pnpm が上がる版では、止める前にキャッシュへ取っておく（`corepack pnpm@<版> --version`。停止の間に取りに行かない）。非対話で進めるには `CI=true` と `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` |
| systemd-run で流すビルド | 成功して止まった一時の unit は消え、消えたあとも `systemctl show` の Result は success と出る（「成功した」と「走っていない」が同じに見える）。終わったかは journal の `<unit>.service: Deactivated successfully` と `Failed with result` で判定する |
| ログの数え方 | アプリによっては警告も info 扱いで出す。`journalctl -p warning` で拾えないときは全文を取って文字列で数える。文字列「warn」で数えると、無関係な並び（画像のハッシュなど）も数えることがあるので、数が出たら中身を見る |
| Docker イメージ | タグを版で固定する（`image: <名前>:<版>`）。`latest` では想定外のメジャー更新になる。更新するときは compose の image を明示的に書き換える。本体の compose を開きたくないときは `docker-compose.override.yml` で足す |
| Docker イメージ | Docker Hub の last_updated は再 push の時刻で、ビルドの時刻ではない。中のランタイム（PHP など）の版はイメージの Env やラベルで確かめる |
| Docker compose | override を使っているとき、`docker compose -f docker-compose.yml` と本体だけを指定すると override が外れる。`cd <compose のディレクトリ>` してから -f なしで呼ぶ |
| Docker（apt の更新） | docker-ce の更新で dockerd が再起動し、`restart: always` のコンテナは上がり直す。起動のメッセージを数えるときは `docker logs --since <State.StartedAt>` で（付けないと作ってからの全部を数える） |
| Ubuntu / Debian（apt） | needrestart が入っていて `NEEDRESTART_MODE=a` だと、apt の途中でサービスが起動し直す。止めたくないなら `NEEDRESTART_MODE=l`。設定ファイルの問い合わせで止まらないよう `--force-confold`（と `UCF_FORCE_CONFFOLD=1`） |
| Ubuntu / Debian（カーネル） | カーネルが更新されたら再起動が要る。公開中のサービスは止まる時間を決めてから |
| Ubuntu（do-release-upgrade） | 非対話は、`systemd-run` の一時の unit と `script -q -f -e -c "do-release-upgrade -f DistUpgradeViewNonInteractive"` の中で走らせる。**先に `/etc/update-manager/release-upgrades.d/` に `[Distro] RemoveObsoletes=no` を置く**（外部リポジトリのパッケージ — docker-ce・cloudflared など — が obsolete として消されることがある）。upgradable が 0 でないと「Please install all available updates」で何もせずに終わる |
| Ubuntu（do-release-upgrade） | 外部リポジトリは各段のあとに付け直しが要る（無効にされる）。24.04 から ssh は ssh.socket で起動し、接続が来るまで /run/sshd が無いので `sshd -t` は rc=255 になる（実際のログインで判定する） |
| Ubuntu 26.04 | /tmp が tmpfs（size=50%）になる。大きな一時ファイルを作るアプリは TMPDIR を drop-in で別の場所に。上げたあとは `logrotate -d` を見る（古い設定が残って「duplicate log entry」で止まることがある） |
| cloudflared | restart で、旧プロセスが停止のタイムアウト（既定 90 秒）まで残ることがある。`cloudflared.service` に `TimeoutStopSec=` を足すと短くなる |
| cloudflared | pkg.cloudflare.com は最新版しか置いていない。版を戻すには `/var/cache/apt/archives` の .deb しか無いので、更新の前に写しておく。apt の更新では起動し直されないことがある（MainPID を見る） |
| PostgreSQL | マイナー版でもリリースノートの REINDEX の項を読み、当たる索引を SQL で数える。スナップショットは、アプリを止めて CHECKPOINT のあとに取る。**アプリを起動したあとはスナップショットに戻さない**（その間の書き込みが消える。戻すなら版を下げる） |
| MariaDB（公式イメージ） | パッチ更新では `MariaDB upgrade not required` になり、`mysql_upgrade_info` は古い版のまま残るのが正常。空の datadir からの起動は、最初の `ready for connections` が一時サーバのもの。流し込みは `init process done` のあとの ready を待つ。パスワードはコマンドの引数に書かず、コンテナの中の環境変数か標準入力で渡す |
| Nextcloud | `occ migrations:*` の多くは debug=true のときだけ使える。メンテナンスモード中は、成功しても出力が出ない。ホスト側で権限やグループを変えたら、その範囲を `occ files:scan` する。occ で config.php を変えても、Apache 側は opcache の revalidate_freq（既定 60 秒）の間古い内容を使う |
| Nextcloud | DB のパスワードを変えるときは、config.php を先に書いてから DB を変える（新しい版では occ も起動時に DB に接続するため、先に DB を変えると occ でも直せなくなる） |
| 共通（認証情報） | 計画やサブエージェントへの依頼に、値を写すコマンド（`docker inspect` の -f なし、`docker exec … env`、`docker compose config` の --quiet なし、`cat .env`、compose の grep）を入れない。CLAUDE.md の既知の罠を参照 |
| 共通（実行のしかた） | `ssh → pct exec → bash -c` の多重クォートはガードに止められ、展開もずれる。記号を含む手順はスクリプトにして置き（`pct push`、`qm guest exec --pass-stdin 1 -- bash -s < 絶対パス`）、1 手順ずつ呼ぶ |
| 共通（ゲストエージェント） | 応答の確認は `qm guest cmd <vmid> ping`（`qm guest ping` は無い）。時間のかかるものは `qm guest exec --timeout 180` などで延ばす |
