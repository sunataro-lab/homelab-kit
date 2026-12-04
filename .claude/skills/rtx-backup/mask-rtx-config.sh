#!/usr/bin/env bash
# RTX1210 の show config から、認証情報を含みうる行を伏せた控えを作る（/rtx-backup で使う）
#
# 使い方:
#   bash .claude/skills/rtx-backup/mask-rtx-config.sh <原本> <伏せ字版の出力先>
#   bash .claude/skills/rtx-backup/mask-rtx-config.sh --compare-secrets <前回の原本> <今回の原本>
#
# 1 つ目の形（伏せ字版を作る）
# - 原本の中身は画面に出さない。出すのは件数と、伏せた行の「先頭のキーワード」だけ
# - 伏せ方: 秘密を示すキーワード（password / pre-shared-key / myname / user / community など）
#   が出てきたら、その語までを残し、後ろを「<伏せ>」に置き換える
#   例: PPPoE の認証の行（pp auth の後ろに名前と値が続く行）は、語の後ろが「<伏せ>」になる
#   SNMPv3 のユーザーの行（snmpv3 usm user <番号> <名前> [group <番号>] [md5|sha <値> [des-cbc|aes128-cfb <値>]]）は
#   group があれば「group <番号>」まで、無ければ名前まで残し、後ろを「<伏せ>」にする（読み取り専用を支える group を
#   伏せ字版で確かめられるように）。折り返しの位置は語の切れ目のこともありうるので、この行の次の行は長さに関係なく伏せる。
#   伏せ残しの確認にも、この行と折り返しの続きの行に値が残っていないかの形を入れてある（2026-11-15）
# - show config は 80 桁で折り返される。伏せた行が 79 文字以上なら、続きの行に秘密の残りが
#   出ている可能性があるので、次の行もまるごと伏せる（折り返しの正確な規則は未確認。安全側に倒している）
# - 伏せたあと、秘密の形をした行が残っていないかを別のパターンで確かめる。残っていたら出力しない
# - キーワードの一覧に無い形の秘密は伏せられない。初回やパターンを変えたときは、伏せ字版を
#   ユーザーが目で確かめること
#
# 2 つ目の形（伏せた行の値が変わったかを調べる）
# - 伏せ字版どうしの diff では、<伏せ> の行の値が変わっても差が出ない。それを補う
# - 2 つの原本を伏せた形で照らし合わせ、伏せた行ごとに「値が変わった / 追加 / 削除」だけを出す
#   （出すのは伏せ字版と同じ文字列と行番号だけ。値もハッシュも出さない）
# - 何もファイルに書かない

set -euo pipefail

usage() {
  echo "使い方: bash $0 <原本> <伏せ字版の出力先>" >&2
  echo "        bash $0 --compare-secrets <前回の原本> <今回の原本>" >&2
  exit 2
}

# 伏せる処理。$1 の原本を伏せて標準出力へ。統計は標準エラーへ（原本の値は出さない）
mask() {
  awk '
    function is_secret_token(t,   l) {
      l = tolower(t)
      sub(/=.*/, "", l)
      if (l ~ /^(password|passwd|pre-shared-key|myname|username|user|community|secret|key)$/) return 1
      # 「pass」単体はフィルタの動作（pass / pass-log / pass-nolog）なので秘密扱いしない
      if (l ~ /password|passwd|passphrase|secret|community|auth=/) return 1
      return 0
    }
    # 行の形で決めるもの（語だけでは判定できないもの）。伏せる位置（残す語の数）を返す。0 なら該当なし
    function line_rule(   l) {
      l = tolower($0)
      if (l ~ /^[[:space:]]*l2tp[[:space:]]+tunnel[[:space:]]+auth/) return 3   # l2tp tunnel auth on <パスワード>
      if (l ~ /^[[:space:]]*mail[[:space:]]+server/) return 3                   # mail server smtp|pop <番号> …（認証情報を含みうる）
      if (l ~ /^[[:space:]]*snmpv3[[:space:]]+usm[[:space:]]+user/) {           # snmpv3 usm user <番号> <名前> group <番号> sha <値> aes128-cfb <値>
        usm = 1
        return (tolower(tok[start + 5]) == "group") ? 7 : 5
      }
      return 0
    }
    {
      sub(/\r$/, "")
      if (fold_next) {
        if ($0 ~ /^[[:space:]]*snmpv3[[:space:]]/) {
          # 続きではない（続きは値の残りで、空白を含まない英数字かアルゴリズム名から始まる）。普通に処理する
          fold_next = 0
        } else {
          print "<伏せ（折り返しの続きの可能性）>"
          folded++
          # 伏せた続きの行がまた長ければ、その次も続きの可能性がある（長い秘密の行が 2 本続くとき）
          fold_next = (length($0) >= 79) ? 1 : 0
          next
        }
      }
      n = split($0, tok, /[[:space:]]+/)
      # 行頭の空白で tok[1] が空になる場合に備える
      start = (tok[1] == "") ? 2 : 1
      hit = 0
      usm = 0
      keep = line_rule()
      if (keep) {
        hit = start + keep
        if (hit > n) hit = n
      } else {
        for (i = start; i <= n; i++) {
          if (is_secret_token(tok[i])) { hit = i; break }
        }
      }
      if (!hit) { print; next }

      match($0, /^[[:space:]]*/)
      out = substr($0, 1, RLENGTH)   # 行頭の字下げは残す（pp select の中の行など）
      for (i = start; i < hit; i++) out = out tok[i] " "
      kw = tok[hit]
      if (!keep && kw !~ /=/) out = out kw " "
      print out "<伏せ>"
      masked++
      head = tok[start] (start + 1 <= n && start + 1 < hit ? " " tok[start + 1] : "")
      kinds[head]++
      if (length($0) >= 79 || usm) fold_next = 1
    }
    END {
      printf "伏せた行: %d 行（折り返しの続きとして伏せた行: %d 行）\n", masked, folded > "/dev/stderr"
      for (k in kinds) printf "  %s … %d 行\n", k, kinds[k] > "/dev/stderr"
    }
  ' "$1"
}

