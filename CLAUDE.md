# 自宅鯖 運用ルール

このディレクトリは自宅サーバ（Proxmox VE を中心に、任意で Proxmox Backup Server・ルータ・ハードウェア RAID など）の運用作業を行う場所。

**この環境の中身（ホスト・役割・使ってはいけないコマンド・環境固有の罠）は `site/SITE.md` に書く。** 下の行で読み込む。
`site/SITE.md` が無いときは、まだ初期設定をしていない。作業の前に `/setup` を案内する。

@site/SITE.md

## 情報源の優先順位

**台帳が正、記憶は不正確。** 構成情報をこのファイルや `site/SITE.md` に書き写さないこと。数値・バージョン・IP・ゲスト一覧が必要なときは、必ず Notion を読みに行く。

| 知りたいこと | 読む場所 |
|---|---|
| ホスト / VM / LXC の構成 | Notion「構成台帳（ホスト・VM・LXC）」 |
| VLAN・IP・フィルタ | Notion「ネットワーク台帳（VLAN・IP）」 |
| 直近何を触ったか | Notion「変更履歴・作業ログ」← 障害時に最初に見る |
| やること・定期作業 | Notion「メンテナンス・TODO」 |
| 全体像・手順書 | Notion「🖥️ 自宅鯖」ページ |
| 分からないこと・決めていないこと | Notion「未確認のこと」（データベース） |

台帳の形（データベースの項目）は `docs/notion-schema.md`。`/setup` が同じ形で作る。

Notion は claude.ai コネクタ経由で参照する。`/mcp` に出ていなければ `/status` で認証方式を確認する（`ANTHROPIC_API_KEY` が環境に残っていると claude.ai のコネクタは読み込まれない）。

台帳と実態が食い違っていたら、**実態に合わせて台帳を直す**。黙って読み流さない。

## 絶対ルール

1. **認証情報をこのディレクトリに書かない。** root パスワード、API トークン、VPN 鍵、証明書の秘密鍵。書いてよいのは「保管場所の名前」だけ。コマンド出力を貼るときも写り込みを確認する。
2. **何か触ったら「変更履歴・作業ログ」に 1 行残す。** 実行したセッションの中で書く。あとでまとめて書かない。
3. **実機に変更を加える前に、必ず内容を提示して確認を取る。** 調査は自由に進めてよい。変更は勝手にやらない。例外は「留守番モード」（下の「作業のしかた」）: ユーザーが出かける前に承認した計画の範囲で、ユーザーが自分で入れたときだけ、1 つずつの確認を審査役が代わりに受ける
4. **切り戻し手順を先に用意してから変更する。** 特にリモートからのネットワーク変更。
5. **推測で埋めない。** 分からないことは「分からない」と書く。Notion のデータベース「未確認のこと」に 1 行足す（分かったら行を消さずに状態を「解消」にする）。
6. **常に日本語で回答すること。コードのコメントやエラー解説も日本語で行うこと。** いちばん英語になりやすいのは、ツールを呼ぶ前の 1〜2 文の途中報告。途中報告は要るときだけ短く書き、日本語の語から書き始める。検出と注意は `.claude/hooks/japanese-*.sh`（使い方は README）

## Proxmox で一般に当たるコマンドの注意

- `apt upgrade` — Proxmox では使わない。**`apt full-upgrade`**（依存関係でパッケージが保留される）。PBS も同じ
- PBS のホストで `qm` / `pct` / `pvesm` / `pveversion` — **PBS には無い**。`proxmox-backup-manager versions` / `proxmox-backup-manager datastore list` を使う
- `pvecm status`（クラスタ）・`zpool status`（ZFS）などは、その仕組みを使っている環境でだけ意味がある。**使っていない仕組みのコマンドは `site/SITE.md` の「この環境で使ってはいけないコマンド」に書く**

## 既知の罠（Proxmox と周辺で一般に当たるもの）

この環境だけの罠は `site/SITE.md` の「環境固有の罠」に足す。

### vzdump の保存先のパーミッションを 700 にしない（711 以上を維持）

