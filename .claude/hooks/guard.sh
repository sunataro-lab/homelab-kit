#!/usr/bin/env bash
# 自宅鯖ガード — PreToolUse フック（構文解析の作り）
#
# permissions.deny と違い、これは「この環境固有の罠」を機械的に止めるためのもの。
# CLAUDE.md の記述は Claude への文脈であって強制ではないので、
# 絶対に踏みたくないものだけをここに置く。
#
# 作り:
#   - 1・4・5 番（破壊的な操作）は、コマンドの全文を見る検査。クォートの中や
#     ssh の先のコマンド、コミットメッセージの中でも当たる（誤検知より見落としを避ける）
#   - それ以外（6〜12 番）は、shfmt --to-json で bash の構文の木にして、guard-tree.jq で判定する。
#     「コマンドの名前がリテラルで、許可した形に当たらなければ止める」（許可リスト型）
#   - shfmt / jq が無い・壊れている・構文を解析できないときは、全部止める
#
# 要るもの: bash（3.2 以上）、jq、shfmt（3.14.1 で試験済み。演算子が数値で出る古い版の JSON は止める）、
#   GNU coreutils の realpath（-m / -s）、\b を解する grep
#   Windows: winget install --id jqlang.jq -e / winget install --id mvdan.shfmt -e（realpath・grep は Git Bash 同梱）
#   Mac:     brew install jq shfmt coreutils（realpath は grealpath を使う。grep が \b を解さなければ brew install grep）
#   Linux:   jq と shfmt をパッケージか公式のバイナリで
#
# 環境ごとの値は site/site.json から読む（/setup が作る。ひな形は site.example/site.json）:
#   hosts[].alias（role が router 以外）… 「読むだけの ssh」を許可する接続先（11 番）
#   backup_dirs                        … 711 未満にしてはいけない vzdump の保存先（1 番）
#   無い・読めないときは、どちらも空として動く（止める検査は 4・5 番と構文の検査だけになる）
#   試験などで別のファイルを使うときは HOMELAB_SITE_JSON にパスを入れる
#
# 試験: bash .claude/hooks/tests/run.sh

# pipefail は付けない。printf … | grep -q の形で、grep が最初の一致で先に終わると、
# 大きな入力（パイプのバッファを超えるコマンドやスクリプト）では printf が SIGPIPE で落ちうる。pipefail があると
# 「一致なし」と同じ扱いになって検査をすり抜ける。パイプの結果は最後のコマンドで見る
# （Windows の Git Bash では 300KB でも再現しなかった。念のための形）
set -u

# jq や shfmt は Windows ネイティブの exe。Git Bash が引数を書き換えないようにする
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

HOOK_DIR="${BASH_SOURCE[0]%/*}"
[ "$HOOK_DIR" = "${BASH_SOURCE[0]}" ] && HOOK_DIR="."
STATE_DIR="${HOOK_DIR}/../state"
TREE_JQ="guard-tree.jq"   # HOOK_DIR に cd してから相対パスで渡す（ネイティブの jq は /c/… を読めない）

payload="$(cat)"

block() {
  echo "【自宅鯖ガード】$1" >&2
  exit 2
}

# --- 環境ごとの値（site/site.json） -------------------------------------------------
SITE_JSON="${HOMELAB_SITE_JSON:-${CLAUDE_PROJECT_DIR:-${HOOK_DIR}/../..}/site/site.json}"
RO_HOSTS_JSON='[]'
BACKUP_DIRS=()
if [ -f "$SITE_JSON" ]; then
  # ネイティブの jq に /c/… を渡さないよう、標準入力で読ませる
  RO_HOSTS_JSON="$(jq -c '[.hosts[]? | select((.role // "") != "router") | .alias | strings]' < "$SITE_JSON" 2>/dev/null | tr -d '\r')"
  case "$RO_HOSTS_JSON" in
    '['*']') ;;
    *) command -v jq >/dev/null 2>&1 || block "jq が見つからず、コマンドを判定できません。入れてください（Windows: winget install --id jqlang.jq -e、Mac: brew install jq）。"
       block "site/site.json を JSON として読めません（$SITE_JSON）。直すか、/setup で作り直してください。" ;;
  esac
  while IFS= read -r d; do
    d="${d%$'\r'}"
    [ -n "$d" ] && BACKUP_DIRS+=("${d%/}")
  done <<< "$(jq -r '.backup_dirs[]? | strings' < "$SITE_JSON" 2>/dev/null)"
fi

# --- OS の違いを吸収する（2026-11-22、Mac 対応） ---------------------------------
# Mac の標準の grep・realpath は BSD 版で、GNU 版と書き方や動きが違う。検査に使う形が期待どおりに
# 動くかを毎回確かめ、動かなければ止める（黙って見落とすより、止める側に倒す）。

