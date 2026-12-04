#!/usr/bin/env bash
# 手元の端末に、このキットが要る道具がそろっているかを確かめる（読み取りだけ。何も入れない・変えない）
#
# 使い方: bash tools/doctor.sh
# 終了コード: 必須が全部そろっていれば 0、足りなければ 1
#
# /setup の最初に流す。README の「導入」でも案内している。

set -u
export MSYS_NO_PATHCONV=1

ok=0; ng=0; warn=0
pass() { printf '  OK    %s\n' "$1"; ok=$((ok + 1)); }
fail() { printf '  不足  %s\n        → %s\n' "$1" "$2"; ng=$((ng + 1)); }
note() { printf '  注意  %s\n        → %s\n' "$1" "$2"; warn=$((warn + 1)); }

os="$(uname -s 2>/dev/null || echo unknown)"
case "$os" in
  MINGW*|MSYS*|CYGWIN*) kind=windows ;;
  Darwin) kind=mac ;;
  Linux) kind=linux ;;
  *) kind=unknown ;;
esac
echo "端末: ${kind}（uname -s = ${os}、hostname = $(hostname 2>/dev/null || echo 不明)）"
echo

echo "■ 必須"
# bash
if [ -n "${BASH_VERSION:-}" ]; then pass "bash $BASH_VERSION"; else fail "bash" "bash で動かしてください"; fi

# jq
if command -v jq >/dev/null 2>&1; then
  pass "jq $(jq --version 2>/dev/null | tr -d '\r')"
else
  case "$kind" in
    windows) fail "jq が無い" "winget install --id jqlang.jq -e" ;;
    mac)     fail "jq が無い" "brew install jq" ;;
    *)       fail "jq が無い" "パッケージで入れる（apt install jq など）" ;;
  esac
fi

# shfmt
if command -v shfmt >/dev/null 2>&1; then
  v="$(shfmt --version 2>/dev/null | tr -d '\r')"
  pass "shfmt $v"
  case "$v" in v3.14.*|3.14.*) ;; *) note "shfmt の版が 3.14 ではない（${v}）" "ガードの試験は 3.14.1 で確かめてある。違う版なら bash .claude/hooks/tests/run.sh で確かめる" ;; esac
else
  case "$kind" in
    windows) fail "shfmt が無い（無いとガードが Bash を全部止める）" "winget install --id mvdan.shfmt -e" ;;
    mac)     fail "shfmt が無い（無いとガードが Bash を全部止める）" "brew install shfmt" ;;
    *)       fail "shfmt が無い（無いとガードが Bash を全部止める）" "https://github.com/mvdan/sh/releases のバイナリか、パッケージで" ;;
  esac
fi

# realpath（GNU の -m -s）
if realpath -m -s / >/dev/null 2>&1 || grealpath -m -s / >/dev/null 2>&1; then
  pass "realpath（GNU の -m / -s）"
else
  fail "GNU の realpath が無い" "Mac は brew install coreutils（grealpath を使う）"
fi

# grep の \b
if printf 'rm -rf x' | grep -Eq '\brm[[:space:]]'; then pass "grep（\\b を解する）"; else fail "grep が \\b を解さない" "Mac は brew install grep"; fi

# timeout（試験で使う）
if command -v timeout >/dev/null 2>&1 || command -v gtimeout >/dev/null 2>&1; then pass "timeout"; else note "timeout が無い" "ガードの試験に要る。Mac は brew install coreutils"; fi

# git
if command -v git >/dev/null 2>&1; then pass "$(git --version | tr -d '\r')"; else fail "git が無い" "Windows は winget install --id Git.Git -e"; fi

# ssh
case "$kind" in
  windows)
    if [ -x /c/Windows/System32/OpenSSH/ssh.exe ]; then pass "Windows の OpenSSH（/c/Windows/System32/OpenSSH/ssh.exe）"
    else fail "Windows の OpenSSH クライアントが無い" "設定 > システム > オプション機能 で「OpenSSH クライアント」を足す"; fi ;;
  *)
    if [ -x /usr/bin/ssh ]; then pass "/usr/bin/ssh"; else fail "/usr/bin/ssh が無い" "OpenSSH クライアントを入れる"; fi ;;
esac

# claude
if command -v claude >/dev/null 2>&1; then pass "claude（$(claude --version 2>/dev/null | head -n 1 | tr -d '\r')）"; else note "claude が PATH に無い" "Claude Code を入れる（README の「導入」）"; fi

echo
echo "■ このリポジトリ"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f "$here/site/SITE.md" ] && [ -f "$here/site/site.json" ]; then
  pass "site/SITE.md と site/site.json がある"
  if jq -e '.hosts | type == "array"' < "$here/site/site.json" >/dev/null 2>&1; then
    pass "site/site.json を読める（接続先 $(jq -r '[.hosts[] | .alias] | join(", ")' < "$here/site/site.json" | tr -d '\r')）"
  else
    fail "site/site.json を JSON として読めない" "/setup で作り直すか、手で直す"
  fi
else
  note "site/ がまだ無い" "Claude Code を起動して /setup を打つ"
fi
hp="$(git -C "$here" config core.hooksPath 2>/dev/null | tr -d '\r')"
if [ "$hp" = ".githooks" ]; then pass "git の core.hooksPath = .githooks（認証情報のコミット止め）"
else note "git の core.hooksPath が .githooks でない（今: ${hp:-空}）" "git config core.hooksPath .githooks"; fi

if [ "$kind" = windows ]; then
  sc="$(git -C "$here" config core.sshCommand 2>/dev/null | tr -d '\r')"
  case "$sc" in
    C:/Windows/System32/OpenSSH/ssh.exe) pass "git の core.sshCommand が Windows の ssh" ;;
    *) note "git の core.sshCommand が Windows の ssh でない（今: ${sc:-空}）" "GitHub に ssh で push するなら git config core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe" ;;
  esac
fi

echo
echo "結果: OK $ok / 不足 $ng / 注意 $warn"
[ "$ng" -eq 0 ]
