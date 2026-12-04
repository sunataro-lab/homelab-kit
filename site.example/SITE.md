# この環境（site/SITE.md）

<!--
このファイルは /setup が site/SITE.md として作る（ひな形は site.example/SITE.md）。
CLAUDE.md の @site/SITE.md で毎回読み込まれる。
台帳（Notion）の写しにしない。ここに書くのは「Claude が作業のたびに知っておくべき前提」と「この環境だけの罠」だけ。
数値・版・IP・ゲストの一覧は Notion の台帳を正にする。
下の例の値（pve1 など）は、/setup が実際の値に置き換える。
-->

## 構成の要約

Proxmox VE 1 台（pve1）+ Proxmox Backup Server 1 台（pbs1）+ ルータ（router1）。

## ホスト（ssh の別名）

接続先は `~/.ssh/config` の別名で呼ぶ。読むだけの ssh をガードが許可する一覧は `site/site.json`（このファイルと合わせる）。

| 別名 | 役割 | 機種・メモ |
|---|---|---|
| `pve1` | Proxmox VE | 例: ミニ PC。ゲストはここで動く |
| `pbs1` | Proxmox Backup Server | 例: 別の小さな PC |
| `router1` | ルータ | ssh でコマンドを渡す形（`ssh router1 <コマンド>`）は通らない機種がある |

ゲスト（VM / LXC）に直接 ssh する別名があれば、ここに足す（`site/site.json` の hosts にも role `guest` で足す）。

## ストレージ

- pve1: 例: LVM-thin（`pve/data`）。見るときは `pvesm status` / `lvs pve/data`
- pbs1: 例: データストア `main`。見るときは `proxmox-backup-manager datastore list` / `df -h <データストアのパス>`
- vzdump の保存先（ディレクトリ型）: 例: なし（PBS だけ）。あれば `site/site.json` の `backup_dirs` に入れる

## この環境で使ってはいけないコマンド

汎用の Proxmox 手順に出てくるが、この環境では誤りになるもの。

- `pvecm status` — クラスタを組んでいない（PVE は 1 台）
- `zpool status` — ZFS を使っていない

## 任意の部品

/setup で決めたもの。スキルはここを見て、無い部品の手順を飛ばす。

| 部品 | この環境 | 関わるスキル |
|---|---|---|
| Proxmox Backup Server | あり（pbs1） | /pve-update・/restore-drill・/monthly-check |
| ルータ | YAMAHA RTX（router1） | /rtx-change・/rtx-backup（RTX のときだけ） |
| ハードウェア RAID | なし | /monthly-check（storcli） |
| 監視（Netdata の MCP など） | なし | /triage・/monthly-check |
| 定期点検のスクリプト（homelab-health） | なし | /health-check-add |
| Docker を動かすゲスト | なし | /guest-update |

## 手元の端末

どの端末かは `hostname` で確かめる。

| hostname | OS | 場所 | 届く範囲 |
|---|---|---|---|
| 例: my-desktop | Windows 11 | 自宅の LAN | pve1 / pbs1 / router1 |

## 認証情報の保管場所

値は書かない。名前だけ。

- 例: root のパスワード・PBS の暗号化鍵の控え … パスワードマネージャの「自宅鯖」フォルダ

## 環境固有の罠

この環境だけで当たる罠を、守り方だけ短く書く（経緯は作業ログの「学び」に）。どの環境でも当たるものは CLAUDE.md にある。

- （まだ無い）