# grep: 1〜5 番の検査は \b（語の境目）に頼っている。解さない grep だと rm -rf などを見落とす
grep_ok() {
  printf '%s' 'x rm -rf y' | command "$1" -Eq '\brm[[:space:]]' 2>/dev/null || return 1
  printf '%s' 'xrm -rf y'  | command "$1" -Eq '\brm[[:space:]]' 2>/dev/null && return 1
  printf 'a\tb'             | command "$1" -Eq '^a[[:space:]]b$' 2>/dev/null || return 1
  return 0
}
if ! grep_ok grep; then
  if command -v ggrep >/dev/null 2>&1 && grep_ok ggrep; then
    grep() { command ggrep "$@"; }
  else
    block "この端末の grep が、ガードの検査に使う書き方（\\b など）を期待どおりに解しません。見落としを避けるため止めます。
Mac なら GNU grep を入れてください（ユーザーが手で）: ! brew install grep"
  fi
fi

# realpath: -m（無くてもよい）と -s（リンクを辿らない）は GNU coreutils だけ。Mac は brew の grealpath。
# 使うのは 10 番（ssh に標準入力で渡すファイル）だけなので、その時に選ぶ
REALPATH=""
pick_realpath() {
  local c
  [ -n "$REALPATH" ] && return 0
  for c in realpath grealpath; do
    if command -v "$c" >/dev/null 2>&1 && command "$c" -m -s -- /x/../y >/dev/null 2>&1; then
      REALPATH="$c"
      return 0
    fi
  done
  return 1
}

# base64 の 1 語を元の文字列に戻す（jq は Windows で CRLF を出すので、値は base64 で受け渡す）。
# --decode は GNU と Mac の両方にある書き方（-d は古い Mac に無く、-D は GNU に無い）
b64d() { printf '%s' "$1" | base64 --decode 2>/dev/null; }

# --- コマンドの取り出し ---------------------------------------------------------
if ! command -v jq >/dev/null 2>&1; then
  block "jq が見つからず、コマンドを判定できません。入れてください（Windows: winget install --id jqlang.jq -e、Mac: brew install jq）。"
fi

fields="$(printf '%s' "$payload" | jq -r '[((.tool_name // "Bash") | tostring), ((.tool_input.command // "") | tostring)] | map(@base64) | join(" ")' 2>/dev/null)"
status=$?
fields="${fields//$'\r'/}"
if [ "$status" -ne 0 ] || [ -z "$fields" ]; then
  block "jq の実行に失敗したか、フックの入力が JSON として読めません。コマンドを判定できないため止めます。"
fi
tool="$(b64d "${fields%% *}")"
case "$fields" in
  *' '*) cmd="$(b64d "${fields#* }")" ;;
  *)     cmd="" ;;
esac

# 空なら判定不要
[ -z "$cmd" ] && exit 0

# --- 1・4・5 番: 全文を見る検査 -------------------------------------------------

# 正規表現（ERE）の特別な文字を逃がす
ere_escape() { printf '%s' "$1" | sed -e 's/[][\.*^$+?(){}|/]/\\&/g'; }

