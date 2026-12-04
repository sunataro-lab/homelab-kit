#!/usr/bin/env python3
"""自宅鯖のネットワーク構成図を network.json から描く（/network-diagram で使う）。

使い方:
    python3 diagrams/render_network.py [diagrams/network.json] [出力先フォルダ]

出力:
    network.svg   … 静止画（Notion の画像、PNG の元）
    network.html  … SVG に、なぞると関係する線と機器を強調する動きを付けたもの（Notion に埋め込む）

標準ライブラリだけで動く。配置は「インターネット → 上位機器 → ルータ → VLAN ごとの列」の段組みで、
ハイパーバイザはブリッジの属する列にまたがる箱として描く。
"""
import html
import json
import pathlib
import sys

FONT = "'IPAGothic','Noto Sans JP','Hiragino Sans','Yu Gothic UI','Meiryo',sans-serif"
MONO = "'DejaVu Sans Mono','Consolas','Menlo',monospace"

COLOR_NAME = {"#2563eb": "青", "#ea580c": "橙", "#16a34a": "緑", "#7c3aed": "紫", "#0d9488": "青緑",
              "#64748b": "灰", "#0284c7": "水色", "#1f2937": "黒"}


def legend_colors(data):
    """凡例の色の説明を、network.json のゾーンから作る（ゾーンの名前を固定で書かない）"""
    out = []
    for z in data.get("zones", []):
        if z.get("kind") in ("external", "overlay"):
            continue
        name = COLOR_NAME.get(ZONE_COLOR.get(z.get("kind"), ("#94a3b8",))[0], "灰")
        out.append(f"{name} = {z.get('name', z.get('id'))}")
    return " / ".join(out)


# ゾーンの種類ごとの色（線・濃い色、背景・薄い色）
ZONE_COLOR = {
    "lan": ("#2563eb", "#eff6ff"),
    "dmz": ("#ea580c", "#fff7ed"),
    "mgmt": ("#16a34a", "#f0fdf4"),
    "internal": ("#7c3aed", "#f5f3ff"),
    "isolated": ("#0d9488", "#f0fdfa"),
    "wan": ("#64748b", "#f8fafc"),
    "external": ("#0284c7", "#f0f9ff"),
    "overlay": ("#1f2937", "#f3f4f6"),
}
TYPE_BADGE = {
    "router": "RT", "switch": "SW", "ap": "AP", "pc": "PC", "server": "SV", "hypervisor": "PVE",
    "vm": "VM", "lxc": "CT", "clients": "…", "cloud": "☁",
}
W = 1680
M = 24
GAP = 24


def tw(s, size):
    """文字列のおおよその幅（px）。全角は 1 文字ぶん、半角は 0.58 文字ぶんで数える。"""
    return sum(size * (1.0 if ord(c) > 0x2E7F else 0.58) for c in str(s))


def esc(s):
    return html.escape(str(s), quote=True)


class Svg:
    def __init__(self):
        self.parts = []

    def add(self, s):
        self.parts.append(s)

    def rect(self, x, y, w, h, fill="#fff", stroke="#cbd5e1", rx=8, sw=1, dash=None, extra=""):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" fill="{fill}" '
                 f'stroke="{stroke}" stroke-width="{sw}"{d} {extra}/>')

    def text(self, x, y, s, size=12, fill="#0f172a", weight="normal", anchor="start", font=FONT, extra=""):
        self.add(f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" font-weight="{weight}" '
                 f'text-anchor="{anchor}" font-family="{font}" {extra}>{esc(s)}</text>')


def zone_of(data, zid):
    for z in data["zones"]:
        if z["id"] == zid:
            return z
    return None


def colors(data, zid):
    z = zone_of(data, zid)
    return ZONE_COLOR.get(z["kind"] if z else "wan", ZONE_COLOR["wan"])


def chips_of(node):
    chips = []
    if node.get("status") == "stopped":
        chips.append(("停止中", "#94a3b8"))
    if node.get("tunnel") == "cloudflare":
        chips.append(("Cloudflare Tunnel", "#f38020"))
    if node.get("tailnet"):
        chips.append(("Tailscale", "#1f2937"))
    return chips


def card_h(node):
    """カードの高さ。説明（sub）と札の両方があるときだけ 1 行ぶん高くする。"""
    return 82 if (node.get("sub") and chips_of(node)) else 64


