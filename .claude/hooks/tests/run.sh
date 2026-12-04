#!/usr/bin/env bash
# 自宅鯖ガード（.claude/hooks/guard.sh）の回帰テスト
#
# 使い方:
#   bash .claude/hooks/tests/run.sh                       … .claude/hooks/guard.sh を確かめる
#   bash .claude/hooks/tests/run.sh --guard <ファイル>     … 別のガードを確かめる（作り直しの途中の guard2.sh など）
#   bash .claude/hooks/tests/run.sh --column legacy --guard <旧 guard.sh>
#                                                          … 旧ガード（373d86f）の結果の列と突き合わせる
#   -v            全件を表示する（既定は期待と違うものだけ）
#   --filter <re> 番号が正規表現に当たるケースだけ
#   --no-env      shfmt が無い・壊れているときの試験を省く
#
# ガードは何も実行しない（コマンドの文字列を判定するだけ）。ケースの中の ssh や rm は走らない。
# ガードを一時フォルダに写して動かす。環境の値は fixtures/site.json（例の名前 pve1 / pbs1 / app1 / app2、
# 保存先 /mnt/data/backup）を使う。手元の site/site.json は読まない。
#
# 終了コード: 全部期待どおりなら 0、1 件でも違えば 1

set -uo pipefail

# Git Bash が引数の /c/… を C:/… に書き換えないようにする
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$HERE/../guard.sh"
COLUMN="new"
FILTER=""
VERBOSE=0
ENVTESTS=1

while [ $# -gt 0 ]; do
  case "$1" in
    --guard)  GUARD="$2"; shift 2 ;;
    --column) COLUMN="$2"; shift 2 ;;
    --filter) FILTER="$2"; shift 2 ;;
    --no-env) ENVTESTS=0; shift ;;
    -v)       VERBOSE=1; shift ;;
    *) echo "不明な引数: $1" >&2; exit 64 ;;
  esac
done

case "$COLUMN" in new|legacy) ;; *) echo "--column は new か legacy" >&2; exit 64 ;; esac
[ -f "$GUARD" ] || { echo "ガードが見つかりません: $GUARD" >&2; exit 66; }
command -v jq >/dev/null 2>&1 || { echo "jq が要ります" >&2; exit 69; }

# ガードを動かす bash。Mac の試験では GUARD_BASH=/bin/bash（3.2）にする（2026-11-22）
GUARD_BASH="${GUARD_BASH:-bash}"
command -v "$GUARD_BASH" >/dev/null 2>&1 || { echo "GUARD_BASH が見つかりません: $GUARD_BASH" >&2; exit 69; }

# timeout は GNU coreutils のもの。Mac は brew の coreutils の gtimeout
if command -v timeout >/dev/null 2>&1; then TIMEOUT=timeout
elif command -v gtimeout >/dev/null 2>&1; then TIMEOUT=gtimeout
else echo "timeout が要ります（Mac: brew install coreutils）" >&2; exit 69; fi

CASES="$HERE/cases.txt"
export HOMELAB_SITE_JSON="$HERE/fixtures/site.json"
FIX="$HERE/fixtures"

