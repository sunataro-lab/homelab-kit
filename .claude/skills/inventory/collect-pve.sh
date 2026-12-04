#!/bin/bash
# /inventory 用の集計（Proxmox VE のホスト）。読み取りだけ。認証情報を出さない。
# 実行（手元の端末から。<別名> は site/SITE.md のホスト、<データのディレクトリ> は任意で複数）:
#   /c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 <別名> bash -s -- /mnt/data < /c/<リポジトリの絶対パス>/.claude/skills/inventory/collect-pve.sh
# 引数に渡したディレクトリは、一番上の中身と大きさを出す（大きいメディアのディレクトリは渡さない。du に時間がかかる）
# 開かないもの: /etc/pve/storage.cfg（encryption-key の行）、/etc/pve/priv、*.key、.env、compose、config.php
set -u
export LC_ALL=C
sec() { printf '\n===== %s =====\n' "$1"; }

sec "版"
pveversion

sec "ゲスト"
qm list
pct list

sec "バックアップジョブ"
pvesh get /cluster/backup --output-format json-pretty

sec "スナップショット"
for id in $(qm list | awk 'NR > 1 { print $1 }'); do
  printf -- '--- qm %s\n' "$id"
  qm listsnapshot "$id"
done
for id in $(pct list | awk 'NR > 1 { print $1 }'); do
  printf -- '--- pct %s\n' "$id"
  pct listsnapshot "$id"
done

sec "ストレージ"
pvesm status

# 有効なストレージごとに、バックアップ・ISO・テンプレートの中身（ディスクイメージは除く）
for st in $(pvesm status 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }'); do
  sec "ストレージの中身: ${st}（バックアップ・ISO・テンプレート）"
  pvesm list "$st" 2>/dev/null | awk 'NR == 1 || $3 ~ /^(backup|iso|vztmpl)$/'
done

sec "保護付きのバックアップ"
for st in $(pvesm status 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }'); do
  pvesh get "/nodes/$(hostname -s)/storage/$st/content" --content backup --output-format json 2>/dev/null |
    jq -r --arg st "$st" '.[] | select(.protected == 1) | "\($st) \(.volid) \(.ctime | strftime("%Y-%m-%d"))"' 2>/dev/null
done

for d in "$@"; do
  sec "データのディレクトリ: $d"
  ls -la "$d"
  du -sh --one-file-system "$d"/*/ 2>/dev/null
done

sec "退避ファイル"
find /etc /usr/local /root /var/tmp /opt -xdev -maxdepth 5 -type f \
  \( -name '*.bak*' -o -name '*.orig' -o -name '*.old' -o -name '*.dpkg-old' -o -name '*.dpkg-dist' -o -name '*~' \) \
  -printf '%TY-%Tm-%Td %10s %p\n' 2>/dev/null | sort

sec "大きいファイル（/root /var/tmp /tmp、100M 超）"
find /root /var/tmp /tmp -xdev -maxdepth 3 -type f -size +100M -printf '%TY-%Tm-%Td %12s %p\n' 2>/dev/null | sort

sec "タイマー"
systemctl list-timers --all --no-pager
sec "自作のユニット"
# 実体のファイルだけ（symlink は有効化の印なので除く）
find /etc/systemd/system -maxdepth 1 -type f \( -name '*.service' -o -name '*.timer' \) -printf '%TY-%Tm-%Td %f\n' | sort
sec "失敗したユニット"
systemctl --failed --no-pager

if command -v tailscale >/dev/null 2>&1; then
  sec "tailnet"
  tailscale status
fi

sec "利用者とトークン（種類と ID だけ）"
grep -E '^(user|token|group):' /etc/pve/user.cfg | cut -d: -f1-2
sec "ACL"
pveum acl list

sec "authorized_keys（指紋とコメント）"
ssh-keygen -lf /root/.ssh/authorized_keys 2>&1

sec "証明書（公開の証明書の期限だけ）"
for c in /etc/pve/local/pve-ssl.pem /etc/pve/local/pveproxy-ssl.pem; do
  # pveproxy-ssl.pem は独自の証明書を入れたときだけある。無いのが既定
  [ -f "$c" ] || { printf -- '--- %s: 無し\n' "$c"; continue; }
  printf -- '--- %s\n' "$c"
  openssl x509 -in "$c" -noout -subject -enddate
done