非特権 LXC の vzdump は `lxc-usernsexec` 経由で走るため、tar はホスト上で **uid 100000** として動く。保存先が 700 root:root だと通過できず、**全 LXC のバックアップが 1 秒で失敗する**。VM（qemu）は root のままなので影響を受けず、**LXC だけが黙って壊れる**。ディレクトリ型のストレージを vzdump の保存先にしているなら、そのパスを `site/site.json` の `backup_dirs` に入れておくと、ガードが 711 未満への変更を止める。

### ルータのフィルタは「順番」で効く。並べ替えない

多くのルータ（YAMAHA RTX の `secure filter` など）は、並べた順に最初に当たったもので決まる。**特定の拒否（公開セグメント → 管理セグメントなど）は、広い pass より前に置く。** フィルタを足すときも、広い pass を最後に置く。逆順にすると、公開しているサービスから管理面に素通しになる。

### PBS の暗号化鍵は、PVE ホストの中だけにあると思わない

PBS へのバックアップをクライアント側で暗号化しているなら、鍵は PVE の `/etc/pve/priv/storage/<ストレージ名>.enc` にある。**PVE ホストが壊れたら一緒に消える。** 鍵はパスワードマネージャなどホストの外にも控える。鍵の中身もトークンの値も読まない・表示しない（`PBS_PASSWORD_FILE` と `--keyfile` でファイルから渡す）。`/etc/pve/storage.cfg` を grep するときは `encryption-key` の行を除く。

### コンテナの認証情報を写すコマンドを打たない・サブエージェントにも打たせない

次は値をそのまま出すので、自分でも打たず、サブエージェントへの依頼にも含めない（「cat しない」と指示しても、grep や行番号つきの表示で写すことがある）。

- `docker inspect`（`-f` で特定のフィールドを名指ししない形）、`docker exec … env` / `printenv`
- `docker compose config`（`--quiet` / `--services` / `--images` 以外）
- `cat .env`、compose・アプリの設定ファイル（config.php・default.yml など）・.env の `cat` / `grep` / `head` / `sed -n`
- compose の構造が要るときは `docker compose config --services` / `--images`、変数は名前だけ（`cut -d= -f1`）。本体を変えるときは docker-compose.override.yml で足して本体を開かない
- 値が要る処理（DB へのログインなど）は、コンテナの中の環境変数か標準入力で渡し、コマンドの引数に書かない

### pve-firewall を有効にするなら、NAT の内側のゲストの NIC に firewall=1 を付けない

ホストの中で NAT するブリッジ（例: vmbr1 に 10.x.x.x を置き、ホストで MASQUERADE）を使っていて、pve-firewall を有効にしている場合、そのブリッジのゲストの NIC に `firewall=1` が付いていると、そのゲストは通信できなくなることがある。有効中は br_netfilter（`bridge-nf-call-iptables=1`）で fwbr を通る NAT / SNAT の通信が戻らないため。**PVE の画面で NIC を作ると Firewall のチェックが最初から入っている。** NAT を通らないブリッジのゲストは付いたままで動く。

ファイアウォールを切り戻すときは `enable: 0` だけでは足りない。sysctl が 1 のまま残るので `sysctl -w net.bridge.bridge-nf-call-iptables=0 net.bridge.bridge-nf-call-ip6tables=0` までやる。変更前後の確認は、ゲストを 1 台ずつ**全部**対象にする。管理面を IPSET で絞るなら、PVE が自動で足すローカルのネットワーク（`pve-firewall localnet`）も許可に入ることを忘れない。

### Docker の公開ポートは ufw（INPUT）を通らない

Docker が公開したポートは DNAT されて FORWARD を通るので、ufw の規則が効かない。絞るときは DOCKER-USER チェインに規則を入れる。コンテナのネットワークに IPv6 が無いと、`[::]:<port>` は docker-proxy が INPUT で受けるので、IPv6 側は INPUT で落とす。**Docker の公開ポートを絞ったら、IPv4 と IPv6 の両方を、同じネットワークのほかのゲストから試す。**

### サービスを止めたら、つないでいるクライアントも確かめる

