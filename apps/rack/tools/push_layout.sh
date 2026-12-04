#!/usr/bin/env bash
# ラック図のアプリで保存したレイアウト（rack-<名前>-<年月日>-<時分秒>.json）を、
# リポジトリの apps/rack/layouts/<名前>.json に取り込み、commit して push する。
# push のあと、GitHub Actions（.github/workflows/rack-render.yml）が 3D（STL）と絵を作ってコミットするので、
# それを待って取り込む（git pull）。
#
# 使い方（手元の端末の Git Bash。リポジトリの中ならどこからでもよい）:
#   bash apps/rack/tools/push_layout.sh             ダウンロードのフォルダで、いちばん新しいレイアウトを取り込む
#   bash apps/rack/tools/push_layout.sh <ファイル>    そのファイルを取り込む
#   bash apps/rack/tools/push_layout.sh --watch     ダウンロードのフォルダを見張り、保存されるたびに取り込む（Ctrl+C で止める）
# 付けられるもの:
#   --wait      GitHub Actions の描き直しを待って取り込む（既定は待たない。描き直しは既定でオフのため。
#               リポジトリの変数 RACK_RENDER=on で描き直しを入れたら、これを付けるか、手元で RACK_RENDER=on を置く）
#   --no-wait   待たない（既定）
#   --dry-run   何をするかを出すだけで、ファイルも git も触らない
#   --force     リポジトリにあるものより古いレイアウトでも上書きする
# ダウンロードのフォルダは RACK_DOWNLOADS で変えられる（既定: Windows のユーザーの Downloads、無ければ ~/Downloads）。
# 待つ長さ（秒）は RACK_WAIT_SEC（既定 300）。
#
# 取り込むのは apps/rack/layouts/<名前>.json の 1 つだけ。ほかの変更はコミットに入れない。
# 認証情報の検査（.githooks/pre-commit）を、コミットの前に必ず通す。
set -uo pipefail

RE='^rack-([A-Za-z0-9_-]{1,40})-([0-9]{8})-([0-9]{6})\.json$'
WAIT=0
[[ ${RACK_RENDER:-} == on ]] && WAIT=1
DRY=0
FORCE=0
WATCH=0
FILE=''
WAIT_SEC="${RACK_WAIT_SEC:-300}"

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "止めた: $*" >&2; exit 1; }

for a in "$@"; do
  case "$a" in
    --watch) WATCH=1 ;;
    --wait) WAIT=1 ;;
    --no-wait) WAIT=0 ;;
    --dry-run) DRY=1 ;;
    --force) FORCE=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) die "知らない指定: ${a}（--help で使い方）" ;;
    *) FILE="$a" ;;
  esac
done

ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null) || die "リポジトリの中に置いたスクリプトとして動かす"
BRANCH=$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)
[[ $BRANCH == HEAD ]] && die "ブランチに居ない（detached HEAD）。git switch main してから動かす"

# GitHub の画面の URL（origin から作る。GitHub でなければ空）
web_url() {
  local u
  u=$(git -C "$ROOT" remote get-url origin 2>/dev/null) || return 0
  u=${u%.git}
  case "$u" in
    git@github.com:*) echo "https://github.com/${u#git@github.com:}" ;;
    ssh://git@github.com/*) echo "https://github.com/${u#ssh://git@github.com/}" ;;
    https://github.com/*) echo "$u" ;;
    https://*@github.com/*) echo "https://github.com/${u#https://*@github.com/}" ;;
  esac
}

# ダウンロードのフォルダ
dl_dir() {
  if [[ -n ${RACK_DOWNLOADS:-} ]]; then
    [[ -d $RACK_DOWNLOADS ]] || die "RACK_DOWNLOADS のフォルダが無い: $RACK_DOWNLOADS"
    echo "$RACK_DOWNLOADS"
    return
  fi
  local d
  if [[ -n ${USERPROFILE:-} ]] && command -v cygpath >/dev/null 2>&1; then
    d="$(cygpath -u "$USERPROFILE")/Downloads"
    [[ -d $d ]] && { echo "$d"; return; }
  fi
  d="$HOME/Downloads"
  [[ -d $d ]] && { echo "$d"; return; }
  die "ダウンロードのフォルダが見つからない。RACK_DOWNLOADS=/c/Users/<名前>/Downloads のように指定する"
}

