# guard-tree.jq — shfmt --to-json の木を歩いて、自宅鯖ガード（guard.sh）の判定材料を出す
#
# 入力: shfmt -ln bash --to-json の出力（File）
# 引数: $taint … true なら、この断片の標準入力は「行から中身の分からない所」から来る
#                （bash -c などの中身を解析し直すときに、外側の状況を引き継ぐ）
# 出力: 1 行 1 件。タブ区切りで  種別 <TAB> コード <TAB> base64(詳細)
#   B   … 止める。コードごとの文面は guard.sh が持つ
#   S   … ssh の呼び出しがあった
#   F   … ssh に < で渡すファイルのパス。guard.sh が中身を読んで 1〜5 番にかける
#   O   … 同じコマンド行が書き込む先のパス。F と同じファイルなら guard.sh が止める
#   N   … bash -c などに渡すスクリプトの文字列。guard.sh がもう一度解析する（コードが 1 なら taint）
#   X   … exec でシェル自身の標準入力を付け替える文があった（ssh と一緒なら guard.sh が止める）
#   P   … ローカルのシェルが、行から中身の分からない標準入力をスクリプトとして読む
#   A   … 全部の呼び出しの引数を、クォートを外して 1 行ずつ並べたもの（1〜5 番にもう一度かける）
#   R   … 読むだけの呼び出し（コード ssh = 自宅鯖への読むだけの ssh、local = ローカルの絞り込み）
#   W   … 読むだけと言えない呼び出し。1 つでもあれば guard.sh は許可（allow）を返さない
#   END … 最後まで歩けた印。これが無ければ guard.sh は止める
#
# 考え方（許可リスト型）:
#   - コマンドの名前は、リテラルでなければ止める
#   - ssh は、許可した形（許可したオプション、リテラルの接続先と引数、標準入力は
#     「無し / -n / < リテラルのパス / リテラルのヒアドキュメント」）に当たらなければ止める
#   - ほかのコマンド越しに ssh を動かす形は、名前を挙げたもの（timeout など）だけ中を見る。
#     知らないコマンドの引数に ssh … が書いてあれば止める

def out($k; $code; $detail): "\($k)\t\($code)\t\($detail | tostring | @base64)";
def blk($code; $detail): out("B"; $code; $detail);

# bash -c "… $X …" のように、解析し直す文字列の中に外側の展開があった場所に置く印。
# 印を含む語は「展開あり」として扱う（コマンドの名前や ssh の引数にあれば止まる）
def MARK: "__GUARD_EXPANSION__";
def show: gsub("\u0001"; "…") | gsub("__GUARD_EXPANSION__"; "…");

# ===== 語（Word）の中身 =========================================================

# クォートの外の Lit: \x → x、\改行 → 消える
def unesc: gsub("\\\\\n"; "") | gsub("\\\\(?<c>.)"; .c);
# 二重引用符の中の Lit: \$ \` \" \\ \改行 だけがエスケープ
def unesc_dq: gsub("\\\\\n"; "") | gsub("\\\\(?<c>[$`\"\\\\])"; .c);
def nomark: if contains(MARK) then null else . end;