ストリーミング（WebSocket など）でつないでいる bot やクライアントは、相手が 1 分ほど止まると、プロセスは active のまま黙ることがある。止める作業の手順には、相手が戻ったあとにクライアントを起動し直し、`active` かどうかではなく**起動のログと実際の応答**で確かめるところまで入れる。

### mkfs / wipefs / fdisk / parted はガードが無条件に止める

解除できない。手順に含まれるときは、ユーザーに `!` プレフィックスで手で実行してもらう。

### ハードウェア RAID の配下のディスクは smartd から見えないことが多い

MegaRAID などの配下のディスクは、OS の smartd が見ていないことがある。SMART の話が出たら、この前提を疑い、コントローラの道具（`storcli64` など）で見る。

### MegaRAID の時刻は UTC のことがある。storcli64 は PATH にないことが多い

コントローラの時計（`storcli64 /c0 show time`）が **UTC** なら、スケジュールの開始時刻もイベントログの時刻も UTC で読む。日本時間で指定したいときは 9 時間引く。コマンドは `/opt/MegaRAID/storcli/storcli64` のようにフルパスで呼ぶ。VD が Fast initialization のままだと、手動の CC は `start cc` では `VD not Initialized` で断られ、`start cc force` が要る（データは書き換えない）。**`start init` は初期化でありデータが消える。CC の代わりに使わない。**（ガードが止める）

### qm guest exec は時間切れで戻ってもゲストのプロセスが残る

`timeout reached, returning pid` で戻ったら、ゲストに残ったプロセスを `pgrep -a` で確かめる。重い処理（`grep -r` など）を投げる前に、範囲を絞る。

### ssh 越しの `pkill -f` は自分のシェルも殺す

`pkill -f <パターン>` は、そのパターンを引数に含む ssh のリモートシェル自身にも当たる。後片付けが黙って止まる。PID を確かめて `kill` する。

### pve-cluster の更新中は SSH を連打しない

更新中は sshd が一時的に応答しなくなり、短時間に何度もつなぐと OpenSSH の PerSourcePenalties で締め出されることがある。疎通は ICMP ではなく TCP で、間を空けて見る。

### リモートからのネットワーク変更は「自動で戻す予約」を先に入れ、最後に残り 0 を確かめる

切断に備えて、一定時間後に元へ戻す予約（at・systemd-run・ルータの schedule など）を先に入れる。うまくいったら予約を消し、**残っている予約が 0 件なのを確かめる**。古い予約が残ると、あとでやり直した変更を勝手に戻す。

## 作業のしかた

