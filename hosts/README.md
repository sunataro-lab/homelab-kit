# hosts/ — 実機に置いたファイルの控え

実機に手で置いたファイル（点検スクリプト、systemd のユニット、ファイアウォールの設定など）を、**ホストの別名のフォルダの下に、実機と同じパス**で控えておく。作り直すとき・見直すときの元にする。

```
hosts/
└─ pve1/                                   ← site/SITE.md の別名
   ├─ usr/local/sbin/homelab-health
   └─ etc/systemd/system/homelab-health.{service,timer}
```

**正は実機**。実機を直したら、ここも同じ内容に直してコミットする（逆に、ここだけ直しても実機には反映されない）。

**秘密（トークン、鍵、URL、パスワード）は入れない。** ファイルの中からは、実機にある別のファイル（600 の鍵ファイルなど）を参照するだけにする。実機にだけある秘密は、下の表の「ここに置かないもの」に**場所と用途だけ**書く。

このフォルダは、公開のリポジトリから写したときは空。自分の private のリポジトリで使うなら、`.gitignore` の `hosts/*` の行を外す（環境の詳細が入るので、公開のリポジトリには push しない）。

ひな形は `templates/`（例: `templates/pve/` の定期点検 homelab-health）。写して自分の環境に合わせてから、ここに控える。

## 控えているもの

| ホスト | パス | 何か | 入れた日 |
|---|---|---|---|
| （例）pve1 | `usr/local/sbin/homelab-health` | 定期点検。異常があれば root 宛てにメール | |

## ここに置かないもの（実機にだけある秘密）

| ホスト | パス | 何か |
|---|---|---|
| （例）pve1 | `/etc/homelab-health/ping-url` | 外部の生存確認サービスの URL（600 root） |

## 置き方（例: 点検スクリプト）

ガードが ssh のクォートの中の `&&` と、`<` の相対パスを止めるので、1 コマンドずつ別の ssh にし、パスは絶対パスで書く:

```bash
# 1. 退避（初めて置くときは不要）
/c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 pve1 cp -p /usr/local/sbin/homelab-health /usr/local/sbin/homelab-health.bak-<年月日>
# 2. 置く（既存のファイルに上書きするので、権限と持ち主はそのまま残る。初めてなら、置いたあと chmod 755）
/c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 pve1 tee /usr/local/sbin/homelab-health < /c/Users/<you>/homelab/hosts/pve1/usr/local/sbin/homelab-health > /dev/null
# 3. 控えと同じかを確かめる（手元の sha256sum と比べる）。権限も見る
/c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 pve1 sha256sum /usr/local/sbin/homelab-health
/c/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes -o ConnectTimeout=10 pve1 stat -c %a /usr/local/sbin/homelab-health
# 切り戻し: cp -p で .bak-<年月日> を戻す
```

置く前に、ホストの `/tmp` に置いて `bash /tmp/<名前> --dry-run` で試し、試したら消す。ユニットを置いたら `systemctl daemon-reload`、timer は `systemctl enable --now <名前>.timer`。実機の変更なので、計画を `change-reviewer` に通し、ユーザーの確認を取ってから行う。
