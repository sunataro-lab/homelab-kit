# diagrams/ — ネットワーク構成図

台帳（Notion）から作った写しを、図にするためのファイル置き場。**正は Notion の台帳**で、ここは写し。作り直すときは Claude Code で `/network-diagram`。

| ファイル | 中身 | git |
|---|---|---|
| `network.json` | 構成のデータ（下の書式） | 入れる |
| `render_network.py` | `network.json` → `network.svg` / `network.html`（Python 3 の標準ライブラリだけ） | 入れる |
| `to_png.js` | `network.svg` → `network.png`（Node.js と Playwright が要る） | 入れる |
| `test_html.js` | `network.html` の試験（Playwright。なぞったときの強調と、上の帯の高さが変わらないこと） | 入れる |
| `network.svg` | 静止画。GitHub でも見られる | 入れる |
| `network.html` | SVG に「なぞると強調」「拡大・縮小」を付けたもの。Notion に埋め込む | 入れない |
| `network.png` | Notion に貼る画像（2 倍） | 入れない |

```bash
python3 diagrams/render_network.py
```

```bash
node diagrams/to_png.js
```

載せ先: Notion「ネットワーク構成図（自動生成）」（「🖥️ 自宅鯖」ページの下。無ければ `/network-diagram` の最初に作る）

リポジトリの `network.json` は架空の構成の**見本**。最初の `/network-diagram` で自分の台帳から作り直す

## network.json の書式（`"schema": "homelab-network/1"`）

認証情報は書かない。分からない値は空にして `unknowns` に回す。

### 全体

| キー | 意味 |
|---|---|
| `title` / `generated_at` / `generated_by` | 題、作った日、どこで何から作ったか（実機と突き合わせたかも書く） |
| `sources[]` | `{name, url, checked}`。読んだ台帳と確かめた日 |
| `zones[]` | ネットワークの区画（下） |
| `nodes[]` | 機器・ゲスト（下） |
| `links[]` | ノードどうしの、`uplink` で表せないつながり（WAN、トンネル、VPN）。`{from, to, toPort?, kind, speed?, label?}` |
| `policies[]` | フィルタ。`{order, id, from, to, action: pass/reject, note?}`。`from` のゾーンの列に、`order` の順で描く |
| `policyNotes[]` / `unknowns[]` | 図の下の注記。`unknowns` は Notion の「未確認のこと」と同じ文にする |

### zones[]

| キー | 意味 |
|---|---|
| `id` / `name` | `vlan1` など / 表示名 |
| `kind` | 色を決める。`lan`（青）/ `dmz`（橙）/ `mgmt`（緑）/ `internal`（紫、ホスト内 NAT）/ `isolated`（青緑、ホストの中だけで外へ出ない）/ `wan`（灰）/ `external` / `overlay` |
| `column` | 列の番号（0 から、左から）。これがあるゾーンだけ列になる |
| `vlan` / `subnet` / `gateway` / `dhcp` / `dns` / `ports` | 列の見出しに出す |
| `host` | ホスト内のネットワーク（vmbr1 など）のとき、そのホストの id |
| `egress` | ホスト内のネットワークのとき、外への出方（例: 「外へは vmbr0 から MASQUERADE」「外へは出ない」）。ブリッジの右上に出す |
| `notes[]` | 見出しの下に出す一言 |

### nodes[]

| キー | 意味 |
|---|---|
| `id` / `name` / `type` | `type` は `router` `switch` `ap` `pc` `server` `hypervisor` `vm` `lxc` `clients` `cloud` |
| `zone` / `ip` / `sub` / `status` | `status` が `stopped` なら薄く点線で描く |
| `tier` | `external`（一番上の段）/ `wan` / `core`（ルータ） |
| `uplink` | 物理機器の上流。`{to, port?, speed?}`。`port` がルータのポート名に無ければ「どのポートか未確認」として点線で描く |
| `vmid` / `host` / `bridge` | ゲストのとき。`host` はハイパーバイザの id、`bridge` は `vmbr0` など（1 本目の NIC） |
| `nets[]` | ゲストの 2 本目以降の NIC。`{bridge, ip, nic?}`。そのブリッジにも写しのカードを描く（なぞると本体と一緒に強調） |
| `tunnel` / `tailnet` / `tailnetNote` | `cloudflare` / Tailscale のノードか / Tailscale の欄に出す補足 |
| `advertises` | subnet router が広告している経路（CIDR の一覧）。Tailscale をなぞったとき、この中の機器を「tailnet から届く」として強調する |
| `interfaces[]` / `ports[]` | ルータのとき。`ports[]` は `{name, zone?, free?}` で、左から順に並べる |
| `nics[]` / `bridges[]` | ハイパーバイザのとき。`nics[]` は `{name, to?, port?, bridge?, speed?, unused?}`、`bridges[]` は `{name, zone, ip, sub}` |
| `hw` | ハイパーバイザとサーバの形（任意）。`{form, slots, bmc}`。form はハイパーバイザなら tower / rackserver / pc / minipc、サーバなら minipc / nas / pc / tower / rackserver。ラック図の取り込みだけが使う |
| `ledger` | 構成台帳の行の URL |
| `rack` | （任意）ラック図のアプリ用の物理情報。`{u, uHeight, depth}` など。今は使っていない |

### 描き方（render_network.py）

- 上から「外（インターネット・Cloudflare・Tailscale）→ WAN の上位機器 → ルータ → ゾーンごとの列」
- ルータのポートから降りる線は、ポートが右にあるものほど深い通り道を通る（線どうしが交差しないように）
- ハイパーバイザは、ブリッジが属する列にまたがる箱として描く。列の無いゾーンのブリッジ（vmbr1 など）は、またがる列の右端に入れる
- ハイパーバイザがまたがらない列が短いときは、空いたところに注記を置く
- フィルタ（`policies`）は、設定している場所であるルータの欄に、入口ごとに評価の順で書く。列の見出しには件数だけを書く
- HTML の上の帯は高さを固定する（説明の長さで帯の高さが変わると、図が上下に動いて、なぞる先が変わり続ける）