- **Plan モードで始める。** 調査は読み取りだけで済ませ、変更の必要が見えたら提案する。
- **調査の出力がかさばるときは `pve-inspector` サブエージェントに投げる。** `journalctl` や `show config` の全文をこの会話に持ち込まない。
- **台帳の更新だけを任せたいときは `ledger-updater` サブエージェント。**
- **Notion への書き込み（`notion-create-pages` / `notion-update-page`）は allow にしてある。** 承認の代わりに、`.claude/hooks/notion-secret-guard.sh` が中身の鍵・トークン・パスワードの形を止める。止まったら値を伏せて書き直す（保管場所の名前だけを書く）。形を足すときは `tests/notion-secret-run.sh` に試験も足す。削除・移動・データベースの形の変更は承認のまま
- **本番に投入するコマンドは、ユーザーに提示する前に `change-reviewer` サブエージェントに通す。** 既知の罠と切り戻しの抜けを別の目で見るため。
- **脆弱性やリリースの Web 調査がかさばるときは `advisory-scout` サブエージェント。** 検索結果の全文をこの会話に持ち込まない。
- 手順が決まっている作業はスキルを使う。初期設定 `/setup`、障害 `/triage`、振り返り `/postmortem`、更新 `/pve-update`、ゲスト内の更新 `/guest-update`、ゲストの新規作成 `/new-guest`、リストア試験 `/restore-drill`、月次点検 `/monthly-check`、定期点検に項目を足す `/health-check-add`、ファームウェア確認 `/firmware-check`、ソフトの脆弱性確認 `/vuln-watch`、台帳の突き合わせ `/ledger-audit`、全体の棚卸し `/inventory`、期日の確認 `/due-check`、「一部課題あり」の作業ログの見直し `/followup-review`、解説ドキュメント `/write-up`、ネットワーク構成図の描き直し `/network-diagram`、ラック図のレイアウトの push `/rack-push`。ルータが YAMAHA RTX なら、RTX の変更 `/rtx-change`、RTX の config の控え `/rtx-backup`
- **ラックと配線のシミュレータは `apps/rack/index.html`。** 物理の置き場所・寸法・消費電力は台帳に無いので、アプリの中の配置は例。アプリで試した結果を、実機の変更の根拠にするときは、実機で確かめてから
- **本番に投入するコマンドを作るときは effort を下げない。** 節約は調査と整形で稼ぐ。
- **コマンドの引数や設定は context7 で公式ドキュメントを確かめる。** PVE は `/proxmox/pve-docs`、PBS は `/websites/pbs_proxmox`。問い合わせは外部に送られるので、ホスト名・IP・設定の中身を入れない。既知の罠はドキュメントより優先する
- **変更の前後の確認は、項目ごとに PASS / FAIL / BASELINE / SKIPPED で書く**。FAIL は今回の変更で出た失敗。BASELINE は変更の前に取った基準でも同じ失敗があり、今回とは関係ないと確かめたもの（前後の値を並べる。確かめていなければ FAIL）。SKIPPED はやらなかった確認で、理由を書く。1 つが FAIL でも、ほかの確認は最後まで流して全部集める。BASELINE を PASS と書かない。作業ログの結果は、FAIL が残れば「一部課題あり」（切り戻したら「失敗・切戻し」）、BASELINE だけなら「成功」にして、学びの欄に BASELINE の項目を書く（TODO・未確認のことに無ければ足す）
- **公開のリポジトリにコミットするときは、セッションの URL（`Claude-Session:` の行）を付けない。** 誰にでも見えるため。`Co-Authored-By: Claude …` の行は残す。公開かどうかは `gh repo view <owner/name> --json visibility` で見る
- **同じ決まりを何か所にも書かない。正本を 1 つ決め、ほかは参照にする。** 罠の経緯（いつ何が起きたか）の正本は作業ログの「学び」。守り方の正本は、どの作業でも当たるものはこの CLAUDE.md か `site/SITE.md` の「既知の罠」、特定の作業だけで当たるものはそのスキルの表（`/guest-update` の `references/traps.md` など）。スキル・memory・エージェントの本文に書くときは、1 行の要約と正本の場所だけにする。`change-reviewer` は一覧を書き写さず、毎回原本を読む形にしてある

### 新しい罠を見つけたら

1. 経緯を作業ログの「学び」に書く（正本）
2. この環境だけの罠なら `site/SITE.md` の「環境固有の罠」に、守り方を短く足す
3. 機械的に止めたいものは `/postmortem` の提案に従い、ガード（`.claude/hooks/guard.sh`）か監視に入れる

### 留守番モード

ユーザーが手を離せないときに、ガードや ask のルールが出す確認を、別の Claude（審査役）が代わりに受ける運用。仕組みは `.claude/hooks/autopilot-lib.sh`（PermissionRequest フック）、試験は `bash .claude/hooks/tests/autopilot-run.sh`。

1. **計画を書く**: `autopilot-plans/TEMPLATE.md` を写し、目的・対象（ホスト・VMID）・手順・切り戻し・確認を書く。本番のコマンドを含むので `change-reviewer` に通してから、ユーザーに見せる。審査役は**計画に書いてあることだけ**を根拠に通すので、対象と切り戻しを具体的に書く
2. **ユーザーが入れる**: `! bash .claude/autopilot/on.sh 2h autopilot-plans/<名前>.md`（上限 8 時間）。**Claude は入れない・延ばさない**（ガードと `Edit(/.claude/state/**)` の deny が止める）。止めるのは `bash .claude/autopilot/off.sh`（Claude が打ってよい）
3. **進める**: 確認の画面が出る場面で、審査役（`claude -p`、Read / Grep / Glob だけ、フックなし）が計画・この CLAUDE.md・`site/SITE.md`・スキルの罠を読んで「通す / 保留」を決める
4. **保留が返ったら**: コマンドは実行されていない。PushNotification でユーザーに知らせ、切り戻せる所で止まって待つ。**言い換えてやり直さない**。保留が 3 回で、以後は全部保留になる
5. **終わったら**: `off.sh` で止め、作業ログに「留守番モードで実施」と書き、`.claude/state/autopilot.log` の保留の一覧を学びの欄か TODO に移す