def card(svg, node, x, y, w, color, h=None):
    """機器のカード。停止中は薄く、点線の枠にする。VMID は右上、札は 3 行目（説明があれば 4 行目）。"""
    h = h or card_h(node)
    stopped = node.get("status") == "stopped"
    op = ' opacity="0.55"' if stopped else ""
    svg.add(f'<g class="node" data-id="{esc(node["id"])}"{op}>')
    svg.add(f'<title>{esc(node["name"])}</title>')
    svg.rect(x, y, w, h, fill="#ffffff", stroke=color, sw=1.6, dash="5 4" if stopped else None)
    badge = TYPE_BADGE.get(node["type"], "?")
    svg.add(f'<circle cx="{x + 24:.1f}" cy="{y + 32:.1f}" r="15" fill="{color}"/>')
    svg.text(x + 24, y + 36.5, badge, size=11 if len(badge) < 3 else 9, fill="#fff", weight="bold", anchor="middle")
    right = 8
    if node.get("vmid"):
        vid = str(node["vmid"])
        svg.text(x + w - 10, y + 21, vid, size=11, fill="#64748b", anchor="end", font=MONO)
        right += tw(vid, 11) + 8
    title = node["name"]
    avail = w - 46 - right
    size = 13.5
    while size > 10.5 and tw(title, size) > avail:
        size -= 0.5
    svg.text(x + 46, y + 22, title, size=size, weight="bold")
    line_y = y + 39
    if node.get("ip"):
        svg.text(x + 46, line_y, node["ip"], size=11.5, fill="#334155", font=MONO)
        line_y += 16
    if node.get("sub"):
        # 説明はカードの幅に収める（縮めても入らなければ末尾を「…」にする。全文は HTML でなぞると上の帯に出る）
        sub, ssize = node["sub"], 10.5
        avail_sub = w - 46 - 10
        while ssize > 9.5 and tw(sub, ssize) > avail_sub:
            ssize -= 0.5
        if tw(sub, ssize) > avail_sub:
            while sub and tw(sub + "…", ssize) > avail_sub:
                sub = sub[:-1]
            sub += "…"
        svg.text(x + 46, line_y, sub, size=ssize, fill="#64748b")
        line_y += 16
    cx = x + 46
    for label, c in chips_of(node):
        cw = tw(label, 9.5) + 14
        svg.rect(cx, line_y - 11, cw, 16, fill=c, stroke=c, rx=8)
        svg.text(cx + cw / 2, line_y + 0.5, label, size=9.5, fill="#fff", anchor="middle")
        cx += cw + 4
    svg.add("</g>")
    return (x, y, w, h)


def link(svg, pts, color, a, b, dash=None, width=2.2, label=None, label_seg=None):
    """折れ線。data-a / data-b で両端の機器を持つ（HTML で強調に使う）。
    札は label_seg 番目の区間（指定がなければいちばん長い区間）の真ん中に置く。"""
    d = f"M{pts[0][0]:.1f},{pts[0][1]:.1f}"
    for p in pts[1:]:
        d += f" L{p[0]:.1f},{p[1]:.1f}"
    da = f' stroke-dasharray="{dash}"' if dash else ""
    svg.add(f'<path class="link" data-a="{esc(a)}" data-b="{esc(b)}" d="{d}" fill="none" stroke="{color}" '
            f'stroke-width="{width}" stroke-linejoin="round" stroke-linecap="round"{da}/>')
    if label:
        segs = [(abs(q[0] - p[0]) + abs(q[1] - p[1]), p, q) for p, q in zip(pts, pts[1:])]
        _, p, q = segs[label_seg] if label_seg is not None else max(segs, key=lambda t: t[0])
        lx, ly = (p[0] + q[0]) / 2, (p[1] + q[1]) / 2
        lw = tw(label, 10) + 12
        svg.add(f'<g class="link-label" data-a="{esc(a)}" data-b="{esc(b)}">')
        svg.rect(lx - lw / 2, ly - 8, lw, 16, fill="#ffffff", stroke=color, rx=8, sw=1)
        svg.text(lx, ly + 3.5, label, size=10, fill=color, anchor="middle", font=MONO)
        svg.add("</g>")


def cloud(svg, node, x, y, w, color, lines):
    h = 56 + 14 * max(0, len(lines) - 1)
    svg.add(f'<g class="node" data-id="{esc(node["id"])}">')
    svg.add(f'<title>{esc(node["name"])}</title>')
    svg.rect(x, y, w, h, fill="#ffffff", stroke=color, sw=1.6, rx=28)
    svg.text(x + 22, y + 24, "☁", size=18, fill=color)
    svg.text(x + 46, y + 23, node["name"], size=14, weight="bold")
    for i, line in enumerate(lines):
        svg.text(x + 46, y + 41 + 14 * i, line, size=10.5, fill="#475569")
    svg.add("</g>")
    return (x, y, w, h)


def wrap(line, width, size):
    """箱の幅に合わせて折り返す（2 行目以降は全角空白で字下げ）。英数字の語の途中では切らない。"""
    import re
    out, cur = [], ""
    for tok in re.findall(r"[A-Za-z0-9_./:=+\-]+|.", line):
        if cur.strip() and tw(cur + tok, size) > width:
            out.append(cur)
            cur = "　" + tok.lstrip()
        else:
            cur += tok
    out.append(cur)
    return out


