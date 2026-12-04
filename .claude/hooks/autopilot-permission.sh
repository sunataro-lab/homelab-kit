#!/usr/bin/env bash
# 留守番モード — PermissionRequest フック（2026-11-28）
#
# 確認の画面が出る直前に動く。留守番モードが入っているときだけ、審査役の判定でユーザーの代わりに答える。
# 入っていなければ何も返さず、いつもの確認の画面になる。判定の中身は autopilot-lib.sh。
# 入れ方・止め方は CLAUDE.md の「留守番モード」と .claude/autopilot/on.sh。
# 試験: bash .claude/hooks/tests/autopilot-run.sh

HOOK_DIR="${BASH_SOURCE[0]%/*}"
[ "$HOOK_DIR" = "${BASH_SOURCE[0]}" ] && HOOK_DIR="."
ROOT="$(cd "$HOOK_DIR/../.." && pwd)" || exit 0

# shellcheck source=autopilot-lib.sh
. "$HOOK_DIR/autopilot-lib.sh" || exit 0

ap_main "$ROOT" ap_reviewer_claude
exit 0