- **変わらないもの**: ガードの block（rm -rf・destroy・mkfs など）と settings.json の deny は、留守番中も止まる。読むだけの ssh は今までどおり確認なしで通る
- **必ず保留にするもの**は `.claude/autopilot/never.txt`。認証情報を写しうるコマンドはいつでも。ネットワーク・ホストの再起動・ストレージなどを必ず保留にしたいときは、その行の `#` を外す
- **入れたあとに変わると止まる**: 計画、この CLAUDE.md、`site/SITE.md`、settings.json、ガード、留守番モードの仕組みのファイルのハッシュを on.sh が控え、毎回比べる。留守番中にこれらを直したら、全部保留になる
- **弱点**: 審査役と作業役は同じ系統のモデルなので、同じ見落としをしうる。状態ファイル・記録・仕組みのファイルは作業役と同じ利用者のものなので、ガード（文字列の照合）と deny が止めるのは、うっかりの書き換えまで。シェルを持つ作業役が本気で回り込むのは止めきれない。記録（`autopilot.log`）を戻ってから読む

## 実行環境と SSH

実機を触るセッションは **手元の端末**（自宅サーバに届く Windows / Mac / Linux）で動かす。claude.ai/code のクラウドセッションは別物で、自宅サーバには届かない（下の「クラウドセッションの場合」）。端末ごとの届く範囲は `site/SITE.md` の「手元の端末」に書く。どの端末かは `hostname` で確かめる。

### ssh の呼び方

| 端末 | ssh | 理由 |
|---|---|---|
| Windows（Git Bash） | **`/c/Windows/System32/OpenSSH/ssh.exe` をフルパスで** | Git Bash 同梱の ssh は Windows の ssh-agent と連携せず、パスフレーズを聞いてきてセッションが止まる |
| Mac / Linux | `/usr/bin/ssh` をフルパスで | ガードと settings.json の書き方をそろえるため |

以下の例は Windows の形で書く。Mac / Linux では読み替える。

```
/c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 pve1 <コマンド>
```

- 接続先は `~/.ssh/config` に定義した別名を使う（IP を直書きしない）。別名の一覧は `site/SITE.md`
- `-o BatchMode=yes -o ConnectTimeout=10` を付ける（パスフレーズ待ちや応答なしで止まらないように）
- 秘密鍵は読めない設定になっている（settings.json の deny）。読もうとしないこと

### ssh のコマンド行の書き方（ガードが止める）

