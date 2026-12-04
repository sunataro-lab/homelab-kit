#!/usr/bin/env bash
# 留守番モードを入れる（2026-11-28）。ユーザーが手で打つ（Claude には打たせない。ガードが止める）
#
#   ! bash .claude/autopilot/on.sh <時間> <計画のパス>
#     時間: 30m / 90m / 2h など（上限は autopilot-lib.sh の AP_MAX_HOURS 時間）
#     計画: autopilot-plans/ の下の .md（TEMPLATE.md を写して書く）
#
# 期限・計画のハッシュ・決まりのファイルのハッシュを .claude/state/autopilot に書く。
# 止めるとき: bash .claude/autopilot/off.sh（Claude が打ってもよい）

set -u
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source=../hooks/autopilot-lib.sh
. "$ROOT/.claude/hooks/autopilot-lib.sh"

die() { echo "留守番モードを入れませんでした: $1" >&2; exit 1; }

[ $# -eq 2 ] || die "使い方: bash .claude/autopilot/on.sh <30m|2h など> <autopilot-plans/<名前>.md>"
dur="$1"
plan="${2#./}"

num="${dur%[mh]}"
case "$num" in ''|*[!0-9]*) die "時間は 30m や 2h の形で書いてください: $dur" ;; esac
num=$(( 10#$num ))
case "$dur" in
  *m) mins="$num" ;;
  *h) mins=$(( num * 60 )) ;;
  *) die "時間は 30m や 2h の形で書いてください: $dur" ;;
esac
[ "$mins" -ge 1 ] || die "時間が 0 です"
[ "$mins" -le $(( AP_MAX_HOURS * 60 )) ] || die "上限は ${AP_MAX_HOURS} 時間です: $dur"

case "$plan" in
  autopilot-plans/*.md) ;;
  *) die "計画は autopilot-plans/ の下の .md をリポジトリの根からの相対パスで: $plan" ;;
esac
[ "$plan" != "autopilot-plans/TEMPLATE.md" ] || die "TEMPLATE.md はひな形です。写して書いてください"
[ -f "$ROOT/$plan" ] || die "計画が見つかりません: $plan"

missing=""
for h in 目的 対象 手順 切り戻し 確認; do
  grep -Eq "^## ${h}[[:space:]]*$" "$ROOT/$plan" || missing="$missing $h"
done
[ -z "$missing" ] || die "計画に見出しが足りません（## の形で）:$missing"

[ -f "$ROOT/.claude/autopilot/never.txt" ] || die "never.txt がありません"
[ -f "$ROOT/.claude/autopilot/reviewer.md" ] || die "reviewer.md がありません"
command -v jq >/dev/null 2>&1 || die "jq がありません"

# コミットしていない変更があれば知らせる（入れる前に中身を見てほしいので）
if command -v git >/dev/null 2>&1; then
  files=("$plan")
  while IFS= read -r f; do files+=("$f"); done <<EOF
$(ap_protected_files)
EOF
  dirty="$(cd "$ROOT" && git status --short -- "${files[@]}" 2>/dev/null)"
  if [ -n "$dirty" ]; then
    echo "注意: コミットしていない変更があります。中身を確かめてから入れてください（このまま入れます）:"
    printf '%s\n' "$dirty" | sed 's/^/  /'
  fi
fi

now="$(date +%s)"
expires=$(( now + mins * 60 ))
state="$ROOT/.claude/state/autopilot"
tmp="$state.tmp.$$"
umask 077
{
  echo "id=$now"
  echo "started=$(ap_now_utc)"
  echo "expires=$expires"
  echo "plan=$plan"
  echo "plan_sha=$(ap_sha "$ROOT/$plan")"
  for f in $(ap_protected_files); do
    echo "file $f $(ap_sha "$ROOT/$f")"
  done
} > "$tmp" && mv -f -- "$tmp" "$state" || die "状態ファイルを書けませんでした"

# 期限を日本時間で（Git Bash の date は TZ を無視するので、9 時間足して UTC として書く）
jst="$(date -u -d "@$(( expires + 32400 ))" '+%Y-%m-%d %H:%M' 2>/dev/null || date -u -r "$(( expires + 32400 ))" '+%Y-%m-%d %H:%M' 2>/dev/null)"

echo "留守番モードを入れました。"
echo "  期限: ${jst:-?}（日本時間）まで（${mins} 分）"
echo "  計画: $plan"
echo "  記録: .claude/state/autopilot.log"
echo
echo "----- 計画の「目的」と「対象」 -----"
LC_ALL=C awk '/^## /{show=($2=="目的"||$2=="対象")} show' "$ROOT/$plan"
echo "-----"
echo
echo "このあと Claude に「留守番モードで $plan を進めて」と頼んでください。"
echo "止めるとき: bash .claude/autopilot/off.sh"
