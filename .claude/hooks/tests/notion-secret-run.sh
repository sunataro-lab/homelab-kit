#!/usr/bin/env bash
# Notion 書き込みの止め（.claude/hooks/notion-secret-guard.sh）の試験
#
# 使い方: bash .claude/hooks/tests/notion-secret-run.sh   （-v で全件を表示）
# 偽の鍵は、このファイルの行に鍵の形が出ないよう、連結で組み立てる（.githooks/pre-commit に当てないため）。
# 終了コード: 全部期待どおりなら 0、1 件でも違えば 1

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$HERE/../notion-secret-guard.sh"
VERBOSE=0
# フックを動かす bash。Mac の試験では GUARD_BASH=/bin/bash（3.2）にする（2026-11-22）
GUARD_BASH="${GUARD_BASH:-bash}"
[ "${1:-}" = "-v" ] && VERBOSE=1

total=0
ng=0

# $1 番号 $2 期待（block / pass） $3 説明 $4 書き込む本文
check() {
  local payload rc got err
  payload="$(jq -n --arg t "$4" '{tool_name: "mcp__claude_ai_Notion__notion-update-page",
    tool_input: {page_id: "41ea79ce1427819d9212f04efaf3bb96", command: "update_content",
                 content_updates: [{old_str: "x", new_str: $t}]}}')"
  # 標準エラーは、期待と違ったときに止めた理由の 1 行目を出すために取っておく（値は出さない作りのフック）
  err="$(printf '%s' "$payload" | "$GUARD_BASH" "$HOOK" 2>&1 >/dev/null)"
  rc=$?
  # 終了コード 2 でも、止めた理由の見出しが無ければ「止めた」と数えない。
  # bash の構文エラーも 2 で終わるので、検査が働かずに落ちたのを「止めた」と見誤る（2026-11-22、Mac の bash 3.2）
  case "$rc" in
    0) got=pass ;;
    2) case "$err" in '【Notion 書き込みの止め】'*) got=block ;; *) got="error(2)" ;; esac ;;
    *) got="error($rc)" ;;
  esac
  total=$((total + 1))
  if [ "$got" != "$2" ]; then
    ng=$((ng + 1))
    printf 'NG   %s 期待=%s 結果=%s  %s\n' "$1" "$2" "$got" "$3"
    [ -n "$err" ] && printf '       %s\n' "$(printf '%s' "$err" | head -n 1)"
  elif [ "$VERBOSE" -eq 1 ]; then
    printf 'ok   %s %s  %s\n' "$1" "$got" "$3"
  fi
}

R40="aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6dE8"   # 鍵らしく見える英数字（42 字）
UUID="3f1c9a2e-7b4d-4e8a-9c61-2d5f8e0b7a34"

# --- 止めるもの ---
check S01 block "PEM の秘密鍵" "$(printf '%s%s\n%s' '-----BEGIN OPENSSH ' 'PRIVATE KEY-----' "$R40")"
check S02 block "SSH の公開鍵（台帳に書かない）" "ssh-ed25519 ""AAAAC3NzaC1lZDI1NTE5AAAAI${R40} user"
check S03 block "PBS の暗号化鍵の JSON" "{\"kdf\""': null, "created": "2026-10-28"}'
check S04 block "PBS の API トークン（名前と値）" "backup@pbs!pve1"":${UUID}"
check S05 block "PVE の API トークンのヘッダ" "Authorization: PVEAPITok""en=root@pam!x=${UUID}"
check S06 block "Tailscale の auth key" "tsk""ey-auth-k8Xq2LmN3pR4sT5uV6wY7z"
check S07 block "Cloudflare Tunnel のトークン" "eyJh""IjoiZjM4YzE5NmQ1NGU3NDk1ZGE4MjVkOWM2"
check S08 block "GitHub のトークン" "gh""p_${R40}"
check S09 block "Anthropic の API キー" "s""k-ant-api03-${R40}"
check S10 block "パスワードのハッシュ（shadow / cloud-init）" "\$6\$rounds5000\$""${R40}"
check S11 block "WireGuard の鍵（base64 32 バイト）" "PublicKey は ${R40}Q""= です"
check S12 block "値つきのパスワード" "dbpass""word = ${R40:0:20}"
check S13 block "値つきのパスワード（大文字始まり・コロン）" "Pass""word"": Xk9mQ2vL7pR4sT8w"
check S14 block "AWS のアクセスキー" "AK""IAIOSFODNN7EXAMPLE"
check S15 block "日本語のパスワードと全角コロン" "DB のパスワード""：Xk9mQ2vL7pR4"
check S16 block "日本語の「は」と全角の鉤括弧" "Redis の鍵は「Xk9mQ2vL7pR4sT8」"
check S17 block "英語の is" "the pass""word is Xk9mQ2vL7pR4"
check S18 block "記号の入った値（$ ? , ;）" "pass""wd""=Xk9\$mQ2?vL7,pR4;"
check S19 block "トークンと全角の等号" "トークン＝""Xk9mQ2vL7pR4sT8w"