- **ssh を変数・alias・関数に入れない**（`P="…ssh.exe pve1"; $P …` は止まる）。呼び出しの行に ssh が見えないと、ガードの検査が働かない。コマンドの位置の `$X` / `$(…)` / `` `…` `` / `$'…'` / グロブ / `eval` も、ssh に限らず止まる
- **ssh の接続先と引数に、変数・コマンド置換を書かない**（`ssh.exe pve1 pct config $id` は止まる）。値をそのまま書き、for で回さず 1 つずつ別の呼び出しにする
- ssh のオプションは許可したものだけ（一覧は `.claude/hooks/guard-tree.jq` の `SSH_FLAGS_OK` / `SSH_O_OK`）。`ProxyCommand`、`-F`、`-i`、`-J`、転送は止まる
- ssh に標準入力を渡すのは `< リテラルの絶対パス`（通常のファイル）か、区切りをクォートしたヒアドキュメント（`<<'EOF'`）だけ。`| ssh …`、`<( … )`、相対パス、`{ …; } < file`、同じ行で書き換えたファイルは止まる。`while … done < file` の中の ssh は `-n` を付ける
- ssh を別のコマンド越しに動かすのは `timeout` / `nohup` / `env` / `sudo` / `time` / `winpty` と `bash -c '…'` まで
- **ssh の引数のクォートの中に `|` `;` `&` `` ` `` `$(` `<` `>` 改行を書かない**。ssh を越えるとクォートは外れ、リモートのシェルで解釈される。`grep -E 'a|b'` もリモートではパイプになり、`grep -E a` が `/` を再帰で読み続けて CPU を使い切ることがある
- フィルタはローカル側（`ssh.exe pve1 <コマンド> | grep …`）で。複数のコマンドは 1 つずつ別の ssh に分ける
- 正規表現などが要るものは、スクリプトを Write でファイルにし、**リテラルの絶対パス**で `… qm guest exec <vmid> --pass-stdin 1 -- bash -s < /c/…/xxx.sh` と渡す。ガードはそのファイルを読んで中身を検査する
- 破壊的な操作（`rm -rf`、`qm destroy`、`mkfs` など）の検査は、コマンドの全文を見る。コミットメッセージや echo やヒアドキュメントの中に書いても止まるので、`git commit -F ファイル` で書き、スクリプトはファイルにしてから動かす
- **読むだけの ssh は、ガードが許可を返す。** 行の中の呼び出しが全部「`site/site.json` の接続先への読むだけの ssh」か「ローカルの絞り込み（grep / jq / head など）」で、ファイルへの書き出しや標準入力のスクリプトが無いときだけ。一覧は `.claude/hooks/guard-tree.jq` の `ro_cmd` / `local_ro`。当たらない ssh には、ガードが確認（ask）を返す。**settings.json の ask に ssh の広いルールを足さない**（ask はフックの許可に勝ち、読むだけの ssh まで毎回確認になる）
  - **ssh の行に、手元のコマンドを混ぜない。** 許可は行の中の呼び出し全部が当たったときだけ。手元の側に置けるのは絞り込み（grep・jq・head・cut など）と `date '+…'` だけ
  - 読むだけの形が確認になったら、言い換えて回避しない。`ro_cmd` / `local_ro` に足すかをユーザーに聞く（足したら `tests/cases.txt` の N 節に試験も足す）
- **ガードは `jq` と `shfmt` が要る。** 無い・壊れている・構文を解析できないときは、Bash が全部止まる。「shfmt が見つからず…」と出たら、ユーザーに入れてもらう（Windows: `! winget install --id mvdan.shfmt --exact`、Mac: `! brew install shfmt`）。ガードを直したら `bash .claude/hooks/tests/run.sh` を流す

### Windows（Git Bash）の罠

- `MSYS_NO_PATHCONV=1` にしてあるので、ネイティブの exe（git・jq・python など）に `/c/…` を渡すと `C:\c\…` と解釈される。`C:/…` か相対パスで渡す
- Windows の jq は行末に CR を出す。比べる前に `tr -d '\r'`
- Git Bash の `date` は TZ を無視することがある。日本時間への変換はホスト側の `date` で行う
- git の `core.sshCommand` は Windows 形式（`C:/Windows/System32/OpenSSH/ssh.exe`）で書く

### クラウドセッションの場合（claude.ai/code）

`uname` が Linux で、手元の ssh の鍵も別名も無ければクラウドのコンテナで動いている。**この場合は自宅サーバに届かない。**

- 自宅のホストに SSH しようとしない。`pve-inspector` と `/triage` の調査部分も動かない
- 届かせるために、秘密鍵や VPN の auth key をクラウド環境（環境変数・セットアップスクリプト）に入れない
- できるのは、このリポジトリの編集・コミット・push、Notion などコネクタ経由の台帳操作、手順とコマンドの下書きまで
- ガードはクラウドでも動くが、`jq` と `shfmt` が要る。無ければ環境のセットアップスクリプトで入れてもらう。ガードを外して回避しない
- **クラウドの clone では、認証情報のコミット止め（`.githooks/pre-commit`）が効いていないことがある。** コミットの前に `git config core.hooksPath` を見て、空なら `git config core.hooksPath .githooks` を打つ
- **台帳と実態の突き合わせはできない。** 実機の値を推測で台帳に書かない
- 下書きしたコマンドは「未実行」と明記して渡す。実行と結果確認、作業ログの記入は手元の端末のセッションで行う
