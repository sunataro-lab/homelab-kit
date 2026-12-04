#!/usr/bin/env bash
# 公開用の下書きに、伏せるべき情報が残っていないかを確かめる（/write-up で使う）
#
# 使い方:
#   bash .claude/skills/write-up/check-public-draft.sh <下書きのファイル> [伏せたい語の一覧のファイル]
#
# - 見つかった「種類」と「行番号」だけを出す。値そのものは出さない
# - 伏せたい語の一覧（1 行に 1 語。公開しているドメインなど）は、リポジトリに入れずに手元で渡す
# - 文書用の IP の範囲（192.0.2.0/24、198.51.100.0/24、203.0.113.0/24。RFC 5737）は例として使ってよいので数えない
# - パターンに無い形は拾えない。0 件でも、公開する前に目で読み返すこと
# - 1 件でも見つかれば終了コード 1

set -uo pipefail

if [ "$#" -lt 1 ] || [ ! -f "$1" ]; then
  echo "使い方: bash $0 <下書きのファイル> [伏せたい語の一覧のファイル]" >&2
  exit 2
fi
draft=$1
words=${2:-}

found=0
report() {
  local kind=$1 lines=$2
  [ -z "$lines" ] && return
  found=1
  printf '%s … 行: %s\n' "$kind" "$(printf '%s' "$lines" | tr '\n' ' ')"
}

# パターンに当たる行の行番号だけを返す（文書用の IP の範囲を含む行は、その IP を除いてから判定する）
lines_of() {
  sed -E 's/\b(192\.0\.2|198\.51\.100|203\.0\.113)\.[0-9]{1,3}\b/<例のIP>/g' "$draft" \
    | grep -nE -e "$1" | cut -d: -f1 || true
}

# --- 認証情報（pre-commit と同じ考え方） ---
report "秘密鍵"                              "$(lines_of 'BEGIN [A-Z ]*PRIVATE KEY')"
report "Tailscale の鍵"                       "$(lines_of 'tskey-[a-z]+-[A-Za-z0-9]')"
report "Proxmox の API トークン"              "$(lines_of 'PVEAPIToken[=]|[A-Za-z0-9._-]+@(pam|pve|pbs)![A-Za-z0-9._-]+')"
report "GitHub / Anthropic のトークン"        "$(lines_of '(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{10,}')"
report "パスワードらしき値（key=value）"      "$(lines_of '(password|passwd|pwd|secret|token|api[_-]?key)[[:space:]]*[:=][[:space:]]*[^[:space:]<（]')"
report "証明書・鍵のフィンガープリント"       "$(lines_of '\b([0-9a-fA-F]{2}:){15,}[0-9a-fA-F]{2}\b|SHA256:[A-Za-z0-9+/]{20,}')"

# --- 場所や中を特定できるもの ---
report "プライベートの IPv4"                  "$(lines_of '\b(10\.[0-9]{1,3}|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3}\b')"
report "Tailscale の IPv4（100.64.0.0/10）"   "$(lines_of '\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}\b')"
report "そのほかの IPv4（グローバルかも）"    "$(lines_of '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' | while read -r n; do
  l=$(sed -n "${n}p" "$draft" | sed -E 's/\b(192\.0\.2|198\.51\.100|203\.0\.113)\.[0-9]{1,3}\b//g; s/\b(10\.[0-9]{1,3}|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3}\b//g; s/\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}\b//g')
  printf '%s' "$l" | grep -qE '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' && echo "$n"
done)"
report "IPv6（ULA / tailnet など）"           "$(lines_of '\b(fd[0-9a-f]{2}|fe80):[0-9a-f:]*')"
report "MAC アドレス"                         "$(lines_of '\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b')"
report "メールアドレス"                       "$(lines_of '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')"
# この環境のホスト名・別名は site/site.json の hosts と、手元の端末の hostname から作る
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
names=""
if [ -f "$here/site/site.json" ] && command -v jq >/dev/null 2>&1; then
  names="$(jq -r '.hosts[]?.alias | strings' < "$here/site/site.json" 2>/dev/null | tr -d '\r')"
fi
names="$names
$(hostname 2>/dev/null | tr -d '\r')"
hostre="$(printf '%s\n' "$names" | sed '/^$/d' | sed -e 's/[][\.*^$+?(){}|/]/\\&/g' | paste -sd'|' -)"
if [ -n "$hostre" ]; then
  report "この環境のホスト名・別名"           "$(lines_of "\\b($hostre)\\b")"
fi
report "SSID"                                 "$(lines_of '[Ss][Ss][Ii][Dd]|elecom[0-9]g|[Bb]uffalo-[A-Z0-9]|aterm-|TP-Link_|NETGEAR[0-9]')"

# --- 手元で渡した伏せたい語 ---
if [ -n "$words" ]; then
  if [ ! -f "$words" ]; then
    echo "伏せたい語の一覧が見つかりません: $words" >&2
    exit 2
  fi
  hits=""
  while IFS= read -r w || [ -n "$w" ]; do
    [ -z "$w" ] && continue
    case "$w" in \#*) continue ;; esac
    hits="$hits$(grep -nF -i -e "$w" "$draft" | cut -d: -f1 || true)"$'\n'
  done < "$words"
  report "伏せたい語（手元の一覧）"           "$(printf '%s' "$hits" | sed '/^$/d' | sort -n | uniq)"
fi

if [ "$found" -eq 0 ]; then
  echo "見つかったものはありません（パターンに無い形は拾えないので、目でも読み返すこと）"
  exit 0
fi
echo "上の行を確かめ、伏せるか、文書用の例（192.0.2.0/24 など）に置き換えてください"
exit 1
