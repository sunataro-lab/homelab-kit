#!/bin/bash
# /inventory 用の集計（Proxmox Backup Server）。読み取りだけ。認証情報を出さない。
# 実行（手元の端末から）:
#   /c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 <別名> bash -s < /c/<リポジトリの絶対パス>/.claude/skills/inventory/collect-pbs.sh
# PBS には qm / pct / pvesm / pveversion が無い。
# 開かないもの: /etc/proxmox-backup/token.shadow、shadow.json、*.key、encryption-key
set -u
export LC_ALL=C
sec() { printf '\n===== %s =====\n' "$1"; }

sec "版"
proxmox-backup-manager versions

sec "データストア"
proxmox-backup-manager datastore list
# データストアごとに、使用率と、vm / ct / host の下のグループ名
while IFS=' ' read -r name path; do
  [ -n "$path" ] || continue
  sec "データストア ${name}（${path}）"
  df -h "$path"
  for t in vm ct host; do
    printf -- '--- %s\n' "$t"
    ls -1 "$path/$t" 2>/dev/null
  done
done < <(proxmox-backup-manager datastore list --output-format json 2>/dev/null | jq -r '.[] | "\(.name) \(.path)"')

sec "保守ジョブ"
proxmox-backup-manager prune-job list
proxmox-backup-manager verify-job list
# 空のときに表の枠だけになって読み違えないよう、JSON で出す（空なら []）
proxmox-backup-manager sync-job list --output-format json
# remote の一覧は、利用者名とホストだけ（指紋・パスワードの欄は出さない）
proxmox-backup-manager remote list --output-format json | jq -c '[.[] | {name, host, "auth-id"}]'

sec "退避ファイル"
find /etc /usr/local /root /var/tmp /opt -xdev -maxdepth 5 -type f \
  \( -name '*.bak*' -o -name '*.orig' -o -name '*.old' -o -name '*.dpkg-old' -o -name '*.dpkg-dist' -o -name '*~' \) \
  -printf '%TY-%Tm-%Td %10s %p\n' 2>/dev/null | sort

sec "大きいファイル（/root /var/tmp /tmp、100M 超）"
find /root /var/tmp /tmp -xdev -maxdepth 3 -type f -size +100M -printf '%TY-%Tm-%Td %12s %p\n' 2>/dev/null | sort

sec "タイマー"
systemctl list-timers --all --no-pager
sec "自作のユニット"
find /etc/systemd/system -maxdepth 1 -type f \( -name '*.service' -o -name '*.timer' \) -printf '%TY-%Tm-%Td %f\n' | sort
sec "失敗したユニット"
systemctl --failed --no-pager

sec "利用者とトークン（種類と ID だけ）"
grep -E '^(user|token):' /etc/proxmox-backup/user.cfg | cut -d: -f1-2
sec "ACL"
proxmox-backup-manager acl list

sec "authorized_keys（指紋とコメント）"
ssh-keygen -lf /root/.ssh/authorized_keys 2>&1

sec "証明書（公開の証明書の期限だけ）"
openssl x509 -in /etc/proxmox-backup/proxy.pem -noout -subject -enddate