def render(data):
    svg = Svg()
    nodes = {n["id"]: n for n in data["nodes"]}
    cols = sorted([z for z in data["zones"] if "column" in z], key=lambda z: z["column"])
    ncol = len(cols)
    colw = (W - 2 * M - GAP * (ncol - 1)) / ncol
    colx = {z["id"]: M + i * (colw + GAP) for i, z in enumerate(cols)}
    # 中心のルータ（type が router で tier が core のもの）。VLAN の欄とフィルタを描く
    core = next((n["id"] for n in data["nodes"] if n.get("type") == "router" and n.get("tier") == "core"), None)
    rtx = nodes.get(core) if core else None

    # ---- 見出し ----
    svg.text(M, 34, data.get("title", "ネットワーク構成図"), size=22, weight="bold")
    # 2 行目: 作成日とどこで作ったか。3 行目から: 出典（幅で折り返す）
    svg.text(M, 56, f'作成 {data.get("generated_at", "?")}　' + data.get("generated_by", ""), size=11, fill="#64748b")
    svg.text(W - M, 34, "台帳が正。この図は台帳から作った写し（/network-diagram で作り直す）", size=11, fill="#64748b", anchor="end")
    src = wrap("出典: " + "、".join(s_["name"] for s_ in data.get("sources", [])), W - 2 * M, 10.5)
    for i, line in enumerate(src):
        svg.text(M, 73 + 15 * i, line, size=10.5, fill="#94a3b8")
    y0 = 73 + 15 * len(src) + 8
    boxes = {}
    tun_members = [n for n in data["nodes"] if n.get("tunnel")]
    ts_members = [n for n in data["nodes"] if n.get("tailnet")]
    for n in [n for n in data["nodes"] if n.get("tier") == "external"]:
        if n["id"] == "internet":
            boxes[n["id"]] = cloud(svg, n, M, y0, 300, ZONE_COLOR["external"][0], ["上位機器を経由して出る"])
        elif n["id"] == "cloudflare":
            lines = [n.get("sub", "")] + [f'← {m["name"]}（{m.get("vmid", "")}）が外向きに接続' for m in tun_members]
            boxes[n["id"]] = cloud(svg, n, M + 330, y0, 380, "#f38020", lines)
        elif n["id"] == "tailscale":
            lines = [n.get("sub", "")] + [m["name"] + (f'（{m["tailnetNote"]}）' if m.get("tailnetNote") else "")
                                          for m in ts_members] + ([n["others"]] if n.get("others") else [])
            boxes[n["id"]] = cloud(svg, n, W - M - 540, y0, 540, "#1f2937", lines)

    # ---- 2 段目: WAN ----
    up = nodes.get("upstream")
    wz = zone_of(data, "wan")
    y1 = y0 + 112
    wc = ZONE_COLOR["wan"]
    if up:
        boxes["upstream"] = card(svg, up, M, y1, 300, wc[0])
        if wz:
            svg.text(M + 320, y1 + 22, f'WAN {wz.get("subnet", "")}（上位 {wz.get("gateway", "")}）', size=11.5, fill="#334155")
            for i, note in enumerate(wz.get("notes", [])):
                svg.text(M + 320, y1 + 40 + 15 * i, "・" + note, size=11, fill="#64748b")
        ib = boxes.get("internet")
        if ib:
            link(svg, [(M + 150, ib[1] + ib[3]), (M + 150, y1)], wc[0], "internet", "upstream")

    # ---- 3 段目: ルータ（ポートを VLAN の色で塗る。入口のフィルタもここに書く） ----
    def pol_of(zid):
        return sorted([p for p in data.get("policies", []) if p["from"] == zid], key=lambda p: p["order"])

    def pol_text(p):
        dst = "すべて" if p["to"] == "*" else (zone_of(data, p["to"]) or {}).get("name", p["to"])
        act = "通す" if p["action"] == "pass" else "止める"
        return f'{p["order"]}. {p["id"]}', act, f'→ {dst}', p.get("note", "")

    y2 = y1 + 106
    rh = 132
    port_pos = {}
    if rtx:
        rw = W - 2 * M
        ports = rtx.get("ports", [])
        pw, ph, pg = 76, 30, 8
        px0 = W - M - 16 - len(ports) * (pw + pg) + pg
        # フィルタの欄: ポートの列の左。ルールが長ければメモを次の行へ回す
        fx0, fy0 = M + 52, y2 + 94
        f_w = px0 - 28 - fx0
        f_groups = []
        for z in cols:
            pol = pol_of(z["id"])
            if not pol:
                continue
            rows = []
            for pr in pol:
                head, act, dst, note = pol_text(pr)
                one = f"{head}　○ {act} {dst}　{note}"
                rows.append((pr, head, act, dst, note, tw(one, 10.5) + 30 > f_w))
            f_groups.append((z, pol, rows))
        f_h = sum(42 + sum(32 if r[5] else 16 for r in rows) + 12 for _, _, rows in f_groups)
        if f_groups:
            rh = max(rh, 94 + f_h + 14)
        svg.add(f'<g class="node" data-id="{esc(core)}">')
        svg.add(f'<title>{esc(rtx["name"])}</title>')
        svg.rect(M, y2, rw, rh, fill="#ffffff", stroke="#0f172a", sw=1.8)
        svg.add(f'<circle cx="{M + 26}" cy="{y2 + 30}" r="16" fill="#0f172a"/>')
        svg.text(M + 26, y2 + 35, "RT", size=11, fill="#fff", weight="bold", anchor="middle")
        svg.text(M + 52, y2 + 28, rtx["name"], size=15, weight="bold")
        svg.text(M + 52, y2 + 46, rtx.get("sub", ""), size=11, fill="#64748b")
        ix = M + 52
        for itf in rtx.get("interfaces", []):
            c = colors(data, itf["zone"])[0]
            label = f'{itf["name"]} {itf["ip"]}' + ("（DHCP）" if itf.get("dhcp") else "")
            lw = tw(label, 11) + 18
            svg.rect(ix, y2 + 60, lw, 20, fill=c, stroke=c, rx=10)
            svg.text(ix + lw / 2, y2 + 74, label, size=11, fill="#fff", anchor="middle", font=MONO)
            ix += lw + 8
        gy = fy0
        for z, pol, rows in f_groups:
            c, bg = ZONE_COLOR.get(z["kind"], ZONE_COLOR["wan"])
            iface = f'vlan{z["vlan"]}' if z.get("vlan") is not None else z["id"]
            gh = 42 + sum(32 if r[5] else 16 for r in rows)
            svg.rect(fx0, gy, f_w, gh, fill=bg, stroke=c, rx=8, sw=1)
            svg.text(fx0 + 12, gy + 18, f'{iface} の入口のフィルタ', size=11.5, fill=c, weight="bold")
            svg.text(fx0 + 12 + tw(f'{iface} の入口のフィルタ', 11.5) + 10, gy + 18,
                     "上から順に評価し、最初に当たったもので決まる。どれにも当たらなければ破棄", size=10, fill="#64748b")
            svg.text(fx0 + 12, gy + 34, f'ip {iface} secure filter in ' + " ".join(pr["id"] for pr in pol), size=10, fill="#475569", font=MONO)
            ly = gy + 52
            for pr, head, act, dst, note, two in rows:
                ok = pr["action"] == "pass"
                mark_c = "#15803d" if ok else "#b91c1c"
                svg.text(fx0 + 12, ly, head, size=10.5, fill="#0f172a", font=MONO)
                mx = fx0 + 12 + tw(head, 10.5) + 12
                svg.text(mx, ly, ("○ " if ok else "✕ ") + act, size=10.5, fill=mark_c, weight="bold")
                mx += tw("○ " + act, 10.5) + 8
                svg.text(mx, ly, dst, size=10.5, fill="#0f172a")
                if note:
                    if two:
                        ly += 16
                        svg.text(fx0 + 40, ly, note, size=10, fill="#64748b")
                    else:
                        svg.text(mx + tw(dst, 10.5) + 12, ly, note, size=10, fill="#64748b")
                ly += 16
            gy += gh + 12
        px = px0
        svg.text(px, y2 + rh - ph - 20, "ポート（色 = 属する VLAN、点線 = 空き）", size=10, fill="#64748b")
        for p in ports:
            c = colors(data, p["zone"])[0] if p.get("zone") else "#94a3b8"
            free = p.get("free")
            svg.rect(px, y2 + rh - ph - 12, pw, ph, fill="#ffffff" if free else c, stroke=c, rx=5, sw=1.5,
                     dash="4 3" if free else None)
            svg.text(px + pw / 2, y2 + rh - 12 - ph / 2 + 4, p["name"] + (" 空き" if free else ""),
                     size=10, fill=c if free else "#fff", anchor="middle", font=MONO)
            port_pos[p["name"]] = (px + pw / 2, y2 + rh - 12)
            px += pw + pg
        svg.add("</g>")
        # 上流（回線事業者のルータ）からの線は、links の toPort に書いたルータのポートへ引く
        wl = next((l for l in data.get("links", []) if l.get("to") == core and l.get("toPort") in port_pos), None)
        if up and wl:
            ux = M + 150
            lx, _ = port_pos[wl["toPort"]]
            lab = wl.get("label")
            link(svg, [(ux, y1 + 64), (ux, y2 - 22), (lx, y2 - 22), (lx, y2 + rh - ph - 12)], wc[0], "upstream", core,
                 label=lab)

    # ---- ルータから列へ降りる線（drop）を先に数える ----
    # 線は「ポートの真下 → 横の通り道（lane）→ 列の左端の縦の通り道（rail）→ 機器の左端」の順に引く。
    # ポートが右にある線ほど深い lane を使うと、線どうしが交差しない。
    drops = []
    for n in data["nodes"]:
        u = n.get("uplink", {})
        if u.get("to") == core and n.get("zone") in colx:
            port = u.get("port", "")
            if port in port_pos:
                fx, known = port_pos[port][0], True
            else:
                zp = [port_pos[p["name"]][0] for p in rtx.get("ports", [])
                      if p.get("zone") == n["zone"] and not p.get("free") and p["name"] in port_pos]
                fx, known = (sum(zp) / len(zp) if zp else colx[n["zone"]] + colw / 2), False
            label = port + (f' · {u["speed"]}' if u.get("speed") else "")
            drops.append({"fx": fx, "zone": n["zone"], "target": n["id"], "kind": "node", "known": known, "label": label})
    for hv in [n for n in data["nodes"] if n["type"] == "hypervisor"]:
        for nic in hv.get("nics", []):
            if nic.get("to") == core and nic.get("port") in port_pos:
                b = next((b for b in hv["bridges"] if b["name"] == nic.get("bridge")), None)
                if b and b["zone"] in colx:
                    label = f'{nic["port"]} → {nic["name"]}' + (f' · {nic["speed"]}' if nic.get("speed") else "")
                    drops.append({"fx": port_pos[nic["port"]][0], "zone": b["zone"], "target": hv["id"], "bridge": b["name"],
                                  "kind": "bridge", "known": True, "label": label})
    drops.sort(key=lambda d: d["fx"])
    LANE0, LSTEP = y2 + rh + 18, 20
    for i, d in enumerate(drops):
        d["lane"] = LANE0 + i * LSTEP
    rails = {z["id"]: [d for d in drops if d["zone"] == z["id"]] for z in cols}
    for zid, ds in rails.items():
        for i, d in enumerate(ds):
            d["railx"] = colx[zid] + 10 + 9 * i
    ind = {zid: max(16, 10 + 9 * len(ds) + 12) for zid, ds in rails.items()}

    # ---- 4 段目: VLAN ごとの列 ----
    y3 = LANE0 + max(1, len(drops)) * LSTEP + 8

    def head_lines(z):
        lines = [f'{z["subnet"]}　GW {z.get("gateway", "")}　DHCP {z.get("dhcp", "")}',
                 f'DNS {z.get("dns", "")}　ルータ {z.get("ports", "")}']
        pol = pol_of(z["id"])
        if pol:
            lines.append(f'入口のフィルタ {len(pol)} 件（ルータの欄に、評価の順で）')
        return lines + z.get("notes", [])

    cur_y = {}
    head_h = {}
    for z in cols:
        head_h[z["id"]] = 48 + 15 * len(head_lines(z))
        cur_y[z["id"]] = y3 + head_h[z["id"]] + 8

    placed = {}       # 物理機器のカード: id → (x, y, w, h, zid)
    tree = []         # 木の線: (親 id, 子 id, 点の列, 色)

    def children(pid):
        return [n for n in data["nodes"] if n.get("uplink", {}).get("to") == pid and n.get("zone") in colx]

    for z in cols:
        zid = z["id"]
        x = colx[zid] + ind[zid]
        w = colw - ind[zid] - 16
        c = ZONE_COLOR.get(z["kind"], ZONE_COLOR["wan"])[0]
        for d in rails[zid]:
            if d["kind"] != "node":
                continue
            n = nodes[d["target"]]
            cy = cur_y[zid]
            h = card_h(n)
            placed[n["id"]] = (x, cy, w, h, zid)
            cur_y[zid] = cy + h + 14
            kids = children(n["id"])
            spine = x + 22
            for k in kids:
                ky = cur_y[zid]
                kh = card_h(k)
                placed[k["id"]] = (x + 44, ky, w - 44, kh, zid)
                tree.append((n["id"], k["id"], [(spine, cy + h), (spine, ky + 32), (x + 44, ky + 32)], c))
                cur_y[zid] = ky + kh + 10
            cur_y[zid] += 10

    # ハイパーバイザ（ブリッジが属する列にまたがる箱）
    hv_boxes = {}
    for hv in [n for n in data["nodes"] if n["type"] == "hypervisor"]:
        span = sorted({b["zone"] for b in hv["bridges"] if b["zone"] in colx}, key=lambda zid: colx[zid])
        if not span:
            continue
        top = max(cur_y[zid] for zid in span) + 6
        x0 = colx[span[0]] + ind[span[0]]
        x1 = colx[span[-1]] + colw - 10
        sec = {}
        sec_y = {zid: top + 80 for zid in span}
        for b in hv["bridges"]:
            zid = b["zone"] if b["zone"] in colx else span[-1]
            bx = (x0 + 14) if zid == span[0] else colx[zid] + ind[zid]
            br = (x1 - 14) if zid == span[-1] else colx[zid] + colw - 6
            guests = [n for n in data["nodes"] if n.get("host") == hv["id"] and n.get("bridge") == b["name"]]
            # 2 本目以降の NIC（nets）でこのブリッジにもつながるゲストは、写しのカードを置く（data-id は本体と同じ）
            for n in data["nodes"]:
                if n.get("host") != hv["id"]:
                    continue
                for net in n.get("nets", []):
                    if net.get("bridge") == b["name"]:
                        guests.append({"id": n["id"], "type": n["type"], "vmid": n.get("vmid"), "name": n["name"],
                                       "ip": net.get("ip"), "status": n.get("status"),
                                       "sub": f'{net.get("nic", "2 本目の NIC")}（本体は {n.get("bridge", "?")}）'})
            row_h = [max(card_h(g) for g in guests[i:i + 2]) for i in range(0, len(guests), 2)]
            bh = 52 + sum(rh_ + 10 for rh_ in row_h) + (4 if guests else 0)
            sec[b["name"]] = (bx, sec_y[zid], br - bx, bh, b, guests, zid, row_h)
            sec_y[zid] += bh + 14
        bottom = max(sec_y.values()) + 2
        hv_boxes[hv["id"]] = (x0, top, x1 - x0, bottom - top, sec, span)
        for zid in span:
            cur_y[zid] = bottom + 16

    # 列の高さ: ハイパーバイザがまたがる列はそろえる。またがらない列は中身の高さで止め、空いたところに注記を置く
    spanned = {zid for hb in hv_boxes.values() for zid in hb[5]}
    if spanned:
        hb_bottom = max(cur_y[zid] for zid in spanned)
        for zid in spanned:
            cur_y[zid] = hb_bottom
    col_bottom = {zid: cur_y[zid] + 4 for zid in colx}

    # ---- 列の背景と見出し ----
    for z in cols:
        zid = z["id"]
        x = colx[zid]
        c, bg = ZONE_COLOR.get(z["kind"], ZONE_COLOR["wan"])
        tx = x + ind[zid]
        svg.add(f'<g class="zone" data-zone="{esc(zid)}">')
        svg.rect(x, y3, colw, col_bottom[zid] - y3, fill=bg, stroke=c, sw=1.4, rx=12)
        svg.rect(x, y3, colw, 36, fill=c, stroke=c, rx=12)
        svg.rect(x, y3 + 20, colw, 16, fill=c, stroke=c, rx=0)
        svg.text(tx, y3 + 24, z["name"], size=15, fill="#fff", weight="bold")
        svg.text(x + colw - 16, y3 + 24, f'VLAN {z.get("vlan", "")}', size=12, fill="#fff", anchor="end")
        hl = head_lines(z)
        for i, line in enumerate(hl):
            svg.text(tx, y3 + 56 + 15 * i, line, size=11, fill="#334155" if i < 2 else "#64748b")
        svg.add("</g>")

    # ---- ハイパーバイザの箱とブリッジ ----
    for hid, (hx, hy, hw, hh, sec, span) in hv_boxes.items():
        hv = nodes[hid]
        svg.add(f'<g class="node" data-id="{esc(hid)}">')
        svg.add(f'<title>{esc(hv["name"])}</title>')
        svg.rect(hx, hy, hw, hh, fill="#ffffff", stroke="#0f172a", sw=2, rx=14)
        svg.add(f'<circle cx="{hx + 28}" cy="{hy + 30}" r="17" fill="#0f172a"/>')
        svg.text(hx + 28, hy + 34, "PVE", size=9.5, fill="#fff", weight="bold", anchor="middle")
        svg.text(hx + 54, hy + 28, hv["name"], size=16, weight="bold")
        svg.text(hx + 54, hy + 46, hv.get("sub", ""), size=11, fill="#64748b")
        nic_txt = "　".join(f'{n["name"]}' + (f' → {n["port"]}' if n.get("port") else "（未使用）") for n in hv.get("nics", []))
        svg.text(hx + 54, hy + 63, "NIC: " + nic_txt, size=10.5, fill="#334155", font=MONO)
        if hv.get("tailnet"):
            lab = "Tailscale subnet router"
            cw = tw(lab, 10) + 16
            svg.rect(hx + hw - cw - 14, hy + 14, cw, 18, fill="#1f2937", stroke="#1f2937", rx=9)
            svg.text(hx + hw - cw / 2 - 14, hy + 27, lab, size=10, fill="#fff", anchor="middle")
        svg.add("</g>")
        for bname, (bx, by, bw, bh, b, guests, zid, _) in sec.items():
            c, bg = colors(data, b["zone"])
            svg.rect(bx, by, bw, bh, fill=bg, stroke=c, sw=1.4, rx=10)
            svg.text(bx + 14, by + 22, bname + (f'　{b["ip"]}' if b.get("ip") else ""), size=13, weight="bold", fill=c)
            zone = zone_of(data, b["zone"]) or {}
            sub = (zone.get("subnet", "") + "　" if b["zone"] not in colx else "") + b.get("sub", "")
            svg.text(bx + 14, by + 40, sub, size=10.5, fill="#475569")
            if b["zone"] not in colx and zone.get("egress"):
                svg.text(bx + bw - 14, by + 22, zone["egress"], size=10, fill=c, anchor="end")

    # ---- 線（背景の上、カードの下） ----
    for d in drops:
        c = colors(data, d["zone"])[0]
        if d["kind"] == "node":
            x, y, w, h, _ = placed[d["target"]]
            tx, ty = x, y + 32
        else:
            bx, by, bw, bh, *_ = hv_boxes[d["target"]][4][d["bridge"]]
            tx, ty = bx, by + 18
        top = y2 + rh - (12 if d["known"] else 0)
        link(svg, [(d["fx"], top), (d["fx"], d["lane"]), (d["railx"], d["lane"]), (d["railx"], ty), (tx, ty)], c,
             core, d["target"], label=d["label"] if d["label"] else None, dash=None if d["known"] else "6 4",
             label_seg=1)
    for a, b, pts, c in tree:
        link(svg, pts, c, a, b)

    # ---- カード ----
    for nid, (x, y, w, h, zid) in placed.items():
        card(svg, nodes[nid], x, y, w, colors(data, zid)[0], h)
    for hid, (hx, hy, hw, hh, sec, span) in hv_boxes.items():
        for bname, (bx, by, bw, bh, b, guests, zid, row_h) in sec.items():
            c = colors(data, b["zone"])[0]
            gw = (bw - 36) / 2
            gy = by + 52
            for r, rh_ in enumerate(row_h):
                for j, g in enumerate(guests[2 * r:2 * r + 2]):
                    card(svg, g, bx + 12 + j * (gw + 12), gy, gw, c, rh_)
                gy += rh_ + 10

    # ---- 注記（通信の決まり・未確認・凡例） ----
    blocks = [
        ("通信の決まり", data.get("policyNotes", [])),
        ("未確認のこと（台帳の「未確認のこと」と同じものを書く）", data.get("unknowns", [])),
        ("凡例", ["線と枠の色: " + legend_colors(data),
                  "同じ VM のカードが 2 か所にあるのは NIC が 2 本あるため（小さい説明に本体の NIC のブリッジ）",
                  "RT ルータ / SW スイッチ / AP 無線 / PC 端末 / SV サーバ / PVE ハイパーバイザ / VM / CT（LXC）",
                  "点線の枠 = 停止中のゲスト、点線の線 = つながり方が未確認",
                  "線の札 = ルータのポート（→ ホストの NIC）",
                  "Cloudflare Tunnel・Tailscale の札 = 外からの入口"]),
    ]
    free_cols = [zid for zid in colx if zid not in spanned]
    yb_end = max(col_bottom.values())
    if free_cols:
        fz = min(free_cols, key=lambda zid: col_bottom[zid])
        bx, by, bw = colx[fz], col_bottom[fz] + 18, colw
        for head, lines in blocks:
            wrapped = [w for line in lines for w in wrap(line, bw - 44, 11)]
            bh = 42 + 16 * len(wrapped)
            svg.rect(bx, by, bw, bh, fill="#ffffff", stroke="#cbd5e1", rx=10)
            svg.text(bx + 16, by + 24, head, size=13, weight="bold")
            for j, line in enumerate(wrapped):
                svg.text(bx + 16, by + 44 + 16 * j, ("・" if not line.startswith("　") else "") + line, size=11, fill="#334155")
            by += bh + 14
        yb_end = max(yb_end, by - 14)
    else:
        yb = yb_end + 24
        boxw = (W - 2 * M - GAP * 2) / 3
        bh_max = 0
        for i, (head, lines) in enumerate(blocks):
            bx = M + i * (boxw + GAP)
            wrapped = [w for line in lines for w in wrap(line, boxw - 44, 11)]
            bh = 42 + 16 * len(wrapped)
            bh_max = max(bh_max, bh)
            svg.rect(bx, yb, boxw, bh, fill="#ffffff", stroke="#cbd5e1", rx=10)
            svg.text(bx + 16, yb + 24, head, size=13, weight="bold")
            for j, line in enumerate(wrapped):
                svg.text(bx + 16, yb + 44 + 16 * j, ("・" if not line.startswith("　") else "") + line, size=11, fill="#334155")
        yb_end = yb + bh_max
    total_h = yb_end + M

    body = "\n".join(svg.parts)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {total_h:.0f}" width="{W}" height="{total_h:.0f}" '
            f'font-family="{FONT}">\n<rect width="100%" height="100%" fill="#ffffff"/>\n{body}\n</svg>\n')