# 1 番の判定。バックアップ保存先（$2）のモードを 711 未満にしうる呼び出し（chmod / install -m / mkdir -m）があれば真
#   - パスの // と /./ は 1 つの / にまとめてから見る（/mnt/data//backup の形）
#   - 呼び出しごとに見る。語の前で行を分け、許可したモード（711 / 755 / 775 / 777）なら除く
#   - cd / pushd で親の下に入ってから、相対パスで書いた形も拾う（cd /mnt/data && chmod 700 backup）。
#     保存先の中に入ったなら、相対パスだけの呼び出しは全部。親に入っただけなら、保存先の名前を名指ししたもの
backup_mode_hit() {
  local norm line mode cdraid=0 cdbak=0 dir="$2" parent base pe be
  parent="${dir%/*}"; base="${dir##*/}"
  [ -n "$base" ] || return 1
  be="$(ere_escape "$base")"
  pe="$(ere_escape "$parent")"
  norm="$(printf '%s' "$1" | sed -E 's#/(\./)+#/#g; s#/{2,}#/#g')"
  if [ -n "$parent" ]; then
    printf '%s' "$norm" | grep -Eq "(^|[^[:alnum:]_-])(cd|pushd)[[:space:]][^|;&]*${pe}" && cdraid=1
  fi
  printf '%s' "$norm" | grep -Eq "(^|[^[:alnum:]_-])(cd|pushd)[[:space:]][^|;&]*${pe}/${be}" && cdbak=1
  while IFS= read -r line; do
    case "$line" in
      chmod[[:space:]]*)
        printf '%s' "$line" | grep -Eq '^chmod[[:space:]]+(0?711|0?755|0?775|0?777)[[:space:]]' && continue ;;
      install[[:space:]]*|mkdir[[:space:]]*)
        # モードを付けない install / mkdir は既定（755）なので見ない
        mode="$(printf '%s' "$line" | sed -nE 's/^[a-z]+[^|;&]*[[:space:]](-m[[:space:]]*|--mode[=[:space:]]+)([^[:space:];&|]+).*/\2/p')"
        [ -z "$mode" ] && continue
        printf '%s' "$mode" | grep -Eq '^0?(711|755|775|777)$' && continue ;;
      *) continue ;;
    esac
    printf '%s' "$line" | grep -Eq "^[a-z]+[^|;&]*${pe}/${be}" && return 0
    # 絶対パスを 1 つも書いていない呼び出し（相対パスだけ）
    if ! printf '%s' "$line" | grep -Eq '^[a-z]+[^|;&]*[[:space:]]/'; then
      [ "$cdbak" -eq 1 ] && return 0
      [ "$cdraid" -eq 1 ] && printf '%s' "$line" | grep -Eq "[[:space:]](\\./)?${be}(/[^[:space:]]*)?([[:space:];&|]|\$)" && return 0
    fi
  # 置き換えの中の改行は「\ + 本物の改行」で書く。\n は GNU sed だけが改行と読み、Mac の sed は n にする
  # （n になると呼び出しが分かれず、同じ行の chmod 755 … のあとの chmod 700 …/backup を見落とす。2026-11-22）
  done <<< "$(printf '%s\n' "$norm" | sed -E 's/(^|[^[:alnum:]_.-])(chmod|install|mkdir)([[:space:]])/\1\
\2\3/g')"
  return 1
}

# コマンドの全文、クォートを外した引数の並び、ssh に標準入力で渡すスクリプトの中身にかける。
# 第 1 引数: 調べる文字列、第 2 引数: どこで見つかったか（メッセージの末尾に付ける）
check_destructive() {
  local t="$1" where="${2:-}"

  # --- 0. 留守番モードを Claude が入れない・延ばさない（2026-11-28） ----------------
  # 入れるのはユーザーだけ（! bash .claude/autopilot/on.sh …）。状態ファイル .claude/state/autopilot は、
  # 期限と計画のハッシュを持つので、Claude が書き換えると審査の前提が崩れる。Write / Edit は settings.json の
  # deny（Edit(/.claude/state/**)）で止め、Bash はここで止める。
  # 通すのは、記録を読むこと（cat / tail / head / wc）の 1 行だけ。止めるほう（off.sh）は当たらない。
  # git は例外にしない（git config alias.x '!bash …on.sh' で別名を作ると、次の呼び出しは名前を出さずに入れられる。
  # 2026-11-28 の自動のセキュリティレビューの指摘）。コミットは git add .claude/autopilot のようにフォルダで渡す
  if printf '%s' "$t" | grep -Eq 'state[/\\]+autopilot|autopilot[/\\]+on\.sh|(cd|pushd)[[:space:]]+[^;&|]*claude[/\\]+state'; then
    # 例外は 1 行のコマンドだけ（grep は行ごとに当たるので、複数行だと 1 行が git … なら別の行の on.sh が通ってしまう）
    if [ "$(printf '%s\n' "$t" | awk 'NF{n++} END{print n+0}')" -gt 1 ] \
       || ! printf '%s' "$t" | grep -Eq '^((cat|tail|head|wc)([[:space:]]+-[[:alnum:]]+([[:space:]]+[0-9]+)?)*[[:space:]]+\.claude/state/autopilot\.log)[[:space:]]*$'; then
      block "留守番モードの状態ファイルか on.sh に触れるコマンドを止めました${where}。
留守番モードを入れる・延ばすのはユーザーだけです（! bash .claude/autopilot/on.sh <時間> <計画>）。
止めるのは bash .claude/autopilot/off.sh、記録を読むのは tail .claude/state/autopilot.log の形で。"
    fi
  fi

  # --- 1. バックアップ保存先のパーミッション ----------------------------------
  # 非特権 LXC の vzdump は lxc-usernsexec 経由で、tar がホスト上で uid 100000 として動く。
  # 保存先を 700 root:root にすると通過できず、全 LXC のバックアップが黙って失敗する（VM は root のままなので無事）。
  # 呼び出しごとに見る（backup_mode_hit）。行ごとに見ると、同じ行にある別の chmod 755 … で、700 の呼び出しが見逃される。
  # 許可した形（chmod 711 など）で始まらない呼び出しは、クォートで分けた形も含めて止める（引数のクォートを外した形にもかける）
  local bd
  for bd in ${BACKUP_DIRS[@]+"${BACKUP_DIRS[@]}"}; do
    if backup_mode_hit "$t" "$bd"; then
      block "${bd} のパーミッション変更をブロックしました${where}。
711 未満にすると lxc-usernsexec 経由の vzdump が保存先を通過できず、
全 LXC のバックアップが 1 秒で失敗します（VM は影響を受けないので気づきにくい）。
どうしても必要なら手で実行し、変更履歴・作業ログに残してください。"
    fi
  done

  # --- 4. 破壊的操作 ----------------------------------------------------------
  if printf '%s' "$t" | grep -Eq '\brm[[:space:]]+((-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)[[:space:]]+)+'; then
    block "再帰的 / 強制の rm をブロックしました${where}。削除は手で実行してください。"
  fi

  if printf '%s' "$t" | grep -Eq '\b(mkfs(\.[a-z0-9]+)?|wipefs|sgdisk|fdisk|parted)\b'; then
    block "ディスクを壊しうるコマンドをブロックしました${where}。"
  fi

  if printf '%s' "$t" | grep -Eq '\bdd[[:space:]].*of=/dev/'; then
    block "dd の生デバイス書き込みをブロックしました${where}。"
  fi

  if printf '%s' "$t" | grep -Eq '\b(qm|pct)[[:space:]]+destroy\b'; then
    block "ゲストの destroy をブロックしました${where}。バックアップの存在を確認のうえ手で実行してください。"
  fi

  # API 越しの削除（pvesh delete /nodes/…/qemu/100 はゲストの destroy と同じ。ジョブ・ストレージの定義も消える）
  if printf '%s' "$t" | grep -Eq '\bpvesh[[:space:]]+(delete|del)\b'; then
    block "pvesh delete をブロックしました${where}。ゲスト・ジョブ・ストレージの定義を消しうるので、手で実行してください。"
  fi

  # find による削除（-delete、-exec rm / -execdir rm）。再帰的 rm と同じ扱い
  if printf '%s' "$t" | grep -Eq '\bfind[[:space:]][^|;&]*[[:space:]]-delete\b' \
     || printf '%s' "$t" | grep -Eq '\bfind[[:space:]][^|;&]*[[:space:]]-(exec|execdir|ok|okdir)[[:space:]]+([^[:space:]]*/)?rm\b'; then
    block "find による削除（-delete / -exec rm）をブロックしました${where}。削除は手で実行してください。"
  fi

  # --- 5. RAID 操作 -----------------------------------------------------------
  if printf '%s' "$t" | grep -Eq 'storcli64?[^|;&]*\b(delete|del|set[[:space:]]+boot|start[[:space:]]+init)\b'; then
    block "storcli の破壊的サブコマンドをブロックしました${where}。show 系のみ許可しています。"
  fi
}

