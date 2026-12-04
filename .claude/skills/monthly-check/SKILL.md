---
description: 自宅鯖の月次の定期点検。PVE のホストの LVM-thin プール・ストレージ・ディスクの SMART（ハードウェア RAID があればコントローラ側も）・メモリ、PBS があればデータストアとタスクを、読み取りだけで確かめる。前回の値と比べて推移を判定し、Notion の TODO（最終実施日・実績）と作業ログに記録するところまで行う。
when_to_use: 「月次点検をやりたい」「ストレージの健康状態を見て」「thin プールの使用率は？」「SMART を確認して」「ディスク大丈夫？」と言われたとき、`/due-check` で月次の点検が期日に来ていたとき。実機に SSH するので手元の端末のセッションで使う（クラウドセッションからは届かない）。
---

# 月次の定期点検（ストレージ中心）

この点検を毎月やる理由:

- **thin プール**は使い切るとゲストに I/O エラーが出て、ファイルシステムが壊れる。VG に空きが無ければ、後から広げる余地もない
- **RAID** は 1 本壊れても動き続けるので、劣化に気づくのが遅れる
- **単体のディスク**（PBS のデータストアなど）は冗長性がない

どれも止まってからでは遅い。だから毎月、**推移**を見る。

`homelab-health`（`/health-check-add`。置いていれば毎時、異常ならメール）は閾値を超えたら知らせてくれる。この点検の役目は 2 つ。

1. homelab-health が見ていないものを見る：SMART の中身、RAID の整合性チェックの結果、VG の空き、PBS のタスク
2. 閾値に届く前の伸び方を見る。あわせて、**homelab-health 自体が動いているか**も確かめる

**点検は読み取りだけ。** 直したいものが見つかっても、その場では直さず、提案で止める（`CLAUDE.md` 絶対ルール 3）。

## 0. 前提と前回の値を読む

- `site/SITE.md` の「ホスト」「ストレージ」「任意の部品」を読み、点検するホストと、ハードウェア RAID・PBS・homelab-health・Netdata の有無を確かめる
- Notion「メンテナンス・TODO」の月次の点検のページ（`/setup` で作る「ストレージの使用率・健全性チェック」。別の名前で分けていればそれぞれ）を読む。本文に、前回の【実績 YYYY-MM-DD】、閾値、コマンドの細部が書いてある

**コマンドの細部と閾値は Notion の本文が正。** たとえば RAID の配下のディスクを `smartctl -d megaraid,N` で見るときの N はコントローラの DID で、0 / 1 / 2 とは限らない。初回は下の表で値を取り、決まったコマンドと閾値を本文に書いておく（`ledger-updater` に任せる）。

## 1. 集める（ホストごとに `pve-inspector` を並列で）

出力が長いので、全文をこの会話に持ち込まない。ホストごとに `pve-inspector` を立てる。下の表を依頼文にそのまま渡し、**数値を表で**返させる。

### PVE のホスト

| 見るもの | コマンド | 返してもらう値 |
|---|---|---|
| thin プール | `lvs`（thin プールの行。既定は `pve/data`） | Data% / Meta% |
| VG の空き | `vgs` | VFree |
| ストレージ | `pvesm status` | 各ストレージの使用率。inactive が無いか |
| 容量 | `df -h /` と、`site/SITE.md` のデータ用のマウントポイント | Use% |
| ZFS（使っていれば） | `zpool status -x` / `zpool list` | 健全か、CAP、最後の scrub の日付とエラー |
| ディスクの SMART | `smartctl -H -A /dev/<ディスク>`（NVMe は `smartctl -a /dev/nvme0n1`） | 総合判定、Reallocated / Pending、NVMe の Percentage Used・Available Spare・Media Errors、温度 |
| ハードウェア RAID（あれば） | `<storcli のフルパス> /c0 show` / `/c0 show cc` / `/c0 show patrolread`、配下のディスクは `smartctl -a -d megaraid,<DID> /dev/sdX` | VD が Optl か、PD が全部 Onln か、整合性チェック（CC）と Patrol Read の前回の日時と結果（**コントローラの時計が UTC のことが多い**）、grown defect list の件数、訂正不能エラー |
| 失敗したユニット | `systemctl --failed` | 0 件か |
| homelab-health（置いていれば） | `systemctl is-active homelab-health.timer` と `journalctl -u homelab-health.service --since "-31 days"` | timer が active か。「OK」以外の行（異常の行）が出た日時と内容。件数だけでよい |
| メモリ | `uptime` / `free -m` / `vmstat 1 3` / `cat /proc/pressure/memory` / `journalctl -k -b` の OOM の件数。VM ごとに `qm status <id> --verbose`（balloon / maxmem / mem / freemem の行だけ） | 起動からの日数、used / available / swap、si / so、PSI の some / full の avg300、balloon が maxmem より小さい VM（＝自動 balloon で縮められている）、OOM の件数 |

### PBS のホスト（あれば。`qm` / `pct` / `pvesm` / `pveversion` は無い）

| 見るもの | コマンド | 返してもらう値 |
|---|---|---|
| データストア | `proxmox-backup-manager datastore list` と、そのパスの `findmnt` / `df -h` | マウントされているか（fstab が `nofail` なら、外れていても OS は起動する）、Use% |
| VG（LVM なら） | `lvs` / `vgs` | 空きと各 LV |
| ディスクの SMART | `smartctl -a /dev/<ディスク>` | PVE と同じ |
| PBS のタスク | `proxmox-backup-manager task list --all --limit 1000 --output-format json`（`--since` は受け付けない。1 か月分はローカルで絞る） | prune / GC / verify / backup の失敗 |
| 失敗したユニット | `systemctl --failed` | 0 件か |
| homelab-health（置いていれば） | PVE と同じ | 同じ |

