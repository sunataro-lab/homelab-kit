#!/usr/bin/env bash
# PostToolUse フック: ツールを呼ぶ直前に書いた途中報告（地の文）が日本語かを確かめ、英語ならその場で注意を返す
#
# 2026-11-27 に追加。ユーザー設定（~/.claude/settings.json の hooks.PostToolUse）から絶対パスで呼ぶ（全プロジェクトで動く）。
# 判定の決まりは japanese-judge.jq（japanese-stop.sh と共通）。
# Stop フックはターンの終わりにしか見ないので、途中報告の英語に気づくのが遅れ、同じターンで何度も繰り返していた
# （2026-11-26〜27 のセッションで、地の文 61 個のうち 22 個に日本語が無かった。ほぼ全部がツールを呼ぶ前の 1〜2 文）。
#
# 止めはしない（ツールはもう動いたあと）。hookSpecificOutput.additionalContext で注意を足すだけ。
# 見るのは、このツール呼び出しの直前の text ブロック 1 つだけ（並列の 2 つ目以降の呼び出しは、直前が tool_use なので見ない。
# 同じ途中報告に何度も注意しないため）。tool_use_id が無い版では、記録の最後の tool_use を使う。
# jq が無い・記録が読めない・判定できないときは何もしない。

set -uo pipefail

command -v jq >/dev/null 2>&1 || exit 0
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JUDGE="$HERE/japanese-judge.jq"
[ -f "$JUDGE" ] || exit 0
# Windows の Git Bash では、ネイティブの jq に /c/… のパスを渡すと読めない（MSYS_NO_PATHCONV=1）。C:/… に直して渡す
command -v cygpath >/dev/null 2>&1 && JUDGE="$(cygpath -m "$JUDGE")"

input=$(cat)
tp=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
[ -n "$tp" ] && [ -f "$tp" ] || exit 0
id=$(printf '%s' "$input" | jq -r '.tool_use_id // empty' 2>/dev/null)

# assistant の content を順に並べ、この呼び出しの tool_use のすぐ前が text なら、その文を配列 1 つで返す
texts=$(tail -n 80 "$tp" | jq -cs --arg id "$id" '
  [ .[] | select(.type == "assistant") | .message.content[]? | {type, id: (.id // ""), text: (.text // "")} ] as $items
  | (if $id != "" then ($items | map(.id) | index($id)) else ($items | map(.type) | rindex("tool_use")) end) as $i
  | if $i == null or $i == 0 then []
    elif $items[$i - 1].type == "text" then [$items[$i - 1].text]
    else [] end
' 2>/dev/null) || exit 0

[ -n "$texts" ] && [ "$texts" != "[]" ] || exit 0

result=$(printf '%s' "$texts" | jq -c -f "$JUDGE" 2>/dev/null) || exit 0
kind=$(printf '%s' "$result" | jq -r '.kind')
snip=$(printf '%s' "$result" | jq -r '.snippet')
[ "$kind" = "ok" ] && exit 0

msg="【日本語チェック（途中報告）】いまツールを呼ぶ前に書いた途中報告が英語でした: 「${snip}…」。ユーザーの画面にはもう出ています。次の途中報告から日本語で書いてください（ツールを呼ぶ前の 1 文がいちばん英語になりやすい）。"
jq -nc --arg m "$msg" '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $m}}'
exit 0
