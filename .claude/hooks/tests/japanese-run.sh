#!/usr/bin/env bash
# 日本語チェック（.claude/hooks/japanese-stop.sh と japanese-interim.sh）の試験
#
# 使い方: bash .claude/hooks/tests/japanese-run.sh   （-v で全件を表示）
# 偽の会話の記録（JSONL）を一時ファイルに作って、フックに読ませる。
# 終了コード: 全部期待どおりなら 0、1 件でも違えば 1

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STOP="$HERE/../japanese-stop.sh"
INTERIM="$HERE/../japanese-interim.sh"
# フックを動かす bash。Mac の試験では GUARD_BASH=/bin/bash（3.2）にする
GUARD_BASH="${GUARD_BASH:-bash}"
VERBOSE=0
[ "${1:-}" = "-v" ] && VERBOSE=1

TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT
total=0
ng=0

# 記録の 1 行を作る
u() { jq -nc --arg t "$1" '{type: "user", message: {role: "user", content: $t}}'; }
a() { jq -nc --arg t "$1" '{type: "assistant", message: {role: "assistant", content: [{type: "text", text: $t}]}}'; }
tu() { jq -nc --arg id "$1" '{type: "assistant", message: {role: "assistant", content: [{type: "tool_use", id: $id, name: "Bash", input: {}}]}}'; }
tr() { jq -nc --arg id "$1" '{type: "user", message: {role: "user", content: [{type: "tool_result", tool_use_id: $id, content: "ok"}]}}'; }

# $1 番号 $2 期待（block / pass / warn / none） $3 説明 $4 フック（stop / interim） $5 記録のファイル [$6 tool_use_id] [$7 stop_hook_active]
check() {
  local payload out got
  total=$((total + 1))
  if [ "$4" = stop ]; then
    payload="$(jq -nc --arg p "$5" --argjson act "${7:-false}" '{transcript_path: $p, stop_hook_active: $act}')"
    out="$(printf '%s' "$payload" | "$GUARD_BASH" "$STOP" 2>/dev/null)"
    if printf '%s' "$out" | jq -e '.decision == "block"' >/dev/null 2>&1; then got=block; else got=pass; fi
  else
    payload="$(jq -nc --arg p "$5" --arg id "${6:-}" '{transcript_path: $p, tool_name: "Bash"} + (if $id == "" then {} else {tool_use_id: $id} end)')"
    out="$(printf '%s' "$payload" | "$GUARD_BASH" "$INTERIM" 2>/dev/null)"
    if printf '%s' "$out" | jq -e '.hookSpecificOutput.additionalContext | test("日本語チェック")' >/dev/null 2>&1; then got=warn; else got=none; fi
  fi
  if [ "$got" = "$2" ]; then
    [ "$VERBOSE" = 1 ] && echo "ok   ${1} ${3}（${got}）"
  else
    ng=$((ng + 1))
    echo "NG   ${1} ${3}: 期待 ${2}、結果 ${got}"
    [ -n "$out" ] && echo "     $(printf '%s' "$out" | head -c 300)"
  fi
}

EN1="Next I will commit the repository changes and push the work branch."
JA1="次に、リポジトリの変更をコミットして作業ブランチを push します。"

# --- Stop フック
f="$TMP/s1.jsonl"; { u "進めて"; a "$EN1"; tu t1; tr t1; a "$JA1"; } > "$f"
check S1 block "途中報告が英語 1 文、まとめは日本語" stop "$f"
f="$TMP/s2.jsonl"; { u "進めて"; a "$JA1"; tu t1; tr t1; a "終わりました。"; } > "$f"
check S2 pass "全部日本語" stop "$f"
f="$TMP/s3.jsonl"; { u "進めて"; a "結果は \`systemctl is-active valkey.service --quiet --no-pager\` の終了コードで見ます。"; } > "$f"
check S3 pass "英語はインラインコードの中だけ" stop "$f"
f="$TMP/s4.jsonl"; { u "進めて"; a "$EN1"; } > "$f"
check S4 pass "差し戻したあとの書き直し（stop_hook_active）は通す" stop "$f" "" true
f="$TMP/s5.jsonl"; { u "進めて"; a "作業ログに書きました。The quick brown fox jumps over the lazy dog and then runs away into the forest again today."; } > "$f"
check S5 block "日本語の中に英単語 12 語以上の文" stop "$f"
f="$TMP/s6.jsonl"; { a "$EN1"; u "次へ"; a "$JA1"; } > "$f"
check S6 pass "英語は前のユーザーの発言より前だけ" stop "$f"
f="$TMP/s7.jsonl"; { u "進めて"; a "OK"; } > "$f"
check S7 pass "英字が 20 文字未満の短い返事" stop "$f"
f="$TMP/s8.jsonl"; { u "進めて"; a "詳しくは https://example.com/a/very/long/english/path/that/should/not/count/as/a/sentence/at/all/really を見てください。"; } > "$f"
check S8 pass "英語は URL の中だけ" stop "$f"

# --- PostToolUse フック（途中報告）
f="$TMP/i1.jsonl"; { u "進めて"; a "$EN1"; tu t1; } > "$f"
check I1 warn "呼ぶ直前の途中報告が英語" interim "$f" t1
f="$TMP/i2.jsonl"; { u "進めて"; a "$JA1"; tu t1; } > "$f"
check I2 none "呼ぶ直前の途中報告が日本語" interim "$f" t1
f="$TMP/i3.jsonl"; { u "進めて"; a "$EN1"; tu t1; tu t2; } > "$f"
check I3 none "並列の 2 つ目の呼び出し（直前が tool_use）は見ない" interim "$f" t2
check I4 warn "並列の 1 つ目の呼び出しは見る" interim "$f" t1
f="$TMP/i5.jsonl"; { u "進めて"; tu t1; } > "$f"
check I5 none "途中報告なしで呼んだ" interim "$f" t1
f="$TMP/i6.jsonl"; { u "進めて"; a "$EN1"; tu t1; } > "$f"
check I6 warn "tool_use_id が無い版は最後の tool_use を見る" interim "$f"
f="$TMP/i7.jsonl"; { u "進めて"; a "$EN1"; tu t1; tr t1; a "$JA1"; tu t2; } > "$f"
check I7 none "前の英語の途中報告は、次の呼び出しでは見ない" interim "$f" t2
check I8 none "記録が無いときは何もしない" interim "$TMP/none.jsonl" t1

# --- SessionStart フック（決まりの差し込み）
total=$((total + 1))
out="$(printf '{"source":"compact"}' | "$GUARD_BASH" "$HERE/../japanese-session.sh" 2>/dev/null)"
if printf '%s' "$out" | jq -e '.hookSpecificOutput.hookEventName == "SessionStart" and (.hookSpecificOutput.additionalContext | test("日本語"))' >/dev/null 2>&1; then
  [ "$VERBOSE" = 1 ] && echo "ok   J1 要約のあとに日本語の決まりを差し込む"
else
  ng=$((ng + 1))
  echo "NG   J1 要約のあとに日本語の決まりを差し込む: $(printf '%s' "$out" | head -c 200)"
fi

echo "日本語チェックの試験: ${total} 件中 $((total - ng)) 件が期待どおり"
[ "$ng" = 0 ]
