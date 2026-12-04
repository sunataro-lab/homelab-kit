/*
 * ラック図アプリのシミュレーション（画面に依存しない純粋な関数だけ）
 *
 * - 電源: 機器ごとの給電元（壁 / UPS）と停電、UPS の負荷と持ち時間の目安
 * - リンク: ケーブルの両端のポートの速度と、ケーブルの種類・長さから決まる速度
 * - L2: ポート VLAN・ブリッジ・アンマネージドスイッチを考えて、つながっている範囲（L2 ドメイン）を求める
 * - L3: 送信元から宛先 IP までの経路をたどる。ルータのフィルタは上から順に評価し、最初に当たったもので決まる。
 *        どれにも当たらなければ破棄（RTX の secure filter と同じ）。宛先がホスト自身なら、ホストのファイアウォールも見る
 * - 確認: IP の重複、ゲートウェイがサブネットの外、L2 のループ、速度の低下、広い pass が reject より前にある など
 *
 * ブラウザでは window.RackSim、Node.js では module.exports。
 */
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RackSim = m;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------ IP
  function parseIp(s) {
    if (typeof s !== 'string') return null;
    const m = s.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const p = m.slice(1).map(Number);
    if (p.some((x) => x > 255)) return null;
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
  }
  function ipStr(n) {
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  function maskOf(prefix) {
    return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  }
  /** "192.168.1.1/24" → {ip, prefix, net, cidr}。"*" は 0.0.0.0/0 */
  function parseCidr(s) {
    if (s === '*' || s === 'any') return { ip: 0, prefix: 0, net: 0, cidr: '0.0.0.0/0' };
    if (typeof s !== 'string') return null;
    const [a, b] = s.trim().split('/');
    const ip = parseIp(a);
    if (ip === null) return null;
    const prefix = b === undefined ? 32 : Number(b);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
    const net = (ip & maskOf(prefix)) >>> 0;
    return { ip, prefix, net, cidr: `${ipStr(net)}/${prefix}` };
  }
  function inNet(ip, c) {
    return c && ((ip & maskOf(c.prefix)) >>> 0) === c.net;
  }
  function isPrivate(ip) {
    return inNet(ip, parseCidr('10.0.0.0/8')) || inNet(ip, parseCidr('172.16.0.0/12')) ||
      inNet(ip, parseCidr('192.168.0.0/16')) || inNet(ip, parseCidr('100.64.0.0/10'));
  }

  // ------------------------------------------------------------------ 速度
  // ケーブルの種類ごとの上限（IEEE 802.3an: 10GBASE-T は Cat6 で 55 m まで、Cat6A で 100 m。
  // IEEE 802.3bz: 2.5G / 5GBASE-T は Cat5e で 100 m）。長さが分からないときは上限の判定をしない
  const CABLES = {
    cat5e: { label: 'Cat5e', media: 'rj45', max: (len) => (len == null || len <= 100 ? 5000 : 0) },
    cat6: { label: 'Cat6', media: 'rj45', max: (len) => (len == null || len <= 55 ? 10000 : len <= 100 ? 5000 : 0) },
    cat6a: { label: 'Cat6A', media: 'rj45', max: (len) => (len == null || len <= 100 ? 10000 : 0) },
    dac: { label: 'DAC（SFP+ 直結）', media: 'sfp', max: (len) => (len == null || len <= 7 ? 10000 : 0) },
    fiber: { label: '光ファイバ（SFP+）', media: 'sfp', max: () => 10000 },
  };
  const SPEED_STEPS = [10, 100, 1000, 2500, 5000, 10000];
  /** ポートが話せる速度の一覧。speed が null のときは「不明」として null を返す */
  function portSpeeds(port) {
    if (!port) return [];
    if (Array.isArray(port.speeds)) return port.speeds.slice();
    if (port.speed == null) return null;
    if (port.media === 'sfp' && port.module !== 'rj45') return port.speed >= 10000 ? [1000, 10000] : [1000];
    if (port.media === 'sfp') return port.speed >= 10000 ? [100, 1000, 2500, 5000, 10000] : [100, 1000];
    if (port.speed <= 10) return [10];
    if (port.speed <= 100) return [10, 100];
    if (port.speed <= 1000) return [10, 100, 1000];
    if (port.speed <= 2500) return [100, 1000, 2500];
    if (port.speed <= 5000) return [100, 1000, 2500, 5000];
    return [100, 1000, 2500, 5000, 10000];
  }
  /** ポートの実効の媒体。SFP に RJ45 のモジュール（module: 'rj45'）を挿したものは rj45 */
  function mediaOf(port) {
    if (!port) return 'rj45';
    if (port.media === 'sfp' && port.module === 'rj45') return 'rj45';
    return port.media || 'rj45';
  }
  function fmtSpeed(mbps) {
    if (mbps == null) return '不明';
    return mbps >= 1000 ? `${mbps / 1000}G` : `${mbps}M`;
  }

  // ------------------------------------------------------------------ 道具
  function byId(list) {
    const m = new Map();
    (list || []).forEach((x) => m.set(x.id, x));
    return m;
  }
  function findPort(dev, portId) {
    return dev && (dev.ports || []).find((p) => p.id === portId);
  }
  function devLabel(dev) {
    return dev ? dev.name || dev.id : '?';
  }

  // ------------------------------------------------------------------ 電源
  /*
   * 電源の木: 壁のコンセント（source.kind = wall）→ タップ・PDU（tap）・UPS（ups）→ 機器の電源の口（inlets）。
   * state.powerCables: [{from: {dev, socket}, to: {dev, inlet}}]。
   * 電源ケーブルが 1 本もつながっていない機器は「電源の配線が未入力」とし、v1 と同じく
   * power.feed（既定は壁）から給電しているとみなす（停電では止まる）。
   * 負荷: 機器の消費電力（W）を、給電されている電源の口の数で割って、上流へ足していく。
   * UPS が過負荷なら出力を止める（タップや壁は「超えている」と知らせるだけ）。
   */
  function power(state, opts) {
    opts = opts || {};
    const devs = byId(state.devices);
    const pcs = state.powerCables || [];
    const feedOf = new Map(); // "dev:inlet" → {dev, socket}
    const usedSocket = new Map();
    pcs.forEach((c) => {
      if (c.failed) return;
      feedOf.set(`${c.to.dev}:${c.to.inlet}`, c.from);
      usedSocket.set(`${c.from.dev}:${c.from.socket}`, c.to);
    });
    const inletsOf = (d) => ((d.power && d.power.inlets) || []);
    const wiredInlets = (d) => inletsOf(d).filter((i) => feedOf.has(`${d.id}:${i.id}`));
    const unwired = [];
    const unknown = [];
    let total = 0;
    (state.devices || []).forEach((d) => {
      const w = d.power && d.power.watts;
      if (w == null) {
        if (!d.source && inletsOf(d).length) unknown.push(d.id);
      } else total += w;
      if (!d.source && inletsOf(d).length && !wiredInlets(d).length) unwired.push(d.id);
    });

    // 1) 負荷（全部が動いているとしたときの値）。UPS の過負荷の判定に使う
    const drawMemo = new Map();
    const loadMemo = new Map();
    const guard = new Set();
    function draw(id) {
      // 機器 id が上流から引く電力（W）
      if (drawMemo.has(id)) return drawMemo.get(id);
      const d = devs.get(id);
      if (!d || guard.has(id)) return 0;
      guard.add(id);
      let w = (d.power && d.power.watts) || 0;
      if (d.source && d.source.kind !== 'wall') w += load(id);
      guard.delete(id);
      drawMemo.set(id, w);
      return w;
    }
    function load(srcId) {
      // コンセントの口から下流へ流れる電力（W）
      if (loadMemo.has(srcId)) return loadMemo.get(srcId);
      let sum = 0;
      pcs.forEach((c) => {
        if (c.failed || c.from.dev !== srcId) return;
        const consumer = devs.get(c.to.dev);
        if (!consumer) return;
        const n = Math.max(1, wiredInlets(consumer).length);
        sum += draw(consumer.id) / n;
      });
      loadMemo.set(srcId, sum);
      return sum;
    }
    const sources = new Map();
    (state.devices || []).forEach((d) => {
      if (!d.source) return;
      const l = Math.round(load(d.id) * 10) / 10;
      const limit = d.source.limit_w || 0;
      sources.set(d.id, { kind: d.source.kind, load: l, limit, over: limit > 0 && l > limit, sockets: (d.sockets || []).length, used: (d.sockets || []).filter((s) => usedSocket.has(`${d.id}:${s.id}`)).length });
    });
    // v1 の power.feed（UPS の id）の負荷も足す
    (state.devices || []).forEach((d) => {
      const feed = d.power && d.power.feed;
      if (!wiredInlets(d).length && feed && feed !== 'wall' && sources.has(feed)) {
        const s = sources.get(feed);
        s.load += (d.power && d.power.watts) || 0;
        s.over = s.limit > 0 && s.load > s.limit;
      }
    });

    // 2) 動いているか
    const up = new Map();
    const why = new Map();
    const visiting = new Set();
    function liveSocket(srcId) {
      const s = devs.get(srcId);
      if (!s || !s.source) return [false, `${srcId} が電源ではない`];
      if (!isUp(srcId)) return [false, `${devLabel(s)} が止まっている（${why.get(srcId) || ''}）`];
      const info = sources.get(srcId);
      if (s.source.kind === 'ups' && info && info.over) return [false, `${devLabel(s)} が過負荷で出力を止めた（${info.load} W > ${info.limit} W）`];
      return [true, ''];
    }
    function isUp(id) {
      if (up.has(id)) return up.get(id);
      const d = devs.get(id);
      if (!d) return false;
      if (visiting.has(id)) {
        why.set(id, '電源の配線が輪になっている');
        return false;
      }
      visiting.add(id);
      let ok = true;
      let reason = '';
      if (d.failed) {
        ok = false;
        reason = '故障（シミュレーション）';
      } else if (d.power && d.power.on === false) {
        ok = false;
        reason = '電源オフ';
      } else if (d.source && d.source.kind === 'wall') {
        if (opts.outage) {
          ok = false;
          reason = '停電';
        }
      } else {
        const wired = wiredInlets(d);
        let inputOk;
        let inputWhy = '';
        if (wired.length) {
          const res = wired.map((i) => liveSocket(feedOf.get(`${d.id}:${i.id}`).dev));
          inputOk = res.some((r) => r[0]);
          if (!inputOk) inputWhy = res[0][1];
        } else if (!inletsOf(d).length) {
          // 電源の口を持たない（建物の設備・まとめた端末）: 停電だけを見る
          inputOk = !opts.outage;
          inputWhy = '停電';
        } else if (d.source) {
          inputOk = false;
          inputWhy = '電源プラグがどこにもつながっていない';
        } else {
          const feed = (d.power && d.power.feed) || 'wall';
          if (feed === 'wall') {
            inputOk = !opts.outage;
            inputWhy = '停電';
          } else {
            const r = liveSocket(feed);
            inputOk = r[0];
            inputWhy = r[1];
          }
        }
        if (d.source && d.source.kind === 'ups') {
          // UPS: 入力が止まっても、電池があれば動く
          const wh = (d.ups && d.ups.wh) || 0;
          if (!inputOk && wh <= 0) {
            ok = false;
            reason = `入力が止まり、電池が無い（${inputWhy}）`;
          }
        } else if (!inputOk) {
          ok = false;
          reason = inputWhy;
        }
      }
      visiting.delete(id);
      up.set(id, ok);
      if (!ok) why.set(id, reason);
      return ok;
    }
    (state.devices || []).forEach((d) => isUp(d.id));
    const ups = new Map();
    (state.devices || []).forEach((d) => {
      if (!d.source || d.source.kind !== 'ups') return;
      const info = sources.get(d.id);
      const wh = (d.ups && d.ups.wh) || 0;
      ups.set(d.id, { load: info.load, limit: info.limit, wh, overloaded: info.over, runtimeMin: info.load > 0 && wh > 0 ? Math.round((wh / info.load) * 60) : null });
    });
    return { up, why, total: Math.round(total * 10) / 10, unknown, unwired, ups, sources, usedSocket, feedOf };
  }

  // ------------------------------------------------------------------ リンク
  function links(state, pw) {
    const devs = byId(state.devices);
    const used = new Map();
    return (state.cables || []).map((c) => {
      const da = devs.get(c.a.dev);
      const db = devs.get(c.b.dev);
      const pa = findPort(da, c.a.port);
      const pb = findPort(db, c.b.port);
      const res = { id: c.id, up: false, speed: null, reason: '', downshift: false, uncertain: false };
      [`${c.a.dev}:${c.a.port}`, `${c.b.dev}:${c.b.port}`].forEach((k) => used.set(k, (used.get(k) || 0) + 1));
      if (!pa || !pb) {
        res.reason = `ポートが見つからない（${!pa ? `${devLabel(da)} ${c.a.port}` : `${devLabel(db)} ${c.b.port}`}）`;
        return res;
      }
      if (c.failed) {
        res.reason = 'ケーブルを抜いた（シミュレーション）';
        return res;
      }
      const cab = CABLES[c.kind] || CABLES.cat6;
      const ma = mediaOf(pa);
      const mb = mediaOf(pb);
      if (ma !== mb || ma !== cab.media) {
        const name = (m) => (m === 'sfp' ? 'SFP' : 'RJ45');
        res.reason = `ポートとケーブルの種類が合わない（${name(ma)} ⇄ ${cab.label} ⇄ ${name(mb)}。${cab.media === 'sfp' ? 'DAC と光は SFP どうし' : 'LAN ケーブルは RJ45 どうし'}。SFP に RJ45 のモジュールを挿すなら、ポートの欄で「SFP（RJ45 モジュール）」に）`;
        return res;
      }
      if (!pw.up.get(c.a.dev) || !pw.up.get(c.b.dev)) {
        const down = !pw.up.get(c.a.dev) ? da : db;
        res.reason = `${devLabel(down)} が止まっている（${pw.why.get(down.id) || '電源'}）`;
        return res;
      }
      const cmax = cab.max(c.length_m);
      if (cmax === 0) {
        res.reason = `${cab.label} には長すぎる（${c.length_m} m）`;
        return res;
      }
      let sa = portSpeeds(pa);
      let sb = portSpeeds(pb);
      if (sa === null && sb === null) {
        res.up = true;
        res.uncertain = true;
        res.reason = '両端とも速度が不明';
        return res;
      }
      if (sa === null) {
        sa = sb;
        res.uncertain = true;
      }
      if (sb === null) {
        sb = sa;
        res.uncertain = true;
      }
      const common = sa.filter((s) => sb.includes(s) && s <= cmax);
      if (!common.length) {
        res.reason = '共通の速度がない';
        return res;
      }
      res.up = true;
      res.speed = Math.max(...common);
      const best = Math.min(Math.max(...sa), Math.max(...sb));
      if (res.speed < best) {
        res.downshift = true;
        res.reason = `ケーブル（${cab.label}${c.length_m != null ? `、${c.length_m} m` : ''}）のため ${fmtSpeed(best)} → ${fmtSpeed(res.speed)}`;
      }
      return res;
    });
  }

  // ------------------------------------------------------------------ L2
  /** ポートが属する、機器の中の L2 のまとまり（グループ）の名前 */
  function portGroup(dev, portId) {
    const net = dev.net || {};
    const role = net.role || 'host';
    if (role === 'patch') {
      const m = String(portId).match(/^[fr](\d+)$/);
      return m ? `${dev.id}#pp:${m[1]}` : `${dev.id}#p:${portId}`;
    }
    if (role === 'switch' || role === 'ap') {
      if (net.portVlan) return `${dev.id}#v${net.portVlan[portId] ?? net.defaultVlan ?? 1}`;
      return `${dev.id}#sw`;
    }
    if (role === 'router') {
      const v = net.portVlan && net.portVlan[portId];
      return v != null ? `${dev.id}#v${v}` : `${dev.id}#p:${portId}`;
    }
    if (role === 'hypervisor') {
      const br = (net.bridges || []).find((b) => (b.ports || []).includes(portId));
      return br ? `${dev.id}#br:${br.name}` : `${dev.id}#p:${portId}`;
    }
    return `${dev.id}#p:${portId}`;
  }
  function ifaceGroup(dev, ifc) {
    if (ifc.vlan != null) return `${dev.id}#v${ifc.vlan}`;
    if (ifc.bridge) return `${dev.id}#br:${ifc.bridge}`;
    if (ifc.port) return portGroup(dev, ifc.port);
    const role = (dev.net && dev.net.role) || 'host';
    if (role === 'switch' || role === 'ap') return `${dev.id}#sw`;
    const p0 = (dev.ports || [])[0];
    return p0 ? portGroup(dev, p0.id) : `${dev.id}#self`;
  }

  function l2(state, pw, lk) {
    const parent = new Map();
    const find = (x) => {
      if (!parent.has(x)) parent.set(x, x);
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      let y = x;
      while (parent.get(y) !== r) {
        const n = parent.get(y);
        parent.set(y, r);
        y = n;
      }
      return r;
    };
    const devs = byId(state.devices);
    const loops = [];
    const edges = []; // {cable, ga, gb}
    const lmap = byId(lk);
    (state.cables || []).forEach((c) => {
      const l = lmap.get(c.id);
      if (!l || !l.up) return;
      const ga = portGroup(devs.get(c.a.dev), c.a.port);
      const gb = portGroup(devs.get(c.b.dev), c.b.port);
      const ra = find(ga);
      const rb = find(gb);
      if (ra === rb) loops.push(c.id);
      else parent.set(ra, rb);
      edges.push({ cable: c.id, ga, gb });
    });
    return { find, loops, edges };
  }

  // ------------------------------------------------------------------ L3 の端点
  /**
   * IP を持つものの一覧。機器の net.ifaces と、ハイパーバイザのブリッジ・ゲストから作る。
   * key: "dev:iface" か "dev/guest"
   */
  function endpoints(state, pw, l2r) {
    const out = [];
    (state.devices || []).forEach((d) => {
      const net = d.net || {};
      const alive = !!pw.up.get(d.id);
      const add = (name, ifc, group) => {
        const c = parseCidr(ifc.ip || '');
        if (!c) return;
        out.push({
          key: `${d.id}:${name}`,
          dev: d.id,
          devName: devLabel(d),
          name,
          label: `${devLabel(d)} ${name}`,
          ip: c.ip,
          ipText: ipStr(c.ip),
          cidr: c,
          gw: ifc.gw ? parseIp(ifc.gw) : null,
          group,
          domain: l2r.find(group),
          alive,
          forward: !!net.forward,
          internet: !!ifc.internet,
        });
      };
      (net.ifaces || []).forEach((ifc) => add(ifc.name, ifc, ifaceGroup(d, ifc)));
      (net.bridges || []).forEach((b) => {
        if (b.ip) add(b.name, b, `${d.id}#br:${b.name}`);
      });
      (net.guests || []).forEach((g) => {
        const c = parseCidr(g.ip || '');
        if (!c) return;
        const group = `${d.id}#br:${g.bridge}`;
        out.push({
          key: `${d.id}/${g.id}`,
          dev: d.id,
          guest: g.id,
          devName: devLabel(d),
          name: g.name,
          label: `${g.name}${g.vmid ? `（${g.vmid}）` : ''}`,
          ip: c.ip,
          ipText: ipStr(c.ip),
          cidr: c,
          gw: g.gw ? parseIp(g.gw) : null,
          group,
          domain: l2r.find(group),
          alive: alive && g.status !== 'stopped' && !g.failed,
          forward: false,
          guestOf: d.id,
        });
      });
    });
    return out;
  }

  /** ある機器（またはゲスト）が持つ端点の一覧 */
  function nodeEndpoints(eps, ep) {
    if (ep.guest) return [ep];
    return eps.filter((e) => e.dev === ep.dev && !e.guest);
  }

  // ------------------------------------------------------------------ フィルタとファイアウォール
  function matchProto(rule, proto) {
    const p = rule.proto || '*';
    return p === '*' || p === proto;
  }
  function matchPorts(spec, port) {
    if (!spec || spec === '*') return true;
    if (port == null) return false;
    return String(spec)
      .split(',')
      .some((part) => {
        const [a, b] = part.trim().split('-').map(Number);
        return b === undefined ? port === a : port >= a && port <= b;
      });
  }
  /** ルータのフィルタ（入口のインタフェースごと、順番どおり）。返り値: {action, rule} か null（フィルタなし） */
  function evalFilters(dev, ingress, srcIp, dstIp, proto, port) {
    const sets = (dev.net && dev.net.filters) || [];
    const set = sets.find((s) => s.iface === ingress);
    if (!set || !(set.rules || []).length) return null;
    const rules = set.rules.slice().sort((a, b) => a.order - b.order);
    for (const r of rules) {
      if (r.established) continue; // 新しく張る通信には当たらない（戻りの通信だけ）
      const s = parseCidr(r.src || '*');
      const d = parseCidr(r.dst || '*');
      if (!inNet(srcIp, s) || !inNet(dstIp, d)) continue;
      if (!matchProto(r, proto)) continue;
      if (!matchPorts(r.ports, port)) continue;
      return { action: r.action, rule: r, set };
    }
    return { action: set.implicit || 'reject', rule: null, set };
  }
  /** ホストのファイアウォール（宛先がホスト自身のとき）。返り値: {ok, why} */
  function evalHostFw(dev, srcIp, proto, port) {
    const fw = dev.net && dev.net.fw;
    if (!fw || !fw.enabled) return { ok: true };
    const sets = fw.ipsets || {};
    const inSrc = (from) =>
      !from || from.length === 0 ||
      from.some((f) => (f.startsWith('+') ? (sets[f.slice(1)] || []).some((c) => inNet(srcIp, parseCidr(c))) : inNet(srcIp, parseCidr(f))));
    const rules = (fw.builtin || []).concat(fw.rules || []);
    for (const r of rules) {
      if (!matchProto(r, proto)) continue;
      if (proto !== 'icmp' && !matchPorts(r.ports, port)) continue;
      if (!inSrc(r.from)) continue;
      return { ok: r.action !== 'DROP' && r.action !== 'REJECT', why: r.note || '' };
    }
    const pol = fw.policyIn || 'DROP';
    return { ok: pol === 'ACCEPT', why: `既定の方針（policy_in ${pol}）` };
  }

  // ------------------------------------------------------------------ 経路をたどる
  /**
   * src: 端点の key。dst: IP の文字列。opts: {proto: 'icmp'|'tcp'|'udp', port}
   * 返り値: {ok, reason, hops: [{at, text}], cables: [cableId]}
   */
  function trace(state, ctx, srcKey, dst, opts) {
    opts = opts || {};
    const proto = opts.proto || 'icmp';
    const port = opts.port == null || opts.port === '' ? null : Number(opts.port);
    const devs = byId(state.devices);
    const eps = ctx.endpoints;
    const src = eps.find((e) => e.key === srcKey);
    const dstIp = parseIp(dst);
    const hops = [];
    const cables = new Set();
    const fail = (reason) => ({ ok: false, reason, hops, cables: [...cables] });
    if (!src) return fail('送信元が見つからない');
    if (dstIp === null) return fail('宛先の IP が読めない');
    if (!src.alive) return fail(`${src.label} が止まっている`);
    hops.push({ at: src.label, text: `${src.ipText} から ${ipStr(dstIp)} へ（${proto}${port != null ? ` ${port}` : ''}）` });

    let node = src; // 今いる機器（またはゲスト）の端点
    let ingress = null; // ルータに入ったときのインタフェース
    for (let step = 0; step < 12; step++) {
      const mine = nodeEndpoints(eps, node).filter((e) => e.alive);
      // 宛先が自分自身
      const self = mine.find((e) => e.ip === dstIp);
      if (self) {
        hops.push({ at: self.label, text: '宛先に着いた（自分自身）' });
        return { ok: true, reason: '届く', hops, cables: [...cables] };
      }
      // 出ていくインタフェースと次に渡す相手を決める
      let egress = mine.find((e) => inNet(dstIp, e.cidr));
      let nextIp = dstIp;
      if (!egress) {
        const dev = devs.get(node.dev);
        const routes = node.guest ? [] : ((dev.net && dev.net.routes) || []);
        const cands = routes
          .map((r) => ({ r, c: parseCidr(r.dst) }))
          .filter((x) => x.c && inNet(dstIp, x.c))
          .sort((a, b) => b.c.prefix - a.c.prefix);
        let via = cands.length ? parseIp(cands[0].r.via) : null;
        if (via === null) {
          const withGw = mine.find((e) => e.gw != null);
          via = withGw ? withGw.gw : null;
        }
        if (via === null) {
          const here = node.guest ? node.label : node.devName;
          if (mine.some((e) => e.internet) && !isPrivate(dstIp)) {
            hops.push({ at: here, text: 'インターネットへ出る（この先はシミュレーションの対象外）' });
            return { ok: true, reason: 'インターネットへ出る', hops, cables: [...cables] };
          }
          return fail(`${here} に ${ipStr(dstIp)} への経路がない`);
        }
        egress = mine.find((e) => inNet(via, e.cidr));
        if (!egress) return fail(`${node.devName} のゲートウェイ ${ipStr(via)} が、どのインタフェースのサブネットにも無い`);
        nextIp = via;
      }
      // 同じ L2 の中で、次の相手を探す
      const peer = eps.find((e) => e.ip === nextIp && e.alive && e.domain === egress.domain && e.key !== egress.key);
      if (!peer) {
        const other = eps.find((e) => e.ip === nextIp);
        if (other && !other.alive) return fail(`${other.label}（${other.ipText}）が止まっている`);
        if (other) return fail(`${egress.label} と ${other.label} が L2 でつながっていない（ケーブル・VLAN を確認）`);
        if (egress.internet && !isPrivate(dstIp)) {
          hops.push({ at: egress.label, text: 'インターネットへ出る（この先はシミュレーションの対象外）' });
          return { ok: true, reason: 'インターネットへ出る', hops, cables: [...cables] };
        }
        return fail(`${ipStr(nextIp)} の機器が ${egress.label} の L2 に見つからない`);
      }
      pathCables(ctx, egress.group, peer.group).forEach((c) => cables.add(c));
      const pdev = devs.get(peer.dev);
      // ルータの入口のフィルタ（宛先がルータ自身でも見る）
      if (!peer.guest && pdev.net && pdev.net.filters) {
        const f = evalFilters(pdev, peer.name, src.ip, dstIp, proto, port);
        if (f && f.action === 'reject') {
          const what = f.rule ? `フィルタ ${f.rule.id}（${f.rule.order} 番目）` : 'どのフィルタにも当たらない（破棄）';
          hops.push({ at: peer.label, text: `${peer.name} の入口で止まる: ${what}` });
          return fail(`${peer.devName} の ${peer.name} の入口で止まる: ${what}`);
        }
        if (f && f.rule) hops.push({ at: peer.label, text: `${peer.name} の入口: フィルタ ${f.rule.id} で通す` });
      }
      if (peer.ip === dstIp) {
        if (!peer.guest) {
          const fw = evalHostFw(pdev, src.ip, proto, port);
          if (!fw.ok) {
            hops.push({ at: peer.label, text: `ホストのファイアウォールで止まる（${fw.why}）` });
            return fail(`${peer.devName} のファイアウォールで止まる（${fw.why}）`);
          }
        }
        hops.push({ at: peer.label, text: `${egress.label} から L2 で届く。宛先に着いた` });
        return { ok: true, reason: '届く', hops, cables: [...cables] };
      }
      if (!peer.forward) return fail(`${peer.label} は転送しない（ルータではない）`);
      hops.push({ at: peer.label, text: `${egress.label} からゲートウェイ ${peer.ipText} へ渡す` });
      if (peer.internet && !isPrivate(dstIp)) {
        hops.push({ at: peer.devName, text: 'インターネットへ出る（この先はシミュレーションの対象外）' });
        return { ok: true, reason: 'インターネットへ出る', hops, cables: [...cables] };
      }
      if (peer.internet && isPrivate(dstIp)) {
        return fail(`${peer.devName} の先に ${ipStr(dstIp)} への経路が無い（管理外の機器。プライベートアドレス）`);
      }
      node = peer;
      ingress = peer.name;
    }
    void ingress;
    return fail('経路が長すぎる（ループの疑い）');
  }

  /** L2 の中で、2 つのグループのあいだのケーブル（幅優先） */
  function pathCables(ctx, ga, gb) {
    if (ga === gb) return [];
    const adj = new Map();
    ctx.l2.edges.forEach((e) => {
      if (!adj.has(e.ga)) adj.set(e.ga, []);
      if (!adj.has(e.gb)) adj.set(e.gb, []);
      adj.get(e.ga).push([e.gb, e.cable]);
      adj.get(e.gb).push([e.ga, e.cable]);
    });
    const prev = new Map([[ga, null]]);
    const q = [ga];
    while (q.length) {
      const x = q.shift();
      if (x === gb) break;
      (adj.get(x) || []).forEach(([y, c]) => {
        if (!prev.has(y)) {
          prev.set(y, [x, c]);
          q.push(y);
        }
      });
    }
    if (!prev.has(gb)) return [];
    const out = [];
    let y = gb;
    while (prev.get(y)) {
      const [x, c] = prev.get(y);
      out.push(c);
      y = x;
    }
    return out;
  }

  // ------------------------------------------------------------------ まとめて計算
  function run(state, opts) {
    const pw = power(state, opts);
    const lk = links(state, pw);
    const l2r = l2(state, pw, lk);
    const eps = endpoints(state, pw, l2r);
    const ctx = { power: pw, links: lk, l2: l2r, endpoints: eps };
    ctx.domains = domains(state, ctx);
    ctx.checks = checks(state, ctx);
    return ctx;
  }

  /** L2 ドメインの一覧（VLAN の色付けに使う） */
  function domains(state, ctx) {
    const m = new Map();
    ctx.endpoints.forEach((e) => {
      if (!m.has(e.domain)) m.set(e.domain, { id: e.domain, endpoints: [], subnets: new Set(), vlan: null });
      const d = m.get(e.domain);
      d.endpoints.push(e.key);
      d.subnets.add(e.cidr.cidr);
    });
    // ルータの VLAN 番号をドメインに付ける
    (state.devices || []).forEach((dev) => {
      ((dev.net && dev.net.ifaces) || []).forEach((ifc) => {
        if (ifc.vlan == null) return;
        const root = ctx.l2.find(`${dev.id}#v${ifc.vlan}`);
        if (m.has(root)) m.get(root).vlan = ifc.vlan;
      });
    });
    return m;
  }
  /** ケーブルが属する L2 ドメイン */
  function cableDomain(state, ctx, cable) {
    const devs = byId(state.devices);
    const d = devs.get(cable.a.dev);
    if (!d) return null;
    return ctx.l2.find(portGroup(d, cable.a.port));
  }

  // ------------------------------------------------------------------ 確認
  function checks(state, ctx) {
    const out = [];
    const devs = byId(state.devices);
    const add = (level, text, ref) => out.push({ level, text, ref: ref || {} });
    // IP の重複
    const byIp = new Map();
    ctx.endpoints.forEach((e) => {
      if (!byIp.has(e.ip)) byIp.set(e.ip, []);
      byIp.get(e.ip).push(e);
    });
    byIp.forEach((list, ip) => {
      if (list.length > 1) add('error', `IP の重複: ${ipStr(ip)}（${list.map((e) => e.label).join('、')}）`, { dev: list[0].dev });
    });
    // ゲートウェイがサブネットの外
    ctx.endpoints.forEach((e) => {
      if (e.gw != null && !inNet(e.gw, e.cidr))
        add('error', `${e.label} のゲートウェイ ${ipStr(e.gw)} がサブネット ${e.cidr.cidr} の外`, { dev: e.dev });
      if (e.ip === e.cidr.net && e.cidr.prefix < 31) add('error', `${e.label} の IP がネットワークアドレス（${e.ipText}）`, { dev: e.dev });
    });
    // 1 つのポートに 2 本以上
    const used = new Map();
    (state.cables || []).forEach((c) => {
      [c.a, c.b].forEach((end) => {
        const k = `${end.dev}:${end.port}`;
        if (!used.has(k)) used.set(k, []);
        used.get(k).push(c.id);
      });
    });
    used.forEach((ids, k) => {
      if (ids.length > 1) {
        const [dev, port] = k.split(':');
        add('error', `${devLabel(devs.get(dev))} の ${port} に ${ids.length} 本つながっている`, { dev });
      }
    });
    // リンク
    ctx.links.forEach((l) => {
      const c = (state.cables || []).find((x) => x.id === l.id);
      const name = cableName(state, c);
      if (!l.up && !c.failed) add('warn', `リンクが上がらない: ${name}（${l.reason}）`, { cable: l.id });
      if (l.downshift) add('warn', `速度が落ちる: ${name}（${l.reason}）`, { cable: l.id });
    });
    ctx.l2.loops.forEach((id) => {
      const c = (state.cables || []).find((x) => x.id === id);
      add('warn', `L2 のループ: ${cableName(state, c)}（スパニングツリーが無いとブロードキャストが回り続ける）`, { cable: id });
    });
    // VLAN: 一覧に無い番号を使っている / ルータのインタフェースが無い
    const zones = state.zones || [];
    if (zones.length) {
      const known = new Set(zones.map((z) => z.vlan));
      (state.devices || []).forEach((d) => {
        const net = d.net || {};
        const used = new Set([...Object.values(net.portVlan || {}), ...(net.ifaces || []).map((i) => i.vlan)].filter((v) => v != null));
        used.forEach((v) => {
          if (!known.has(v)) add('warn', `${devLabel(d)} が使う VLAN ${v} が、VLAN の一覧に無い（左の「VLAN を足す・直す」で足す）`, { dev: d.id });
        });
      });
      const routers = (state.devices || []).filter((d) => d.net && d.net.role === 'router' && d.net.portVlan);
      if (routers.length) {
        zones.forEach((z) => {
          if (!routers.some((d) => (d.net.ifaces || []).some((i) => i.vlan === z.vlan && i.ip)))
            add('info', `VLAN ${z.vlan}（${z.name || ''}）にルータのインタフェースが無い。ほかの VLAN やインターネットには出られない`, {});
        });
      }
    }
    // フィルタ: 広い pass が reject より前
    (state.devices || []).forEach((d) => {
      ((d.net && d.net.filters) || []).forEach((set) => {
        // 入口のインタフェースが無いフィルタは、どこにも効かない（名前を変えた・消したとき）
        if (!((d.net.ifaces || []).some((i) => i.name === set.iface)))
          add('error', `${devLabel(d)} の入口 ${set.iface} のフィルタは、その名前のインタフェースが無いので効かない（インタフェースの名前を確かめる）`, { dev: d.id });
        const rules = (set.rules || []).slice().sort((a, b) => a.order - b.order);
        rules.forEach((r, i) => {
          if (r.action !== 'pass' || r.established) return;
          const rs = parseCidr(r.src || '*');
          const rd = parseCidr(r.dst || '*');
          rules.slice(i + 1).forEach((later) => {
            if (later.action !== 'reject') return;
            const ls = parseCidr(later.src || '*');
            const ld = parseCidr(later.dst || '*');
            const covers = (outer, inner) => outer.prefix <= inner.prefix && inNet(inner.net, outer);
            if (covers(rs, ls) && covers(rd, ld) && (r.proto || '*') === '*')
              add('error', `${devLabel(d)} ${set.iface} のフィルタ ${later.id}（reject）は、前の ${r.id}（pass）に先に当たるので効かない`, { dev: d.id });
          });
        });
      });
      // NAT のブリッジのゲストに firewall=1（この環境で通信できなくなった実例）
      const net = d.net || {};
      (net.guests || []).forEach((g) => {
        const br = (net.bridges || []).find((b) => b.name === g.bridge);
        if (!br) add('warn', `${devLabel(d)} のゲスト ${g.name} のブリッジ ${g.bridge || '（空）'} が無い（どこにもつながらない）`, { dev: d.id });
        if (br && br.nat && g.firewall)
          add('warn', `${g.name} の NIC に firewall=1（NAT のブリッジ ${g.bridge} のゲストは通信できなくなることがある）`, { dev: d.id });
      });
    });
    // 電源
    ctx.power.ups.forEach((u, id) => {
      if (u.overloaded) add('error', `${devLabel(devs.get(id))} が過負荷（${u.load} W > ${u.limit} W）`, { dev: id });
    });
    ctx.power.sources.forEach((s, id) => {
      if (s.over && s.kind !== 'ups')
        add('error', `${devLabel(devs.get(id))} の負荷が上限を超える（${s.load} W > ${s.limit} W。${s.kind === 'wall' ? '分岐回路のブレーカーが落ちる' : 'タップの定格を超える'}）`, { dev: id });
    });
    // 電源ケーブル: 1 つの口に 2 本、端の口が無い
    const sockUse = new Map();
    const inUse = new Map();
    (state.powerCables || []).forEach((c) => {
      const sk = `${c.from.dev}:${c.from.socket}`;
      const ik = `${c.to.dev}:${c.to.inlet}`;
      sockUse.set(sk, (sockUse.get(sk) || 0) + 1);
      inUse.set(ik, (inUse.get(ik) || 0) + 1);
      const src = devs.get(c.from.dev);
      const dst = devs.get(c.to.dev);
      if (!src || !(src.sockets || []).some((x) => x.id === c.from.socket)) add('error', `電源ケーブルの元のコンセントが無い（${c.from.dev} ${c.from.socket}）`, { pcable: c.id });
      if (!dst || !((dst.power && dst.power.inlets) || []).some((x) => x.id === c.to.inlet)) add('error', `電源ケーブルの先の口が無い（${c.to.dev} ${c.to.inlet}）`, { pcable: c.id });
      if (src && dst && src.id === dst.id) add('error', `${devLabel(src)} の電源を自分自身から取っている`, { pcable: c.id });
    });
    // 電源の配線の輪（タップ A → タップ B → タップ A）。輪の中の機器はどこからも給電されない
    {
      const next = new Map();
      (state.powerCables || []).forEach((c) => { if (c.from.dev !== c.to.dev) { if (!next.has(c.from.dev)) next.set(c.from.dev, []); next.get(c.from.dev).push(c.to.dev); } });
      const color = new Map();
      const seenLoop = new Set();
      const dfs = (id, pathIds) => {
        color.set(id, 1);
        (next.get(id) || []).forEach((n) => {
          if (color.get(n) === 1) {
            const loop = pathIds.slice(pathIds.indexOf(n));
            const key = [...loop].sort().join(',');
            if (!seenLoop.has(key)) {
              seenLoop.add(key);
              add('error', `電源の配線が輪になっている（${[...loop, n].map((x) => devLabel(devs.get(x))).join(' → ')}）。輪の中の機器はどこからも給電されない`, { dev: n });
            }
          } else if (!color.get(n)) dfs(n, [...pathIds, n]);
        });
        color.set(id, 2);
      };
      [...next.keys()].forEach((id) => { if (!color.get(id)) dfs(id, [id]); });
    }
    sockUse.forEach((n, k) => {
      if (n > 1) add('error', `コンセント ${k} に 2 本以上つながっている`, { dev: k.split(':')[0] });
    });
    inUse.forEach((n, k) => {
      if (n > 1) add('error', `電源の口 ${k} に 2 本以上つながっている`, { dev: k.split(':')[0] });
    });
    if (ctx.power.unwired.length)
      add('info', `電源の配線が未入力: ${ctx.power.unwired.map((id) => devLabel(devs.get(id))).join('、')}（壁から給電しているとみなす）`, { dev: ctx.power.unwired[0] });
    if (ctx.power.unknown.length)
      add('info', `消費電力が未入力: ${ctx.power.unknown.length} 台（合計に入っていない）`);
    const passumed = (state.powerCables || []).filter((c) => c.assumed);
    if (passumed.length) add('info', `仮の電源の配線（例）: ${passumed.length} 本`, { pcable: passumed[0].id });
    const assumed = (state.cables || []).filter((c) => c.assumed);
    if (assumed.length) add('info', `仮の配線（実際のポートは未確認）: ${assumed.length} 本`, { cable: assumed[0].id });
    const unplaced = (state.devices || []).filter((d) => !d.placement);
    if (unplaced.length) add('info', `未設置の機器: ${unplaced.map((d) => devLabel(d)).join('、')}`);
    return out;
  }

  function cableName(state, c) {
    if (!c) return '?';
    const devs = byId(state.devices);
    return `${devLabel(devs.get(c.a.dev))} ${c.a.port} ⇄ ${devLabel(devs.get(c.b.dev))} ${c.b.port}`;
  }

  /** 到達表: 端点の組ごとに trace の結果 */
  function matrix(state, ctx, keys, opts) {
    return keys.map((a) =>
      keys.map((b) => {
        if (a === b) return { self: true };
        const e = ctx.endpoints.find((x) => x.key === b);
        const t = trace(state, ctx, a, e.ipText, opts);
        return { ok: t.ok, reason: t.reason };
      })
    );
  }

  return {
    parseIp, ipStr, parseCidr, inNet, isPrivate, portSpeeds, fmtSpeed, CABLES, SPEED_STEPS,
    power, links, l2, endpoints, trace, run, checks, matrix, portGroup, cableDomain, cableName, mediaOf,
    evalFilters, evalHostFw,
  };
});