- `smartctl` は読むだけの ssh の一覧に入っていないので、実行のたびに確認が出る
- `storcli` の `start` 系（`start cc` / `start patrolread` / `start init`）は状態を変える。点検では使わない。**`start init` は初期化でデータが消える**

### 1.5 Netdata で、この 1 か月の推移を見る（Netdata を入れていれば）

上の表は「今」の値。Netdata の MCP（`site/SITE.md` の「任意の部品」）で、**前回の点検から今回までの間**を見る。1 回の点検で前回と比べるだけでは、間に起きた山や、伸びの傾きが分からないため。`points` と `cardinality_limit` は小さくする。

| 見るもの | 指標（context） | 問い合わせ方 | 返す値 |
|---|---|---|---|
| thin プールの推移 | `lvm.lv_data_space_utilization` / `lvm.lv_metadata_space_utilization` | `after: -90d`、`points: 13`、`time_group: max` | 週ごとの最大。この 1 か月の伸び（ポイント/月）と、そのままの伸びで閾値に届く月数 |
| SMART | `smartctl.device_smart_status`（dimension `failed`）、`smartctl.device_temperature` | `after: -31d`、`points: 1`、`time_group: max`、`group_by: instance` | 期間中に一度でも failed になったか、温度の最大 |
| アラートの履歴 | `list_alert_transitions`（status WARNING / CRITICAL） | `after: -31d` | 鳴った日時・名前・値。homelab-health の異常の行と突き合わせる |
| ゲストごとのメモリ・CPU | `cgroup.mem_usage` / `cgroup.cpu` | `after: -31d`、`points: 1`、`time_group: max` と `average`、`group_by: instance` | ゲストごとの最大と平均。台帳のメモリ GB / vCPU と比べる |

- **記録に使う値は、上の表（smartctl / lvs / storcli）の値。** Netdata は推移と、間に起きたことを見るために使う
- Netdata が無ければ、推移は Notion の前回の実績と比べる

## 2. 判定する

項目ごとに、**今回 / 前回（日付）/ 差 / 判定**の表にする。前回の値が無い項目は「初回」と書く。

- **要対処**: VD が Optl でない、PD が Onln でない、ZFS のプールが DEGRADED、SMART の総合判定が FAILED、grown defect や訂正不能エラーや Pending が増えた、NVMe の Media Errors が 0 でない、データストアがマウントされていない、failed のユニットがある、homelab-health が止まっている、OOM が 1 件以上ある、PSI full の avg300 が 0 より大きい
- **要観察**: 閾値に近い（Notion の閾値。目安は thin の Data% 70%）、前回からの伸びが速い（NVMe の Percentage Used、データストアの使用率）、available が少ない、so が 0 でない、balloon で縮められている VM がある
- **正常**: それ以外

- 前回の値は、Notion の TODO の実績と、この点検の作業ログ（「月次点検（YYYY-MM-DD）」）から読む。このファイルに値を書き写さない
- メモリの割り当ては決め打ちせず、構成台帳のメモリ GB と比べる。食い違ったら台帳を実態に合わせる（`/ledger-audit`）
- available は再起動のあと数日で大きく下がる（ページキャッシュが埋まるため）。起動から 1 週間未満の値は、前回と比べない
- 伸びが速いものは、このままの増え方で閾値にいつ届くかを書く。月数で、根拠の数値を添える。推移が取れるなら 2 点だけで傾きを出さない（ゲストの追加などで一度に増えた分は、傾きから分けて書く）

## 3. 記録する

結果をユーザーに見せてから、`ledger-updater` に任せる。

- **TODO の点検のページ**: 最終実施日を点検した日にする。本文の末尾に【実績 YYYY-MM-DD】として数値を足す。前回までの実績は消さない
- **変更履歴・作業ログ**: 1 エントリにまとめる
  - 作業名は「月次点検（YYYY-MM-DD）」、分類「調査・検証」、対象は「ストレージ」「バックアップ」
  - 結果は、異常が無ければ「成功」、要対処か要観察があれば「一部課題あり」
  - ロールバック手順は「不要（読み取りのみ）」
- **要対処があったとき**: 対処の前に `/triage` で切り分ける。新しい作業として TODO に起こすのは、ユーザーの確認のあと
- **最後に `/followup-review`**: 「一部課題あり」「進行中」の作業ログを、期間を区切らずに見直す。今回の点検で「一部課題あり」になったものは、見直しの対象から外してよい

## 出力

```
# 月次点検（YYYY-MM-DD）

## 要対処 / 要観察
（なければ「なし」）

## <ホストの別名>
| 項目 | 今回 | 前回（日付） | 差 | 判定 |

（ホストごとに同じ表）

## homelab-health
（各ホストの timer の状態、この 1 か月の異常の件数と内容。置いていなければ「未設置」）

## この 1 か月の推移（Netdata）
（入れていなければ省略）

## 確認できなかったこと
```

## 使わないもの

- smartd の結果だけで判断すること。ハードウェア RAID の配下のディスクは smartd が見ていないことが多い。コントローラの道具と `smartctl -d megaraid,N` などで見る
- `homelab-health` を手で実行すること。状態が変わるとメールが飛び、状態ファイルも書き換わる。試験メールの `--test` も点検では使わない（見るだけなら `--dry-run`）