# --- 通すもの（台帳によく書く形） ---
check P01 pass "保管場所の名前" "Redis の requirepass = パスワードマネージャ「db Redis requirepass」"
check P02 pass "トークンの名前だけ" "API トークン backup@pbs!pve1 に DatastoreBackup を付与"
check P03 pass "SSH のホスト鍵のフィンガープリント" "ホスト鍵 ED25519 SHA256:vQyX3SFYyR6XjqfnHws0Hlkg902yGAln4v5tzeCM3WQ"
check P04 pass "証明書のフィンガープリント（コロン区切り）" "12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0"
check P05 pass "Notion の URL" "作業ログ https://app.notion.com/p/0123456789abcdef0123456789abcdef"
check P06 pass "token-file の指定（パス）" "サービス定義は --token-file /etc/cloudflared/token で読む"
check P07 pass "トークンの指定のあとがパス" "tok""en"": /etc/cloudflared/token（root 600）"
check P08 pass "sha256 の値（16 進）" "sha256 01bfda6c3e2a…606b → 492b5cd3…27ca"
check P09 pass "encryption-key という語の説明" "storage.cfg の encryption-key 行を出さない"
check P10 pass "disk-by-id のような長い語（sk- の誤検知）" "/dev/disk-by-id-nvme-WDS500G3B0A-00AXZ0_240629A00285"
check P11 pass "コミット ID と UUID のジョブ ID" "コミット 8cca8f8、ジョブ 2142b78b-5697-4ae5-b1b9-f0d0dcc7db42"
check P13 pass "トークンは〜（日本語が続く）" "トークンは再発行して /etc/cloudflared/token（root 600）に移した"
check P14 pass "パスワード：保管場所の名前" "パスワード：パスワードマネージャ「db Redis requirepass」"
check P15 pass "鍵は〜（ホスト名とパス）" "鍵は pve1 の /etc/pve/priv/storage/pbs1.enc にある"
check P16 pass "トークン：トークンの名前" "トークン：backup@pbs!pve1（enable 1、expire never）"
check P17 pass "全角かっこの多い日本語" "（2026-11-20）〔更新前の記載: 62G / 393G（17%）〕：一致"
check P12 pass "日本語の本文と表" "| 項目 | 値 |\n| --- | --- |\n| 版 | PBS 4.2.10-1 |"

# --- jq が無いときは止める ---
total=$((total + 1))
NOJQ="$(mktemp -d)"
printf '{}' | PATH="$NOJQ" /usr/bin/env -i PATH="$NOJQ" "$(command -v "$GUARD_BASH")" "$HOOK" 2>/dev/null
rc=$?
rm -rf "$NOJQ"
if [ "$rc" -ne 2 ]; then ng=$((ng + 1)); printf 'NG   Z01 期待=block 結果=rc%s  jq が無いときは止める\n' "$rc"
elif [ "$VERBOSE" -eq 1 ]; then printf 'ok   Z01 block  jq が無いときは止める\n'; fi

echo "----"
echo "合計: $total   違い: $ng"
[ "$ng" -eq 0 ]