# いちばん新しいレイアウト（ファイル名の年月日・時分秒で比べる）
newest() {
  local dir=$1 best='' key='' bkey='' f b
  shopt -s nullglob
  for f in "$dir"/rack-*.json; do
    b=${f##*/}
    if [[ $b =~ $RE ]]; then
      key="${BASH_REMATCH[2]}${BASH_REMATCH[3]}"
      if [[ -z $best || $key > $bkey ]]; then best=$f; bkey=$key; fi
    fi
  done
  shopt -u nullglob
  printf '%s' "$best"
}

# JSON の中の savedAt（無ければ空）
saved_at() {
  sed -n 's/^[[:space:]]*"savedAt"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}

git_pull() {
  git -C "$ROOT" pull --quiet --rebase --autostash origin "$BRANCH"
}

push_retry() {
  local i
  for i in 1 2 3; do
    git -C "$ROOT" push --quiet origin "HEAD:$BRANCH" && return 0
    echo "push に失敗（${i} 回目）。取り込み直して、もう一度" >&2
    sleep $((i * 3))
    git_pull || true
  done
  return 1
}

# push のあと、GitHub Actions が描き直してコミットするのを待って取り込む
wait_render() {
  local name=$1 mine head t=0 base
  mine=$(git -C "$ROOT" rev-parse HEAD)
  base=$(web_url)
  echo "GitHub Actions が描き直すのを待つ（最大 ${WAIT_SEC} 秒。Ctrl+C で待つのをやめてもよい。描き直しは GitHub で続く）"
  while ((t < WAIT_SEC)); do
    sleep 10
    t=$((t + 10))
    head=$(git -C "$ROOT" ls-remote origin "refs/heads/$BRANCH" 2>/dev/null | cut -f1)
    if [[ -n $head && $head != "$mine" ]]; then
      if git_pull; then
        echo "描き直しを取り込んだ: $(git -C "$ROOT" log -1 --format='%h %an %s')"
        [[ -f $ROOT/apps/rack/layouts/render/$name/3d.png ]] && echo "手元の絵: apps/rack/layouts/render/$name/3d.png"
        return 0
      fi
      echo "取り込みに失敗。あとで git pull --rebase する" >&2
      return 1
    fi
  done
  echo "まだ描き直されていない（${WAIT_SEC} 秒）。${base:+Actions の画面: $base/actions/workflows/rack-render.yml}"
  return 0
}

# 1 つのレイアウトを取り込んで push する
push_one() {
  local src=$1 b name ymd hms when rel dest old new base
  b=${src##*/}
  [[ $b =~ $RE ]] || die "ファイル名が rack-<名前>-<年月日>-<時分秒>.json の形ではない: $b"
  name=${BASH_REMATCH[1]}
  ymd=${BASH_REMATCH[2]}
  hms=${BASH_REMATCH[3]}
  when="${ymd:0:4}-${ymd:4:2}-${ymd:6:2} ${hms:0:2}:${hms:2:2}:${hms:4:2}"
  [[ -f $src ]] || die "ファイルが無い: $src"
  (($(wc -c <"$src") <= 5 * 1024 * 1024)) || die "5 MB より大きい: $b"
  grep -q '"schema"[[:space:]]*:[[:space:]]*"homelab-rack/2"' "$src" || die "アプリで保存したレイアウトではない（schema が homelab-rack/2 ではない）: $b"
  if command -v node >/dev/null 2>&1; then
    # node はネイティブの exe。Git Bash では MSYS_NO_PATHCONV=1 のため、/c/… をそのまま渡すと
    # C:\c\… と読まれて開けない（2026-11-12）。cygpath があれば C:/… の形に変えて渡す
    local jsrc=$src
    if command -v cygpath >/dev/null 2>&1; then jsrc=$(cygpath -m "$src"); fi
    node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$jsrc" 2>/dev/null || die "JSON として読めない（保存の途中かもしれない）: $b"
  fi
  rel="apps/rack/layouts/$name.json"
  dest="$ROOT/$rel"
  echo "取り込む: $src"
  echo "      → ${rel}（$when に保存、ブランチ ${BRANCH}）"
  [[ $BRANCH == main ]] || echo "  注意: main ではない。GitHub Actions はこのブランチ（${BRANCH}）で動き、絵もこのブランチにできる"
  if ((DRY)); then
    echo "（--dry-run なので、ここまで）"
    return 0
  fi
  git_pull || die "git pull に失敗した。git status で確かめて、直してからもう一度"
  if [[ -f $dest ]] && cmp -s "$src" "$dest"; then
    echo "リポジトリの $rel と同じ内容。push しない"
    return 0
  fi
  if [[ -f $dest ]] && ((!FORCE)); then
    old=$(saved_at "$dest")
    new=$(saved_at "$src")
    [[ -z $new ]] && new="${ymd:0:4}-${ymd:4:2}-${ymd:6:2}T${hms:0:2}:${hms:2:2}:${hms:4:2}"
    if [[ -n $old && $new < $old ]]; then
      die "リポジトリの ${rel}（$old に保存）のほうが新しい。古いもので上書きするなら --force"
    fi
  fi
  cp "$src" "$dest" || die "コピーできない: $dest"
  git -C "$ROOT" add -- "$rel" || die "git add に失敗"
  if [[ -f $ROOT/.githooks/pre-commit ]]; then
    (cd "$ROOT" && bash .githooks/pre-commit) || die "認証情報の検査で止まった。$rel の中身を確かめる（取り込んだファイルはステージしたまま）"
  fi
  git -C "$ROOT" commit --quiet -m "ラック図: ${name} の配置を更新（${when} に保存）" -- "$rel" || die "git commit に失敗"
  push_retry || die "push できなかった。ネットワークを確かめて、git push を手で"
  echo "push した: $(git -C "$ROOT" log -1 --format='%h %s')"
  base=$(web_url)
  if [[ -n $base ]]; then
    echo "  絵と 3D: $base/tree/$BRANCH/apps/rack/layouts/render/$name"
    echo "  3D（回して見る）: $base/blob/$BRANCH/apps/rack/layouts/render/$name/$name.stl"
  fi
  ((WAIT)) && wait_render "$name"
  return 0
}

watch_loop() {
  local dir f b s1 s2
  dir=$(dl_dir) || exit 1
  declare -A seen=()
  shopt -s nullglob
  for f in "$dir"/rack-*.json; do seen["${f##*/}"]=1; done
  echo "見張る: $dir"
  echo "  rack-<名前>-<年月日>-<時分秒>.json が保存されるたびに取り込んで push する。Ctrl+C で止める"
  while true; do
    for f in "$dir"/rack-*.json; do
      b=${f##*/}
      [[ -n ${seen[$b]:-} ]] && continue
      if [[ ! $b =~ $RE ]]; then seen[$b]=1; continue; fi
      # 書き終わるのを待つ（大きさが 1 秒変わらなければ書き終わった）
      s1=$(wc -c <"$f")
      sleep 1
      s2=$(wc -c <"$f")
      [[ $s1 == "$s2" ]] || continue
      seen[$b]=1
      (push_one "$f") || echo "失敗: ${b}（見張りは続ける）" >&2
    done
    sleep 3
  done
}

if ((WATCH)); then
  watch_loop
elif [[ -n $FILE ]]; then
  push_one "$FILE"
else
  DIR=$(dl_dir) || exit 1
  SRC=$(newest "$DIR")
  [[ -n $SRC ]] || die "$DIR に rack-<名前>-<年月日>-<時分秒>.json が無い。アプリの「保存・読込」→「ファイルに保存」で保存する"
  push_one "$SRC"
fi