check_destructive "$cmd"

# --- Bash 以外のツール ----------------------------------------------------------
# PowerShell のコマンドは bash の構文として解析できない。ツールは settings.json で無効にしてある
# （CLAUDE_CODE_USE_POWERSHELL_TOOL=0）。有効にするなら、PowerShell 用の判定を別に用意してから。
if [ "$tool" != "Bash" ]; then
  block "$tool ツールのコマンドは bash の構文として解析できないため止めました。
このガードが判定できるのは Bash ツールのコマンドだけです。Bash ツールで実行してください。"
fi

# --- 構文解析 -------------------------------------------------------------------
if ! command -v shfmt >/dev/null 2>&1; then
  block "構文解析の道具 shfmt が見つからず、コマンドを判定できません。Bash のコマンドは全部止めます。
入れ方（ユーザーが手で）: Windows は ! winget install --id mvdan.shfmt --exact、Mac は ! brew install shfmt
入れたあと、Claude Code を起動し直してください（PATH を読み直すため）。"
fi

# 止める理由（guard-tree.jq のコード）ごとの文面
block_code() {
  local code="$1" d="$2"
  case "$code" in
    cmdpos|cmdpos-glob|eval)
      block "コマンドの位置に変数・コマンド置換・eval・グロブがあります（\$X … / \$(…) … / \`…\` … / \$'…' … / eval …）: $d
何が実行されるかがコマンドの行に現れず、ガードの検査が働かないため止めました。
実行するコマンドは、名前をそのまま書いてください。
（bash -c \"…\" の文字列の中で、外側の変数がコマンドの位置に来る形もここで止まります。… は展開のあった場所）" ;;
    ssh-var|ssh-func)
      block "ssh を変数・alias・関数に入れて呼ぶ書き方をブロックしました。
呼び出しの行に ssh が見えないと、ガードの ssh 向けの検査が働きません。
毎回 ssh のフルパス（Windows: /c/Windows/System32/OpenSSH/ssh.exe、Mac: /usr/bin/ssh） -o BatchMode=yes -o ConnectTimeout=10 <別名> … と書いてください。" ;;
    ssh-name)
      block "ssh のコマンド名を、クォートやバックスラッシュで分けて書いています: $d
