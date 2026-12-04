---
description: 自宅サーバで何かおかしいときの初動チェック。サービスが落ちた、Web UI に繋がらない、バックアップが失敗した、動作が遅い、といった障害の切り分けに使う。原因の第一候補である直近の変更から辿る。
when_to_use: 「鯖が落ちた」「繋がらない」「バックアップが失敗した」「Proxmox がおかしい」「LXC が起動しない」など、自宅サーバの不調を報告されたとき。
---

# トラブル時の初動チェック

ホストの別名・役割・ストレージを見るコマンド・使ってはいけないコマンドは `site/SITE.md` にある。最初に読む。

## 0. まず直近の変更を疑う

Notion「変更履歴・作業ログ」の直近エントリを読む。**原因の第一候補はここ。** 何も変えていないのに壊れることは、ハードウェア障害を除けば少ない。

同時に、既知の罠（CLAUDE.md の「既知の罠」と `site/SITE.md` の「環境固有の罠」）に当てはまらないか確認する。よくある形:

- **LXC のバックアップだけが失敗している** → vzdump の保存先のパーミッションが 700 になっていないか。711 以上が必要（VM は影響を受けないため、LXC だけ壊れる）
- **PVE → PBS のバックアップが失敗** → PBS のデータストアがマウントされているか（`findmnt <データストアのパス>`）。fstab が `nofail` だと、マウントに失敗しても OS は起動し、気づきにくい。PBS の容量・GC・prune のジョブも見る
- **ゲストだけが外に出られない** → NAT の内側のブリッジのゲストの NIC に `firewall=1` が付いていないか（pve-firewall が有効なとき）
- **時刻がずれている / 同期しない** → `timedatectl status` / `chronyc tracking`。参照先の NTP に届いているか
- **SMART がディスクを報告しない** → ハードウェア RAID の配下は smartd から見えないことが多い。RAID コントローラの道具で見る

## 0.5 監視で、いつから・どこで変わったかをさかのぼる（監視がある環境だけ）

`site/SITE.md` の「任意の部品」に監視（Netdata の MCP など）があれば使う。SSH で見られるのは「今」の状態だけ。時系列の監視なら、**何時から、どのゲストで、何が普段と違ったか**を後から引ける。作業ログの時刻と突き合わせると、直近の変更との関係が見えやすい。

Netdata の MCP の場合の順番:

1. `list_raised_alerts` で、今出ているアラートを見る
2. `list_alert_transitions`（status は WARNING / CRITICAL、`after` は不調が始まったと思う時刻の少し前）で、いつ何が鳴ったかを見る
3. `find_anomalous_metrics` に同じ時間帯を渡し、異常の率が高い指標を並べる（ML で普段と違った指標）
4. 当たりがついたら `query_metrics` で中身を見る
   - ゲストごとの CPU / メモリ: `cgroup.cpu` / `cgroup.mem_usage` を `group_by: instance` で（インスタンス名はゲスト名から付く。止まっているゲストは出てこない）
   - ホストのサービスごと: `systemd.service.cpu.utilization` / `systemd.service.disk.io`
   - 容量: `lvm.lv_data_space_utilization` / `lvm.lv_metadata_space_utilization` / `disk.space`
   - ディスク: `smartctl.*` / `disk.util`
   - 通信量: `net.net`

注意:

- **見えるのは監視を入れたホストだけ。** そのホストが落ちているときは監視も使えない
- **細かさは保持期間で変わる。** 古い期間は粗い刻みで均されて、短い山が見えないことがある。`max` で問い合わせる
- **出力が大きい。** `points` は 30〜60 程度、`cardinality_limit` は 10 程度にして問い合わせる。全指標を取って会話に持ち込まない
- プロセス一覧・接続一覧・journal を返す関数（Netdata の `execute_function` など）は使わない。プロセスのコマンドラインに認証情報が写りうる。プロセスやログが要るときは `pve-inspector` で
- 監視の異常は手がかりで、原因の判定ではない。原因は実機と作業ログで確かめる

## 1. 物理

電源 / リンク LED / ケーブル。BMC（IPMI・iLO・iDRAC など）のあるホストは、OS が落ちていても状態を見られる。

## 2. ホスト

```
systemctl --failed
journalctl -p err -b
```

Web UI の到達性（PVE: 8006 / PBS: 8007）。疎通は ICMP ではなく TCP で見る。

`site/SITE.md` の「この環境で使ってはいけないコマンド」は使わない。

## 3. ストレージ

`site/SITE.md` の「ストレージ」に書いたコマンドで見る。PVE の一般的なもの:

```
pvesm status
lvs
df -h
```

PBS は `proxmox-backup-manager datastore list` / `df -h <データストアのパス>`（`pvesm` は無い）。ハードウェア RAID があれば、コントローラの状態（`storcli64 /c0 show` など）。冗長性の無いディスク（PBS の単発の SSD など）は消耗度も確認する。

## 4. ネットワーク

ルータからの疎通、DNS、上流（回線事業者）の障害情報。二重 NAT か、名前解決を VPN（Tailscale の MagicDNS など）に頼っていないかは、ネットワーク台帳で確かめる。

## 5. 進め方

- 調査は `pve-inspector` サブエージェントに投げる。`journalctl` の全文をこの会話に持ち込まない
- 原因が絞れたら、**対処の前に内容を提示して確認を取る**
- 対処したら `ledger-updater` で変更履歴・作業ログに 1 行残す
- 原因が分からなかった場合も、**何を確認して何が違ったか**をログに残す。次回の初動が速くなる
- 一段落したら `/postmortem` で振り返る