# 伏せ残しの確認。<伏せ> 以外の値が、秘密を示す語の後ろに残っていないか。残っていれば行番号を返す
leak_lines() {
  grep -nEi \
    -e 'pre-shared-key[[:space:]]+[^<[:space:]]' \
    -e 'pass(word|wd|phrase)[[:space:]]+(encrypted[[:space:]]+)?[^<[:space:]]' \
    -e '(myname|username|community|secret)[[:space:]]+[^<[:space:]]' \
    -e 'login[[:space:]]+user[[:space:]]+[^<[:space:]]' \
    -e '(password|passwd|secret|key|auth)=[^<[:space:]]' \
    -e 'l2tp[[:space:]]+tunnel[[:space:]]+auth[[:space:]]+[^<[:space:]]' \
    -e 'mail[[:space:]]+server[[:space:]]+[a-z]+[[:space:]]+[^<[:space:]]' \
    -e 'snmpv3[[:space:]]+usm[[:space:]]+user.*[[:space:]](md5|sha|des-cbc|aes128-cfb)[[:space:]]+[^<[:space:]]' \
    -e '^[[:space:]]*(md5|sha|des-cbc|aes128-cfb)[[:space:]]+[^<[:space:]]' \
    "$1" | cut -d: -f1 | tr '\n' ' ' || true
}

need_file() {
  if [ ! -f "$1" ]; then
    echo "原本が見つかりません: $1" >&2
    exit 2
  fi
}

umask 077
tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/rtx-masked.XXXXXX")
trap 'rm -rf "$tmpdir"' EXIT

# ---------- 2 つ目の形: 伏せた行の値が変わったか ----------
if [ "${1:-}" = "--compare-secrets" ]; then
  [ "$#" -eq 3 ] || usage
  old_raw=$2
  new_raw=$3
  need_file "$old_raw"
  need_file "$new_raw"
  mask "$old_raw" > "$tmpdir/old" 2>/dev/null
  mask "$new_raw" > "$tmpdir/new" 2>/dev/null
  for side in old new; do
    leak=$(leak_lines "$tmpdir/$side")
    if [ -n "$leak" ]; then
      echo "伏せ残しの疑いがあるため比較を止めました（$side の伏せ字の行番号: ${leak}）。" >&2
      exit 1
    fi
  done
  # 伏せた行を「伏せた後の文字列 + 何回目の出現か」で対応づけ、原本の同じ行どうしを比べる
  # （伏せ字版は原本と 1 行ずつ対応している。出すのは伏せた後の文字列と行番号だけ）
  awk -v mo="$tmpdir/old" -v ro="$old_raw" -v mn="$tmpdir/new" -v rn="$new_raw" '
    function load(mf, rf, which,   m, r, n, key) {
      n = 0
      while ((getline m < mf) > 0) {
        if ((getline r < rf) <= 0) r = ""
        sub(/\r$/, "", r)
        n++
        if (m !~ /<伏せ/) continue
        seen[which, m]++
        key = m SUBSEP seen[which, m]
        if (which == "old") { oldv[key] = r; oldline[key] = n }
        else { newv[key] = r; newline[key] = n; order[++cnt] = key }
      }
      close(mf); close(rf)
    }
    BEGIN {
      load(mo, ro, "old")
      load(mn, rn, "new")
      for (i = 1; i <= cnt; i++) {
        k = order[i]
        split(k, p, SUBSEP)
        if (!(k in oldv)) { printf "  追加: 今回 %d 行目「%s」\n", newline[k], p[1]; added++; continue }
        if (oldv[k] != newv[k]) { printf "  値が変わった: 今回 %d 行目「%s」（前回 %d 行目）\n", newline[k], p[1], oldline[k]; changed++ }
        else same++
      }
      for (k in oldv) if (!(k in newv)) { split(k, p, SUBSEP); printf "  削除: 前回 %d 行目「%s」\n", oldline[k], p[1]; removed++ }
      printf "伏せた行の比較: 値が変わった %d 行、追加 %d 行、削除 %d 行、同じ %d 行\n", changed, added, removed, same
    }'
  exit 0
fi

# ---------- 1 つ目の形: 伏せ字版を作る ----------
[ "$#" -eq 2 ] || usage
src=$1
dst=$2
need_file "$src"
if [ "$(cd "$(dirname "$src")" && pwd)/$(basename "$src")" = "$(cd "$(dirname "$dst")" 2>/dev/null && pwd)/$(basename "$dst")" ]; then
  echo "出力先が原本と同じです。別の名前にしてください" >&2
  exit 2
fi
if [ -e "$dst" ]; then
  echo "出力先がすでにあります（上書きしません）: $dst" >&2
  exit 2
fi

mask "$src" > "$tmpdir/masked"

leak=$(leak_lines "$tmpdir/masked")
if [ -n "$leak" ]; then
  echo "伏せ残しの疑いがあるため出力しませんでした（伏せ字版の行番号: ${leak}）。" >&2
  echo "原本をユーザーが確認し、このスクリプトのキーワードを足してください。" >&2
  exit 1
fi

lines=$(wc -l < "$tmpdir/masked" | tr -d ' ')
mv "$tmpdir/masked" "$dst"
echo "伏せ字版を作りました: ${dst}（$lines 行）" >&2