/c/Windows/System32/OpenSSH/ssh.exe（Mac は /usr/bin/ssh）とそのまま書いてください（パス全体を 1 つのクォートで囲むのは可）。" ;;
    ssh-meta)
      block "ssh の引数（クォートやエスケープの中）に ; & | \` \$( < > 改行のいずれかがあります: $d
ssh を越えるとクォートは外れ、リモートのシェルでパイプや別のコマンドとして解釈されます
（2026-11-08、grep -E 'a|b' がゲストで grep -r / になり CPU を 23 分使い切った）。
許可ルールの前方一致をすり抜けて、リモートで別のコマンドが走る形でもあります。
- パイプやフィルタはローカル側で: ssh.exe pve1 <コマンド> | grep …
- 複数のコマンドは、1 つずつ別の ssh 呼び出しに分ける
- 正規表現や区切りに | が要るものは、スクリプトのファイルに書いて
  ssh.exe pve1 qm guest exec <vmid> --pass-stdin 1 -- bash -s < リテラルの絶対パス で渡す" ;;
    ssh-arg-expand)
      block "ssh の引数に、変数・コマンド置換・\$'…' などの展開があります: $d
リモートのシェルに渡る中身がコマンドの行から分からず、記号の検査ができないため止めました。
接続先と引数は、値をそのまま書いてください（ループで回さず、1 つずつ別の ssh 呼び出しに）。" ;;
    ssh-opt)
      block "許可していない ssh のオプションです: $d
通すのは -o BatchMode / ConnectTimeout などの接続の設定と、-n -q -T -t -v -V -G -4 -6 -a -x -C -l -p だけです。
ProxyCommand・-F・-i・-J・転送（-L -R -D -A など）が要る作業は、ユーザーが手で実行してください。
よく使うものなら、.claude/hooks/guard-tree.jq の SSH_FLAGS_OK / SSH_O_OK に足します。" ;;
    ssh-dest)
      block "ssh の接続先の形が想定と違います: $d
接続先は ~/.ssh/config の別名（pve1 など）をそのまま書いてください。" ;;
    ssh-fd)
      block "ssh に、0・1・2 番以外のファイル記述子のリダイレクトがあります（fd ${d}）。
ssh に渡る中身を検査できない形につながるため止めました。" ;;
    stdin-path-expand)
      block "ssh に標準入力で渡すファイルのパスに、変数・~・グロブなどの展開があります: $d
ガードはパスを展開できず、スクリプトの中身を検査できません。
リテラルの絶対パス（例: /c/Users/…/scratchpad/xxx.sh）で書いてください。" ;;
    stdin-heredoc-expand)
      block "ssh に渡すヒアドキュメント / ヒアストリングの中に、変数やコマンド置換の展開があります。
渡る中身がコマンドの行から分からないため止めました。
区切りをクォートして（<<'EOF'）本文をそのまま渡すか、スクリプトをファイルに書いて < リテラルの絶対パス（/c/Users/… や /Users/…） で渡してください。" ;;
    stdin-dup)
      block "ssh の標準入力を、複製や読み書きのリダイレクトでつないでいます（${d}）。
ssh に渡る中身を検査できないため止めました。
スクリプトをファイルに書き、< リテラルの絶対パス（/c/Users/… や /Users/…） で渡してください。" ;;
    stdin-inherited)
      block "ssh が、パイプ・外側のリダイレクト・coproc・>( ) から標準入力を引き継ぐ形です（… | ssh … / { ssh …; } < file / while … done < file の中の ssh など）。
ssh に渡る中身を検査できないため止めました。
- スクリプトを渡すなら、ssh の呼び出しに直接 < リテラルの絶対パス（/c/Users/… や /Users/…） を付ける
- 標準入力が要らないなら、ssh に -n を付けるか < /dev/null を付ける" ;;
    ssh-xargs)
      block "xargs で ssh を動かす形です。ssh の引数が標準入力から来るため、検査できません。
1 つずつ別の ssh 呼び出しに分けてください。" ;;
    ssh-find)
      block "find -exec で ssh を動かす形です。ssh の引数が実行時に決まるため、検査できません。
1 つずつ別の ssh 呼び出しに分けてください。" ;;
    ssh-mention)
      block "ssh … が、別のコマンド（${d}）の引数の中に書いてあります。
そのコマンドが ssh を動かすのかどうかがガードには分からず、ssh 向けの検査ができないため止めました。
- ssh を動かしたいなら、ssh の呼び出しを行にそのまま書く（timeout / nohup / env / sudo / time / winpty 越しは可）
- 文字として渡したいだけなら、ファイルに書いて渡す（コミットメッセージは git commit -F）
- 害のないコマンドなら、.claude/hooks/guard-tree.jq の BENIGN に足します" ;;
    source-expand)
      block "source / . に、プロセス置換（<( … )）を渡しています。
