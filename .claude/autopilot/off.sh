#!/usr/bin/env bash
# 留守番モードを止める（2026-11-28）。Claude が打ってもよい（止める側なので）
#
#   bash .claude/autopilot/off.sh
#
# 状態ファイルを消し、この回の判定の数と保留の一覧を出す。記録（autopilot.log）は残す。

set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
state="$ROOT/.claude/state/autopilot"
log="$ROOT/.claude/state/autopilot.log"

if [ ! -f "$state" ]; then
  echo "留守番モードは入っていません。"
  exit 0
fi

id="$(grep -m1 '^id=' "$state" | cut -d= -f2 | tr -d '\r')"
plan="$(grep -m1 '^plan=' "$state" | cut -d= -f2- | tr -d '\r')"
rm -f -- "$state"

echo "留守番モードを止めました（計画: ${plan}）。"
if [ -f "$log" ]; then
  LC_ALL=C awk -F'\t' -v id="$id" '$1==id {n[$3]++} END {for (k in n) printf "  %s: %d 件\n", k, n[k]}' "$log"
  echo "保留したもの:"
  LC_ALL=C awk -F'\t' -v id="$id" '$1==id && $3=="保留" {printf "  %s  %s\n    %s\n", $2, $4, substr($5,1,200)}' "$log"
fi
