/*
 * ラック図アプリのデータの形・機器の型・置き場所と寸法・ケーブルの経路・network.json の取り込み
 *
 * 単位は mm。座標は「右が +X、上が +Y、手前（前面）が +Z」。ラックは X の向きに並べる。
 * 機器の面（前面・背面）の部品（ポート・電源の口・コンセント・拡張スロット・飾り）は、
 * 「その面を正面から見たときの左下からの mm」（x_mm, y_mm）で持つ。
 * ブラウザでは window.RackModel、Node.js では module.exports。
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const m = factory(isNode ? require('./catalog.js') : root.RackCatalog);
  if (isNode) module.exports = m;
  else root.RackModel = m;
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  const SCHEMA = 'homelab-rack/2';
  const U_MM = C.U_MM;
  const RACK_GAP = 400; // ラックどうしの間（mm）
  const POST = 30; // スチールラックの柱の太さ（mm）
  const PLATE = 20; // スチールラックの棚板の厚さ（mm）
  const U19 = { width: 600, base: 100, floor: 60, rail: 40, inner: 450, shelfT: 6, top: 40 };
  const OUTSIDE_GAP = 600;
  const OUT_D = 800; // ラックの外（机・壁ぎわ）の奥行（mm）
  const VLAN_COLORS = ['#94a3b8', '#2563eb', '#ea580c', '#16a34a', '#7c3aed', '#0891b2', '#db2777', '#ca8a04'];
  // VLAN を足すときに選ぶ色（既定の色と重ならないものから）
  const EXTRA_COLORS = ['#0d9488', '#9333ea', '#dc2626', '#65a30d', '#c2410c', '#0369a1', '#be185d', '#4d7c0f', '#a16207', '#475569'];
  const { CATALOG, LEGACY, NIC_CARDS, CATEGORIES, ADD_KINDS, lan } = C;

  function uid(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
  }
  function clone(x) {
    return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
  }

  // ------------------------------------------------------------------ 機器を作る・構成を変える
  /** 型の名前（古い名前を含む）→ {type, spec} */
  function resolveKind(kind) {
    if (LEGACY[kind]) return { type: LEGACY[kind][0], spec: clone(LEGACY[kind][1]) };
    return { type: CATALOG[kind] ? kind : 'minipc', spec: {} };
  }
  /** 型の部品に「型の何番目か」の印（key）を付ける。名前を変えても、構成を変えたときに同じポートとして扱うため */
  function keyed(list) {
    return (list || []).map((x) => ({ ...x, key: x.key || x.id }));
  }
  /** 型から機器を作る。opts: {id, name, spec} */
  function makeDevice(kind, opts) {
    opts = opts || {};
    const r = resolveKind(kind);
    const t = CATALOG[r.type];
    const spec = t.fields ? { ...clone(t.defaults || {}), ...r.spec, ...(opts.spec || {}) } : undefined;
    const hw = t.build(spec || {});
    const d = {
      id: opts.id || uid(r.type),
      name: opts.name || (t.title ? t.title(spec) : t.label),
      type: r.type,
      model: t.model || '',
      size: clone(hw.size),
      sizeNote: t.src || '',
      u: hw.u || null,
      color: t.color,
      ports: keyed(hw.ports),
      slots: (hw.slots || []).map((s) => ({ ...s, card: null })),
      deco: hw.deco || [],
      ioAreas: hw.ioAreas || null,
      power: { watts: t.watts ?? null, on: true, inlets: hw.inlets || [] },
      net: { role: t.role },
      placement: null,
    };
    if (spec) d.spec = spec;
    if (hw.note) d.specNote = hw.note;
    if (hw.sockets) d.sockets = hw.sockets;
    if (hw.source) d.source = clone(hw.source);
    if (hw.ups) d.ups = clone(hw.ups);
    if (t.role === 'router') d.net.forward = true;
    if (t.watts != null) d.power.note = t.src;
    return d;
  }
  /** 構成（spec）を変えられる型か */
  const hasSpec = (dev) => !!(dev && CATALOG[dev.type] && CATALOG[dev.type].fields);
  /**
   * 構成を変えて、寸法と部品を型から作り直す。
   * 残すもの: 名前を変えたポートの名前、手で動かしたポート・電源の口・コンセントの位置（はみ出すなら面の中へ）、
   * 手で足したポートと電源の口、残ったスロットのカード、
   * 電源の上限・UPS の値・消費電力・置き場所・ネットワークの設定。
   * 返り値: 消えたものの id（{ports, inlets, sockets}）と、名前が付け直されたポート（renamed: {前の名前: 新しい名前}）。
   * つながっていたケーブルは呼ぶ側で外し、付け直された名前はケーブル・VLAN の参照を呼ぶ側で直す
   */
  function applySpec(dev, patch) {
    const t = CATALOG[dev.type];
    if (!t || !t.fields) return { ports: [], inlets: [], sockets: [], renamed: {} };
    const oldSpec = { ...clone(t.defaults || {}), ...(dev.spec || {}) };
    const oldTitle = t.title ? t.title(oldSpec) : null;
    const s = { ...oldSpec, ...patch };
    const hw = t.build(s);
    const speedChanged = Object.keys(patch).some((k) => /Speed$|^speed$/.test(k) && patch[k] !== oldSpec[k]);
    const old = dev.ports || [];
    const onboard = (p) => !p.on || p.on === 'onboard';
    const kept = new Set();
    // 前の構成で型が付けた名前。これと同じ名前のポートは「名前を変えていない」ので、新しい型の番号に付け直す
    // （RJ45 12＋SFP 4 → RJ45 16 で、SFP の 13〜16 が 17〜20 になる。前の名前のままだと新しい RJ45 の 13〜16 とぶつかる）
    const oldTpl = new Map(keyed(t.build(oldSpec).ports).map((p) => [p.key, p]));
    const renamed = {};
    let ports = keyed(hw.ports).map((np) => {
      const o = old.find((x) => (x.key || x.id) === np.key && onboard(x) && !x.manual && !kept.has(x));
      if (!o) return np;
      kept.add(o);
      const ot = oldTpl.get(np.key);
      const ownId = !ot || o.id !== ot.id;
      const ownLabel = o.label !== undefined && (!ot || o.label !== ot.label);
      const keep = { id: ownId ? o.id : np.id, label: ownLabel ? o.label : np.label, _own: ownId, _from: o.id };
      ['free', 'note'].forEach((k) => { if (o[k] !== undefined) keep[k] = o[k]; });
      if (!speedChanged) ['speed', 'module'].forEach((k) => { if (o[k] !== undefined) keep[k] = o[k]; });
      if (o.moved) Object.assign(keep, { x_mm: o.x_mm, y_mm: o.y_mm, moved: true });
      return { ...np, ...keep };
    });
    const slotIds = new Set((hw.slots || []).map((x) => x.id));
    // 手で足したポートと、残ったスロットのカードのポートは、名前ごと残す
    old.forEach((o) => {
      if (kept.has(o)) return;
      if (o.manual) { ports.push({ ...o, _own: true, _from: o.id }); kept.add(o); }
      else if (!onboard(o) && slotIds.has(o.on)) { ports.push({ ...o, ...(o.moved ? {} : { x_mm: undefined, y_mm: undefined }), _own: true, _from: o.id }); kept.add(o); }
    });
    // 名前を変えたポート・手で足したポート・カードのポートと、型の名前がぶつかったら、型のほうを空いている名前にずらす
    const own = new Set(ports.filter((p) => p._own).map((p) => p.id));
    const taken = new Set(ports.map((p) => p.id));
    ports = ports.map((p) => {
      const { _own, _from, ...q } = p;
      if (!_own && own.has(q.id)) {
        let i = 2;
        while (taken.has(`${q.id}-${i}`)) i++;
        q.id = `${q.id}-${i}`;
        taken.add(q.id);
      }
      if (_from !== undefined && _from !== q.id) renamed[_from] = q.id;
      return q;
    });
    ports.forEach((p) => { if (p.x_mm === undefined) { delete p.x_mm; delete p.y_mm; } });
    // 手で動かした位置は残すが、機器が小さくなってはみ出すなら、面の中に収める
    const fit = (e) => {
      if (!e.moved || e.x_mm == null) return e;
      e.x_mm = Math.max(4, Math.min(hw.size.w - 4, e.x_mm));
      e.y_mm = Math.max(4, Math.min(hw.size.h - 4, e.y_mm));
      return e;
    };
    ports.forEach(fit);
    // 電源の口・コンセント: 型から作り直すが、同じ名前のものは手で動かした位置を残す。
    // 「電源の口を足す」で足した口（前の型に無い名前）は残す
    const oldInlets = (dev.power && dev.power.inlets) || [];
    const oldTplInlets = new Set((t.build(oldSpec).inlets || []).map((i) => i.id));
    const keepPos = (n, o) => (o && o.moved ? fit({ ...n, x_mm: o.x_mm, y_mm: o.y_mm, moved: true }) : n);
    const inlets = (hw.inlets || []).map((n) => keepPos(n, oldInlets.find((o) => o.id === n.id)));
    oldInlets.forEach((o) => { if ((o.manual || !oldTplInlets.has(o.id)) && !inlets.some((n) => n.id === o.id)) inlets.push(fit({ ...o, manual: true })); });
    const sockets = hw.sockets ? hw.sockets.map((n) => keepPos(n, (dev.sockets || []).find((o) => o.id === n.id))) : null;
    // 消えたもの: 残らなかった古いポート（同じ名前の新しいポートができても、別のポートなのでケーブルは外す）
    const gone = {
      ports: old.filter((o) => !kept.has(o)).map((o) => o.id),
      renamed,
      inlets: oldInlets.map((i) => i.id).filter((id) => !inlets.some((i) => i.id === id)),
      sockets: (dev.sockets || []).map((x) => x.id).filter((id) => !(sockets || []).some((x) => x.id === id)),
    };
    dev.spec = s;
    dev.size = clone(hw.size);
    dev.u = hw.u || null;
    dev.ports = ports;
    dev.slots = (hw.slots || []).map((sl) => {
      const o = (dev.slots || []).find((x) => x.id === sl.id);
      return { ...sl, card: o ? o.card : null };
    });
    dev.deco = hw.deco || [];
    dev.ioAreas = hw.ioAreas || null;
    dev.power.inlets = inlets;
    if (sockets) dev.sockets = sockets;
    else delete dev.sockets;
    if (hw.source) dev.source = { ...clone(hw.source), ...(dev.source && dev.source.limit_w != null ? { limit_w: dev.source.limit_w } : {}) };
    if (hw.ups) dev.ups = dev.ups || clone(hw.ups);
    dev.specNote = hw.note || '';
    if (oldTitle && dev.name === oldTitle && t.title) dev.name = t.title(s);
    return gone;
  }
  /** 型の性質: postMount（柱にも付けられる）/ postOnly（柱にだけ）/ outside（自動で並べるときラックの外へ） */
  function traits(dev) {
    const t = (dev && CATALOG[dev.type]) || {};
    const tr = typeof t.traits === 'function' ? t.traits((dev && dev.spec) || {}) : t.traits;
    return tr || {};
  }
  const isSource = (d) => !!(d && d.source);
  const isPostMountable = (d) => !!(d && (traits(d).postMount || traits(d).postOnly));

  /** 拡張カードを挿す。ポートは「スロット名 + p 番号」（例: slot1p1）で足す */
  function insertCard(dev, slotId, cardKind) {
    const s = (dev.slots || []).find((x) => x.id === slotId);
    const c = NIC_CARDS[cardKind];
    if (!s || !c) return null;
    removeCard(dev, slotId);
    s.card = { type: cardKind, label: c.label };
    return c.ports.map(([media, speed], i) => {
      const p = { id: `${slotId}p${i + 1}`, media, speed, face: s.face || 'rear', on: slotId, label: `${i + 1}` };
      dev.ports.push(p);
      return p;
    });
  }
  /** カードを抜く。返り値: 消えたポートの id */
  function removeCard(dev, slotId) {
    const s = (dev.slots || []).find((x) => x.id === slotId);
    if (!s) return [];
    const gone = dev.ports.filter((p) => p.on === slotId).map((p) => p.id);
    dev.ports = dev.ports.filter((p) => p.on !== slotId);
    s.card = null;
    return gone;
  }

  function emptyState() {
    return { schema: SCHEMA, title: '新しいラック図', note: '', racks: [], devices: [], cables: [], powerCables: [] };
  }

  function makeRack(kind, opts) {
    opts = opts || {};
    if (kind === 'u19') {
      return { id: opts.id || uid('rack'), name: opts.name || '19 インチラック', kind: 'u19', units: opts.units || 12, width_mm: U19.width, depth_mm: opts.depth_mm || 600, shelves: [] };
    }
    const height = opts.height_mm || 1800;
    const n = opts.shelves || 4;
    const shelves = [];
    for (let i = 0; i < n; i++) shelves.push({ id: `s${i + 1}`, z_mm: Math.round(100 + (i * (height - 120)) / (n - 1)) });
    return { id: opts.id || uid('rack'), name: opts.name || 'スチールラック', kind: 'shelf', width_mm: opts.width_mm || 910, depth_mm: opts.depth_mm || 610, height_mm: height, shelves };
  }

  // ------------------------------------------------------------------ ラックの寸法
  function rackHeight(r) {
    return r.kind === 'u19' ? U19.base + r.units * U_MM + U19.top + 20 : r.height_mm;
  }
  /** ラックの左端の X（mm）。ラックは並べた順に左から */
  function rackOrigins(state) {
    const m = new Map();
    let x = 0;
    state.racks.forEach((r) => {
      m.set(r.id, x);
      x += r.width_mm + RACK_GAP;
    });
    m.set('__outside__', x + OUTSIDE_GAP - RACK_GAP);
    return m;
  }
  /** 棚（物を載せる面）の一覧: {id, label, surface（載せる面の高さ）, plate: [下, 上], u?} */
  function rackShelves(r) {
    if (r.kind === 'u19') {
      const out = [{ id: 'floor', label: '底（床）', surface: U19.floor, plate: [0, U19.floor] }];
      (r.shelves || []).forEach((s) => {
        const y0 = U19.base + (s.u - 1) * U_MM;
        out.push({ id: s.id, label: `${s.u}U の棚板`, surface: y0 + U19.shelfT, plate: [y0, y0 + U19.shelfT], u: s.u });
      });
      return out.sort((a, b) => a.surface - b.surface);
    }
    return r.shelves
      .map((s, i) => ({ id: s.id, label: `下から ${i + 1} 段目（${s.z_mm} mm）`, surface: s.z_mm + PLATE, plate: [s.z_mm, s.z_mm + PLATE] }))
      .sort((a, b) => a.surface - b.surface);
  }
  /** 物を置ける左右の範囲（ラックの左端からの mm） */
  function rackInner(r) {
    if (r.kind === 'u19') return [(r.width_mm - U19.inner) / 2, (r.width_mm + U19.inner) / 2];
    return [POST, r.width_mm - POST];
  }
  /** 柱の位置: fl / fr / rl / rr（前左・前右・後左・後右）。x はラックの左端から、z は中心から */
  function postBox(r, post) {
    const pw = r.kind === 'u19' ? U19.rail : POST;
    const xL = r.kind === 'u19' ? (r.width_mm - U19.inner) / 2 - pw : 0;
    const xR = r.kind === 'u19' ? (r.width_mm + U19.inner) / 2 : r.width_mm - pw;
    const front = post[0] === 'f';
    const left = post[1] === 'l';
    return { x: left ? xL : xR, w: pw, front, left, zFace: front ? r.depth_mm / 2 : -r.depth_mm / 2 };
  }
  const POSTS = [['fl', '前・左'], ['fr', '前・右'], ['rl', '後・左'], ['rr', '後・右']];

  // ------------------------------------------------------------------ 機器の箱
  /**
   * 奥行の範囲: 置き場所 p で、機器の前端を前からどこまで下げられるか。
   * inset: ラックの前の縁から、物を置ける面の前端まで（mm）。inner: 奥行の使える長さ。d: 機器の奥行（U では奥行の上限で切る）
   * z: 今の位置（機器の前端が、使える範囲の前端から何 mm 奥か）
   */
  function depthInfo(state, dev, p) {
    p = p || dev.placement;
    if (!p) return null;
    const s = dev.size;
    if (p.on) {
      const base = state.devices.find((x) => x.id === p.on);
      const bb = base && base.id !== dev.id && deviceBox(state, base);
      if (!bb) return null;
      return { inset: 0, inner: bb.zMax - bb.zMin, d: s.d, z: p.z_mm || 0, top: bb.zMax, base };
    }
    // ラックの外: 奥行を決めていなければまん中。壁のコンセントは後ろ（壁）に付ける
    if (p.outside && p.wall) return null; // 壁に付けた: 奥行は壁で決まる
    if (p.outside) return { inset: 0, inner: OUT_D, d: s.d, z: p.z_mm != null ? p.z_mm : traits(dev).wall ? OUT_D - s.d : (OUT_D - s.d) / 2, top: OUT_D / 2 };
    const r = state.racks.find((k) => k.id === p.rack);
    if (!r || p.post) return null;
    if (p.side) return { inset: 0, inner: r.depth_mm, d: mountDims(dev, 'side').d, z: p.z_mm || 0, top: r.depth_mm / 2 };
    const inset = r.kind === 'u19' && p.u != null ? 20 : 10;
    const inner = r.depth_mm - 2 * inset;
    const d = r.kind === 'u19' && p.u != null ? Math.min(s.d, r.depth_mm - 40) : s.d;
    const z = p.z_mm != null ? p.z_mm : p.flip ? inner - d : 0;
    return { inset, inner, d, z, top: r.depth_mm / 2 - inset };
  }
  /**
   * 機器の箱（mm）: {x, y, w, h, zMin, zMax, flip, rot}
   * flip: 前面がラックの後ろを向く（背面に付けた PDU など）。rot: 縦に付けた（柱のタップ）
   * 奥行の位置は placement.z_mm（前から何 mm 奥に置くか）。無ければ、前に寄せる（flip なら後ろに寄せる）
   * 置いていない機器は null
   */
  /**
   * 壁・ラックの側面に付けたときの寸法（世界の向き）。平たい機器（無線 AP）は広い面（幅 × 奥行）を当てる。
   * wall: 幅はそのまま、高さ = 奥行、厚さ（奥行の向き）= 高さ。side: 厚さ（左右の向き）= 高さ、高さ = 奥行、奥行 = 幅
   */
  function mountDims(dev, kind) {
    const s = dev.size;
    return kind === 'side' ? { w: s.h, h: s.d, d: s.w } : { w: s.w, h: s.d, d: s.h };
  }
  function deviceBox(state, dev, origins, _depth) {
    const p = dev.placement;
    if (!p) return null;
    origins = origins || rackOrigins(state);
    const s = dev.size;
    if (p.on) {
      // ほかの機器の天面に載せた: 下の機器の箱の上に、左から x_mm・前から z_mm
      if ((_depth || 0) > 8) return null;
      const base = state.devices.find((x) => x.id === p.on);
      if (!base || base.id === dev.id) return null;
      const bb = deviceBox(state, base, origins, (_depth || 0) + 1);
      if (!bb) return null;
      const zMax = bb.zMax - (p.z_mm || 0);
      return { x: bb.x + (p.x_mm || 0), y: bb.y + bb.h, w: s.w, h: s.h, zMin: zMax - s.d, zMax, flip: !!p.flip, rot: false, on: true };
    }
    if (p.outside) {
      const x = origins.get('__outside__') + (p.x_mm || 0);
      if (p.wall) {
        // 壁（ラックの外の後ろ）に付けた: 背面を壁に当て、広い面を部屋に向ける
        const m = mountDims(dev);
        return { x, y: p.y_mm || 0, w: m.w, h: m.h, zMin: -OUT_D / 2, zMax: -OUT_D / 2 + m.d, flip: false, rot: false, sx: m.w / s.w, sy: m.h / s.h, against: 'rear', mount: 'wall' };
      }
      const di = depthInfo(state, dev, p);
      const zMax = di.top - di.z;
      return { x, y: p.y_mm || 0, w: s.w, h: s.h, zMin: zMax - s.d, zMax, flip: !!p.flip, rot: false };
    }
    const r = state.racks.find((k) => k.id === p.rack);
    if (!r) return null;
    const x0 = origins.get(r.id);
    const half = r.depth_mm / 2;
    if (p.side) {
      // ラックの左右の側面に付けた: 広い面を側板に当てる（正面図では縁が、側面図では広い面が見える）
      const m = mountDims(dev, 'side');
      const zMax = half - (p.z_mm || 0);
      return { x: p.side === 'l' ? x0 - m.w : x0 + r.width_mm, y: p.y_mm ?? 1200, w: m.w, h: m.h, zMin: zMax - m.d, zMax, flip: false, rot: false, sx: m.w / s.w, sy: m.h / s.h, mount: 'side', side: p.side };
    }
    if (p.post) {
      const pb = postBox(r, p.post);
      const rot = !traits(dev).postOnly; // 横長のタップは縦にして付ける
      const w = rot ? s.h : s.w;
      const h = rot ? s.w : s.h;
      const x = pb.left ? x0 + pb.x + pb.w : x0 + pb.x - w;
      const inset = r.kind === 'u19' ? U19.rail : POST;
      const zMax = pb.front ? half - inset : -half + inset + s.d;
      return { x, y: p.y_mm ?? 100, w, h, zMin: zMax - s.d, zMax, flip: !pb.front, rot };
    }
    const di = depthInfo(state, dev, p);
    const zMax = di.top - di.z;
    if (r.kind === 'u19' && p.u != null) {
      const w = Math.min(s.w, 440);
      const h = (dev.u || 1) * U_MM;
      return { x: x0 + (r.width_mm - w) / 2, y: U19.base + (p.u - 1) * U_MM, w, h, zMin: zMax - di.d, zMax, flip: !!p.flip, rot: false, u: true };
    }
    const sh = rackShelves(r).find((k) => k.id === p.shelf);
    if (!sh) return null;
    const [ix] = rackInner(r);
    return { x: x0 + ix + (p.x_mm || 0), y: sh.surface, w: s.w, h: s.h, zMin: zMax - s.d, zMax, flip: !!p.flip, rot: false };
  }

  /** 面の部品の位置（面を正面から見た左下からの mm）を、世界の座標にする */
  function faceToWorld(box, face, x_mm, y_mm, dev) {
    const worldFace = (face === 'front') !== !!box.flip ? 'front' : 'rear';
    let fx = x_mm;
    let fy = y_mm;
    if (box.rot) {
      // 横長のものを縦にした: 元の左端が下に来る
      fx = y_mm;
      fy = dev.size.w - x_mm;
    }
    // 壁・側面に付けた: 箱の寸法が変わるので、面の上の位置を縮める・伸ばす
    if (box.sx) { fx *= box.sx; fy *= box.sy; }
    const x = worldFace === 'front' ? box.x + fx : box.x + box.w - fx;
    const out = { x, y: box.y + fy, z: worldFace === 'front' ? box.zMax : box.zMin, face: worldFace };
    if (box.against === worldFace) out.against = true; // 壁に当てた面（ケーブルは下へ出す）
    return out;
  }

  /** 世界の座標（x, y）を、機器の面の座標（その面を正面から見た左下からの mm）にする。faceToWorld の逆 */
  function worldToFace(box, face, wx, wy, dev) {
    const worldFace = (face === 'front') !== !!box.flip ? 'front' : 'rear';
    let fx = worldFace === 'front' ? wx - box.x : box.x + box.w - wx;
    let fy = wy - box.y;
    if (box.sx) { fx /= box.sx; fy /= box.sy; }
    if (box.rot) return { x_mm: dev.size.w - fy, y_mm: fx };
    return { x_mm: fx, y_mm: fy };
  }

  /** 面の中で、ほかの部品と重ならない場所を探す（上の段から、左から順に）。見つからなければ null */
  function freeSpot(occ, area, pitchX, pitchY) {
    for (let y = area.y + area.h - pitchY / 2; y >= area.y + pitchY / 2 - 0.01; y -= pitchY) {
      for (let x = area.x + pitchX / 2; x <= area.x + area.w - pitchX / 2 + 0.01; x += pitchX) {
        if (!occ.some((o) => Math.abs(o.x - x) < 14 && Math.abs(o.y - y) < 11)) return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
      }
    }
    return null;
  }
  const faceArea = (dev) => ({ x: 4, y: 4, w: Math.max(8, dev.size.w - 8), h: Math.max(8, dev.size.h - 8) });

  /**
   * ポートの位置（面の mm）。返り値: Map(portId → {x_mm, y_mm, face})
   * 位置を持つポート（型の位置・手で動かした位置）はそのまま。拡張カードのポートはスロットの金具の上。
   * 位置の無いポート（手で足したもの）は、その面の I/O の範囲（ioAreas）の空いているところに並べる。
   * 範囲が埋まっていれば面の中の空いているところ、それも無ければ面の中央に重ねる
   */
  function portLayout(dev) {
    const out = new Map();
    ['front', 'rear'].forEach((face) => {
      const ps = (dev.ports || []).filter((p) => (p.face || 'front') === face);
      const occ = [];
      ps.filter((p) => p.x_mm != null && p.y_mm != null).forEach((p) => {
        out.set(p.id, { x_mm: p.x_mm, y_mm: p.y_mm, face });
        occ.push({ x: p.x_mm, y: p.y_mm });
      });
      [...((dev.power && dev.power.inlets) || []), ...(dev.sockets || [])].forEach((e) => {
        if ((e.face || 'rear') === face && e.x_mm != null) occ.push({ x: e.x_mm, y: e.y_mm });
      });
      const free = ps.filter((p) => p.x_mm == null || p.y_mm == null);
      // スロットのカードのポートは、そのスロットの金具の上に並べる
      const slotOf = (p) => p.on && p.on !== 'onboard' && (dev.slots || []).find((x) => x.id === p.on);
      const bySlot = new Map();
      free.filter(slotOf).forEach((p) => {
        if (!bySlot.has(p.on)) bySlot.set(p.on, []);
        bySlot.get(p.on).push(p);
      });
      bySlot.forEach((list, sid) => {
        const s = (dev.slots || []).find((x) => x.id === sid);
        const wide = s.w_mm >= 100;
        list.forEach((p, i) => {
          const pos = s.orient === 'v'
            ? { x_mm: s.x_mm + s.w_mm / 2, y_mm: s.y_mm + s.h_mm - 14 - i * 16 }
            : { x_mm: s.x_mm + (wide ? 30 : 20) + i * (wide ? 17 : 15), y_mm: s.y_mm + s.h_mm / 2 };
          out.set(p.id, { ...pos, face: s.face || 'rear' });
          occ.push({ x: pos.x_mm, y: pos.y_mm });
        });
      });
      const rest = free.filter((p) => !slotOf(p));
      const area = (dev.ioAreas && dev.ioAreas[face]) || faceArea(dev);
      rest.forEach((p) => {
        const sfp = p.media === 'sfp';
        const spot = freeSpot(occ, area, sfp ? 18 : 16, 13) || freeSpot(occ, faceArea(dev), sfp ? 18 : 16, 13) || { x: dev.size.w / 2, y: dev.size.h / 2 };
        out.set(p.id, { x_mm: spot.x, y_mm: spot.y, face });
        occ.push(spot);
      });
    });
    return out;
  }
  /** 電源の口・コンセントの位置。位置が無ければ、その面の右寄りの空いているところに並べる */
  function elementLayout(dev, list) {
    const out = new Map();
    const occ = { front: [], rear: [] };
    const lay = portLayout(dev);
    lay.forEach((v) => occ[v.face].push({ x: v.x_mm, y: v.y_mm }));
    [...((dev.power && dev.power.inlets) || []), ...(dev.sockets || [])].forEach((e) => {
      if (e.x_mm != null) occ[e.face || 'rear'].push({ x: e.x_mm, y: e.y_mm });
    });
    (list || []).forEach((e) => {
      const face = e.face || 'rear';
      if (e.x_mm != null && e.y_mm != null) {
        out.set(e.id, { x_mm: e.x_mm, y_mm: e.y_mm, face });
        return;
      }
      const w = dev.size.w;
      const right = { x: w / 2, y: 4, w: w / 2 - 4, h: Math.max(8, dev.size.h - 8) };
      const spot = freeSpot(occ[face], right, 22, 22) || freeSpot(occ[face], faceArea(dev), 22, 22) || { x: Math.max(12, w - 20), y: dev.size.h / 2 };
      out.set(e.id, { x_mm: spot.x, y_mm: spot.y, face });
      occ[face].push(spot);
    });
    return out;
  }
  /** ポートの世界の位置 */
  function portPos(state, dev, portId, origins) {
    const b = deviceBox(state, dev, origins);
    if (!b) return null;
    const lay = portLayout(dev).get(portId);
    if (!lay) return null;
    return faceToWorld(b, lay.face, lay.x_mm, lay.y_mm, dev);
  }
  function inletPos(state, dev, inletId, origins) {
    const b = deviceBox(state, dev, origins);
    if (!b) return null;
    const lay = elementLayout(dev, dev.power && dev.power.inlets).get(inletId);
    return lay ? faceToWorld(b, lay.face, lay.x_mm, lay.y_mm, dev) : null;
  }
  function socketPos(state, dev, socketId, origins) {
    const b = deviceBox(state, dev, origins);
    if (!b) return null;
    const lay = elementLayout(dev, dev.sockets).get(socketId);
    return lay ? faceToWorld(b, lay.face, lay.x_mm, lay.y_mm, dev) : null;
  }

  // ------------------------------------------------------------------ ケーブルの経路
  /** 経路の既定: 柱に沿わせる（route が無い・mode が無いケーブル。2026-11-01 から。前は「自動（たるませる）」） */
  const DEFAULT_ROUTE = 'post';
  const routeMode = (c) => (c && c.route && c.route.mode) || DEFAULT_ROUTE;
  const ROUTE_MODES = [['post', '柱に沿わせる（既定）'], ['auto', '自動（たるませる）'], ['shelf', '棚板の縁に沿わせる'], ['manual', '手で決める（経由点）']];
  const ROUTE_POSTS = [['auto', '近い柱'], ['fl', '前・左'], ['fr', '前・右'], ['rl', '後・左'], ['rr', '後・右']];
  /** ケーブルの両端の世界の位置。kind: 'lan' | 'power' */
  function cableEnds(state, c, kind, origins) {
    origins = origins || rackOrigins(state);
    const dv = (id) => state.devices.find((d) => d.id === id);
    if (kind === 'power') {
      const a = dv(c.from.dev);
      const b = dv(c.to.dev);
      return [a && socketPos(state, a, c.from.socket, origins), b && inletPos(state, b, c.to.inlet, origins)];
    }
    const a = dv(c.a.dev);
    const b = dv(c.b.dev);
    return [a && portPos(state, a, c.a.port, origins), b && portPos(state, b, c.b.port, origins)];
  }
  /** 端の位置から、面の外へ少し出した点 */
  function stub(p, len) {
    // 壁に当てた面のポート: 壁の中へは出せないので、壁に沿って下へ出す
    if (p.against) return { x: p.x, y: Math.max(0, p.y - len), z: p.z + (p.face === 'rear' ? 6 : -6), face: p.face };
    return { x: p.x, y: p.y, z: p.z + (p.face === 'rear' ? -len : len), face: p.face };
  }
  /** 位置 p がどのラックの中か */
  function rackAt(state, origins, p) {
    return state.racks.find((r) => {
      const x0 = origins.get(r.id);
      return p.x >= x0 - 1 && p.x <= x0 + r.width_mm + 1;
    });
  }
  /** ラックの左右の柱の列の X（世界の座標）。19 インチラックはレールの外側 */
  function postColumns(r, x0) {
    if (r.kind === 'u19') return { l: x0 + (r.width_mm - U19.inner) / 2 - 20, r: x0 + (r.width_mm + U19.inner) / 2 + 20 };
    return { l: x0 + POST / 2, r: x0 + r.width_mm - POST / 2 };
  }
  /** 前と後ろの柱の Z（柱の中心） */
  function postZs(r) {
    const pw = r.kind === 'u19' ? U19.rail : POST;
    return { f: r.depth_mm / 2 - pw / 2, r: -r.depth_mm / 2 + pw / 2 };
  }
  /** 両端から近い柱の列（左右）。forced: 'fl' などで決め打ち */
  function pickColumn(r, x0, ax, bx, forced) {
    const c = postColumns(r, x0);
    if (forced && forced !== 'auto') return forced[1] === 'l' ? c.l : c.r;
    return Math.abs(ax - c.l) + Math.abs(bx - c.l) <= Math.abs(ax - c.r) + Math.abs(bx - c.r) ? c.l : c.r;
  }
  /** 両端から近い柱（前・後ろ）の Z。両端の Z の間にあれば、行って戻る区間が無い */
  function pickPostZ(r, az, bz, forced) {
    const z = postZs(r);
    if (forced && forced !== 'auto') return forced[0] === 'f' ? z.f : z.r;
    return Math.abs(az - z.f) + Math.abs(bz - z.f) <= Math.abs(az - z.r) + Math.abs(bz - z.r) ? z.f : z.r;
  }
  /**
   * 柱に沿わせるときの、柱の面の外側の点（x, z）。柱の中心ではなく、選んだ面から少し離れたところを通す。
   * face: inner（ラックの中に向いた面）/ outer（ラックの横に向いた面）/ front / rear。'auto' か無しなら、両端に近い面。
   * 同じ面の上で、LAN と電源は少し離して並べる（KIND_LANE）
   */
  const POST_FACES = [['auto', '自動（両端に近い面）'], ['inner', '内側（ラックの中に向いた面）'], ['outer', '外側（ラックの横に向いた面）'], ['front', '前の面'], ['rear', '後ろの面']];
  const FACE_GAP = 6; // 柱の面からケーブルの中心まで（mm）
  // 同じ面の上で LAN と電源を分ける: 面に沿って左右に（lane）、面から離す距離も変える（gap）。正面図でも側面図でも 2 本に見える
  const KIND_LANE = { lan: -6, power: 6 };
  const KIND_GAP = { lan: 0, power: 10 };
  function postRun(r, x0, ax, az, bx, bz, route, kind) {
    const cx = pickColumn(r, x0, ax, bx, route.post);
    const cz = pickPostZ(r, az, bz, route.post);
    const pw = r.kind === 'u19' ? U19.rail : POST;
    const left = Math.abs(cx - postColumns(r, x0).l) < 0.5;
    const off = pw / 2 + FACE_GAP + (KIND_GAP[kind] || 0);
    const lane = KIND_LANE[kind] || 0;
    const cand = {
      inner: { x: cx + (left ? off : -off), z: cz + lane },
      outer: { x: cx + (left ? -off : off), z: cz + lane },
      front: { x: cx + lane, z: cz + off },
      rear: { x: cx + lane, z: cz - off },
    };
    let face = route.face && cand[route.face] ? route.face : null;
    if (!face) {
      const cost = (q) => Math.abs(ax - q.x) + Math.abs(az - q.z) + Math.abs(bx - q.x) + Math.abs(bz - q.z);
      face = ['inner', 'front', 'rear', 'outer'].reduce((best, f) => (cost(cand[f]) < cost(cand[best]) - 0.5 ? f : best), 'inner');
    }
    return { ...cand[face], face, column: { x: cx, z: cz, w: pw } };
  }
  // ------------------------------------------------------------------ 柱・棚板・機器を避ける
  /** ラックの中でケーブルが通り抜けてはいけない箱: 柱・棚板・機器（skip の機器は除く）。世界の座標の mm */
  function rackObstacles(state, r, origins, skip) {
    const x0 = origins.get(r.id);
    const half = r.depth_mm / 2;
    const out = [];
    const [il, ir] = rackInner(r);
    rackShelves(r).forEach((sh) => {
      const zh = r.kind === 'u19' ? half - 20 : half;
      out.push({ kind: 'plate', label: sh.label, x0: x0 + (r.kind === 'u19' ? il : 0), x1: x0 + (r.kind === 'u19' ? ir : r.width_mm), y0: sh.plate[0], y1: sh.plate[1], z0: -zh, z1: zh });
    });
    POSTS.forEach(([pp]) => {
      const pb = postBox(r, pp);
      out.push({ kind: 'post', x0: x0 + pb.x, x1: x0 + pb.x + pb.w, y0: 0, y1: rackHeight(r), z0: pb.front ? half - pb.w : -half, z1: pb.front ? half : -half + pb.w });
    });
    state.devices.forEach((d) => {
      if ((skip && skip.has(d.id)) || !d.placement || rootPlace(state, d) !== r.id) return;
      const b = deviceBox(state, d, origins);
      if (b) out.push({ kind: 'dev', label: d.name, x0: b.x, x1: b.x + b.w, y0: b.y, y1: b.y + b.h, z0: b.zMin, z1: b.zMax });
    });
    return out;
  }
  /** 線分が箱の中を通るか（箱の面に沿うだけなら通らない） */
  function segHits(p, q, b) {
    const e = 1;
    return Math.min(p.x, q.x) < b.x1 - e && Math.max(p.x, q.x) > b.x0 + e && Math.min(p.y, q.y) < b.y1 - e && Math.max(p.y, q.y) > b.y0 + e && Math.min(p.z, q.z) < b.z1 - e && Math.max(p.z, q.z) > b.z0 + e;
  }
  const clearRun = (p, q, obs) => !obs.some((b) => segHits(p, q, b));
  /** 経路（両端の 2 点ずつを除く区間）が箱の中を通る数 */
  function countHits(pts, obs) {
    let n = 0;
    for (let i = 2; i < pts.length - 1; i++) n += obs.filter((b) => segHits(pts[i - 1], pts[i], b)).length;
    return n;
  }
  const AVOID_GAP = 8;
  /**
   * 1 本の区間が箱を通り抜けるなら、回り込む点の列を返す（通り抜けなければ []）。
   * 上下の区間: ぶつかる高さの手前で、近い向き（左右か前後）に箱の外へ出て、越えたら元の列に戻る（棚板の縁の外を回る）。
   * 横の区間: ぶつかる所の手前で、もう 1 つの横の向きに箱の外へ出て、越えたら戻る（柱の外を回る）
   */
  function avoidSegment(p, q, obs) {
    // 区間の端が箱の中にあるもの（曲がり角が箱の中）は、ここでは直せないので回り込まない（行ったり来たりさせない）
    const inside = (pt, b) => pt.x > b.x0 + 1 && pt.x < b.x1 - 1 && pt.y > b.y0 + 1 && pt.y < b.y1 - 1 && pt.z > b.z0 + 1 && pt.z < b.z1 - 1;
    const hits = obs.filter((b) => segHits(p, q, b) && !inside(p, b) && !inside(q, b));
    if (!hits.length) return [];
    const g = AVOID_GAP;
    const P3 = (x, y, z) => ({ x, y, z });
    const dx = Math.abs(q.x - p.x);
    const dy = Math.abs(q.y - p.y);
    const dz = Math.abs(q.z - p.z);
    const near = (list, from) => list.sort((m, n) => Math.abs(m.x - from.x) + Math.abs(m.z - from.z) - (Math.abs(n.x - from.x) + Math.abs(n.z - from.z)))[0];
    if (dy >= dx && dy >= dz) {
      const up = q.y > p.y;
      // ぶつかる高さの範囲（回り込んだ列でも当たるものは含める）
      let lo = Math.min(...hits.map((b) => b.y0)) - g;
      let hi = Math.max(...hits.map((b) => b.y1)) + g;
      lo = Math.max(lo, Math.min(p.y, q.y));
      hi = Math.min(hi, Math.max(p.y, q.y));
      const ya = up ? lo : hi;
      const yb = up ? hi : lo;
      const cands = [];
      hits.forEach((b) => cands.push({ x: b.x0 - g, z: p.z }, { x: b.x1 + g, z: p.z }, { x: p.x, z: b.z0 - g }, { x: p.x, z: b.z1 + g }));
      const ok = cands.filter((c) => clearRun(P3(c.x, ya, c.z), P3(c.x, yb, c.z), obs) && clearRun(P3(p.x, ya, p.z), P3(c.x, ya, c.z), obs) && clearRun(P3(c.x, yb, c.z), P3(p.x, yb, p.z), obs));
      const c = near(ok.length ? ok : cands, p);
      return [P3(p.x, ya, p.z), P3(c.x, ya, c.z), P3(c.x, yb, c.z), P3(p.x, yb, p.z)];
    }
    const ax = dx >= dz ? 'x' : 'z';
    const ot = ax === 'x' ? 'z' : 'x';
    const fwd = q[ax] > p[ax];
    const lo = Math.max(Math.min(p[ax], q[ax]), Math.min(...hits.map((b) => b[`${ax}0`])) - g);
    const hi = Math.min(Math.max(p[ax], q[ax]), Math.max(...hits.map((b) => b[`${ax}1`])) + g);
    const sa = fwd ? lo : hi;
    const sb = fwd ? hi : lo;
    const mk = (a, axis2, v) => {
      const pt = { x: p.x, y: p.y, z: p.z };
      pt[ax] = a;
      pt[axis2] = v;
      return pt;
    };
    // 回り込む向き: もう 1 つの横の向き（柱の外を回る）か、上下（機器の上や下を越える）。床より下には行かない
    const opts = [];
    [ot, 'y'].forEach((k) => {
      opts.push({ k, v: Math.min(...hits.map((b) => b[`${k}0`])) - g }, { k, v: Math.max(...hits.map((b) => b[`${k}1`])) + g });
    });
    const valid = opts.filter((o) => o.k !== 'y' || o.v >= 10);
    const ok = valid.filter((o) => clearRun(mk(sa, o.k, p[o.k]), mk(sa, o.k, o.v), obs) && clearRun(mk(sa, o.k, o.v), mk(sb, o.k, o.v), obs) && clearRun(mk(sb, o.k, o.v), mk(sb, o.k, p[o.k]), obs));
    const o = (ok.length ? ok : valid).sort((m, n) => Math.abs(m.v - p[m.k]) - Math.abs(n.v - p[n.k]))[0];
    return [mk(sa, o.k, p[o.k]), mk(sa, o.k, o.v), mk(sb, o.k, o.v), mk(sb, o.k, p[o.k])];
  }
  /** 経路の真ん中の区間（両端の 2 点ずつは触らない）で、柱・棚板・機器を通り抜けるところを回り込ませる */
  function avoidObstacles(pts, obs) {
    if (!obs.length || pts.length < 4) return pts;
    let mid = pts.slice(1, -1);
    for (let iter = 0; iter < 3; iter++) {
      const out = [mid[0]];
      let changed = false;
      for (let i = 1; i < mid.length; i++) {
        const det = avoidSegment(mid[i - 1], mid[i], obs);
        if (det.length) {
          out.push(...det);
          changed = true;
        }
        out.push(mid[i]);
      }
      mid = out;
      if (!changed) break;
    }
    return [pts[0], ...mid, pts[pts.length - 1]];
  }

  /** 経由点の列を整える: 両端の 2 点ずつは残し、重なった点と一直線の途中の点を除く */
  function tidy(pts) {
    if (pts.length <= 4) return pts;
    const A = pts[0];
    const B = pts[pts.length - 1];
    const mid = [];
    const same = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.5;
    pts.slice(1, -1).forEach((p) => {
      if (!mid.length || !same(mid[mid.length - 1], p)) mid.push(p);
    });
    // a と b（面から出した点）は必ず残す
    const out = [mid[0]];
    for (let i = 1; i < mid.length - 1; i++) {
      const p = out[out.length - 1];
      const q = mid[i];
      const n = mid[i + 1];
      const u = [q.x - p.x, q.y - p.y, q.z - p.z];
      const v = [n.x - q.x, n.y - q.y, n.z - q.z];
      const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      if (cross < 1e-6 * (1 + Math.hypot(...u) * Math.hypot(...v)) && dot > 0) continue; // 同じ向きに一直線
      out.push(q);
    }
    out.push(mid[mid.length - 1]);
    return [A, ...out, B];
  }
  /**
   * ケーブルの経路（世界の座標の点の列）。[端, 面から出した点, ...経由点, 面から出した点, 端]
   * route.mode:
   *   auto（たるませる）
   *   post（柱に沿わせる）: 面から出して横に柱の列まで → 奥行の向きに柱まで → 柱に沿って上下 → 奥行の向きに相手の面まで → 横に相手まで
   *   shelf（棚板の縁に沿わせる）: 棚板の高さまで下ろして横に通す。奥行を変えるのは棚の脇、段を変えるのは柱
   *   manual（route.points を通る）
   * route.post: 柱を決め打ちにする（'fl' 'fr' 'rl' 'rr'。'auto' か無しなら近い柱）
   * 奥行の向きの区間は、両端の Z の間で済むようにする（前の柱 → 後ろの柱 → 機器の背面、のような折り返しを作らない）
   */
  function cablePath(state, c, kind, origins) {
    origins = origins || rackOrigins(state);
    const [A, B] = cableEnds(state, c, kind, origins);
    if (!A || !B) return null;
    const a = stub(A, 40);
    const b = stub(B, 40);
    const route = c.route || {};
    const mode = routeMode(c);
    if (mode === 'manual' && Array.isArray(route.points) && route.points.length) {
      return [A, a, ...route.points.map((p) => ({ ...p })), b, B];
    }
    if (mode === 'post' || mode === 'shelf') {
      // ぶつかりを避ける相手: 全部のラックの柱・棚板・機器（両端の機器も。端から面の外へ出した区間だけは調べない）。
      // 両端のラックだけでなく、床を通る区間がくぐる、間のラックも入れる
      const obs = state.racks.flatMap((r) => rackObstacles(state, r, origins, null));
      const build = (route) => {
        // 端のラック。ラックの側面に付けた機器は、左右の位置がラックの外でも、付けたラックの端として扱う
        const sideRack = (i) => {
          const id = kind === 'power' ? (i === 0 ? c.from.dev : c.to.dev) : (i === 0 ? c.a.dev : c.b.dev);
          const pl = (state.devices.find((x) => x.id === id) || {}).placement;
          return pl && pl.side ? state.racks.find((k) => k.id === pl.rack) || null : null;
        };
        const ra = sideRack(0) || rackAt(state, origins, A);
        const rb = sideRack(1) || rackAt(state, origins, B);
        const floorY = 30;
        const P = (x, y, z) => ({ x, y, z });
        const pts = [A, a];
        const levelOf = (p, r) => {
          const below = rackShelves(r).filter((s) => s.surface <= p.y + 1).sort((x, y) => y.surface - x.surface)[0];
          return below ? below.surface + 6 : Math.max(floorY, p.y - 30); // 棚板の上に載せる（板の中を通さない）
        };
        /*
         * 棚に置いた機器（重ねた機器は、いちばん下の機器が載っている棚）の端は、ポートの高さのまま柱へ横に渡さず、
         * 機器の前（背面のポートなら後ろ）を棚板まで下ろす（柱に沿わせるときだけ）。
         * 機器の面が棚板の縁に近ければ、縁の面（板の厚みのまん中）に沿わせる（lip）。19 インチラックはレールの前。
         * 縁から遠ければ（背の低い機器を前に置いた背面など）、縁まで出さずに棚の上に這わせる（後ろへ行って戻らない）。
         * 返り値: {pre: 面から出した点から下ろした所までの点の列, p: その点, lip, sh, key} か null（U に付けた・柱に付けた・ラックの外の機器）
         */
        const EDGE_NEAR = 80;
        const shelfLane = (i, s, F) => {
          if (mode !== 'post') return null;
          const id = kind === 'power' ? (i === 0 ? c.from.dev : c.to.dev) : (i === 0 ? c.a.dev : c.b.dev);
          const d = state.devices.find((x) => x.id === id);
          const base = d && baseOf(state, d);
          const pl = base && base.placement;
          if (!pl || !pl.rack || !pl.shelf || pl.post) return null;
          const r = state.racks.find((k) => k.id === pl.rack);
          const sh = r && rackShelves(r).find((k) => k.id === pl.shelf);
          if (!sh || s.y < sh.surface) return null;
          const rear = s.face === 'rear';
          const sign = rear ? -1 : 1;
          const edge = sign * (r.depth_mm / 2);
          const top = sh.surface + 6 + (KIND_GAP[kind] || 0) / 2;
          if (sign * (edge - F.z) > EDGE_NEAR) {
            const q = P(s.x, top, s.z);
            return { pre: [q], p: q, lip: false, sh, shelf: `${r.id}:${sh.id}`, key: `${r.id}:${sh.id}:top` };
          }
          const ze = edge + sign * (FACE_GAP + (KIND_GAP[kind] || 0));
          const yl = (sh.plate[0] + sh.plate[1]) / 2;
          const pre = sign * (s.z - ze) < -1
            ? [P(s.x, top, s.z), P(s.x, top, ze), P(s.x, yl, ze)] // 面が縁より奥: 棚の上を縁まで出てから下ろす
            : [P(s.x, yl, s.z), P(s.x, yl, ze)];
          return { pre, p: pre[pre.length - 1], lip: true, sh, shelf: `${r.id}:${sh.id}`, key: `${r.id}:${sh.id}:${rear ? 'r' : 'f'}` };
        };
        const La = shelfLane(0, a, A);
        const Lb = shelfLane(1, b, B);
        const Pa = La ? La.p : a;
        const Pb = Lb ? Lb.p : b;
        const preA = La ? La.pre : [];
        const preB = Lb ? Lb.pre.slice().reverse() : [];
        // 縁から柱の面へ回り込む高さ（棚板のすぐ上と下）。柱の面をふさぐ機器を調べる高さに入れる
        const turnYs = [La, Lb].filter((L) => L && L.lip).flatMap((L) => [L.sh.plate[1] + 8, L.sh.plate[0] - 8]);
        // 端 p から、柱の面の列 (tx, tz) までの曲がり方: 先に横（X）か、先に奥行（Z）か。ぶつかりの少ないほう
        const legTo = (p, tx, tz) => {
          const xz = [P(tx, p.y, p.z), P(tx, p.y, tz)];
          const zx = [P(p.x, p.y, tz), P(tx, p.y, tz)];
          const hits = (list) => {
            let n = 0;
            let prev = p;
            list.forEach((q) => { n += obs.filter((bx) => segHits(prev, q, bx)).length; prev = q; });
            return n;
          };
          return hits(zx) < hits(xz) ? zx : xz;
        };
        // 縁（lip）から柱の面の列 (tx, tz) へ: 縁に沿って柱の列まで進み、奥へ入るときに棚板に当たるなら、
        // 棚板の上か下（もう片方の端の高さのほう）へ出てから入る
        const fromLane = (L, p, tx, tz, towardY) => {
          if (!L || !L.lip) return legTo(p, tx, tz);
          const along = P(tx, p.y, p.z);
          const into = P(tx, p.y, tz);
          if (!obs.some((o) => o.kind === 'plate' && segHits(along, into, o))) return [along, into];
          const yc = towardY >= p.y ? L.sh.plate[1] + 8 : L.sh.plate[0] - 8;
          return [along, P(tx, yc, p.z), P(tx, yc, tz)];
        };
        // 柱の面の列が、端の高さで機器の中に入るなら（柱にぴったり付けた機器が面をふさぐ）、面に沿って機器の外までずらす。
        // 内側・外側の面は前後（Z）に、前・後ろの面は左右（X）にずらす。棚板は上下の区間で回り込むので、ここでは見ない
        const clearColumn = (pr, ys) => {
          const along = pr.face === 'inner' || pr.face === 'outer' ? 'z' : 'x';
          const k0 = along === 'z' ? 'z0' : 'x0';
          const k1 = along === 'z' ? 'z1' : 'x1';
          const solid = obs.filter((o) => o.kind !== 'plate');
          const blockedAt = (pos) => solid.filter((o) => ys.some((y) => {
            const pt = { x: along === 'x' ? pos : pr.x, y, z: along === 'z' ? pos : pr.z };
            return pt.x > o.x0 + 0.5 && pt.x < o.x1 - 0.5 && pt.y > o.y0 + 0.5 && pt.y < o.y1 - 0.5 && pt.z > o.z0 + 0.5 && pt.z < o.z1 - 0.5;
          }));
          let pos = pr[along];
          for (let i = 0; i < 4; i++) {
            const bl = blockedAt(pos);
            if (!bl.length) break;
            const opts = [Math.min(...bl.map((o) => o[k0])) - AVOID_GAP, Math.max(...bl.map((o) => o[k1])) + AVOID_GAP].filter((v) => !blockedAt(v).length);
            const cand = (opts.length ? opts : [Math.max(...bl.map((o) => o[k1])) + AVOID_GAP]).sort((m, n) => Math.abs(m - pr[along]) - Math.abs(n - pr[along]))[0];
            pos = cand;
          }
          return { ...pr, [along]: pos };
        };
        if (ra && ra === rb) {
          const x0 = origins.get(ra.id);
          const pr = clearColumn(postRun(ra, x0, Pa.x, Pa.z, Pb.x, Pb.z, route, kind), [Pa.y, Pb.y, ...turnYs, mode === 'shelf' ? levelOf(a, ra) : Pa.y, mode === 'shelf' ? levelOf(b, ra) : Pb.y]);
          const px = pr.x;
          const zp = pr.z;
          if (mode === 'post') {
            const sameShelf = La && Lb && La.shelf === Lb.shelf;
            if (sameShelf && La.lip && Lb.lip && La.key === Lb.key) {
              // 同じ棚の同じ縁どうしは、柱まで行かずに縁に沿ってつなぐ
              pts.push(...preA, ...preB);
            } else if (sameShelf && La.lip !== Lb.lip) {
              // 同じ棚で、片方は棚の上に下ろした端: 棚の上を相手の縁まで進み、縁に下りて、縁に沿ってつなぐ
              const T = La.lip ? Lb : La;
              const E = La.lip ? La : Lb;
              const conv = [P(T.p.x, T.p.y, E.p.z), P(T.p.x, E.p.y, E.p.z)];
              pts.push(...preA, ...(T === La ? conv : conv.reverse()), ...preB);
            } else if (sameShelf && !La.lip && !Lb.lip) {
              // 同じ棚で、両方とも棚の上: 棚の上でつなぐ
              pts.push(...preA, ...legTo(Pa, Pb.x, Pb.z), ...preB);
            } else pts.push(...preA, ...fromLane(La, Pa, px, zp, Pb.y), ...fromLane(Lb, Pb, px, zp, Pa.y).reverse(), ...preB);
          } else {
            const ya = levelOf(a, ra);
            const yb = levelOf(b, ra);
            pts.push(P(a.x, ya, a.z));
            if (Math.abs(ya - yb) < 1) {
              // 同じ段: まっすぐ横に通れるならそのまま。通れなければ柱の面の列（棚の脇）を経由する
              const direct = Math.abs(a.z - b.z) < 1 && clearRun(P(a.x, ya, a.z), P(b.x, ya, b.z), obs);
              if (!direct) pts.push(...legTo(P(a.x, ya, a.z), px, zp), ...legTo(P(b.x, ya, b.z), px, zp).reverse());
              pts.push(P(b.x, ya, b.z));
            } else {
              pts.push(...legTo(P(a.x, ya, a.z), px, zp), ...legTo(P(b.x, yb, b.z), px, zp).reverse(), P(b.x, yb, b.z));
            }
          }
          pts.push(b, B);
          return tidy(avoidObstacles(tidy(pts), obs));
        }
        // ラックが違う（またはラックの外）: 柱を下りて床を通る
        let z = a.z;
        if (ra) {
          const pr = clearColumn(postRun(ra, origins.get(ra.id), Pa.x, Pa.z, b.x, Pa.z, route, kind), [Pa.y, floorY, ...turnYs]);
          z = pr.z;
          pts.push(...preA, ...fromLane(La, Pa, pr.x, z, floorY), P(pr.x, floorY, z));
        } else pts.push(P(a.x, floorY, a.z));
        if (rb) {
          const pr = clearColumn(postRun(rb, origins.get(rb.id), Pb.x, Pb.z, a.x, Pb.z, route, kind), [Pb.y, floorY, ...turnYs]);
          pts.push(P(pr.x, floorY, z), P(pr.x, floorY, pr.z), ...fromLane(Lb, Pb, pr.x, pr.z, floorY).reverse(), ...preB);
        } else pts.push(P(b.x, floorY, z), P(b.x, floorY, b.z));
        pts.push(b, B);
        return tidy(avoidObstacles(tidy(pts), obs));
      };
      if (route.face) return build(route);
      // 面が自動なら、4 つの面を試して、ぶつかりが残らず短いものを選ぶ
      let best = null;
      ['inner', 'front', 'rear', 'outer'].forEach((face) => {
        const pts = build({ ...route, face });
        const score = countHits(pts, obs) * 1e6 + pathLength(pts);
        if (!best || score < best.score - 0.5) best = { pts, score };
      });
      return best.pts;
    }
    // 自動: 低いほうの端より下にたるませる
    const sag = 80 + (Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) * 0.12;
    const mid = { x: (a.x + b.x) / 2, y: Math.max(15, Math.min(a.y, b.y) - sag), z: (a.z + b.z) / 2, auto: true };
    return [A, a, mid, b, B];
  }
  /**
   * centripetal Catmull-Rom で点の列（[x, y, z] の配列）をなめらかにする。three.js の CatmullRomCurve3（'centripetal'）と同じ計算。
   * 自動（たるませる）の経路を、3D・STL・側面図で同じ形に描くために使う。区間ごとの点の数は長さに合わせる
   */
  function smoothPath(pts) {
    const n = pts.length;
    if (n < 3) return pts.map((p) => p.slice());
    const out = [];
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    for (let i = 0; i < n - 1; i++) {
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p0 = i > 0 ? pts[i - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]];
      const p3 = i + 2 < n ? pts[i + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]];
      let dt0 = d2(p0, p1) ** 0.25;
      let dt1 = d2(p1, p2) ** 0.25;
      let dt2 = d2(p2, p3) ** 0.25;
      if (dt1 < 1e-4) dt1 = 1;
      if (dt0 < 1e-4) dt0 = dt1;
      if (dt2 < 1e-4) dt2 = dt1;
      const coef = [0, 1, 2].map((k) => {
        let t1 = (p1[k] - p0[k]) / dt0 - (p2[k] - p0[k]) / (dt0 + dt1) + (p2[k] - p1[k]) / dt1;
        let t2 = (p2[k] - p1[k]) / dt1 - (p3[k] - p1[k]) / (dt1 + dt2) + (p3[k] - p2[k]) / dt2;
        t1 *= dt1;
        t2 *= dt1;
        return [p1[k], t1, -3 * p1[k] + 3 * p2[k] - 2 * t1 - t2, 2 * p1[k] - 2 * p2[k] + t1 + t2];
      });
      const steps = Math.max(2, Math.min(48, Math.ceil(Math.sqrt(d2(p1, p2)) / 25)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        out.push(coef.map(([c0, c1, c2, c3]) => c0 + c1 * t + c2 * t * t + c3 * t * t * t));
      }
    }
    out.push(pts[n - 1].slice());
    return out;
  }
  /** ケーブルの線（世界の座標の {x, y, z} の列）。自動の経路はなめらかにし、床（y = floorY）より下に潜らせない */
  function cablePolyline(state, c, kind, origins, floorY) {
    const pts = cablePath(state, c, kind, origins);
    if (!pts) return null;
    const mode = routeMode(c);
    if (mode !== 'auto') return pts;
    const fy = floorY ?? 5;
    return smoothPath(pts.map((p) => [p.x, p.y, p.z])).map(([x, y, z]) => ({ x, y: Math.max(fy, y), z }));
  }
  /**
   * ベルクロ（束ねた所）: 同じ種類（LAN どうし・電源どうし）のケーブルが 2 本以上、同じ直線の区間を通る所に、
   * およそ 250 mm ごとに結束の印を置く。直線の区間は、X・Y・Z のどれかに沿ったもの（柱・棚の縁・床・手で決めた経由点）。
   * 返り値: [{kind, axis: 'x' | 'y' | 'z', x, y, z, ids, count}]
   */
  const VELCRO_EVERY = 250;
  function cableBundles(state, origins) {
    origins = origins || rackOrigins(state);
    const segs = { lan: [], power: [] };
    const add = (kind, c) => {
      const line = cablePolyline(state, c, kind, origins);
      if (!line) return;
      for (let i = 1; i < line.length; i++) {
        const p = line[i - 1];
        const q = line[i];
        const dx = Math.abs(q.x - p.x);
        const dy = Math.abs(q.y - p.y);
        const dz = Math.abs(q.z - p.z);
        let axis = null;
        if (dy < 0.5 && dz < 0.5 && dx >= 60) axis = 'x';
        else if (dx < 0.5 && dz < 0.5 && dy >= 60) axis = 'y';
        else if (dx < 0.5 && dy < 0.5 && dz >= 60) axis = 'z';
        if (!axis) continue;
        const others = ['x', 'y', 'z'].filter((k) => k !== axis);
        segs[kind].push({ id: c.id, axis, fixed: others.map((k) => p[k]), lo: Math.min(p[axis], q[axis]), hi: Math.max(p[axis], q[axis]) });
      }
    };
    state.cables.forEach((c) => add('lan', c));
    (state.powerCables || []).forEach((c) => add('power', c));
    const out = [];
    Object.entries(segs).forEach(([kind, list]) => {
      const groups = [];
      list.forEach((sg) => {
        const g = groups.find((x) => x.axis === sg.axis && Math.abs(x.fixed[0] - sg.fixed[0]) < 3 && Math.abs(x.fixed[1] - sg.fixed[1]) < 3);
        if (g) g.segs.push(sg);
        else groups.push({ axis: sg.axis, fixed: sg.fixed, segs: [sg] });
      });
      groups.forEach((g) => {
        if (new Set(g.segs.map((x) => x.id)).size < 2) return;
        const cuts = [...new Set(g.segs.flatMap((x) => [x.lo, x.hi]))].sort((a, b) => a - b);
        const runs = [];
        for (let i = 0; i < cuts.length - 1; i++) {
          const lo = cuts[i];
          const hi = cuts[i + 1];
          const ids = [...new Set(g.segs.filter((x) => x.lo <= lo + 0.1 && x.hi >= hi - 0.1).map((x) => x.id))].sort();
          const last = runs[runs.length - 1];
          if (ids.length < 2) continue;
          if (last && last.key === ids.join(',') && Math.abs(last.hi - lo) < 0.5) last.hi = hi;
          else runs.push({ key: ids.join(','), ids, lo, hi });
        }
        runs.forEach((rn) => {
          const L = rn.hi - rn.lo;
          if (L < 120) return;
          const n = Math.max(1, Math.floor(L / VELCRO_EVERY));
          const others = ['x', 'y', 'z'].filter((k) => k !== g.axis);
          for (let k = 1; k <= n; k++) {
            const p = { [g.axis]: rn.lo + (L * k) / (n + 1), [others[0]]: g.fixed[0], [others[1]]: g.fixed[1] };
            out.push({ kind, axis: g.axis, x: p.x, y: p.y, z: p.z, ids: rn.ids, count: rn.ids.length });
          }
        });
      });
    });
    return out;
  }

  /**
   * ケーブルを選んだときに両端に出す札: [{pos（世界の座標）, here（この端）, there（対向）}]
   * kind: 'lan' | 'power'
   */
  function cableEndLabels(state, c, kind, origins) {
    const ends = cableEnds(state, c, kind, origins);
    const dv = (id) => state.devices.find((d) => d.id === id);
    const portText = (end) => {
      const d = dv(end.dev);
      const p = d && d.ports.find((x) => x.id === end.port);
      const media = p ? (p.media === 'sfp' ? (p.module === 'rj45' ? 'SFP・RJ45 モジュール' : 'SFP') : 'RJ45') : '';
      const where = p && p.on && p.on !== 'onboard' ? `・拡張カード ${p.on}` : '';
      return `${d ? d.name : end.dev} ${end.port}${media ? `（${media}${where}）` : ''}`;
    };
    let texts;
    if (kind === 'power') {
      const src = dv(c.from.dev);
      const dst = dv(c.to.dev);
      const s = `${src ? src.name : c.from.dev} のコンセント ${c.from.socket}`;
      const t = `${dst ? dst.name : c.to.dev} の電源の口 ${c.to.inlet}`;
      texts = [[s, t], [t, s]];
    } else {
      const s = portText(c.a);
      const t = portText(c.b);
      texts = [[s, t], [t, s]];
    }
    return ends.map((pos, i) => (pos ? { pos, here: texts[i][0], there: texts[i][1], face: pos.face } : null)).filter(Boolean);
  }

  /** 経路の長さ（mm） */
  function pathLength(pts) {
    let s = 0;
    for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
    return s;
  }
  /** ケーブルの長さの目安（m）。経路の長さ × 1.1 + 0.2 m を、よく売っている長さに切り上げる */
  const STOCK = [0.5, 1, 1.5, 2, 3, 5, 7, 10, 15, 20, 30];
  function estimateLength(state, cable, kind) {
    const pts = cablePath(state, cable, kind || 'lan');
    if (!pts) return null;
    const need = (pathLength(pts) * 1.1) / 1000 + 0.2;
    return STOCK.find((s) => s >= need) || Math.ceil(need);
  }

  // ------------------------------------------------------------------ 機器の上に機器を重ねる
  /** placement.on を下へたどった、いちばん下の機器（ラックや棚・ラックの外に直に置いたもの）。たどれなければ null */
  function baseOf(state, dev) {
    let d = dev;
    const seen = new Set();
    while (d && d.placement && d.placement.on) {
      if (seen.has(d.id) || seen.size > 8) return null;
      seen.add(d.id);
      d = state.devices.find((x) => x.id === d.placement.on);
    }
    return d || null;
  }
  /** 置き場所の大もと: ラックの id か '__outside__'。未設置・たどれなければ null */
  function rootPlace(state, dev) {
    const b = baseOf(state, dev);
    if (!b || !b.placement) return null;
    return b.placement.outside ? '__outside__' : b.placement.rack || null;
  }
  /** 上に載っている機器（重ねたものを上の段まで全部） */
  function stackedOn(state, dev) {
    const out = [];
    const q = [dev.id];
    const seen = new Set([dev.id]);
    while (q.length) {
      const id = q.shift();
      state.devices.forEach((d) => {
        if (d.placement && d.placement.on === id && !seen.has(d.id)) {
          seen.add(d.id);
          out.push(d);
          q.push(d.id);
        }
      });
    }
    return out;
  }
  /** 載せられる機器か（下の機器として） */
  function canCarry(state, base, dev) {
    if (!base || !base.placement || base.id === dev.id) return false;
    if (base.placement.post || base.placement.side || base.placement.wall || base.type === 'outlet') return false;
    if (stackedOn(state, dev).some((x) => x.id === base.id)) return false;
    return !!baseOf(state, base);
  }

  // ------------------------------------------------------------------ 置けるかの確認
  function overlap(a, b) {
    const e = 0.5;
    return a.x < b.x + b.w - e && b.x < a.x + a.w - e && a.y < b.y + b.h - e && b.y < a.y + a.h - e && a.zMin < b.zMax - e && b.zMin < a.zMax - e;
  }
  /**
   * 置き場所 p に機器 dev を置けるか。返り値: 理由の文字列（置けるなら ''）
   * p.on（ほかの機器の天面）なら、天面からはみ出さないか、上の棚板・ほかの機器に当たらないか。
   * 上に機器が載っている機器を動かすときは、載っている機器も一緒に動くので、それらが当たらないかも見る
   */
  function canPlace(state, dev, p) {
    if (!p) return '';
    const origins = rackOrigins(state);
    if (traits(dev).postOnly && !p.post && !p.outside) return '縦型 PDU はラックの柱に付ける';
    let r = null;
    let outside = !!p.outside;
    if (p.on) {
      const base = state.devices.find((x) => x.id === p.on);
      if (!base) return '載せる機器が無い';
      if (base.id === dev.id || stackedOn(state, dev).some((x) => x.id === base.id)) return '自分の上や、自分に載っている機器の上には置けない';
      if (!base.placement) return `${base.name} が未設置`;
      if (base.placement.post || base.placement.side || base.placement.wall) return '柱・壁・ラックの側面に付けた機器の上には置けない';
      if (base.type === 'outlet') return '壁のコンセントの上には置けない';
      const bb = deviceBox(state, base, origins);
      if (!bb) return '載せる先をたどれない';
      const bd = bb.zMax - bb.zMin;
      const x = p.x_mm || 0;
      const z = p.z_mm || 0;
      if (x < -0.5 || x + dev.size.w > bb.w + 0.5 || z < -0.5 || z + dev.size.d > bd + 0.5) return `${base.name} の天面（幅 ${Math.round(bb.w)}・奥行 ${Math.round(bd)} mm）からはみ出す`;
      const root = rootPlace(state, base);
      outside = root === '__outside__';
      if (!outside) r = state.racks.find((k) => k.id === root);
      if (!outside && !r) return 'ラックが見つからない';
    }
    if (p.wall && !traits(dev).mount) return '壁に付けられるのは無線 AP だけ';
    const box = deviceBox(state, { ...dev, placement: p }, origins);
    if (!box) return '置き場所が見つからない';
    if (p.wall && box.y < -0.5) return '床より下には付けられない';
    if (p.z_mm != null && !p.post && !p.on) {
      const di = depthInfo(state, dev, p);
      if (p.z_mm < -0.5 || p.z_mm + di.d > di.inner + 0.5) return `奥行の範囲（${Math.round(di.inner)} mm）からはみ出す（前から ${Math.round(p.z_mm)} mm に置くと、後ろが ${Math.round(p.z_mm + di.d - di.inner)} mm 出る）`;
    }
    if (!outside && !p.on) {
      r = state.racks.find((k) => k.id === p.rack);
      if (!r) return 'ラックが見つからない';
      const x0 = origins.get(r.id);
      if (p.u != null) {
        if (r.kind !== 'u19') return 'U の位置に付けられるのは 19 インチラックだけ';
        if (!dev.u) return 'ラックマウントの型ではない（棚板か底に置く）';
        const hi = p.u + dev.u - 1;
        if (p.u < 1 || hi > r.units) return `${r.units}U に収まらない（${p.u}〜${hi}U）`;
      } else if (p.side) {
        if (!traits(dev).mount) return 'ラックの側面に付けられるのは無線 AP だけ';
        if (box.y < -0.5 || box.y + box.h > rackHeight(r) + 0.5) return `ラックの高さ（${Math.round(rackHeight(r))} mm）からはみ出す`;
      } else if (p.post) {
        if (!isPostMountable(dev)) return '柱に付けられるのは電源タップと縦型 PDU だけ';
        if (box.y < 0 || box.y + box.h > rackHeight(r)) return '柱の長さからはみ出す';
      } else {
        const sh = rackShelves(r).find((k) => k.id === p.shelf);
        if (!sh) return '棚が見つからない';
        const [il, ir] = rackInner(r);
        if (box.x < x0 + il - 0.5 || box.x + box.w > x0 + ir + 0.5) return `棚の幅（${Math.round(ir - il)} mm）からはみ出す`;
        if (dev.size.d > r.depth_mm) return `奥行きが棚（${r.depth_mm} mm）より大きい`;
      }
    }
    // 一緒に動くもの（自分と、上に載っている機器）はぶつかりの相手から除く
    const kids = stackedOn(state, dev);
    const family = new Set([dev.id, ...kids.map((k) => k.id)]);
    const hitOf = (b, st, who) => {
      const prefix = who ? `上に載っている ${who} が ` : '';
      if (r && !p.side) {
        const x0 = origins.get(r.id);
        if (r.kind === 'u19' && b.y + b.h > rackHeight(r) - U19.top - 20) return `${prefix}ラックの天井に当たる`;
        const [il, ir] = rackInner(r);
        const plate = rackShelves(r)
          .map((sh) => ({ x: x0 + (r.kind === 'u19' ? il : 0), y: sh.plate[0], w: r.kind === 'u19' ? ir - il : r.width_mm, h: sh.plate[1] - sh.plate[0], zMin: -r.depth_mm / 2, zMax: r.depth_mm / 2, label: sh.label }))
          .find((pl) => overlap(b, pl));
        if (plate) return `${prefix}${plate.label}に当たる`;
      }
      const hit = st.devices.find((o) => {
        if (family.has(o.id) || !o.placement) return false;
        const root = rootPlace(st, o);
        if (outside ? root !== '__outside__' : !r || root !== r.id) return false;
        const ob = deviceBox(st, o, origins);
        return ob && overlap(b, ob);
      });
      if (hit) {
        const hp = hit.placement;
        return `${prefix}${hit.name} と重なる${hp.u != null ? `（${hp.u}〜${hp.u + (hit.u || 1) - 1}U）` : ''}`;
      }
      return '';
    };
    const why = hitOf(box, state, '');
    if (why) return why;
    if (kids.length) {
      const st2 = { ...state, devices: state.devices.map((o) => (o.id === dev.id ? { ...dev, placement: p } : o)) };
      for (const k of kids) {
        const kb = deviceBox(st2, k, origins);
        const w2 = kb ? hitOf(kb, st2, k.name) : '';
        if (w2) return w2;
      }
    }
    return '';
  }

  /** 機器 base の天面で、dev を置ける場所（左から・前から）。無ければ null */
  function findSpotOn(state, dev, base) {
    if (!canCarry(state, base, dev)) return null;
    const bb = deviceBox(state, base);
    if (!bb) return null;
    const xs = [0];
    state.devices.forEach((o) => {
      if (o.id !== dev.id && o.placement && o.placement.on === base.id) xs.push((o.placement.x_mm || 0) + o.size.w + 10);
    });
    for (const x of [...new Set(xs)].sort((a, b) => a - b)) {
      for (const z of [0, Math.floor(bb.zMax - bb.zMin - dev.size.d)]) {
        if (z < 0) continue;
        const p = { on: base.id, x_mm: Math.round(x), z_mm: z };
        if (!canPlace(state, dev, p)) return p;
      }
    }
    return null;
  }

  /**
   * 置ける場所の候補を順に試して、最初に置けるものを返す。
   * 前に寄せた置き方を先に全部試し、空きが無ければ後ろに寄せる（前後に重ねて置く）
   */
  function findSpot(state, dev, rack) {
    const r = rack;
    const tries = [];
    if (traits(dev).postOnly) {
      // 下から 150 mm を先に。入らなければ下に詰める
      [150, 100, 50, 0].forEach((y) => ['rr', 'rl', 'fr', 'fl'].forEach((post) => tries.push({ rack: r.id, post, y_mm: y })));
    } else {
      const rearOf = (p) => {
        const di = depthInfo(state, dev, p);
        return di && di.inner - di.d > 1 ? { ...p, z_mm: Math.floor(di.inner - di.d) } : null;
      };
      const front = [];
      if (r.kind === 'u19' && dev.u) for (let u = r.units - dev.u + 1; u >= 1; u--) front.push({ rack: r.id, u });
      const shelves = rackShelves(r).slice().sort((a, b) => (dev.size.h > 200 ? a.surface - b.surface : b.surface - a.surface));
      shelves.forEach((sh) => {
        const xs = [0];
        state.devices.forEach((o) => {
          if (o.placement && o.placement.rack === r.id && o.placement.shelf === sh.id) xs.push(o.placement.x_mm + o.size.w + 30);
        });
        [...new Set(xs)].sort((a, b) => a - b).forEach((x) => front.push({ rack: r.id, shelf: sh.id, x_mm: x }));
      });
      tries.push(...front, ...front.map(rearOf).filter(Boolean));
    }
    return tries.find((p) => !canPlace(state, dev, p)) || null;
  }

  // ------------------------------------------------------------------ network.json の取り込み
  /**
   * diagrams/network.json（homelab-network/1）から、機器・ケーブル・VLAN・フィルタを作る。
   * 物理の置き場所は台帳に無いので、placement は null（未設置）。配線は台帳に書いてあるものだけ。
   * 「どのポートか未確認」の配線は assumed: true にして、同じ VLAN の空いているポートにつなぐ
   */
  function fromNetworkJson(nj) {
    const st = emptyState();
    st.title = `${nj.title || 'ネットワーク'}（ラック図）`;
    st.note = `${nj.generated_at || ''} の network.json から取り込み。物理の置き場所・寸法・電源の配線は未確認`;
    st.source = { schema: nj.schema, generated_at: nj.generated_at };
    const zones = new Map((nj.zones || []).map((z) => [z.id, z]));
    const nodes = nj.nodes || [];
    const devById = new Map();
    const cidrOf = (zoneId, ip) => {
      const z = zones.get(zoneId);
      if (!z || !z.subnet || !ip) return null;
      const m = String(ip).match(/^\d+\.\d+\.\d+\.\d+/);
      return m ? `${m[0]}/${z.subnet.split('/')[1]}` : null;
    };
    const gwOf = (zoneId) => (zones.get(zoneId) || {}).gateway || null;
    const speedOf = (s) => (s ? parseInt(s, 10) * (/G/i.test(s) ? 1000 : 1) : null);

    nodes.forEach((n) => {
      if (n.type === 'cloud' || n.type === 'vm' || n.type === 'lxc') return;
      let d;
      if (n.id === 'upstream' || n.managed === false) {
        d = makeDevice('upstream', { id: n.id, name: n.name });
        const link = (nj.links || []).find((l) => l.from === n.id && l.toPort);
        d.ports[0].speed = link && /100BASE/.test(link.speed || '') ? 100 : null;
        d.ports[0].note = link && link.speed ? `台帳: リンクは ${link.speed}` : '';
        d.net = { role: 'router', forward: true, ifaces: [{ name: 'lan', port: 'lan', ip: cidrOf(n.zone, n.ip), internet: true }], routes: [] };
      } else if (n.type === 'router') {
        // 汎用のルータ（1U）に、台帳のポートの名前を当てる。WAN の側のポート（ゾーンの kind が wan）を WAN に、残りを LAN に順に
        const lp = n.ports || [];
        const isWan = (p) => (zones.get(p.zone) || {}).kind === 'wan';
        const wanP = lp.filter(isWan);
        const lanP = lp.filter((p) => !isWan(p));
        d = makeDevice('router', { id: n.id, name: n.name, spec: { form: '1u', wan: Math.min(2, Math.max(1, wanP.length)), lan: Math.min(16, Math.max(1, lanP.length)) } });
        const wPorts = d.ports.filter((x) => /^wan/.test(x.id));
        const lPorts = d.ports.filter((x) => /^lan/.test(x.id));
        wanP.slice(0, wPorts.length).forEach((p, i) => { wPorts[i].id = p.name; wPorts[i].label = p.name; wPorts[i].free = !!p.free; });
        lanP.slice(0, lPorts.length).forEach((p, i) => { lPorts[i].id = p.name; lPorts[i].label = p.name; lPorts[i].free = !!p.free; });
        // 型に入りきらないポートは足す（位置は I/O の範囲に自動で並ぶ）
        [...wanP.slice(wPorts.length), ...lanP.slice(lPorts.length)].forEach((p) => d.ports.push(lan({ id: p.name, free: !!p.free })));
        const portVlan = {};
        (n.ports || []).forEach((p) => {
          const z = zones.get(p.zone);
          if (z && z.vlan != null) portVlan[p.name] = z.vlan;
        });
        const ifaces = (n.interfaces || []).map((itf) => {
          const z = zones.get(itf.zone) || {};
          const base = { name: itf.name, ip: itf.ip || null };
          if (z.vlan != null) base.vlan = z.vlan;
          else base.port = itf.name;
          if (itf.dhcp) base.dhcp = true;
          return base;
        });
        const wan = (n.interfaces || []).find((itf) => (zones.get(itf.zone) || {}).kind === 'wan');
        const routes = wan && gwOf(wan.zone) ? [{ dst: '0.0.0.0/0', via: gwOf(wan.zone) }] : [];
        const sets = new Map();
        (nj.policies || []).forEach((p) => {
          const from = zones.get(p.from);
          const iface = from && from.vlan != null ? `vlan${from.vlan}` : p.from;
          if (!sets.has(iface)) sets.set(iface, { iface, implicit: 'reject', rules: [] });
          const to = p.to === '*' ? '*' : (zones.get(p.to) || {}).subnet || '*';
          sets.get(iface).rules.push({
            order: p.order, id: p.id, action: p.action, src: (from && from.subnet) || '*', dst: to,
            established: !!p.established, note: p.note || '',
          });
        });
        d.net = { role: 'router', forward: true, portVlan, ifaces, routes, filters: [...sets.values()] };
      } else if (n.type === 'hypervisor') {
        // 形・拡張スロットの数・BMC の有無は、network.json の hw（{ form, slots, bmc }）から。
        // form は tower（既定）/ rackserver / pc / minipc。無ければタワー型・スロット 0・BMC なし
        const hw = n.hw || {};
        const form = ['tower', 'rackserver', 'pc', 'minipc'].includes(hw.form) ? hw.form : 'tower';
        const nn = (n.nics || []).length;
        const spec = form === 'minipc' ? { nics: Math.max(1, nn) }
          : form === 'pc' ? { nics: Math.max(1, nn), slots: hw.slots || 0, slotHeight: 'full' }
            : { nics: nn, bmc: !!hw.bmc, slots: hw.slots || 0, slotHeight: form === 'rackserver' ? 'low' : 'full', psu: 1, ...(form === 'rackserver' ? { u: hw.u || 1 } : {}) };
        d = makeDevice(form, { id: n.id, name: n.name, spec });
        // 型のオンボードのポートの名前を、台帳の NIC の名前にする（key は型の名前のまま。構成を変えても同じポート）
        const onb = d.ports.filter((p) => (p.on === 'onboard' || p.on == null) && p.id !== 'bmc');
        (n.nics || []).forEach((nic, i) => {
          if (!onb[i]) return;
          onb[i].id = nic.name;
          onb[i].speed = speedOf(nic.speed);
        });
        const bmc = d.ports.find((p) => p.id === 'bmc');
        if (bmc) bmc.label = 'BMC（専用）';
        d.portNote = `NIC は ${(n.nics || []).length} つ（台帳の NIC の名前で、オンボードとして描いた）、拡張スロットは ${hw.slots || 0} つ、BMC は${hw.bmc ? '専用の LAN' : 'なし'}（network.json の hw）。拡張スロットの位置と高さは目安。速度が台帳にない NIC は「不明」`;
        const bridges = (n.bridges || []).map((b) => {
          const nic = (n.nics || []).find((x) => x.bridge === b.name);
          const z = zones.get(b.zone) || {};
          const out = { name: b.name, ports: nic ? [nic.name] : [], ip: b.ip ? cidrOf(b.zone, b.ip) : null };
          if (b.ip && zones.get(b.zone) && zones.get(b.zone).column != null) out.gw = gwOf(b.zone);
          if (z.kind === 'internal') out.nat = (n.bridges || []).find((x) => x.ip && x.zone !== b.zone)?.name || null;
          return out;
        });
        const guests = nodes
          .filter((g) => g.host === n.id)
          .map((g) => ({ id: g.id, vmid: g.vmid, name: g.name, kind: g.type, bridge: g.bridge, ip: cidrOf(g.zone, g.ip), gw: gwOf(g.zone), status: g.status || 'running' }));
        d.net = { role: 'hypervisor', forward: true, bridges, guests, routes: [] };
        if (n.firewall) d.net.fw = n.firewall;
      } else if (n.type === 'switch') {
        // 汎用のスイッチ（1U）。ポートの数は network.json の ports（数）、PoE は poe か名前に PoE があるか
        const poe = /PoE/i.test(n.name) || n.poe === true;
        d = makeDevice('switch', { id: n.id, name: n.name, spec: { form: '1u', rj45: Number(n.portCount) || 16, poe } });
        d.net = { role: 'switch' };
      } else {
        // サーバの形は network.json の hw.form（minipc（既定）/ nas / pc / tower / rackserver）
        const sform = n.type === 'server' && n.hw && ['minipc', 'nas', 'pc', 'tower', 'rackserver'].includes(n.hw.form) ? n.hw.form : null;
        const kind = sform || { ap: 'ap', pc: 'pc', server: 'minipc', clients: 'clients' }[n.type] || 'minipc';
        d = makeDevice(kind, { id: n.id, name: n.name });
        const nicName = n.type === 'server' ? 'nic0' : n.type === 'pc' ? 'eth0' : d.ports[0].id;
        d.ports[0].id = nicName;
        d.ports[0].speed = n.uplink && n.uplink.speed ? speedOf(n.uplink.speed) : null;
        const ip = cidrOf(n.zone, n.ip);
        d.net = { role: CATALOG[kind].role, ifaces: ip ? [{ name: nicName, port: nicName, ip, gw: gwOf(n.zone) }] : [] };
        if (n.ip && /DHCP/.test(n.ip)) d.net.ifaces.forEach((x) => (x.dhcp = true));
      }
      d.note = n.sub || '';
      d.zone = n.zone || null;
      d.ledger = n.ledger || null;
      st.devices.push(d);
      devById.set(d.id, d);
    });

    // 配線（台帳に書いてあるもの）
    const usedPorts = new Set();
    const addCable = (a, b, extra) => {
      usedPorts.add(`${a.dev}:${a.port}`);
      usedPorts.add(`${b.dev}:${b.port}`);
      st.cables.push({ id: `c${st.cables.length + 1}`, a, b, kind: 'cat6', length_m: null, color: null, assumed: false, ...extra });
    };
    (nj.links || []).forEach((l) => {
      if (l.kind !== 'physical' || !devById.has(l.from) || !devById.has(l.to)) return;
      const from = devById.get(l.from);
      addCable({ dev: l.from, port: from.ports[0].id }, { dev: l.to, port: l.toPort }, { note: l.label || '' });
    });
    nodes.forEach((n) => {
      if (n.type === 'hypervisor') {
        (n.nics || []).forEach((nic) => {
          if (nic.to && nic.port && devById.has(nic.to)) addCable({ dev: n.id, port: nic.name }, { dev: nic.to, port: nic.port }, { note: '台帳' });
        });
      }
    });
    const ups = nodes.filter((n) => n.uplink && devById.has(n.id) && devById.has(n.uplink.to));
    const freePort = (devId, zone) => {
      const d = devById.get(devId);
      const vlan = zone && zones.get(zone) ? zones.get(zone).vlan : null;
      return d.ports.find((p) => {
        if (p.free || p.id === 'bmc' || usedPorts.has(`${devId}:${p.id}`)) return false;
        if (d.net.portVlan && vlan != null) return d.net.portVlan[p.id] === vlan;
        return true;
      });
    };
    ups
      .slice()
      .sort((a, b) => (devById.get(a.uplink.to).ports.some((p) => p.id === a.uplink.port) ? -1 : 1) - (devById.get(b.uplink.to).ports.some((p) => p.id === b.uplink.port) ? -1 : 1))
      .forEach((n) => {
        const me = devById.get(n.id);
        const up = devById.get(n.uplink.to);
        const known = up.ports.find((p) => p.id === n.uplink.port);
        const myPort = me.ports.find((p) => p.id !== 'bmc' && !usedPorts.has(`${me.id}:${p.id}`)) || me.ports[0];
        if (known) {
          addCable({ dev: n.id, port: myPort.id }, { dev: up.id, port: known.id }, { note: '台帳' });
        } else {
          const fp = freePort(up.id, n.zone);
          if (!fp) return;
          addCable({ dev: n.id, port: myPort.id }, { dev: up.id, port: fp.id }, {
            assumed: true,
            note: `仮の配線: 台帳では「${n.uplink.port || 'ポート未記載'}」。同じ VLAN の空きポートにつないだ（シミュレーションの結果は同じ VLAN のどのポートでも変わらない）`,
          });
        }
      });
    st.zones = [...zones.values()].filter((z) => z.vlan != null).map((z) => ({ vlan: z.vlan, name: z.name, subnet: z.subnet, gateway: z.gateway || null, kind: z.kind }));
    return st;
  }

  /**
   * 電源の配線の例を足す: 壁のコンセントと電源タップ（どちらも例）。ラックの中の機器をタップに、
   * ラックの外の PC を壁につなぐ。すべて assumed（仮）。台帳に電源の情報は無い
   */
  function addExamplePower(state) {
    if (state.devices.some((d) => d.source)) return;
    const wall = makeDevice('outlet', { id: 'wall1', name: '壁のコンセント（例）', spec: { sockets: 2 } });
    wall.placement = null;
    const tap = makeDevice('tap', { id: 'tap1', name: '電源タップ（例）', spec: { sockets: 6 } });
    state.devices.push(wall, tap);
    state.powerCables = state.powerCables || [];
    const add = (from, to, note) => state.powerCables.push({ id: uid('pc'), from, to, assumed: true, note: note || '例（実際の電源の配線は未確認）', length_m: null });
    add({ dev: 'wall1', socket: '1' }, { dev: 'tap1', inlet: 'plug' }, '例: タップのコード');
    let s = 1;
    state.devices.forEach((d) => {
      if (d.source || !(d.power.inlets || []).length) return;
      if (['pc'].includes(d.type)) {
        add({ dev: 'wall1', socket: '2' }, { dev: d.id, inlet: d.power.inlets[0].id });
        return;
      }
      if (['ap', 'clients', 'upstream'].includes(d.type) || s > 6) return;
      add({ dev: 'tap1', socket: String(s++) }, { dev: d.id, inlet: d.power.inlets[0].id });
    });
  }

  /**
   * 自動で並べる（例）。ラックマウントの機器は U に、それ以外は棚（背の高いものは下）に、
   * ラックに入れないもの（上位機器・AP・PC・端末・壁のコンセント）はラックの外へ
   * 返り値: 置けなかった機器の名前の一覧
   */
  function autoPlace(state, opts) {
    opts = opts || {};
    if (!state.racks.length) state.racks.push(makeRack('shelf', { name: 'スチールラック（例）' }));
    const isOutside = (d) => !!traits(d).outside;
    const order = { router: 0, switch: 1, patch: 1, mediaconv: 1, minipc: 2, nas: 2, rackserver: 3, tower: 4, ups: 5, tap: 6, pdu: 6 };
    const rank = (d) => (traits(d).postOnly ? 7 : order[d.type] ?? 9);
    const todo = state.devices.filter((d) => opts.all || !d.placement);
    const failed = [];
    let outX = Math.max(0, ...state.devices.filter((d) => d.placement && d.placement.outside && !todo.includes(d)).map((d) => d.placement.x_mm + d.size.w + 120));
    todo
      .filter(isOutside)
      .forEach((d) => {
        // 無線 AP は壁の高いところに付ける（高さ 1800 mm は例）。壁のコンセントは後ろの壁の 250 mm
        d.placement = traits(d).mount ? { outside: true, x_mm: outX, y_mm: 1800, wall: true } : { outside: true, x_mm: outX, y_mm: d.type === 'outlet' ? 250 : 0 };
        outX += d.size.w + 120;
      });
    const inRack = todo.filter((d) => !isOutside(d)).sort((a, b) => rank(a) - rank(b));
    inRack.forEach((d) => {
      d.placement = null;
      let spot = null;
      // ラックマウントの機器（U 数がある）と、柱にだけ付ける機器（縦型 PDU）は 19 インチラックを先に、ほかは棚のラックを先に試す
      const want19 = !!d.u || !!traits(d).postOnly;
      const racks = [...state.racks].sort((a, b) => ((a.kind === 'u19') === want19 ? 0 : 1) - ((b.kind === 'u19') === want19 ? 0 : 1));
      for (const r of racks) {
        spot = findSpot(state, d, r);
        if (spot) break;
      }
      if (spot) d.placement = spot;
      else failed.push(d.name);
    });
    const relen = (list, kind) =>
      (list || []).forEach((c) => {
        if (c.length_m == null || c.autoLength) {
          const len = estimateLength(state, c, kind);
          if (len != null) {
            c.length_m = len;
            c.autoLength = true;
          }
        }
      });
    relen(state.cables, 'lan');
    relen(state.powerCables, 'power');
    return failed;
  }

  // ------------------------------------------------------------------ 読み込み（古い形の移し替えを含む）
  /**
   * 古い形を今の形に移す。
   * v1（homelab-rack/1）: 電源の口、19 インチラックの棚、電源ケーブルの欄を足す。
   * 型の名前が古いもの（sw1u_24 など）: 新しい型と構成（spec）にする。ポートは作り直さない（配線を残すため）
   */
  function migrate(obj) {
    if (obj.schema === 'homelab-rack/1') {
      obj.schema = SCHEMA;
      obj.devices.forEach((d) => {
        d.power = d.power || { watts: null, on: true };
        if (!d.power.inlets) d.power.inlets = d.type === 'upstream' || d.type === 'clients' ? [] : [{ id: 'AC', kind: 'c14', face: 'rear' }];
        d.ports.forEach((p) => {
          if (p.on == null) p.on = 'onboard';
        });
        d.slots = d.slots || [];
        d.deco = d.deco || [];
        if (d.type === 'ups') {
          d.source = { kind: 'ups', limit_w: (d.ups && d.ups.watts) || 600 };
          d.sockets = d.sockets || makeDevice('ups').sockets;
        }
      });
      obj.racks.forEach((r) => {
        if (r.kind === 'u19' && !r.shelves) r.shelves = [];
      });
      delete obj.circuits;
    }
    (obj.devices || []).forEach((d) => {
      // 古い型の名前を読み替える。今の型と同じ名前（nas）は、構成（spec）が無い古いデータのときだけ
      if (LEGACY[d.type] && !(CATALOG[d.type] && d.spec)) {
        const [type, spec] = LEGACY[d.type];
        d.type = type;
        d.spec = { ...clone(CATALOG[type].defaults || {}), ...clone(spec) };
      } else if (CATALOG[d.type] && CATALOG[d.type].fields && !d.spec) {
        d.spec = clone(CATALOG[d.type].defaults || {});
      }
      // 型のポートとの対応（key）。名前が型と同じならその名前、違えば（台帳の名前に変えたもの）型の残りを順に
      const t = CATALOG[d.type];
      const ob = (d.ports || []).filter((p) => (!p.on || p.on === 'onboard') && !p.manual);
      if (t && t.fields && d.spec) {
        const tplPorts = keyed(t.build(d.spec).ports);
        const tpl = tplPorts.map((p) => p.key);
        // 型のキーに無いキー（前の版の型で付いたもの。例: ルータの wan）は付け直す
        ob.forEach((p) => { if (p.key && !tpl.includes(p.key)) delete p.key; });
        const used = new Set(ob.filter((p) => p.key && tpl.includes(p.key)).map((p) => p.key));
        ob.forEach((p) => {
          const tp = tplPorts.find((x) => x.id === p.id && !used.has(x.key));
          if (!p.key && tp) { p.key = tp.key; used.add(tp.key); }
        });
        const rest = tpl.filter((k) => !used.has(k));
        ob.forEach((p) => {
          if (p.key) return;
          const k = rest.shift();
          if (k) p.key = k;
          else p.manual = true;
        });
      } else ob.forEach((p) => { if (!p.key) p.key = p.id; });
    });
    obj.powerCables = obj.powerCables || [];
    return obj;
  }
  /** 読み込んだ JSON を確かめる。返り値: {state, errors} */
  function validate(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object') return { state: null, errors: ['JSON のオブジェクトではない'] };
    if (obj.schema === 'homelab-network/1') return { state: fromNetworkJson(obj), errors: [], converted: true };
    if (obj.schema !== SCHEMA && obj.schema !== 'homelab-rack/1') errors.push(`schema が ${SCHEMA} ではない（${obj.schema || '無し'}）`);
    ['racks', 'devices', 'cables'].forEach((k) => {
      if (!Array.isArray(obj[k])) errors.push(`${k} が配列ではない`);
    });
    if (errors.length) return { state: null, errors };
    migrate(obj);
    const ids = new Set();
    obj.devices.forEach((d) => {
      if (!d.id) errors.push('id の無い機器がある');
      if (ids.has(d.id)) errors.push(`機器の id が重複: ${d.id}`);
      ids.add(d.id);
      d.ports = d.ports || [];
      d.slots = d.slots || [];
      d.net = d.net || { role: 'host' };
      d.power = d.power || { watts: null, on: true, inlets: [] };
      d.power.inlets = d.power.inlets || [];
      d.size = d.size || { w: 200, d: 200, h: 50 };
    });
    // 天面に載せた機器で、下の機器が無い・たどれない（輪になっている）ものは未設置に戻す
    obj.devices.forEach((d) => {
      if (d.placement && d.placement.on && !baseOf(obj, d)) d.placement = null;
    });
    obj.devices.forEach((d) => {
      if (d.placement && d.placement.on) {
        const b = baseOf(obj, d);
        if (!b || !b.placement) d.placement = null;
      }
    });
    obj.cables.forEach((c) => {
      if (!c.a || !c.b || !ids.has(c.a.dev) || !ids.has(c.b.dev)) errors.push(`ケーブル ${c.id} の端の機器が無い`);
    });
    obj.powerCables.forEach((c) => {
      if (!c.from || !c.to || !ids.has(c.from.dev) || !ids.has(c.to.dev)) errors.push(`電源ケーブル ${c.id} の端の機器が無い`);
    });
    return { state: errors.length ? null : obj, errors };
  }

  // ------------------------------------------------------------------ VLAN
  /** VLAN の色（一覧で色を決めていればその色、無ければ番号から） */
  function vlanColor(state, vlan) {
    const z = ((state && state.zones) || []).find((x) => x.vlan === vlan);
    return (z && z.color) || VLAN_COLORS[((vlan % VLAN_COLORS.length) + VLAN_COLORS.length) % VLAN_COLORS.length];
  }
  /** 新しい VLAN の色: 今の VLAN の色と重ならないもの */
  function nextVlanColor(state) {
    const used = new Set(((state && state.zones) || []).map((z) => vlanColor(state, z.vlan)));
    // 紫（ホスト内 NAT）と灰（WAN・不明）は凡例で別の意味に使っているので選ばない
    const reserved = new Set(['#7c3aed', '#64748b', '#94a3b8', '#9aa5b1', '#475569']);
    return [...VLAN_COLORS.slice(1), ...EXTRA_COLORS].find((c) => !used.has(c) && !reserved.has(c)) || EXTRA_COLORS[0];
  }
  /** VLAN を使っているところ（ポート VLAN・インタフェース）。返り値: [{dev, what}] */
  function vlanUsage(state, vlan) {
    const out = [];
    state.devices.forEach((d) => {
      const net = d.net || {};
      Object.entries(net.portVlan || {}).forEach(([port, v]) => { if (v === vlan) out.push({ dev: d.id, what: `${d.name} の ${port}` }); });
      (net.ifaces || []).forEach((i) => { if (i.vlan === vlan) out.push({ dev: d.id, what: `${d.name} の ${i.name}` }); });
    });
    return out;
  }

  /** 機器名を図に出すか（レイアウトの設定。書き出した JSON に入るので、GitHub に載せる絵にも効く）。既定は出す */
  const showNames = (state) => !(state && state.display && state.display.names === false);

  // ------------------------------------------------------------------ 保存するファイルの名前
  /*
   * アプリで保存するレイアウトのファイル名の形: rack-<名前>-<年月日>-<時分秒>.json（時刻は保存した端末の時計）
   * 例: rack-home-20261031-145800.json。名前は英数字と _ -（リポジトリでは apps/rack/layouts/<名前>.json になる）
   * apps/rack/tools/push_layout.sh も同じ形で読む
   */
  const LAYOUT_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
  const LAYOUT_FILE_RE = /^rack-([A-Za-z0-9_-]{1,40})-(\d{8})-(\d{6})\.json$/;
  function layoutStamp(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    const ymd = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    const hms = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const off = -d.getTimezoneOffset();
    const tz = `${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
    const iso = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${tz}`;
    return { ymd, hms, iso };
  }
  /** 保存するファイル名。名前が形に合わなければ null */
  function layoutFileName(name, date) {
    if (!LAYOUT_NAME_RE.test(name || '')) return null;
    const st = layoutStamp(date);
    return `rack-${name}-${st.ymd}-${st.hms}.json`;
  }
  /** ファイル名を読む。返り値: {name, ymd, hms} か null */
  function parseLayoutFileName(file) {
    const m = LAYOUT_FILE_RE.exec(String(file || '').split(/[\\/]/).pop());
    return m ? { name: m[1], ymd: m[2], hms: m[3] } : null;
  }

  // ------------------------------------------------------------------ 台帳の機器
  /** 台帳（network.json）にあって、今の図に無い機器（消してしまったものを戻すため） */
  function ledgerMissing(state, nj) {
    if (!nj) return [];
    const have = new Set(state.devices.map((d) => d.id));
    return fromNetworkJson(nj).devices.filter((d) => !have.has(d.id));
  }

  return {
    SCHEMA, U_MM, POST, PLATE, U19, OUT_D, CATALOG, CATEGORIES, ADD_KINDS, NIC_CARDS, VLAN_COLORS, STOCK, ROUTE_MODES, ROUTE_POSTS, POSTS,
    uid, clone, makeDevice, applySpec, hasSpec, traits, makeRack, emptyState, rackHeight, rackOrigins, rackShelves, rackInner, postBox, deviceBox, depthInfo, faceToWorld, worldToFace,
    portLayout, elementLayout, portPos, inletPos, socketPos, cableEnds, cablePath, pathLength, estimateLength,
    canPlace, findSpot, isSource, isPostMountable, insertCard, removeCard, fromNetworkJson, addExamplePower, autoPlace, migrate, validate,
    vlanColor, nextVlanColor, vlanUsage, ledgerMissing,
    LAYOUT_NAME_RE, LAYOUT_FILE_RE, layoutStamp, layoutFileName, parseLayoutFileName,
    baseOf, rootPlace, stackedOn, canCarry, mountDims, findSpotOn, smoothPath, cablePolyline,
    DEFAULT_ROUTE, routeMode, POST_FACES, postRun, cableBundles, cableEndLabels, showNames, rackObstacles, segHits, countHits,
  };
});