何が実行されるかがコマンドの行に現れないため止めました。スクリプトのファイルにしてください。" ;;
    rm-rf)
      block "再帰的 / 強制の rm をブロックしました。削除は手で実行してください。" ;;
    depth)
      block "コマンドを動かす語（timeout / sudo など）や bash -c の入れ子が深すぎて、判定を打ち切りました。
入れ子を減らして書いてください。" ;;
    schema)
      block "shfmt の出力が想定した形ではありません（${d}）。コマンドを判定できないため止めます。
shfmt の版を確かめてください（shfmt --version。3.14.1 で試験済み）。" ;;
    *)
      block "判定できない形です（$code: ${d}）。コマンドを判定できないため止めました。" ;;
  esac
}

SSH_SEEN=0      # ssh の呼び出しがあった
EXEC_REDIR=0    # exec でシェル自身の標準入力を付け替える文があった
PIPED_SHELL=0   # ローカルのシェルが、行から中身の分からない標準入力をスクリプトとして読む
ARGV_BLOB=""    # 全部の呼び出しの引数を、クォートを外して並べたもの
STDIN_FILES=()  # ssh に < で渡すファイル
OUT_FILES=()    # 同じコマンド行が書き込む先
RO_SSH=0        # 読むだけの ssh の呼び出しの数（guard-tree.jq の R ssh）
NOT_RO=0        # 読むだけと言えない呼び出しの数（W）
NESTED=0        # bash -c などの中身を解析し直した

# $1: 解析する文字列  $2: true なら標準入力は行から中身の分からない所から来る  $3: 入れ子の深さ
analyze() {
  local src="$1" taint="$2" depth="$3"
  local ast findings rc line kind code detail d saw_end=0
  local nested_src=() nested_taint=() i

  if [ "$depth" -gt 4 ]; then
    block_code depth ""
  fi

  ast="$(printf '%s' "$src" | shfmt -ln bash --to-json 2>&1)"
  rc=$?
  if [ "$rc" -ne 0 ] || [ -z "$ast" ]; then
    block "コマンドを bash の構文として解析できませんでした。判定できないため止めます。
shfmt: $(printf '%s' "$ast" | head -n 3)
（クォートの閉じ忘れなどの構文エラーか、shfmt が壊れています。shfmt --version で確かめてください）"
  fi

  findings="$(printf '%s' "$ast" | (cd -- "$HOOK_DIR" && jq -r --argjson taint "$taint" --argjson ro_hosts "$RO_HOSTS_JSON" -f "$TREE_JQ") 2>&1)"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    block "構文の木の判定（guard-tree.jq）に失敗しました。コマンドを判定できないため止めます。
$(printf '%s' "$findings" | tail -n 3)
（shfmt の出力が JSON でないか、shfmt / jq の版が想定と違います）"
  fi

  while IFS= read -r line; do
    line="${line%$'\r'}"
    [ -z "$line" ] && continue
    IFS=$'\t' read -r kind code detail <<< "$line"
    case "$kind" in
      END) saw_end=1 ;;
      B)   block_code "$code" "$(b64d "${detail:-}")" ;;
      S)   SSH_SEEN=1 ;;
      X)   EXEC_REDIR=1 ;;
      P)   PIPED_SHELL=1 ;;
      F)   STDIN_FILES+=("$(b64d "${detail:-}")") ;;
      O)   OUT_FILES+=("$(b64d "${detail:-}")") ;;
      A)   d="$(b64d "${detail:-}")"; [ -n "$d" ] && ARGV_BLOB="${ARGV_BLOB}${d}"$'\n' ;;
      N)   nested_src+=("$(b64d "${detail:-}")"); nested_taint+=("$code"); NESTED=1 ;;
      R)   [ "$code" = "ssh" ] && RO_SSH=$((RO_SSH + 1)) ;;
      W)   NOT_RO=$((NOT_RO + 1)) ;;
      *)   block "構文の木の判定（guard-tree.jq）が想定しない行を返しました。コマンドを判定できないため止めます。" ;;
    esac
  done <<< "$findings"

  if [ "$saw_end" -ne 1 ]; then
    block "構文の木の判定（guard-tree.jq）が最後まで終わりませんでした。コマンドを判定できないため止めます。"
  fi

  # bash -c などの中身を、同じ決まりでもう一度解析する
  i=0
  while [ "$i" -lt "${#nested_src[@]}" ]; do
    if [ "${nested_taint[$i]}" = "1" ] || [ "$taint" = "true" ]; then
      analyze "${nested_src[$i]}" true $((depth + 1))
    else
      analyze "${nested_src[$i]}" false $((depth + 1))
    fi
    i=$((i + 1))
  done
}

