#!/usr/bin/env bash
# PreToolUse フック: Notion への書き込み（create-* / update-*）の中身に、鍵・トークン・パスワードの形があれば止める
#
# 2026-11-20 に追加。notion-create-pages / notion-update-page を settings.json の allow に入れた（ユーザーの依頼）ので、
# 承認の代わりにここで止める。認証情報が会話に写ったことが 2 回ある（2026-10-07 / 11-02、CLAUDE.md の既知の罠）。
# 台帳に書いてよいのは「保管場所の名前」だけ（CLAUDE.md の絶対ルール 1）。
#
# - tool_input の中の文字列を全部つないで、下の形を探す。当たったら終了コード 2 で止め、種類の名前だけを出す（値は出さない）
# - フィンガープリント（SHA256:… や 8e:ba:… の形）、Notion の ID、「パスワードマネージャ」のような保管場所の名前は当てない
# - jq が無い・入力が読めないときは止める（ガード本体と同じく、検査できないなら通さない）
# - 試験: bash .claude/hooks/tests/notion-secret-run.sh

set -uo pipefail

block() {
  printf '【Notion 書き込みの止め】書き込む中身に %s の形があります。\n' "$1" >&2
  printf '台帳には認証情報を書かず、保管場所の名前だけを書いてください（CLAUDE.md の絶対ルール 1）。\n' >&2
  printf '誤検知なら、その部分を伏せ字（…）にして書き直してください。\n' >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || block "（jq が無く検査できない）"

input=$(cat)
text=$(printf '%s' "$input" | jq -r '[.tool_input | .. | strings] | join("\n")' 2>/dev/null) \
  || block "（入力が読めず検査できない）"

# 名前<TAB>フラグ（i = 大文字小文字を無視、- = 区別する）<TAB>拡張正規表現（grep -E）
# $(cat <<'EOF' … EOF) の形にしない。Mac の /bin/bash 3.2 は、コマンド置換の中のヒアドキュメントの
# クォート（["']）を読み違えて、スクリプト全体が構文エラーになる（2026-11-22 の test-macos で発覚）。
# read -d '' は最後に 1 を返すので、|| true で受ける
IFS= read -r -d '' patterns <<'EOF' || true
秘密鍵（PEM）	-	-----BEGIN [A-Z ]*PRIVATE KEY-----
SSH の鍵	-	(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp[0-9]+) AAAA[0-9A-Za-z+/]{20,}
PBS / PVE の暗号化鍵（kdf）	-	"kdf"[[:space:]]*:
PBS / PVE の API トークン	-	@[a-z]+![A-Za-z0-9._-]+[:=][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
PVE / PBS の API トークンのヘッダ	-	(PVEAPIToken|PBSAPIToken)=
Tailscale の鍵	-	tskey-[a-z]+-[A-Za-z0-9]{10,}
Cloudflare Tunnel のトークン	-	eyJhIjoi[A-Za-z0-9+/=_-]{20,}
JWT	-	eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.
GitHub のトークン	-	(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}
Slack のトークン	-	xox[abprs]-[A-Za-z0-9-]{10,}
AWS のアクセスキー	-	AKIA[0-9A-Z]{16}
API キー（sk-）	-	(^|[^A-Za-z0-9_-])sk-(ant-)?[A-Za-z0-9_-]{20,}
パスワードのハッシュ	-	\$(1|5|6|y|2[aby])\$[^[:space:]$]{2,}\$[^[:space:]]{20,}
WireGuard などの鍵（base64 32 バイト）	-	(^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{43}=([^A-Za-z0-9+/=]|$)
値つきのパスワード・秘密	i	(pass(word)?|passwd|secret|token|api[ _-]?key|apikey|auth[ _-]?key)[[:space:]]*([:=]|：|＝|[[:space:]]is[[:space:]])[[:space:]]*(["']|「)?[A-Za-z0-9+_.#%^&*~$?,;=-][A-Za-z0-9+/_.#%^&*~$?,;:=-]{9,}
値つきのパスワード・秘密（日本語）	-	(パスワード|暗証番号|合言葉|秘密鍵|秘密|トークン|API ?キー|鍵)[[:space:]]*([:=]|：|＝|は)[[:space:]]*(["']|「)?[A-Za-z0-9+_.#%^&*~$?,;=-][A-Za-z0-9+/_.#%^&*~$?,;:=-]{9,}
EOF

# 値の先頭が / のもの（パス）と、@ や ! で切れる名前（トークンの名前 backup@pbs!pve1 など）は、
# 上の 2 つの文字の範囲で当てない。パスワードに @ ! が入っていても、手前が 10 字以上あれば当たる。
while IFS=$'\t' read -r name flag re; do
  [ -n "$name" ] || continue
  opt=-Eq
  [ "$flag" = "i" ] && opt=-Eiq
  printf '%s' "$text" | grep "$opt" -- "$re"
  rc=$?
  case "$rc" in
    0) block "$name" ;;
    1) ;;
    # grep 自体が失敗した（正規表現やロケールの問題など）。検査できなかったので通さない
    *) block "（$name の検査に失敗。grep の終了コード ${rc}）" ;;
  esac
done <<< "$patterns"

exit 0