HTML = r"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
 body{{margin:0;font-family:{font};background:#f8fafc;color:#0f172a}}
 /* 上の帯は高さを固定する（説明の長さで帯の高さが変わると、図が上下に動いて、なぞる先が変わり続けるため） */
 .bar{{position:sticky;top:0;z-index:2;height:58px;box-sizing:border-box;background:#fff;border-bottom:1px solid #e2e8f0;
   padding:6px 14px;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:14px;align-items:center;font-size:13px}}
 .bar .ttl{{white-space:nowrap}} .bar .ttl small{{display:block;color:#64748b;font-size:11px}}
 #info{{color:#334155;font-size:12.5px;line-height:1.4;height:2.8em;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}}
 .btns{{display:flex;gap:6px}}
 .wrap{{overflow:auto}} svg{{display:block;min-width:{w}px;height:auto}}
 svg .node{{cursor:pointer;transition:opacity .15s}} svg.dim .node,svg.dim .link,svg.dim .link-label{{opacity:.18}}
 svg.dim .node.on,svg.dim .link.on,svg.dim .link-label.on{{opacity:1}} svg.dim .node.on[opacity]{{opacity:.55}}
 .link.on{{stroke-width:4}}
 button{{font:inherit;padding:3px 10px;border:1px solid #cbd5e1;background:#fff;border-radius:6px;cursor:pointer}}
 @media (prefers-reduced-motion: reduce){{svg .node{{transition:none}}}}
</style></head><body>
<div class="bar"><div class="ttl"><b>{title}</b><small>作成 {date}</small></div>
<div id="info" aria-live="polite"></div>
<div class="btns"><button id="zoomout">縮小</button><button id="zoomin">拡大</button><button id="fit">幅に合わせる</button></div></div>
<div class="wrap" id="wrap">{svg}</div>
<script>
(function(){{
 const svg=document.querySelector('#wrap svg'); const info=document.getElementById('info');
 const nodes={nodes}; const all=Object.values(nodes); let pinned=null; let scale=1;
 const HELP='機器をなぞると、つながっている線と機器を強調します。クリックで固定、背景のクリックで解除。Cloudflare と Tailscale は、そこから届く機器を強調します。';
 function ipn(s){{const m=String(s||'').match(/(\d+)\.(\d+)\.(\d+)\.(\d+)/);return m?((+m[1]<<24)>>>0)+(+m[2]<<16)+(+m[3]<<8)+(+m[4]):null;}}
 function inCidr(ip,c){{const [a,b]=c.split('/');const n=ipn(a);const p=+b;if(ip===null||n===null)return false;const mk=p===0?0:(0xffffffff<<(32-p))>>>0;return ((ip&mk)>>>0)===((n&mk)>>>0);}}
 const label=(x)=>x.name+(x.vmid?'（'+x.vmid+'）':'');
 // Tailscale: tailnet のノードと、subnet router が広告している経路の中にある機器
 const tsNodes=all.filter(x=>x.tailnet);
 const tsRoutes=tsNodes.flatMap(x=>(x.advertises||[]).map(r=>[r,x]));
 const tsReach=all.filter(x=>!x.tailnet&&x.type!=='cloud'&&tsRoutes.some(([r])=>inCidr(ipn(x.ip),r)));
 const cfNodes=all.filter(x=>x.tunnel==='cloudflare');
 function related(id){{
  const n=nodes[id]||{{}}; const ids=new Set([id]); let extra='';
  if(n.host) ids.add(n.host);
  all.forEach(m=>{{ if(m.host===id) ids.add(m.id); }});
  if(id==='cloudflare'){{
   cfNodes.forEach(m=>{{ids.add(m.id); if(m.host) ids.add(m.host);}});
   extra='Cloudflare Tunnel で公開しているもの: '+cfNodes.map(label).join('、')+'（ゲストから外向きに接続。ルータのポート開放はなし）';
  }}
  if(id==='tailscale'){{
   tsNodes.forEach(m=>ids.add(m.id)); tsReach.forEach(m=>{{ids.add(m.id); if(m.host) ids.add(m.host);}});
   const routers=[...new Set(tsRoutes.map(([,x])=>x.name))];
   extra='tailnet のノード: '+tsNodes.map(label).join('、')+'。'+(routers.length?routers.join('・')+' の subnet router（'+[...new Set(tsRoutes.map(([r])=>r))].join('、')+'）経由で届く: '+tsReach.map(label).join('、'):'');
  }}
  if(n.tunnel==='cloudflare') ids.add('cloudflare');
  if(n.tailnet) ids.add('tailscale');
  if(!n.tailnet&&tsReach.some(m=>m.id===id)) {{ ids.add('tailscale'); extra='tailnet から subnet router 経由で届く'; }}
  return {{ids, extra, n}};
 }}
 function show(id){{
  svg.querySelectorAll('.on').forEach(e=>e.classList.remove('on'));
  if(!id){{svg.classList.remove('dim');info.textContent=HELP;info.title='';return;}}
  svg.classList.add('dim');
  const r=related(id); const ids=r.ids;
  // 線は、なぞった機器（ゲストならそのホスト）につながるものを強調する
  const focus=new Set([id]); if(r.n.host) focus.add(r.n.host);
  svg.querySelectorAll('.link,.link-label').forEach(l=>{{ if(focus.has(l.dataset.a)||focus.has(l.dataset.b)){{l.classList.add('on');ids.add(l.dataset.a);ids.add(l.dataset.b);}} }});
  svg.querySelectorAll('.node').forEach(g=>{{ if(ids.has(g.dataset.id)) g.classList.add('on'); }});
  const n=r.n; const t=[n.name,n.ip,n.sub,n.status==='stopped'?'停止中':'',r.extra].filter(Boolean).join('　');
  info.textContent=t; info.title=t;
 }}
 svg.querySelectorAll('.node').forEach(g=>{{
  g.addEventListener('mouseenter',()=>{{ if(!pinned) show(g.dataset.id); }});
  g.addEventListener('mouseleave',()=>{{ if(!pinned) show(null); }});
  g.addEventListener('click',(e)=>{{ e.stopPropagation(); pinned=(pinned===g.dataset.id)?null:g.dataset.id; show(pinned); }});
 }});
 svg.addEventListener('click',()=>{{ pinned=null; show(null); }});
 function apply(){{ svg.style.width=({w}*scale)+'px'; svg.style.minWidth=({w}*scale)+'px'; }}
 document.getElementById('zoomin').onclick=()=>{{scale=Math.min(3,scale*1.2);apply();}};
 document.getElementById('zoomout').onclick=()=>{{scale=Math.max(.3,scale/1.2);apply();}};
 document.getElementById('fit').onclick=()=>{{scale=(document.getElementById('wrap').clientWidth-4)/{w};apply();}};
 show(null);
}})();
</script></body></html>
"""


def main():
    src = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).with_name("network.json"))
    out = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else src.parent)
    data = json.loads(src.read_text(encoding="utf-8"))
    svg = render(data)
    out.mkdir(parents=True, exist_ok=True)
    (out / "network.svg").write_text(svg, encoding="utf-8")
    keys = ("id", "name", "ip", "sub", "status", "host", "type", "vmid", "tunnel", "tailnet", "advertises")
    slim = {n["id"]: {k: n.get(k) for k in keys if n.get(k) is not None} for n in data["nodes"]}
    # 2 本目以降の NIC の IP も上の帯に出す（先頭は本体の IP のまま。Tailscale の到達の判定は先頭の IP で行う）
    for n in data["nodes"]:
        extra_ips = [f'{net["ip"]}（{net.get("bridge", "")}）' for net in n.get("nets", []) if net.get("ip")]
        if extra_ips and n.get("ip"):
            slim[n["id"]]["ip"] = f'{n["ip"]}（{n.get("bridge", "")}）・' + "・".join(extra_ips)
    page = HTML.format(title=esc(data.get("title", "ネットワーク構成図")), date=esc(data.get("generated_at", "")),
                       font=FONT, w=W, svg=svg.split("\n", 1)[1] if svg.startswith("<?xml") else svg,
                       nodes=json.dumps(slim, ensure_ascii=False))
    (out / "network.html").write_text(page, encoding="utf-8")
    print(f"書き出しました: {out / 'network.svg'}（{len(svg) // 1024} KiB）、{out / 'network.html'}（{len(page) // 1024} KiB）")


if __name__ == "__main__":
    main()