analyze "$cmd" false 0

# クォートを外した引数の並びにも、1〜5 番をかける（"rm" -rf や qm "destroy" の形）
if [ -n "$ARGV_BLOB" ]; then
  check_destructive "$ARGV_BLOB" "（引数のクォートを外した形）"
fi

# 小文字にそろえる（Windows は大文字と小文字を区別しない）
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# --- ssh がある場合の検査 -------------------------------------------------------
# 木の上で ssh の呼び出しが見つかったとき。全文に ssh らしい語があるだけのときも、
# 6 番の下の 3 つ（journalctl / dmesg / ss）は旧ガードと同じ範囲でかける。
if [ "$SSH_SEEN" -eq 1 ] || printf '%s' "$cmd" | grep -Eq '(^|[[:space:]/])ssh(\.exe)?[[:space:]]'; then
  # --- 6. 許可済みコマンドに、書き込みを伴うオプションを足した形を止める --------
  if printf '%s' "$cmd" | grep -Eq 'journalctl[^|;&]*--(vacuum|rotate|flush|relinquish|sync|setup-keys)'; then
    block "journalctl のログ削除・ローテート系オプションをブロックしました。"
  fi
  if printf '%s' "$cmd" | grep -Eq 'dmesg[^|;&]*(-[a-zA-Z]*[cC]|--clear|--read-clear)'; then
    block "dmesg のリングバッファ消去をブロックしました。"
  fi
  if printf '%s' "$cmd" | grep -Eq '[[:space:]]ss[[:space:]][^|;&]*(-[a-zA-Z]*K|--kill)'; then
    block "ss のソケット強制切断（-K）をブロックしました。"
  fi
fi

if [ "$SSH_SEEN" -eq 1 ] && [ "$EXEC_REDIR" -eq 1 ]; then
  block "exec でシェル自身の標準入力を付け替える文（exec < file、exec 0<&3 など）と ssh が、同じコマンド行にあります。
付け替えた先から ssh に標準入力が渡り、中身を検査できないため止めました。
スクリプトは、ssh の呼び出しに直接 < リテラルの絶対パス（/c/Users/… や /Users/…） を付けて渡してください。"
fi

# ローカルのシェルにパイプなどでスクリプトを流し込む形は、中身を解析できない。
# 全文に ssh という語があるときだけ止める（echo \"ssh …\" | bash の形）
if [ "$PIPED_SHELL" -eq 1 ] && printf '%s' "$cmd" | grep -Eiq '(^|[^A-Za-z0-9_.-])ssh(\.exe)?([^A-Za-z0-9_.-]|$)'; then
  block "ローカルのシェル（bash / sh）に、パイプやファイルからスクリプトを流し込む形で、行の中に ssh があります。
流し込む中身を解析できず、ssh 向けの検査ができないため止めました。
ssh の呼び出しは、行にそのまま書いてください。"
fi

# --- 10. ssh に標準入力で渡すスクリプトの中身も検査する --------------------------
# ssh.exe pve1 … bash -s < ファイル の形は、コマンド行にはファイル名しか現れない。
# ファイルを読んで 1〜5 番にかける。読めるのは「リテラルの絶対パスの、通常のファイル」だけ。
check_stdin_file() {
  local r="$1" lex real o oreal

  [ "$r" = "/dev/null" ] && return 0

  # バックスラッシュはガードと bash で読み方がずれるので受け付けない（/c/… か C:/… だけ）
  case "$r" in
    *\\*)
      block "ssh に標準入力で渡すファイルのパスにバックスラッシュがあります: $r
