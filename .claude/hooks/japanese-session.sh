#!/usr/bin/env bash
# SessionStart フック: セッションの開始時・再開時・要約（compact）のあとに、日本語で書く決まりを差し込む
#
# 2026-11-27 に追加。ユーザー設定（~/.claude/settings.json の hooks.SessionStart）から絶対パスで呼ぶ（全プロジェクトで動く）。
# 英語の途中報告は、長いセッションで要約をはさんだあとに増えていた（2026-11-26〜27、地の文 61 個のうち 22 個に日本語が無い）。
# 検出（japanese-stop.sh / japanese-interim.sh）は出たあとにしか効かないので、出る前に決まりを読み込み直させる。
# 入力は読まない（どの source でも同じ文を返す）。jq が無ければ、手で組んだ JSON を返す。

msg="【日本語の決まり】返答の地の文はすべて日本語で書く。いちばん英語になりやすいのは、ツールを呼ぶ前の 1〜2 文の途中報告（「Next I'll …」の形）。途中報告は要るときだけ短く書き、日本語の語から書き始める。コマンド名・ファイル名・識別子だけは原文のまま（コード書式）。"

if command -v jq >/dev/null 2>&1; then
  jq -nc --arg m "$msg" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $m}}'
else
  printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$msg"
fi
exit 0
