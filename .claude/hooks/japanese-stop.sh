#!/usr/bin/env bash
# Stop フック: このターンの地の文（途中報告を含む）が日本語になっているかを確かめ、英語なら差し戻して書き直させる
#
# 2026-11-19 に追加。ユーザー設定（~/.claude/settings.json の hooks.Stop）から絶対パスで呼ぶ（全プロジェクトで動く）。
# 本体はこのファイル、判定の決まりは japanese-judge.jq（japanese-interim.sh と共通）。写しを作らない。
# CLAUDE.md の絶対ルール 6・memory・language 設定があっても、裏の処理を待つ間の途中報告などが英語になることが続いたため
# （2026-11-07 / 11-15 / 11-19 / 11-26〜27）。
#
# 2026-11-27: 差し戻しの文言に、引っかかった文の頭を出すようにした。
# それまでは「直前の返答」とだけ書いていたので、日本語だった最後のまとめを書き直し、
# 本当に英語だった途中報告（もう画面に出ている）は残ったまま、になっていた。
#
# stop_hook_active が true（差し戻した後の書き直し）のときは、繰り返しを避けて通す。
# jq が無い・記録が読めないときは何もしない（返答を止めない）。

set -uo pipefail

command -v jq >/dev/null 2>&1 || exit 0
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JUDGE="$HERE/japanese-judge.jq"
[ -f "$JUDGE" ] || exit 0
# Windows の Git Bash では、ネイティブの jq に /c/… のパスを渡すと読めない（MSYS_NO_PATHCONV=1）。C:/… に直して渡す
command -v cygpath >/dev/null 2>&1 && JUDGE="$(cygpath -m "$JUDGE")"

input=$(cat)
active=$(printf '%s' "$input" | jq -r '.stop_hook_active // false' 2>/dev/null)
[ "$active" = "true" ] && exit 0

tp=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
[ -n "$tp" ] && [ -f "$tp" ] || exit 0

# 最後のユーザーの発言より後の、assistant の地の文（text ブロック）を配列で集める
texts=$(tail -n 400 "$tp" | jq -cs '
  def is_user: .type == "user" and ((.message.content | type) == "string"
      or ((.message.content | type) == "array" and any(.message.content[]; .type == "text")));
  . as $all
  | ($all | to_entries | map(select(.value | is_user)) | last | .key // -1) as $lastuser
  | $all[($lastuser + 1):]
  | map(select(.type == "assistant") | .message.content[]? | select(.type == "text") | .text)
' 2>/dev/null) || exit 0

[ -n "$texts" ] && [ "$texts" != "[]" ] || exit 0

result=$(printf '%s' "$texts" | jq -c -f "$JUDGE" 2>/dev/null) || exit 0
kind=$(printf '%s' "$result" | jq -r '.kind')
snip=$(printf '%s' "$result" | jq -r '.snippet')

case "$kind" in
  nojapanese)
    reason="【日本語チェック】このターンの地の文（ツールを呼ぶ前の途中報告を含む）に、日本語の無いものがありました: 「${snip}…」。返答は日本語で書く決まり（ユーザー設定の language）です。途中報告はもう画面に出ているので、最後の返答で、英語になっていた箇所があったことを一言書いたうえで、内容を日本語で出し直してください（コマンド名・ファイル名・識別子は原文のまま）。" ;;
  englishsentence)
    reason="【日本語チェック】このターンの地の文（ツールを呼ぶ前の途中報告を含む）に、英語の文がありました: 「${snip}…」。返答は日本語で書く決まり（ユーザー設定の language）です。途中報告はもう画面に出ているので、最後の返答で、英語になっていた箇所があったことを一言書いたうえで、内容を日本語で出し直してください（コマンド名・ファイル名・識別子・引用したエラー文はコード書式にすれば原文のままでよい）。" ;;
  *) exit 0 ;;
esac

jq -nc --arg r "$reason" '{decision: "block", reason: $r}'
exit 0