/c/Users/… か C:/Users/… の形で書いてください。" ;;
  esac
  # 相対パスは、ガードの動くディレクトリと Bash ツールの今のディレクトリがずれると
  # 別のファイルを読んでしまう。絶対パス（/… か C:/…）だけを受け付ける
  case "$r" in
    /*|[A-Za-z]:/*) ;;
    *)
      block "ssh に標準入力で渡すファイルが相対パスです: $r
ガードと実行時で基準のディレクトリがずれると、別のファイルを検査してしまうため止めました。
絶対パス（例: /c/Users/…/scratchpad/xxx.sh）で書いてください。" ;;
  esac

  # /dev・/proc は中身がファイルとして決まらない。.. を挟んだ形も、リンクの先も見る
  if ! pick_realpath; then
    block "ssh に標準入力で渡すファイルのパスを正規化する道具（GNU の realpath -m -s）がありません: $r
中身を検査できないため止めました。Mac なら（ユーザーが手で）: ! brew install coreutils"
  fi
  lex="$(command "$REALPATH" -m -s -- "$r" 2>/dev/null)"
  real="$(command "$REALPATH" -m -- "$r" 2>/dev/null)"
  if [ -z "$lex" ] || [ -z "$real" ]; then
    block "ssh に標準入力で渡すファイルのパスを正規化できません: $r
中身を検査できないため止めました。"
  fi
  case "$lex" in
    /dev|/dev/*|/proc|/proc/*|/sys|/sys/*)
      block "ssh に標準入力で渡すものが ${r}（${lex}）です。中身を検査できないため止めました。
スクリプトをファイルに書き、< リテラルの絶対パス（/c/Users/… や /Users/…） で渡してください。" ;;
  esac
  case "$real" in
    /dev|/dev/*|/proc|/proc/*|/sys|/sys/*)
      block "ssh に標準入力で渡すものが ${r}（リンクの先は ${real}）です。中身を検査できないため止めました。
スクリプトをファイルに書き、< リテラルの絶対パス（/c/Users/… や /Users/…） で渡してください。" ;;
  esac
  if [ -L "$r" ]; then
    block "ssh に標準入力で渡すファイルがシンボリックリンクです: $r
ガードが読んだあとにリンクの先を変えられるため止めました。通常のファイルを名指ししてください。"
  fi
  if [ ! -e "$real" ]; then
    block "ssh に標準入力で渡すファイルが読めません: $r
中身を検査できないため止めました。パスを確かめてください。"
  fi
  if [ ! -f "$real" ]; then
    block "ssh に標準入力で渡すものが、通常のファイルではありません（ディレクトリ・FIFO・デバイスなど）: $r
中身を検査できないため止めました。"
  fi
  if [ ! -r "$real" ]; then
    block "ssh に標準入力で渡すファイルが読めません: $r
中身を検査できないため止めました。パスを確かめてください。"
  fi

  # 同じコマンド行で書き換えるファイルは、ガードが読むのが書き換える前の中身になる
  for o in ${OUT_FILES[@]+"${OUT_FILES[@]}"}; do
    case "$o" in
      /*|[A-Za-z]:/*)
        oreal="$(command "$REALPATH" -m -- "$o" 2>/dev/null)"
        [ "$(lower "$oreal")" = "$(lower "$real")" ] || continue ;;
      *)
        [ "$(lower "${o##*/}")" = "$(lower "${real##*/}")" ] || continue ;;
    esac
    block "ssh に標準入力で渡すファイルを、同じコマンド行の中で書き換えています: $r
ガードが検査できるのは書き換える前の中身なので止めました。
ファイルを書く呼び出しと、ssh に渡す呼び出しを分けてください。"
  done

  check_destructive "$(cat -- "$real")" "（標準入力で渡すスクリプト $r の中）"
}

for f in ${STDIN_FILES[@]+"${STDIN_FILES[@]}"}; do
  check_stdin_file "$f"
done

# --- 11. 読むだけの ssh は、ガードが許可を返す -----------------------------------
# 行の中の呼び出しが全部「読むだけの ssh」か「ローカルの絞り込み」で、ファイルへの書き出し・
# 標準入力のスクリプト・bash -c などの入れ子が無いときだけ（一覧は guard-tree.jq の ro_cmd / local_ro）。
# 当たらなければ何も返さず、今までどおり auto モードの判定・許可ルールに任せる（2026-11-20、ユーザーの依頼）
ro_allow() {
  local o
  [ "$tool" = "Bash" ] || return 1
  [ "$RO_SSH" -gt 0 ] && [ "$NOT_RO" -eq 0 ] || return 1
  [ "$NESTED" -eq 0 ] && [ "$PIPED_SHELL" -eq 0 ] && [ "$EXEC_REDIR" -eq 0 ] || return 1
  [ "${#STDIN_FILES[@]}" -eq 0 ] || return 1
  for o in ${OUT_FILES[@]+"${OUT_FILES[@]}"}; do
    [ "$o" = "/dev/null" ] || return 1
  done
  return 0
}
if ro_allow; then
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"自宅鯖ガード: 自宅鯖への読むだけの ssh"}}'
  exit 0
fi

# --- 12. 読むだけと言えない ssh は、必ずユーザーに確認を出す ------------------------
# 以前は settings.json の ask の Bash(ssh *) が受け持っていたが、そのルールはフルパスの ssh.exe にも当たり、
# ask はフックの allow にも allow ルールにも勝つため、読むだけの ssh まで毎回確認になっていた
# （サブエージェントの記録で確認。2026-11-20）。ask のルールを外し、確認はここで出す。
if [ "$SSH_SEEN" -eq 1 ]; then
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"自宅鯖ガード: 読むだけと言えない ssh なので確認します"}}'
fi

exit 0
