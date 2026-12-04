---
description: Proxmox VE / Proxmox Backup Server の定期パッケージ更新とメジャーアップグレードの手順。PVE / PBS のホスト（site/SITE.md）に apt full-upgrade をかける、カーネルを更新する、8 から 9 のようなメジャーアップグレードを行うときに使う。
when_to_use: 「Proxmox を更新して」「PBS を更新して」「パッケージ更新の月次をやりたい」「カーネルを上げたい」「メジャーアップグレードしたい」と言われたとき。
argument-hint: [ホストの別名]
---

# Proxmox VE / PBS の更新

対象ノードを確認してから始める（ホストの別名と役割は `site/SITE.md`）。**ホストは別々に、1 台ずつ**。クラスタを組んでいるなら quorum を考え、1 台ずつ確かめながら進める（クラスタでなければ `pvecm status` は使わない）。

- PVE（リポジトリ `pve-no-subscription`、版数は `pveversion -v`）
- PBS（リポジトリ `pbs-no-subscription`、版数は `proxmox-backup-manager versions`）。`qm` / `pct` / `pveversion` は無い
- PVE 9 / PBS 4 以降は deb822 形式（`/etc/apt/sources.list.d/*.sources`）。古い版は `/etc/apt/sources.list` の形もある。どちらかを実機で確かめる

## A. 定期パッケージ更新（月次）

1. Notion「変更履歴・作業ログ」に作業エントリを**先に**作る
2. 対象ノードの VM / LXC のバックアップが**直近で成功しているか確認する**（ジョブの時刻は `cat /etc/pve/jobs.cfg` と台帳で）
   - PBS は自身はゲストを持たない。**バックアップジョブが走っている時間帯を避けて**再起動する
3. リポジトリ確認。サブスクリプション無しなら enterprise を無効化し、no-subscription を使う
4. `apt update` → **`apt full-upgrade`**
   - **`apt upgrade` は使わない**。依存関係の都合でパッケージが保留される
   - **本番の前に `apt-get -s full-upgrade` で Remv が 0 件なのを確かめる**。本番を `-y` で流すと、削除が入っても黙って進む
   - SSH が切れても止まらないよう、`systemd-run --unit=<名前> --remain-after-exit --setenv=DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold full-upgrade` の形で走らせるとよい。終わりは `systemctl show <名前> -p SubState -p Result -p ExecMainStatus` が exited / success / 0 で見分け、確かめたら `systemctl stop <名前>`（`--remain-after-exit` が無いと、成功した一時ユニットは消えて「走らなかった」と見分けが付かない）
   - 終わったら `dpkg --audit` が空か、`.dpkg-dist` / `.dpkg-new` ができていないかを見る（confold で新しい版の設定が横に置かれることがある）
   - 同じホストに別の Proxmox 製品（Proxmox Datacenter Manager など）を同居させているなら、`apt-get -s full-upgrade` で、別製品のリポジトリから来るもの（`apt-cache policy <名前>` で出どころを見る）が本体のパッケージを変えないかも見る。「依存を満たせない」と出たら、無理に入れずに止める
   - Proxmox の CDN が遅いと 1 回で数十分かかることがある。待っている間に新しい版が出ることもある
   - pve-cluster が更新される間は sshd の応答が遅れることがある。SSH を連打しない（CLAUDE.md の既知の罠）
5. カーネル更新があれば再起動。再起動前に、動いているサービスへの影響を確認する（公開しているサービス、ほかのホストから使われているもの）
6. 版数と、全ゲストの起動（PVE）/ データストアのマウント（PBS）を確認
   - 同じ項目を 4 の前にも取っておき、前後を並べて PASS / FAIL / BASELINE / SKIPPED で書く（決まりの正本は CLAUDE.md「作業のしかた」）
7. 結果を変更履歴・作業ログに記録（`ledger-updater` に任せてよい）
8. バージョンが変わったら Notion「構成台帳」の欄「版（OS）」（kernel）「版（ソフト）」（pve-manager / proxmox-backup-server など）と「版の確認日」を更新する

## B. メジャーアップグレード（例: 8 → 9）

定期更新よりはるかに慎重に。

1. **全 VM / LXC のバックアップを取得し、リストア可能なことを 1 台で実証する**（取得しただけでは不十分。`/restore-drill`）
2. 公式のアップグレードチェックスクリプト（`pve8to9` / `pbs3to4` 等、バージョンに対応するもの）を実行し、**警告をすべて解消する**
3. 物理コンソール / BMC へのアクセス手段を確保する。BMC の無いホストは、物理アクセスを用意してから始める
4. リポジトリを次期 Debian コードネームに切り替える。Proxmox と Debian のほかに、足したリポジトリ（Netdata・Tailscale・Docker など）も対象
5. `apt update` → `apt dist-upgrade` → 再起動
6. 公式の Upgrade ページの「Known Issues」を**作業前と作業後の両方で**確認する

## 注意

- `apt` 系のコマンドは確認プロンプトが出る設定になっている（settings.json の ask）。内容を提示してから実行すること
- 古いカーネルが溜まっていたら `apt autoremove --purge`
- 監視のエージェント（Netdata など）を親子で組んでいるなら、子の版は親と同じか古くまでにする。full-upgrade の前に `apt-cache policy <名前>` で、子の候補が親の版より新しくないかを見る。新しければ、先に親を上げる
- PVE と PBS は製品が違うので、版数をそろえる必要はない

## 参考

- Proxmox VE パッケージリポジトリ: https://pve.proxmox.com/wiki/Package_Repositories
- Proxmox VE ロードマップ: https://pve.proxmox.com/wiki/Roadmap