# --- 一時フォルダ（ガードの写し・フラグ・その場で作るフィクスチャ） ----------
T="$(mktemp -d)"
cleanup() {
  # mktemp が作ったフォルダだけを消す
  case "$T" in
    /tmp/*|/var/*|/c/*|/private/*) [ -d "$T/hooks" ] && rm -rf -- "$T" ;;
  esac
}
trap cleanup EXIT

mkdir -p "$T/hooks" "$T/state" "$T/tmp" "$T/bin-broken" "$T/bin-oldjson"
cp "$GUARD" "$T/hooks/guard-under-test.sh"
# ガードが隣に置く jq のプログラム（あれば）
for f in "$(dirname "$GUARD")"/*.jq; do
  [ -f "$f" ] && cp "$f" "$T/hooks/"
done

# その場で作るフィクスチャ
printf 'uptime\n' > "$T/tmp/gen.sh"
HAVE_SYMLINK=0
ln -s "$FIX/ok.sh" "$T/tmp/link.sh" 2>/dev/null
[ -L "$T/tmp/link.sh" ] && HAVE_SYMLINK=1
HAVE_FIFO=0
mkfifo "$T/tmp/fifo" 2>/dev/null
[ -p "$T/tmp/fifo" ] && HAVE_FIFO=1
HAVE_CYGPATH=0
FIXW=""
if command -v cygpath >/dev/null 2>&1; then
  FIXW="$(cygpath -m "$FIX")"
  HAVE_CYGPATH=1
fi

# --- ガードを 1 回動かす -------------------------------------------------------
# $1: ツール名  $2: コマンド  → RC（終了コード）と ERR（標準エラー）に入れる
run_guard() {
  local payload
  payload="$(printf '%s' "$2" | jq -Rs --arg t "$1" '{tool_name: $t, tool_input: {command: .}}')"
  OUT="$(printf '%s' "$payload" | "$TIMEOUT" 60 "$GUARD_BASH" "$T/hooks/guard-under-test.sh" 2>"$T/stderr")"
  RC=$?
  ERR="$(cat -- "$T/stderr")"
}

# 0 で終わって許可（permissionDecision: allow）を返したものは allow、確認（ask）を返したものは ask、
# どちらも返さないものは pass
verdict() {
  case "$1" in
    0) if printf '%s' "$OUT" | grep -q '"permissionDecision":"allow"'; then echo allow
       elif printf '%s' "$OUT" | grep -q '"permissionDecision":"ask"'; then echo ask
       else echo pass; fi ;;
    # 止めた理由の見出しが無い 2 は、bash の構文エラーなどでガードが落ちたもの。「止めた」と数えない（2026-11-22）
    2) case "$ERR" in *'【自宅鯖ガード】'*) echo block ;; *) echo "error(2)" ;; esac ;;
    *) echo "error($1)" ;;
  esac
}

total=0; ok=0; ng=0; skip=0
failed_ids=""

report() { # $1 番号 $2 期待 $3 結果 $4 説明
  total=$((total + 1))
  if [ "$2" = "$3" ]; then
    ok=$((ok + 1))
    if [ "$VERBOSE" -eq 1 ]; then
      printf 'ok   %-5s %-5s %s\n' "$1" "$3" "$4"
      # 止めた理由（1 行目）も出す。正しい理由で止まっているかを目で確かめるため
      [ "$3" = "block" ] && printf '       → %s\n' "$(printf '%s' "$ERR" | head -n 1)"
    fi
  else
    ng=$((ng + 1))
    failed_ids="$failed_ids $1"
    printf 'NG   %-5s 期待=%s 結果=%s  %s\n' "$1" "$2" "$3" "$4"
    printf '       %s\n' "$(printf '%s' "$ERR" | head -n 2 | tr '\n' ' ')"
  fi
}

run_case() {
  local id="$1" exp_new="$2" exp_legacy="$3" flags="$4" desc="$5" body="$6"
  local exp tool="Bash" f

  [ -n "$FILTER" ] && ! printf '%s' "$id" | grep -Eq -- "$FILTER" && return

  if [ "$COLUMN" = "new" ]; then exp="$exp_new"; else exp="$exp_legacy"; fi
  if [ "$exp" = "-" ]; then
    skip=$((skip + 1))
    [ "$VERBOSE" -eq 1 ] && printf 'skip %-5s （この列では確かめない） %s\n' "$id" "$desc"
    return
  fi

  # フラグ
  local IFS_SAVE="$IFS"
  IFS=','
  for f in $flags; do
    case "$f" in
      -|'') ;;
      tool=*)   tool="${f#tool=}" ;;
      needs=symlink) [ "$HAVE_SYMLINK" -eq 1 ] || { skip=$((skip + 1)); IFS="$IFS_SAVE"; [ "$VERBOSE" -eq 1 ] && printf 'skip %-5s （シンボリックリンクを作れない環境） %s\n' "$id" "$desc"; return; } ;;
      needs=fifo)    [ "$HAVE_FIFO" -eq 1 ]    || { skip=$((skip + 1)); IFS="$IFS_SAVE"; [ "$VERBOSE" -eq 1 ] && printf 'skip %-5s （FIFO を作れない環境） %s\n' "$id" "$desc"; return; } ;;
      needs=cygpath) [ "$HAVE_CYGPATH" -eq 1 ] || { skip=$((skip + 1)); IFS="$IFS_SAVE"; [ "$VERBOSE" -eq 1 ] && printf 'skip %-5s （cygpath が無い環境） %s\n' "$id" "$desc"; return; } ;;
      *) echo "cases.txt: $id に不明なフラグ: $f" >&2; exit 65 ;;
    esac
  done
  IFS="$IFS_SAVE"

  # 置き換え
  body="${body//@FIXW@/$FIXW}"
  body="${body//@FIX@/$FIX}"
  body="${body//@TMP@/$T/tmp}"

  run_guard "$tool" "$body"
  report "$id" "$exp" "$(verdict "$RC")" "$desc"
}

# --- cases.txt を読む ----------------------------------------------------------
# 書式:
#   #= で始まる行        … 注釈（読み飛ばす）
#   #@ <番号> <新> <旧> <フラグ> -- <説明>   … ケースの始まり。次の #@ までがコマンド
#   新・旧は block / pass / -（確かめない）。フラグはカンマ区切り、無ければ -
have=0; id=""; exp_new=""; exp_legacy=""; flags=""; desc=""; body=""

flush() {
  [ "$have" -eq 1 ] || return
  # 末尾の空行を落とす
  while [ "${body%$'\n'}" != "$body" ]; do body="${body%$'\n'}"; done
  run_case "$id" "$exp_new" "$exp_legacy" "$flags" "$desc" "$body"
  have=0; body=""
}

while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in
    '#='*) continue ;;
    '#@ '*)
      flush
      rest="${line#'#@ '}"
      head="${rest%% -- *}"
      desc="${rest#* -- }"
      # shellcheck disable=SC2086
      set -- $head
      if [ $# -ne 4 ]; then echo "cases.txt: 見出しの形が違います: $line" >&2; exit 65; fi
      id="$1"; exp_new="$2"; exp_legacy="$3"; flags="$4"
      have=1; body=""
      ;;
    *)
      [ "$have" -eq 1 ] && body="$body$line"$'\n'
      ;;
  esac
done < "$CASES"
flush

# --- shfmt が無い・壊れているときの試験（新しいガードだけ） --------------------
# 決めごと（2026-11-10、ユーザー）: shfmt が使えないときは、Bash のコマンドを全部止める
env_case() { # $1 番号 $2 期待 $3 説明 $4 PATH $5 コマンド
  [ -n "$FILTER" ] && ! printf '%s' "$1" | grep -Eq -- "$FILTER" && return
  local payload
  payload="$(printf '%s' "$5" | jq -Rs '{tool_name: "Bash", tool_input: {command: .}}')"
  # OUT も自分の結果で上書きする（2026-11-20 まで OUT を設定しておらず、verdict が直前のケースの出力を見ていた。
  # 最後のケースが ask / allow だと、ここの pass の期待が外れた）
  OUT="$(printf '%s' "$payload" | PATH="$4" "$TIMEOUT" 60 "$GUARD_BASH" "$T/hooks/guard-under-test.sh" 2>"$T/stderr")"
  RC=$?
  ERR="$(cat -- "$T/stderr")"
  report "$1" "$2" "$(verdict "$RC")" "$3"
}

if [ "$COLUMN" = "new" ] && [ "$ENVTESTS" -eq 1 ]; then
  # 壊れた shfmt（起動に失敗する）
  printf '#!/bin/sh\nexit 3\n' > "$T/bin-broken/shfmt"
  chmod 755 "$T/bin-broken/shfmt"
  env_case Z01 block "壊れた shfmt（起動に失敗）なら、無害なコマンドも止める" "$T/bin-broken:$PATH" "ls -la"

  # 古い shfmt（演算子が数値で出る JSON）
  cat > "$T/bin-oldjson/shfmt" <<'EOF'
#!/bin/sh
cat > /dev/null
printf '%s\n' '{"Type":"File","Stmts":[{"Cmd":{"Type":"BinaryCmd","Op":12,"X":{"Cmd":{"Type":"CallExpr","Args":[{"Parts":[{"Type":"Lit","Value":"ls"}]}]}},"Y":{"Cmd":{"Type":"CallExpr","Args":[{"Parts":[{"Type":"Lit","Value":"cat"}]}]}}}}]}'
EOF
  chmod 755 "$T/bin-oldjson/shfmt"
  env_case Z02 block "古い shfmt（演算子が数値の JSON）なら止める" "$T/bin-oldjson:$PATH" "ls | cat"

  # JSON でないものを返す shfmt
  printf '#!/bin/sh\ncat > /dev/null\necho not-json\n' > "$T/bin-broken/shfmt"
  env_case Z03 block "JSON でない出力を返す shfmt なら止める" "$T/bin-broken:$PATH" "ls -la"

  # 空の出力を返す shfmt
  printf '#!/bin/sh\ncat > /dev/null\nexit 0\n' > "$T/bin-broken/shfmt"
  env_case Z04 block "何も出力しない shfmt なら止める" "$T/bin-broken:$PATH" "ls -la"

  # 大きな入力（パイプのバッファを超える大きさ）でも、先頭の破壊的な操作を見落とさない
  filler="$(head -c 300000 /dev/zero | tr '\0' 'a')"
  env_case Z07 block "300KB のコマンドの先頭にある rm -rf を止める" "$PATH" "rm -rf /tmp/guard-test-dummy; echo $filler"
  {
    printf 'rm -rf /var/tmp/guard-test-dummy\n'
    printf '# %s\n' "$filler"
  } > "$T/tmp/big.sh"
  env_case Z08 block "300KB のスクリプトの先頭にある rm -rf を止める（標準入力で渡すファイル）" "$PATH" "ssh.exe pve1 bash -s < $T/tmp/big.sh"
  env_case Z09 pass "300KB の無害なコマンドは通す" "$PATH" "echo $filler"

  # \b を解さない grep（Mac の BSD grep で起きうる形）。ggrep も駄目なら、無害なコマンドも止める（2026-11-22）
  mkdir -p "$T/bin-badgrep"
  printf '#!/bin/sh\ncat > /dev/null\nexit 1\n' > "$T/bin-badgrep/grep"
  cp "$T/bin-badgrep/grep" "$T/bin-badgrep/ggrep"
  chmod 755 "$T/bin-badgrep/grep" "$T/bin-badgrep/ggrep"
  env_case Z10 block "grep も ggrep も \\b を解さないなら、無害なコマンドも止める" "$T/bin-badgrep:$PATH" "ls -la"

  # shfmt が PATH に無い（shfmt のあるフォルダを PATH から外す。jq まで消えるなら省く）
  shfmt_path="$(command -v shfmt 2>/dev/null || true)"
  if [ -n "$shfmt_path" ]; then
    shfmt_dir="$(dirname "$shfmt_path")"
    newpath=""
    IFS_SAVE="$IFS"; IFS=':'
    for d in $PATH; do
      [ "$d" = "$shfmt_dir" ] && continue
      [ -x "$d/shfmt" ] || [ -x "$d/shfmt.exe" ] && continue
      newpath="${newpath:+$newpath:}$d"
    done
    IFS="$IFS_SAVE"
    if PATH="$newpath" command -v jq >/dev/null 2>&1 && PATH="$newpath" command -v bash >/dev/null 2>&1 \
       && ! PATH="$newpath" command -v shfmt >/dev/null 2>&1; then
      env_case Z05 block "shfmt が PATH に無いなら、無害なコマンドも止める" "$newpath" "ls -la"
      env_case Z06 pass  "shfmt が無くても、空のコマンドは判定不要で通す" "$newpath" ""
    else
      skip=$((skip + 2))
      echo "skip Z05 Z06 （shfmt だけを PATH から外せない環境）"
    fi
  else
    skip=$((skip + 2))
    echo "skip Z05 Z06 （shfmt が PATH に無い。先に入れてください）"
  fi
fi

echo "----"
echo "ガード: $GUARD"
echo "列: $COLUMN   合計: $total   期待どおり: $ok   違い: $ng   省略: $skip"
if [ "$ng" -ne 0 ]; then
  echo "違ったケース:$failed_ids"
  exit 1
fi
exit 0