# 部品がリテラルならその文字列、展開（$X、$(…)、$'…' など）なら null
def partlit:
  if .Type == "Lit" then (.Value | unesc | nomark)
  elif .Type == "SglQuoted" then (if .Dollar == true then null else (.Value | nomark) end)
  elif .Type == "DblQuoted" then
    (if .Dollar == true then null
     else [(.Parts // [])[] | if .Type == "Lit" then (.Value | unesc_dq | nomark) else null end] as $p
          | if any($p[]; . == null) then null else ($p | join("")) end
     end)
  else null end;

# 語がまるごとリテラルならその文字列、どこかに展開があれば null
def wlit:
  [(.Parts // [])[] | partlit] as $p
  | if any($p[]; . == null) then null else ($p | join("")) end;

# 語を文字列にする。展開のところは \u0001 に置き換える（形を見るため）
def partflat:
  if .Type == "Lit" then (.Value | unesc)
  elif .Type == "SglQuoted" then (if .Dollar == true then "\u0001" else .Value end)
  elif .Type == "DblQuoted" then
    (if .Dollar == true then "\u0001"
     else [(.Parts // [])[] | if .Type == "Lit" then (.Value | unesc_dq) else "\u0001" end] | join("")
     end)
  else "\u0001" end;
def wflat: [(.Parts // [])[] | partflat] | join("");

# ヒアドキュメントの本文を文字列にする（展開は \u0001）
def hdocflat: [((.Hdoc // {}).Parts // [])[] | if .Type == "Lit" then .Value else "\u0001" end] | join("");
# ヒアドキュメントの本文がまるごとリテラルか
def hdoclit: ((.Hdoc // {}).Parts // []) | all(.Type == "Lit" and (.Value | contains(MARK) | not));

# クォートの外に、ローカルで展開されるグロブ・波かっこがあるか（エスケープしたものは除く）
def has_glob:
  [(.Parts // [])[] | select(.Type == "Lit") | .Value | gsub("\\\\[\\s\\S]"; "")] | join("") | test("[*?\\[{]");
# 語が ~ で始まるか（ローカルでホームに展開される）
def has_tilde: ((.Parts // [])[0] // {}) | (.Type == "Lit" and (.Value | startswith("~")));

# コマンドの名前として素直な形か: クォートなしの 1 語（\ なし）か、まるごと 1 つのクォート
def isplain:
  ((.Parts // []) | length) == 1
  and ((.Parts[0]) as $p
       | ($p.Type == "Lit" and ($p.Value | contains("\\") | not))
         or ($p.Type == "SglQuoted" and $p.Dollar != true)
         or ($p.Type == "DblQuoted" and $p.Dollar != true
             and (($p.Parts // []) | all(.Type == "Lit" and (.Value | contains("\\") | not)))));

# パスの最後の部分（小文字、.exe なし）。Windows は大文字と小文字を区別しない
def base: ascii_downcase | sub("^.*[/\\\\]"; "") | sub("\\.exe$"; "");
def is_ssh: base == "ssh";
def firsttok: [match("^\\s*(\\S+)") | .captures[0].string] | (.[0] // "");

# ssh を越えるとリモートのシェルが解釈する記号
def has_meta: test("[;&|`<>\\n\\r]|\\$\\(");

# 文字列の中に「ssh <何か>」と書いてあるか
def mentions_ssh: test("(^|[\\s/\\\\\"'=;|&(`])ssh(\\.exe)?\\s"; "i");

# ===== 決めごとの一覧 ===========================================================

# 後ろのコマンドを動かす語。オプション・数値・代入を飛ばした先を、コマンドの位置として見る
def WRAPPERS: ["command", "builtin", "exec", "nohup", "sudo", "doas", "env", "timeout", "nice", "ionice",
               "watch", "stdbuf", "setsid", "chrt", "taskset", "xargs", "time", "winpty"];

# -c の文字列や標準入力をスクリプトとして読むシェル
def SHELLS: ["bash", "sh", "dash", "zsh", "ksh", "ash"];

# 引数に ssh と書いてあっても、それを動かすわけではないコマンド（文字を扱う・調べるだけ）
# ここに無いコマンドの引数に ssh … が書いてあれば止める（そのコマンドが ssh を動かすのか分からない）
def BENIGN: ["echo", "printf", "git", "gh", "grep", "egrep", "fgrep", "rg", "ag", "findstr",
             "cat", "tac", "head", "tail", "less", "more", "sed", "awk", "gawk", "jq", "yq",
             "cut", "tr", "sort", "uniq", "wc", "tee", "diff", "cmp", "comm", "nl", "fold", "column", "paste",
             "ls", "dir", "stat", "file", "touch", "mkdir", "cp", "mv", "ln", "du", "df",
             "test", "[", "true", "false", ":", "which", "where", "whereis", "type", "man", "help",
             "basename", "dirname", "realpath", "readlink", "cygpath",
             "sha256sum", "sha1sum", "md5sum", "cksum", "od", "xxd", "base64", "iconv",
             "shfmt", "shellcheck", "curl", "wget", "date", "sleep", "cd", "pushd", "popd", "pwd",
             "set", "unset", "read", "return", "exit", "shift", "wait", "kill", "pkill", "pgrep", "ps", "tasklist",
             "winget", "code", "notepad", "clip", "tar", "zip", "unzip", "gzip", "gunzip",
             "free", "uname", "hostname", "id", "whoami", "chmod", "chown",
             "rsync", "scp", "sftp", "ssh-keygen", "ssh-add", "ssh-keyscan",
             # パッケージの管理とサービス・ログ（ssh はパッケージ名・サービス名として出る。2026-11-14 のレビューの誤検知:
             # apt-get install -y ssh jq / journalctl -u ssh -n 50）。どれも引数の ssh を動かさない
             "apt", "apt-get", "apt-cache", "dpkg", "dpkg-query", "dnf", "yum", "rpm", "brew", "choco", "scoop",
             "journalctl", "systemctl", "service", "loginctl"];

# ssh のオプション
def SSH_FLAGS_ARG: "BbcDEeFIiJLlmOoPpQRSWw";   # 値を取るもの（ssh の仕様）
def SSH_FLAGS_OK: "46aCGnqTtVvx";              # 値なしで許可するもの
def SSH_ARGOPT_OK: "lp";                       # 値つきで許可するもの（-o は下の一覧で見る）
def SSH_O_OK: ["batchmode", "connecttimeout", "connectionattempts", "serveraliveinterval",
               "serveralivecountmax", "loglevel", "passwordauthentication", "preferredauthentications",
               "numberofpasswordprompts", "requesttty", "tcpkeepalive", "addressfamily", "compression",
               "identitiesonly", "stricthostkeychecking"];

# ===== リダイレクト =============================================================

# 対象の fd。番号が無ければ、入力の系統（< << <<< <& <>）は 0、それ以外は 1
def redir_fd: if .N != null then (.N.Value // "?") else (if (.Op | startswith("<")) then "0" else "1" end) end;
def is_out_op: (.Op == ">" or .Op == ">>" or .Op == ">|" or .Op == "&>" or .Op == "&>>");

# 書き込む先（F と突き合わせる）
def outredir:
  (if is_out_op then ((.Word // {}) | wlit) as $p | (if $p != null and $p != "" then out("O"; "-"; $p) else empty end)
   else empty end),
  # 読むだけの判定（R / W）: /dev/null と fd の付け替え（2>&1 など）以外の出力先があれば W
  (if (.Op | contains(">")) then
     ((.Word // {}) | wlit) as $p
     | if $p == "/dev/null" then empty
       elif (.Op == ">&" or .Op == "<&") and ($p // "" | test("^[0-9]+-?$|^-$")) then empty
       else out("W"; "redir"; "") end
   else empty end);

# ===== ssh ======================================================================

# ssh の引数（リテラルの文字列の配列）を、オプション・接続先・リモートのコマンドに分ける。
# ssh は接続先の後ろにあるオプションも読む（ssh host -o X=y cmd）。-- があればそこで打ち切る
def ssh_opts($a):
  def cluster($w; $nextval):
    ($w[1:] | explode | map([.] | implode)) as $cs
    | reduce range(0; $cs | length) as $j ({opts: [], used: false, stop: false, err: null};
        if .stop then .
        else $cs[$j] as $c
        | if (SSH_FLAGS_ARG | contains($c)) then
            ($cs[$j + 1:] | join("")) as $att
            | if ($att | length) > 0 then (.opts += [[$c, $att]] | .stop = true)
              elif $nextval == null then (.err = "-\($c) に値がありません" | .stop = true)
              else (.opts += [[$c, $nextval]] | .used = true | .stop = true) end
          else .opts += [[$c, null]]
          end
        end);
  # $phase: 0 = 接続先の前、1 = 接続先の後ろ
  def go($i; $acc; $phase):
    if $i >= ($a | length) then $acc
    else $a[$i] as $w
    | if $w == "--" then
        (if $phase == 0 then ($acc | .dest = $a[$i + 1] | .rest = $a[$i + 2:])
         else ($acc | .rest = $a[$i + 1:]) end)
      elif ($w | test("^-.")) then
        cluster($w; $a[$i + 1]) as $c
        | if $c.err != null then ($acc | .err = $c.err)
          else go($i + (if $c.used then 2 else 1 end); ($acc | .opts += $c.opts); $phase) end
      elif $phase == 0 then go($i + 1; ($acc | .dest = $w); 1)
      else ($acc | .rest = $a[$i:])
      end
    end;
  go(0; {opts: [], dest: null, rest: [], err: null}; 0);

# オプション 1 個（[文字, 値]）が許可した形か
def opt_finding:
  . as [$f, $v]
  | if $v == null then
      (if (SSH_FLAGS_OK | contains($f)) then empty else blk("ssh-opt"; "-\($f)") end)
    elif $f == "o" then
      ($v | ascii_downcase) as $lv
      | ([$lv | capture("^\\s*(?<k>[a-z0-9]+)") | .k] | (.[0] // "")) as $k
      | if (SSH_O_OK | index($k)) == null then blk("ssh-opt"; "-o \($v)")
        elif $k == "stricthostkeychecking" and ($lv | test("[= ]\\s*(no|off)\\s*$")) then blk("ssh-opt"; "-o \($v)")
        else empty end
    elif (SSH_ARGOPT_OK | contains($f)) then empty
    else blk("ssh-opt"; "-\($f) \($v)") end;

# ===== 読むだけの ssh（ガードが許可を返す形） ===================================
# 行の中の呼び出しが全部「読むだけの ssh」か「ローカルの絞り込み」なら、guard.sh が許可（allow）を返す
# （2026-11-20、ユーザーの依頼。読み取りのたびに承認を求められていたため）。
# 当たらなければ何もしない（今までどおり auto モードの判定・許可ルールに任せる）。止めることはしない。
# 一覧は「状態を読むだけで、終わるもの」に限る。迷うものは入れない（入れなければ承認を求められるだけ）

def RO_HOSTS: $ro_hosts;   # site/site.json の hosts（role が router 以外）。guard.sh が渡す

# 認証情報を写しうる引数（CLAUDE.md の既知の罠: .env・compose・config.php、storage.cfg の encryption-key 行など）
# Misskey の .config（default.yml・test.yml。DB のパスワードと setupPassword）も含める
def SENSITIVE: "(?i)(\\.env\\b|docker-compose|compose\\.ya?ml|config\\.php|/priv(/|$)|secret|token|passw|shadow|\\.pw$|\\.enc$|(^|[/_.-])key|keyring|keyfile|authorized_keys|privkey|apikey|stream\\.conf|storage\\.cfg|\\.ssh|credential|\\.pem$|id_rsa|id_ed25519|wpa_supplicant|netrc|htpasswd|user\\.cfg|misskey/\\.config(/|$)|\\.config/(default|test)\\.ya?ml$)";

# storcli64 で状態を変える語
# 版を聞くだけなら読むだけとみなすプログラム（引数が版のオプション 1 つだけのとき。2026-11-20、ユーザーの依頼）
def VERSION_PROGS: ["node", "npm", "pnpm", "cloudflared", "java", "psql", "postgres", "redis-server", "redis-cli",
                    "meilisearch", "nginx", "python3"];
def VERSION_ARGS: ["--version", "-v", "-V", "-version", "version"];

# docker exec で読むだけとみなす形（引数の並びが完全に一致したものだけ。env などを出す形は入れない）。
# 例: Nextcloud の occ の状態を見るなら ["exec", "-u", "www-data", "<コンテナ名>", "php", "occ", "status"]
# 足したら tests/cases.txt の N 節に試験も足す
def OCC_RO: [];

def STORCLI_WRITE: ["set", "start", "stop", "del", "delete", "add", "import", "flash", "download", "erase", "clear",
                    "suspend", "resume", "pause", "compare", "flush", "transform", "expand", "secure", "init", "insert",
                    "spinup", "spindown", "offline", "online", "missing", "rebuild", "copyback", "locate", "restart", "reset"];

# リモートのシェルでブレース展開になる形（{a,b} と {1..3}）。{{.Mounts}} や %{http_code} は展開されない（2026-12-01）
def BRACE_EXP: "\\{[^{}]*(,|\\.\\.)[^{}]*\\}";

# 名前と属性しか出さないコマンド。引数に認証情報の名前（.env・docker-compose など）があっても中身は出ない（2026-12-01）
def NAMES_ONLY: ["ls", "stat", "du"];

# docker inspect -f で読むだけとみなす書式。.Config（環境変数）を出す形は入れない（2026-12-01、ユーザーの依頼）
def INSPECT_FMT: "^\\{\\{\\.(State(\\.[A-Za-z]+)*|Mounts|RestartCount|Image|Created|Name|Id)\\}\\}$";

# リモートの curl が GET で状態を見るだけか（2026-12-01、ユーザーの依頼）
#   値を取らないオプションと、値を取るオプション（-o は /dev/null だけ、-w はファイルを読み書きしない書式だけ）を許し、
#   ほか（-X・-d・-H・-u・-K・-O・-c・-b・-D・-F・-T など）があれば読むだけと言わない。
#   宛先は自宅鯖の中（127.0.0.1・localhost・10.x・192.168.x）の http(s) だけ
def curl_ro($a):
  def go($i; $urls):
    if $i >= ($a | length) then $urls > 0
    else $a[$i] as $w
    | if ($w | test("^-[sSfkIL]+$")) or ($w | IN("--silent", "--show-error", "--fail", "--insecure", "--head", "--location")) then
        go($i + 1; $urls)
      elif ($w | IN("-o", "--output")) then
        (($a[$i + 1] // "") == "/dev/null") and go($i + 2; $urls)
      elif ($w | IN("-w", "--write-out")) then
        ($a[$i + 1] // "@") as $v
        | ($v | startswith("@") | not) and ($v | test("%(output|stderr)") | not) and go($i + 2; $urls)
      elif ($w | IN("-m", "--max-time", "--connect-timeout")) then
        (($a[$i + 1] // "") | test("^[0-9]+(\\.[0-9]+)?$")) and go($i + 2; $urls)
      elif ($w | test("^-")) then false
      elif ($w | test("^https?://(127\\.0\\.0\\.1|localhost|10\\.[0-9.]+|192\\.168\\.[0-9.]+)(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$")) then
        go($i + 1; $urls + 1)
      else false end
    end;
  go(0; 0);

# docker inspect が、決めた書式（-f / --format）だけで読むか
def inspect_ro($a):
  [range(0; $a | length) | select($a[.] | IN("-f", "--format"))] as $fi
  | [$a[] | select(startswith("--format="))] as $fe
  | (([$fi[] | $a[. + 1] // ""] + [$fe[] | sub("^--format="; "")])) as $fmts
  | ($fmts | length) == 1
    and ($fmts[0] | test(INSPECT_FMT))
    and all($a[1:][]; IN("-f", "--format") or startswith("--format=") or (startswith("-") | not));

# リモートのコマンド（語の配列）が読むだけか。$depth は qm guest exec / pct exec の入れ子の深さ
def ro_cmd($r; $depth):
  if ($r | length) == 0 or $depth > 1 then false
  # グロブ・変数・エスケープ・~ とブレース展開はリモートで展開されるので、中身が行から決まらない
  elif any($r[]; test("[*?\\[\\]$`\\\\~]")) then false
  elif any($r[]; test(BRACE_EXP)) then false
  # 認証情報の名前の検査は、中身を出すコマンドにだけかける。qm / pct は入れ子の中のコマンドで見る（2026-12-01）
  elif (($r[0] | sub("^.*/"; "")) | IN(NAMES_ONLY[], "qm", "pct") | not) and any($r[]; test(SENSITIVE)) then false
  else
    ($r[0] | sub("^.*/"; "")) as $c
    | $r[1:] as $a
    | [$a[] | select(startswith("-"))] as $fl
    | [$a[] | select(startswith("-") | not)] as $pos
    | ($pos[0] // "") as $p0
    | ($pos[1] // "") as $p1
    | ($a | index(["--"])) as $dd
    | if ($c | IN("uptime", "hostname", "whoami", "id", "free", "nproc", "lscpu", "lspci", "lsusb", "lsblk", "findmnt",
                  "df", "du", "lvs", "vgs", "pvs", "lvdisplay", "vgdisplay", "pvdisplay", "stat", "ls", "ps", "pgrep",
                  "dmesg", "ss", "last", "w", "who", "uname", "pveversion", "sensors", "iostat", "vmstat", "wc",
                  "iptables-save", "ip6tables-save", "dpkg-query", "sha256sum", "sha1sum", "md5sum")) then true
      elif $c == "curl" then curl_ro($a)
      elif ($c | IN("cat", "head", "tail", "grep", "egrep", "fgrep", "zgrep")) then
        (any($fl[]; test("^-[A-Za-z]*[rRfF]|^--(recursive|follow|dereference-recursive|retry|file)")) | not)
      elif $c == "date" then (all($pos[]; startswith("+")) and (any($fl[]; test("^-(s|-set)")) | not))
      elif $c == "mount" then ($a | length) == 0
      elif $c == "ip" then
        (any($a[]; IN("set", "add", "del", "delete", "flush", "change", "replace", "append", "prepend", "exec",
                      "monitor", "save", "restore", "test", "-batch", "-b", "-force")) | not)
      elif $c == "ethtool" then
        (all($fl[]; IN("-i", "-S", "-k", "-g", "-a", "-c", "-l", "-P", "-T", "--driver", "--statistics", "--show-features",
                       "--show-ring", "--show-pause", "--show-coalesce", "--show-channels", "--show-permaddr",
                       "--show-time-stamping")) and ($pos | length) <= 1)
      elif $c == "systemctl" then
        (($pos | length) == 0 and all($fl[]; test("^--(failed|no-pager|all|plain|no-legend|type|state)(=.*)?$|^-a$")))
        or ($p0 | IN("status", "show", "is-active", "is-enabled", "is-failed", "list-units", "list-timers",
                     "list-unit-files", "list-dependencies", "cat"))
      elif $c == "journalctl" then
        (any($fl[]; test("^-[A-Za-z]*f|^--(follow|vacuum|rotate|flush|relinquish|sync|setup-keys|update-catalog)")) | not)
      elif $c == "timedatectl" then (($pos | length) == 0 or ($p0 | IN("status", "show", "timesync-status", "show-timesync")))
      elif $c == "hostnamectl" then (($pos | length) == 0 or $p0 == "status")
      elif $c == "chronyc" then ($p0 | IN("tracking", "sources", "sourcestats", "activity", "ntpdata", "clients", "serverstats"))
      elif $c == "tailscale" then ($p0 | IN("status", "ip", "version", "netcheck", "whois"))
      elif $c == "qm" then
        ($p0 | IN("list", "config", "status", "listsnapshot", "pending", "showcmd"))
        or ($p0 == "guest" and $p1 == "cmd"
            and (($pos[3] // "") | IN("network-get-interfaces", "info", "get-osinfo", "get-fsinfo", "get-host-name",
                                      "get-time", "get-timezone", "get-users", "get-vcpus", "get-memory-blocks",
                                      "get-memory-block-info", "ping")))
        # qm guest exec <id> -- <読むだけのコマンド>。標準入力を渡す形は除く
        or ($p0 == "guest" and $p1 == "exec" and $dd != null
            and (any($a[:$dd][]; test("^--(pass-stdin|input-data)")) | not)
            and ro_cmd($a[$dd + 1:]; $depth + 1))
      elif $c == "pct" then
        ($p0 | IN("list", "config", "status", "listsnapshot", "pending", "df"))
        or ($p0 == "exec" and $dd != null and ro_cmd($a[$dd + 1:]; $depth + 1))
      elif $c == "pvesm" then ($p0 | IN("status", "list"))
      elif $c == "pvesh" then
        ($p0 == "get" and (($pos[1] // "") | test("agent|file-restore|storage|access|acme|certificates|tfa|proxy"; "i") | not))
      elif $c == "pve-firewall" then ($p0 | IN("status", "compile", "localnet"))
      elif $c == "proxmox-backup-manager" then
        $p0 == "versions"
        or (($p0 | IN("datastore", "task", "garbage-collection", "verify-job", "prune-job", "sync-job", "cert", "network", "disk"))
            and ($p1 | IN("list", "show", "status", "info", "log")))
      elif ($c == "storcli64" or $c == "storcli") then
        (any($a[]; ascii_downcase == "show") and (any($a[]; ascii_downcase | IN(STORCLI_WRITE[])) | not))
      elif $c == "smartctl" then
        all($fl[]; IN("-a", "-x", "-i", "-H", "-A", "-c", "-l", "-d", "-j", "--all", "--xall", "--info", "--health",
                      "--attributes", "--capabilities", "--json") or test("^--(log|device)="))
      elif ($c | IN(VERSION_PROGS[])) then (($a | length) == 1 and ($a[0] | IN(VERSION_ARGS[])))
      elif $c == "sysctl" then
        # 読むだけの形: 値の代入（=）も、書き込み・設定ファイルの読み込みのオプションも無い
        ((any($a[]; contains("=")) | not)
         and (any($fl[]; test("^-[A-Za-z]*[wpf]|^--(write|load|system)")) | not))
      elif $c == "proxmox-boot-tool" then ($p0 == "status" or ($p0 == "kernel" and $p1 == "list"))
      elif $c == "docker" then
        ($p0 | IN("ps", "images", "version", "info"))
        or $a == ["--version"]
        or ($p0 == "image" and ($p1 | IN("ls", "list")))
        # 2026-12-01: ボリューム・ネットワークの一覧、ログ（-f / --follow は終わらないので除く）、決めた書式の inspect
        or (($p0 | IN("volume", "network")) and ($p1 | IN("ls", "list")))
        or ($p0 == "logs" and (any($fl[]; test("^-[A-Za-z]*f|^--follow")) | not))
        or ($p0 == "inspect" and inspect_ro($a))
        or (OCC_RO | index([$a])) != null
        or ($p0 == "stats" and any($fl[]; . == "--no-stream"))
        or ($p0 == "compose" and (($p1 | IN("ps", "ls", "images"))
            or ($p1 == "config" and ($fl | length) > 0 and all($fl[]; IN("--services", "--images", "--quiet", "-q")))))
      elif $c == "apt" then ($p0 | IN("list", "policy", "show"))
      elif $c == "apt-cache" then ($p0 | IN("policy", "show", "depends", "rdepends"))
      elif $c == "dpkg" then (($fl | length) > 0 and all($fl[]; IN("-l", "-L", "-s", "--list", "--listfiles", "--status")))
      elif ($c == "iptables" or $c == "ip6tables") then
        (all($fl[]; IN("-S", "-L", "-n", "-v", "-x", "-t", "--line-numbers", "--list", "--list-rules", "--numeric", "--verbose", "--table"))
         and any($fl[]; IN("-S", "-L", "--list", "--list-rules")))
      elif $c == "nft" then $p0 == "list"
      else false end
  end;

# ssh の呼び出し 1 件が読むだけか（接続先が自宅鯖の別名、標準入力を渡さない、リモートのコマンドが読むだけ）
def ssh_ro($o; $redirs):
  (($o.dest // "") | sub("^[^@]*@"; "")) as $h
  | if (RO_HOSTS | index([$h])) == null then false
    elif any($redirs[]; redir_fd == "0") then false
    else ro_cmd($o.rest; 0) end;

# ローカルの呼び出しが、ssh の出力を絞るだけのものか（ファイルを読み書きしない形）
def local_ro($args):
  ($args[0] | wlit) as $n
  | if $n == null then false
    else ($n | base) as $b
    | [$args[1:][] | wlit] as $v
    | if any($v[]; . == null) then false
      elif ($b | IN("echo", "printf", "true", ":")) then true
      # 時刻を出すだけの date（書式と UTC・ISO の指定だけ。-s / --set や -f / -r のようにファイルを読む形は入れない。2026-12-01）
      elif $b == "date" then
        all($v[]; startswith("+") or IN("-u", "--utc", "-R") or test("^-I[a-z]*$|^--iso-8601(=[a-z]+)?$|^--rfc-3339=[a-z]+$"))
      elif ($b | IN("grep", "egrep", "fgrep", "jq", "head", "tail", "sort", "uniq", "wc", "cut", "tr", "column", "cat") | not) then false
      elif any($v[]; test(SENSITIVE)) then false
      # パスを名指しする引数（ファイルを読む）、ファイルを読み書きするオプション。
      # grep と jq の 1 つ目の語はパターン・フィルタなので、/ を含んでもパスとは見ない（2026-12-01）
      elif ((if ($b | IN("grep", "egrep", "fgrep", "jq"))
             then ([$v[] | select(startswith("-"))] + ([$v[] | select(startswith("-") | not)][1:]))
             else $v end)
            | any(.[]; test("[/\\\\~]|^\\.\\."))) then false
      elif $b == "jq" and any($v[]; test("^-(f|L)$|^--(from-file|rawfile|slurpfile|library-path|args|jsonargs)")) then false
      elif ($b | IN("grep", "egrep", "fgrep")) and any($v[]; test("^-[A-Za-z]*[rRf]|^--(recursive|file)")) then false
      elif $b == "tail" and any($v[]; test("^-[A-Za-z]*[fF]|^--follow")) then false
      elif $b == "sort" and any($v[]; test("^-[A-Za-z]*o|^--(output|files0-from)")) then false
      # 引数が無いか、オプションだけ（標準入力だけを読む）。jq と grep は 1 つ目の語がフィルタ・パターン
      elif ($b | IN("jq", "grep", "egrep", "fgrep")) then ([$v[] | select(startswith("-") | not)] | length) <= 1
      elif ($b | IN("head", "tail", "cut")) then all($v[]; startswith("-") or test("^[0-9,+-]+$") or test("^.$"))
      elif $b == "tr" then true
      else ([$v[] | select(startswith("-") | not)] | length) == 0 end
    end;

# ssh の文に付いたリダイレクトと、外から引き継ぐ標準入力
#   $hasn: ssh に -n が付いている（標準入力を読まない）
def ssh_redirs($redirs; $ctx; $hasn):
  ($redirs[]
   | redir_fd as $fd
   | if ($fd | test("^[012]$") | not) then blk("ssh-fd"; $fd)
     elif $fd == "0" then
       (if .Op == "<" then
          ((.Word // {}) | wlit) as $p
          | if $p == null or ((.Word // {}) | (has_glob or has_tilde)) then blk("stdin-path-expand"; ((.Word // {}) | wflat | show))
            else out("F"; "-"; $p) end
        elif (.Op == "<<" or .Op == "<<-") then
          (if hdoclit then empty else blk("stdin-heredoc-expand"; "") end)
        elif .Op == "<<<" then
          (if ((.Word // {}) | wlit) == null then blk("stdin-heredoc-expand"; "") else empty end)
        else blk("stdin-dup"; "\(.N.Value // "")\(.Op)") end)
     elif (.Op | startswith("<")) then blk("stdin-dup"; "\(.N.Value // "")\(.Op)")
     else empty end),
  (if ([$redirs[] | select(redir_fd == "0")] | length) == 0 and ($hasn | not) and $ctx.taint
   then blk("stdin-inherited"; "") else empty end);

# ssh の呼び出し 1 件
#   $t: {word: コマンドの名前の語, args: 残りの語, via: "xargs" / "find" / null}
def ssh_findings($t; $redirs; $ctx):
  out("S"; "-"; ""),
  (if ($t.word | isplain) then empty else blk("ssh-name"; ($t.word | wflat | show)) end),
  (if $ctx.infunc then blk("ssh-func"; "") else empty end),
  (if $t.via == "xargs" then blk("ssh-xargs"; "") elif $t.via == "find" then blk("ssh-find"; "") else empty end),
  ([$t.args[] | wlit] as $vals
   | if any($vals[]; . == null) then
       blk("ssh-arg-expand"; ([$t.args[] | wflat] | join(" ") | show)),
       ssh_redirs($redirs; $ctx; false)
     else
       (first($vals[] | select(has_meta)) | blk("ssh-meta"; .)),
       (ssh_opts($vals) as $o
        | (if $o.err != null then blk("ssh-opt"; $o.err) else empty end),
          ($o.opts[] | opt_finding),
          (if $o.dest != null and ($o.dest | test("^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9._-]*$") | not)
           then blk("ssh-dest"; $o.dest) else empty end),
          ssh_redirs($redirs; $ctx; any($o.opts[]; .[0] == "n" and .[1] == null)),
          (if $o.err == null and ssh_ro($o; $redirs) then out("R"; "ssh"; "") else out("W"; "ssh"; "") end))
     end);

# ===== コマンドの名前から、何が動くかを決める ===================================

# 引数の中に ssh … が書いてあるか（知らないコマンドのとき）
#   $top: 一番外のコマンドなら true。「<コマンド> … ssh <接続先> …」と語で並べた形も見る
def mention($b; $args; $top):
  if (BENIGN | index($b)) != null then empty
  else
    [$args[] | wflat] as $f
    | if any($f[]; mentions_ssh) then {t: "B", code: "ssh-mention", detail: $b}
      elif $top and any(range(0; ($f | length) - 1); ($f[.] | is_ssh)) then {t: "B", code: "ssh-mention", detail: $b}
      else empty end
  end;

# 後ろのコマンドを動かす語の引数の中で、コマンドの位置になりうる場所（添字）
#   オプション（-x / +x）・数値（5、30s、0x3）・代入（A=1）は飛ばす
#   値を別の語で取りそうなオプション（-u や --user のように、値がくっついていないもの）の直後の語は、
#   オプションの値かもしれないし、コマンドかもしれないので、両方の候補にする
def candidates($a):
  def go($i; $prevopt):
    if $i >= ($a | length) then empty
    else ($a[$i] | wflat) as $f
    | if ($f | test("^[-+]")) then go($i + 1; ($f | test("^[-+][A-Za-z]$|^--[A-Za-z][A-Za-z-]*$")))
      elif ($f | test("^[0-9][0-9a-fA-Fx.,:-]*[smhd]?$")) then go($i + 1; false)
      elif ($f | test("^[A-Za-z_][A-Za-z0-9_]*=")) then go($i + 1; false)
      elif $prevopt and (($a[$i] | wlit) != null) then $i, go($i + 1; false)
      else $i end
    end;
  go(0; false);

# シェル（bash / sh など）の引数から、スクリプトをどこから読むかを決める
def shell_targets($b; $a; $final):
  # -c の文字列。展開があれば、その場所に印を置いて解析に回す
  def script($i):
    ($a[$i] | wlit) as $s
    | if $s != null then {t: "nested", src: $s}
      else {t: "nested", src: ($a[$i] | wflat | gsub("\u0001"; MARK))} end;
  # オプションでない最初の語に来た
  def nonopt($i; $c; $s):
    if $c then (if $i < ($a | length) then script($i) else empty end)
    elif $s or $i >= ($a | length) then
      {t: "shellstdin"}, (if $final then mention($b; $a[$i:]; false) else empty end)
    elif ((($a[$i] | wlit) // "") | test("^/(dev|proc)/")) then {t: "shellstdin"}
    else (if $final then mention($b; $a[$i + 1:]; false) else empty end)   # スクリプトのファイルを動かす（中身は見ない）
    end;
  def go($i; $c; $s):
    if $i >= ($a | length) then nonopt($i; $c; $s)
    else ($a[$i] | wflat) as $f
    | if ($f | test("^--(rcfile|init-file)$")) then go($i + 2; $c; $s)
      elif $f == "--" then nonopt($i + 1; $c; $s)
      elif ($f | test("^--")) then go($i + 1; $c; $s)
      elif ($f | test("^[-+][A-Za-z]+$")) then
        (($f | test("^-[A-Za-z]*c")) or $c) as $c2
        | (($f | test("^-[A-Za-z]*s")) or $s) as $s2
        | if ($f | test("[oO]$")) then go($i + 2; $c2; $s2) else go($i + 1; $c2; $s2) end
      else nonopt($i; $c; $s)
      end
    end;
  go(0; false; false);

# 語の並び（先頭がコマンドの名前）から、対象を出す
#   {t:"B", code, detail} 止める / {t:"ssh", …} ssh の呼び出し / {t:"nested", src} 解析し直す文字列
#   {t:"shellstdin"} シェルが標準入力を読む / {t:"pipedshell"} シェルが行から分からない入力を読む
#   {t:"execonly"} コマンドなしの exec
#   $final: この並びが「実際に動くコマンド」と見てよいか（オプションの値かもしれない候補は false）
def classify($a; $depth; $via; $final):
  if ($a | length) == 0 then empty
  elif $depth > 6 then {t: "B", code: "depth", detail: ""}
  else
    $a[0] as $w
    | ($w | wlit) as $n
    | if $n == null then {t: "B", code: "cmdpos", detail: ($w | wflat | show)}
      elif $final and ($n != "[") and ($w | has_glob) then {t: "B", code: "cmdpos-glob", detail: $n}
      else
        ($n | base) as $b
        | if $b == "ssh" then {t: "ssh", word: $w, args: $a[1:], via: $via}
          elif $b == "eval" then {t: "B", code: "eval", detail: "eval"}
          elif $b == "alias" then
            (if any($a[1:][]; wflat | test("(^|[=\\s/\\\\\"'])ssh(\\.exe)?(\\s|$|[\"'])"; "i"))
             then {t: "B", code: "ssh-var", detail: "alias"} else empty end)
          elif (WRAPPERS | index($b)) != null then
            ($a[1:]) as $r
            | ([candidates($r)]
               + [range(0; $r | length) | select(($r[.] | wlit) as $v | $v != null and ($v | is_ssh))]
               | unique) as $idx
            # 最後の候補（実際に動くコマンド）より前の語は、この語のオプションとその値。
            # そこに ssh … と書いた文字列があれば止める（env -S "ssh …" など）
            | (if any($r[:(if ($idx | length) > 0 then ($idx | max) else ($r | length) end)][]; wflat | mentions_ssh)
               then {t: "B", code: "ssh-mention", detail: $b} else empty end),
              (if $b == "exec" and ($idx | length) == 0 then {t: "execonly"} else empty end),
              ($idx[] as $i
               | classify($r[$i:]; $depth + 1; (if $b == "xargs" then "xargs" else $via end);
                          ($final and $i == ($idx | max))))
          elif (SHELLS | index($b)) != null then
            (if $via == "xargs" then {t: "pipedshell"} else empty end),
            shell_targets($b; $a[1:]; $final)
          elif ($b == "source" or $b == ".") then
            ($a[1] // {Parts: []}) as $f
            | if any(($f.Parts // [])[]; .Type == "ProcSubst") then {t: "B", code: "source-expand", detail: $b}
              elif ((($f | wlit) // "") | test("^/(dev|proc)/")) then {t: "pipedshell"}
              else (if $final then mention($b; $a[1:]; false) else empty end) end
          elif $b == "find" then
            ($a[1:]) as $r
            | (range(0; $r | length)
               | select(($r[.] | wlit) as $v | $v != null and ($v | test("^-(exec|execdir|ok|okdir)$")))) as $i
            | classify($r[$i + 1:]; $depth + 1; "find"; $final)
          else
            (if $b == "rm" and any($a[1:][]; (wlit // "") | test("^-[A-Za-z]*[rRf][A-Za-z]*$|^--(recursive|force)$"))
             then {t: "B", code: "rm-rf", detail: ""} else empty end),
            (if ($n | mentions_ssh) then {t: "B", code: "ssh-mention", detail: ($n | firsttok)} else empty end),
            (if $final then mention($b; $a[1:]; ($depth == 0)) else empty end)
          end
      end
  end;

# シェルが標準入力からスクリプトを読むとき、その中身が行に見えているか。
# 見えていれば解析に回す（展開のある場所には印を置く）。シェルの中の ssh は残りのスクリプトを食べるので taint
def shell_stdin($redirs; $ctx):
  ([$redirs[] | select(redir_fd == "0")] | last) as $r
  | if $r == null then (if $ctx.taint then out("P"; "-"; "") else empty end)
    elif ($r.Op == "<<" or $r.Op == "<<-") then out("N"; "1"; ($r | hdocflat | gsub("\u0001"; MARK)))
    elif $r.Op == "<<<" then out("N"; "1"; (($r.Word // {}) | wflat | gsub("\u0001"; MARK)))
    else out("P"; "-"; "") end;

# 書き込むコマンドの引数（F と突き合わせる）: tee の引数、cp / mv / install の最後の引数
def writer_out($args):
  (($args[0] | wlit) // "" | base) as $b
  | if $b == "tee" then ($args[1:][] | wlit | select(. != null and (startswith("-") | not)) | out("O"; "-"; .))
    elif ($b == "cp" or $b == "mv" or $b == "install") and ($args | length) > 2 then
      (($args | last | wlit) as $p | if $p != null then out("O"; "-"; $p) else empty end)
    else empty end;

# 知らないコマンドに、ヒアドキュメント / ヒアストリングで ssh … と書いた中身を渡す形
# （python3 - <<EOF … os.system("ssh …") … EOF など。シェルと ssh と、文字を扱うだけのコマンドは別に見る）
def heredoc_mention($args; $redirs):
  (($args[0] | wlit) // "" | base) as $b
  | if $b == "" or $b == "ssh" or (BENIGN | index($b)) != null or (SHELLS | index($b)) != null
       or (WRAPPERS | index($b)) != null then empty
    else
      [$redirs[] | select(redir_fd == "0")
       | if (.Op == "<<" or .Op == "<<-") then hdocflat
         elif .Op == "<<<" then ((.Word // {}) | wflat)
         else empty end] as $bodies
      | if any($bodies[]; mentions_ssh) then blk("ssh-mention"; $b) else empty end
    end;

# 呼び出し（CallExpr）1 件
#   $own: この文に、標準入力を付け替えるリダイレクトがある
def call_findings($args; $redirs; $ctx; $own):
  {argv: (([$args[] | wflat] | join(" ")) + " ")},
  writer_out($args),
  heredoc_mention($args; $redirs),
  # 引数の形をした代入（env X=ssh …、make SSH=ssh など）で ssh を渡す形
  (first($args[1:][] | wflat | select(test("^[A-Za-z_][A-Za-z0-9_]*="))
         | sub("^[^=]*="; "") | select(firsttok | is_ssh)) | blk("ssh-var"; "")),
  ([classify($args; 0; null; true)] as $ts
   | ($ts[] as $t
      | if $t.t == "B" then blk($t.code; $t.detail)
        elif $t.t == "ssh" then ssh_findings($t; $redirs; $ctx)
        elif $t.t == "nested" then out("N"; (if ($ctx.taint or $own) then "1" else "0" end); $t.src)
        elif $t.t == "execonly" then (if $own then out("X"; "-"; "") else empty end)
        elif $t.t == "shellstdin" then shell_stdin($redirs; $ctx)
        elif $t.t == "pipedshell" then out("P"; "-"; "")
        else empty end),
     # ssh でない呼び出しは、読むだけの絞り込みか（R）、それ以外か（W）。W が 1 つでもあれば許可は返さない
     (if any($ts[]; .t == "ssh") then empty
      elif any($ts[]; .t != "B") then out("W"; "local"; "")
      elif local_ro($args) then out("R"; "local"; "")
      else out("W"; "local"; "") end));

# ===== 代入 =====================================================================

# 変数に ssh を入れる形（値の最初の語が ssh、配列の要素が ssh）
def assign_findings:
  [(if .Value != null then (.Value | wflat) else empty end)] as $v
  | [((.Array // {}).Elems // [])[] | (.Value // {Parts: []}) | wflat] as $e
  | if any($v[]; firsttok | is_ssh) or any($e[]; is_ssh) then blk("ssh-var"; ((.Name // {}).Value // ""))
    else empty end;

# ===== 木を歩く =================================================================
# $ctx: {taint: 標準入力が行から中身の分からない所から来る, infunc: 関数の定義の中}
# 知らない種類の節は、同じ $ctx のまま中を全部たどる（コマンド置換や算術の中の文も拾う）

def walk_any($ctx):
  def stmt($c):
    . as $s
    | ($s.Redirs // []) as $r
    | ([$r[] | select(redir_fd == "0")] | length > 0) as $own
    | ($c | if $s.Coprocess == true then .taint = true else . end) as $c1
    | ($c1 | if $own then .taint = true else . end) as $c2
    | ($r | walk_any($c2)),
      ($r[] | outredir),
      ($s.Cmd as $cmd
       | if $cmd == null then empty
         elif $cmd.Type == "CallExpr" then
           (($cmd.Assigns // []) | walk_any($c2)),
           (($cmd.Args // []) | walk_any($c2)),
           (if (($cmd.Args // []) | length) > 0 then call_findings($cmd.Args; $r; $c1; $own) else empty end)
         elif $cmd.Type == "BinaryCmd" then
           (if ($cmd.Op == "&&" or $cmd.Op == "||")
            then (($cmd.X // {}) | walk_any($c2)), (($cmd.Y // {}) | walk_any($c2))
            else (($cmd.X // {}) | walk_any($c2)), (($cmd.Y // {}) | walk_any($c2 | .taint = true)) end)
         elif $cmd.Type == "FuncDecl" then (($cmd.Body // {}) | walk_any($c2 | .infunc = true))
         elif $cmd.Type == "CoprocClause" then (($cmd.Stmt // {}) | walk_any($c2 | .taint = true))
         else ($cmd | walk_any($c2))
         end);
  if type == "array" then .[] | walk_any($ctx)
  elif type != "object" then empty
  elif (has("Type") | not) and (has("Cmd") or has("Redirs")) then stmt($ctx)
  elif .Type == "ProcSubst" then
    . as $n | ($n.Stmts // []) | walk_any(if $n.Op == "<(" then $ctx else ($ctx | .taint = true) end)
  elif (has("Type") | not) and has("Name") and (has("Value") or has("Array")) then
    assign_findings, (.[] | walk_any($ctx))
  else .[] | walk_any($ctx)
  end;

# ===== ここから本体 =============================================================

# shfmt は空の値を JSON に出さない（'' の SglQuoted に Value が無い）。null のまま文字列の処理に渡すと
# jq が落ちて、echo '' や grep -c '' のような無害なコマンドまで止まっていた（2026-11-23）。入口でそろえる
walk(if type == "object" and (.Type == "Lit" or .Type == "SglQuoted") and (has("Value") | not)
     then .Value = "" else . end)
| if (type != "object") or (.Type != "File") then blk("schema"; "shfmt の出力が File でない"), "END"
elif any(.. | objects | select(has("Op")) | .Op; type != "string") then blk("schema"; "演算子が文字列でない"), "END"
else
  [(.Stmts // []) | walk_any({taint: $taint, infunc: false})] as $all
  | ($all[] | strings),
    out("A"; "-"; ([$all[] | objects | .argv] | join("\n"))),
    "END"
end
