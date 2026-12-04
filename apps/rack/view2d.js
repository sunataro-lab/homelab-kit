/*
 * 2D の図: 正面図・背面図・左側面図・右側面図。SVG の座標は mm。上向きを負の y にする（y_svg = -y_mm）。
 * 背面図は左右を反転する（x_svg = -x_mm）。ラックの後ろに回って見たときの並びになる。
 * 側面図は奥行（Z）を横にとる。左側面図は右が前、右側面図は左が前（第三角法の並び）。ラックごとに区切って横に並べる。
 * 正面図・背面図: 機器のドラッグで置き場所（左右・高さ）を変え、ポート・コンセント・電源の口のクリックで配線する。
 *   選んだ機器のポート・電源の口・コンセントは、ドラッグで面の中を動かせる。
 * 側面図: 機器のドラッグで奥行と高さを変える。前後に重ねて置ける。ポートは選べない（配線は正面図・背面図で）。
 * ケーブルを選ぶと経由点が出る。点はドラッグで動かし、線をダブルクリックで点を足し、点をダブルクリックで消す。
 * 側面図では点の奥行と高さ、正面図・背面図では左右と高さが動く。
 */
(function () {
  'use strict';
  const M = window.RackModel;
  const S = window.RackSim;

  let svg;
  let cb = {};
  let view = null; // {x, y, w, h}（viewBox）
  let world = null;
  let drag = null;
  let pan = null;
  let handleDrag = null;
  let lastCableDown = null;
  let elemDrag = null;
  let face = 'front';
  let last = { state: null, ctx: null, ui: null };
  const isSide = () => face === 'left' || face === 'right';
  const X = (x) => (face === 'rear' ? -x : x);
  const Y = (y) => -y;
  const invX = (vx) => (face === 'rear' ? -vx : vx);
  /** 側面図の区切り（ラックごと）: Map(id → {id, off, depth, half, rack}) */
  let panels = new Map();
  const PANEL_GAP = 400;
  /** 世界の X がどの区切りか（ラックの外は '__outside__'）。区切りごとに受け持つ X の範囲で決める */
  function panelOfX(x) {
    if (!world) return null;
    for (const pn of panels.values()) if (x >= pn.xa && x < pn.xb) return pn;
    return panels.get('__outside__');
  }
  /**
   * 側面図のための線の分け方: 世界の点の列を、区切り（ラック）の境目で切る。
   * 返り値: {pieces: [{panel, pts}], jumps: [{p, from, to}]}（jumps は境目をまたぐ所。高さ p.y と奥行 p.z はそのまま）
   */
  function splitByPanel(line) {
    const pieces = [];
    const jumps = [];
    if (!line.length) return { pieces, jumps };
    let cur = { panel: panelOfX(line[0].x), pts: [line[0]] };
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1];
      const q = line[i];
      const pq = panelOfX(q.x);
      if (pq === cur.panel) { cur.pts.push(q); continue; }
      // p から q までにある境目を、進む向きの順に
      const dir = q.x > p.x ? 1 : -1;
      const bounds = [];
      panels.forEach((pn) => [pn.xa, pn.xb].forEach((b) => {
        if (Number.isFinite(b) && (b - p.x) * dir > 0 && (q.x - b) * dir >= 0 && !bounds.includes(b)) bounds.push(b);
      }));
      bounds.sort((a, b) => (a - b) * dir);
      bounds.forEach((b) => {
        const t = (b - p.x) / (q.x - p.x);
        const c = { x: b, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t };
        const next = panelOfX(b + dir * 0.01);
        if (next === cur.panel) return;
        cur.pts.push(c);
        pieces.push(cur);
        jumps.push({ p: c, from: cur.panel, to: next });
        cur = { panel: next, pts: [c] };
      });
      cur.pts.push(q);
    }
    pieces.push(cur);
    return { pieces, jumps };
  }
  /** 側面図の横の位置（区切りの中の Z → SVG の x） */
  const sideX = (pn, z) => pn.off + (face === 'left' ? z + pn.half : pn.half - z);
  /** 世界の点 → SVG の点 */
  function P(p) {
    if (!isSide()) return { x: X(p.x), y: Y(p.y) };
    const pn = panelOfX(p.x);
    return { x: sideX(pn, p.z), y: Y(p.y) };
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function textW(s, size) {
    return [...String(s)].reduce((a, c) => a + size * (c.charCodeAt(0) > 0x2e7f ? 1 : 0.6), 0);
  }
  function fit(s, size, maxW) {
    if (textW(s, size) <= maxW) return s;
    let out = '';
    for (const c of s) {
      if (textW(out + c + '…', size) > maxW) break;
      out += c;
    }
    return out + '…';
  }

  // ------------------------------------------------------------------ 色
  function colorOfDomain(ctx, root, state) {
    const d = ctx.domains.get(root);
    if (!d) return null;
    if (d.vlan != null) return M.vlanColor(state || last.state, d.vlan);
    const eps = ctx.endpoints.filter((e) => e.domain === root);
    if (eps.some((e) => e.internet)) return '#64748b';
    if (eps.some((e) => e.guest) || eps.some((e) => /^10\./.test(e.ipText))) return '#7c3aed';
    return null;
  }
  function portColor(state, ctx, dev, portId) {
    return colorOfDomain(ctx, ctx.l2.find(S.portGroup(dev, portId)), state) || '#9aa5b1';
  }
  function cableColor(state, ctx, c) {
    if (c.color) return c.color;
    return colorOfDomain(ctx, S.cableDomain(state, ctx, c), state) || '#7a8794';
  }
  /** ケーブルの種類ごとの線: LAN（色 = VLAN）/ DAC（黒い太線）/ 光（水色）/ 電源（濃い灰と白い点線） */
  function cableStyle(kind, color) {
    if (kind === 'power') return [{ c: '#44403c', w: 10 }, { c: '#e7e5e4', w: 2, dash: '14 12' }];
    if (kind === 'dac') return [{ c: '#0b0f14', w: 11 }, { c: color, w: 3 }];
    if (kind === 'fiber') return [{ c: '#22d3ee', w: 6 }, { c: color, w: 2 }];
    return [{ c: color, w: 7 }];
  }

  // ------------------------------------------------------------------ 範囲と拡大縮小
  function computeWorld(state) {
    const origins = M.rackOrigins(state);
    let maxH = 600;
    let minX = 0;
    let maxX = 0;
    state.racks.forEach((r) => {
      maxH = Math.max(maxH, M.rackHeight(r));
      maxX = Math.max(maxX, origins.get(r.id) + r.width_mm);
    });
    const ox = origins.get('__outside__');
    let outW = 1400;
    let outH = 500;
    state.devices.forEach((d) => {
      const b = M.deviceBox(state, d, origins);
      if (!b) return;
      maxH = Math.max(maxH, b.y + b.h + 60);
      if (d.placement.outside) {
        outW = Math.max(outW, b.x - ox + b.w + 200);
        outH = Math.max(outH, b.y + b.h + 150);
      }
    });
    maxX = Math.max(maxX, ox + outW);
    panels = new Map();
    if (face === 'left' || face === 'right') {
      // 区切りごとに、受け持つ X の範囲 [xa, xb) を決める（隣のラックとの境目はすき間のまん中、ラックの外は outsideX - 200 から）
      let off = 0;
      const list = state.racks.slice();
      let prevRight = -Infinity;
      list.forEach((r, i) => {
        const x0 = origins.get(r.id);
        const next = list[i + 1];
        const xa = i === 0 ? -Infinity : (prevRight + x0) / 2;
        const xb = next ? (x0 + r.width_mm + origins.get(next.id)) / 2 : ox - 200;
        panels.set(r.id, { id: r.id, off, depth: r.depth_mm, half: r.depth_mm / 2, rack: r, xa, xb });
        prevRight = x0 + r.width_mm;
        off += r.depth_mm + PANEL_GAP;
      });
      panels.set('__outside__', { id: '__outside__', off, depth: M.OUT_D, half: M.OUT_D / 2, rack: null, xa: list.length ? ox - 200 : -Infinity, xb: Infinity });
      return { x0: -260, x1: off + M.OUT_D + 160, top: maxH + 220, bottom: 200, outsideX: ox, outsideW: outW, outsideH: outH, origins };
    }
    const xs = [X(minX - 220), X(maxX + 120)];
    return { x0: Math.min(...xs), x1: Math.max(...xs), top: maxH + 220, bottom: 160, outsideX: ox, outsideW: outW, outsideH: outH, origins };
  }
  function fitView() {
    if (!world || !svg) return;
    const w = world.x1 - world.x0;
    const h = world.top + world.bottom;
    const r = svg.getBoundingClientRect();
    const aspect = r.width > 0 && r.height > 0 ? r.width / r.height : 1.6;
    let vw = w;
    let vh = h;
    if (vw / vh < aspect) vw = vh * aspect;
    else vh = vw / aspect;
    view = { x: world.x0 - (vw - w) / 2, y: -world.top - (vh - h) / 2, w: vw, h: vh };
    applyView();
  }
  function applyView() {
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  }
  function zoom(f, cx, cy) {
    if (!view) return;
    if (cx == null) {
      cx = view.x + view.w / 2;
      cy = view.y + view.h / 2;
    }
    const nw = Math.min(Math.max(view.w * f, 200), 40000);
    const k = nw / view.w;
    view = { x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w: nw, h: view.h * k };
    applyView();
  }
  /** 画面の点 → SVG の座標（vx, vy）と世界の座標（x, y） */
  function toWorld(evt) {
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0, vx: 0, vy: 0 };
    const p = pt.matrixTransform(m.inverse());
    if (isSide()) {
      // どの区切りの上か（区切りの間なら近いほう）
      let pn = null;
      let best = Infinity;
      panels.forEach((q) => {
        const d = p.x < q.off ? q.off - p.x : p.x > q.off + q.depth ? p.x - q.off - q.depth : 0;
        if (d < best) { best = d; pn = q; }
      });
      const z = pn ? (face === 'left' ? p.x - pn.off - pn.half : pn.off + pn.half - p.x) : 0;
      return { z, y: -p.y, vx: p.x, vy: p.y, panel: pn };
    }
    return { x: invX(p.x), y: -p.y, vx: p.x, vy: p.y };
  }

  // ------------------------------------------------------------------ 部品の絵
  /** 面の上の長方形（左下の角と幅・高さ、面の mm）を SVG の長方形にする */
  function faceRect(box, dev, f, x_mm, y_mm, w_mm, h_mm) {
    const p1 = M.faceToWorld(box, f, x_mm, y_mm, dev);
    const p2 = M.faceToWorld(box, f, x_mm + w_mm, y_mm + h_mm, dev);
    if (p1.face !== face) return null;
    const xs = [X(p1.x), X(p2.x)];
    const ys = [Y(p1.y), Y(p2.y)];
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.abs(xs[1] - xs[0]), h: Math.abs(ys[1] - ys[0]) };
  }
  function at(box, dev, f, x_mm, y_mm) {
    const p = M.faceToWorld(box, f, x_mm, y_mm, dev);
    return p.face === face ? { x: X(p.x), y: Y(p.y) } : null;
  }
  function rj45Icon(x, y, fill, pend) {
    return `<rect x="${x - 5.5}" y="${y - 4.5}" width="11" height="9" rx="1" fill="${fill}" class="pi"/>` +
      `<rect x="${x - 2.5}" y="${y + 2.5}" width="5" height="2" fill="rgba(0,0,0,.45)"/>` + (pend ? `<rect x="${x - 8}" y="${y - 7}" width="16" height="14" fill="none" class="pend"/>` : '');
  }
  function sfpIcon(x, y, fill, pend) {
    return `<rect x="${x - 7}" y="${y - 4.5}" width="14" height="9" rx="1" fill="#9ca3af" class="pi"/>` +
      `<rect x="${x - 5.5}" y="${y - 3}" width="11" height="6" fill="${fill === '#d4dae0' ? '#1f2937' : fill}"/>` + (pend ? `<rect x="${x - 9.5}" y="${y - 7}" width="19" height="14" fill="none" class="pend"/>` : '');
  }
  function inletIcon(kind, x, y, pend) {
    let s;
    if (kind === 'dc') s = `<circle cx="${x}" cy="${y}" r="5.5" fill="#111827" class="pi"/><circle cx="${x}" cy="${y}" r="1.8" fill="#9ca3af"/>`;
    else if (kind === 'plug') s = `<rect x="${x - 7}" y="${y - 5}" width="14" height="10" rx="3" fill="#57534e" class="pi"/><line x1="${x - 3}" y1="${y - 2}" x2="${x - 3}" y2="${y + 2}" stroke="#e7e5e4" stroke-width="1.5"/><line x1="${x + 3}" y1="${y - 2}" x2="${x + 3}" y2="${y + 2}" stroke="#e7e5e4" stroke-width="1.5"/>`;
    else s = `<polygon points="${x - 8},${y - 4} ${x - 5},${y - 7} ${x + 5},${y - 7} ${x + 8},${y - 4} ${x + 8},${y + 6} ${x - 8},${y + 6}" fill="#111827" class="pi"/>` +
      `<rect x="${x - 4.5}" y="${y - 1.5}" width="1.6" height="4" fill="#d1d5db"/><rect x="${x + 2.9}" y="${y - 1.5}" width="1.6" height="4" fill="#d1d5db"/><rect x="${x - 0.8}" y="${y - 5}" width="1.6" height="3" fill="#d1d5db"/>`;
    return s + (pend ? `<circle cx="${x}" cy="${y}" r="12" fill="none" class="pend"/>` : '');
  }
  function socketIcon(x, y, used, pend) {
    return `<rect x="${x - 8}" y="${y - 10}" width="16" height="20" rx="3" fill="${used ? '#d6d3d1' : '#fafaf9'}" stroke="#57534e" stroke-width="1.2" class="pi"/>` +
      `<rect x="${x - 4.5}" y="${y - 5}" width="2" height="7" fill="#292524"/><rect x="${x + 2.5}" y="${y - 5}" width="2" height="7" fill="#292524"/>` +
      `<circle cx="${x}" cy="${y + 6}" r="1.4" fill="#292524"/>` + (pend ? `<rect x="${x - 12}" y="${y - 14}" width="24" height="28" fill="none" class="pend"/>` : '');
  }

  // ------------------------------------------------------------------ 経路
  function pathD(pts, mode) {
    if (pts.length === 5 && mode === 'auto') {
      const [A, a, m, b, B] = pts;
      return `M${A.x},${A.y} L${a.x},${a.y} C${a.x},${m.y} ${b.x},${m.y} ${b.x},${b.y} L${B.x},${B.y}`;
    }
    // 角を丸めた折れ線
    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i];
      const a = pts[i - 1];
      const n = pts[i + 1];
      const r = Math.min(25, Math.hypot(p.x - a.x, p.y - a.y) / 2, Math.hypot(n.x - p.x, n.y - p.y) / 2);
      const ux = (p.x - a.x) / (Math.hypot(p.x - a.x, p.y - a.y) || 1);
      const uy = (p.y - a.y) / (Math.hypot(p.x - a.x, p.y - a.y) || 1);
      const vx = (n.x - p.x) / (Math.hypot(n.x - p.x, n.y - p.y) || 1);
      const vy = (n.y - p.y) / (Math.hypot(n.x - p.x, n.y - p.y) || 1);
      d += ` L${p.x - ux * r},${p.y - uy * r} Q${p.x},${p.y} ${p.x + vx * r},${p.y + vy * r}`;
    }
    const z = pts[pts.length - 1];
    return d + ` L${z.x},${z.y}`;
  }
  const visibleZ = (z) => (face === 'front' ? z >= -1 : z <= 1);
  /** ケーブル 1 本の絵。見えない側（反対の面）を通る区間は薄い点線 */
  function drawCable(parts, state, c, kind, color, ui, linkUp, hl, sel) {
    const pts = M.cablePath(state, c, kind, world.origins);
    if (!pts) return;
    const mode = M.routeMode(c);
    if (isSide()) return drawCableSide(parts, state, c, kind, color, linkUp, hl, sel, mode);
    const vp = pts.map((p) => P(p));
    // 正面図・背面図では、両端がこちらの面に無ければ薄い点線（向こう側を通る）。側面図ではすべて見える
    const allVis = isSide() || (pts[0].face === face && pts[pts.length - 1].face === face);
    const d = pathD(vp, mode);
    const id = esc(c.id);
    const dataAttr = kind === 'power' ? `data-pcable="${id}"` : `data-cable="${id}"`;
    const cls = ['cable'];
    if (!linkUp) cls.push('down');
    if (c.assumed) cls.push('assumed');
    if (!allVis) cls.push('hidden');
    if (hl) parts.push(`<path class="cable-hl" d="${d}"/>`);
    if (sel) parts.push(`<path class="cable-sel" d="${d}"/>`);
    const nm = (id) => (state.devices.find((d) => d.id === id) || {}).name || id;
    const tip = kind === 'power'
      ? `電源ケーブル: ${nm(c.from.dev)} のコンセント ${c.from.socket} → ${nm(c.to.dev)} の ${c.to.inlet}${c.assumed ? '（例）' : ''}`
      : `${S.cableName(state, c)}　${(S.CABLES[c.kind] || {}).label || ''}${c.assumed ? '（仮）' : ''}`;
    cableStyle(kind === 'power' ? 'power' : c.kind, color).forEach((st) => {
      parts.push(`<path class="${cls.join(' ')}" d="${d}" stroke="${st.c}" stroke-width="${st.w}"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''} ${dataAttr}><title>${esc(tip)}</title></path>`);
    });
    parts.push(`<path d="${d}" stroke="transparent" stroke-width="26" fill="none" ${dataAttr} class="cable-hit"/>`);
    if (sel && mode === 'manual') {
      (c.route.points || []).forEach((p, i) => {
        const q = P(p);
        parts.push(`<circle class="handle${isSide() || visibleZ(p.z) ? '' : ' far'}" cx="${q.x}" cy="${q.y}" r="13" data-handle="${i}" data-hkind="${kind}" data-hid="${id}"><title>経由点 ${i + 1}（ドラッグで動かす・ダブルクリックで消す）</title></circle>`);
      });
    }
  }

  /**
   * 側面図のケーブル: 区切り（ラック）ごとに切って描き、境目をまたぐ所は、同じ高さ・同じ奥行の点どうしを点線でつなぐ。
   * 区切りの間は左右（X）の向きに進む区間で、側面図では高さと奥行が変わらない（本当の側面図なら 1 点に重なる）
   */
  function drawCableSide(parts, state, c, kind, color, linkUp, hl, sel, mode) {
    const line = M.cablePolyline(state, c, kind, world.origins);
    if (!line) return;
    const { pieces, jumps } = splitByPanel(line);
    const id = esc(c.id);
    const dataAttr = kind === 'power' ? `data-pcable="${id}"` : `data-cable="${id}"`;
    const cls = ['cable'];
    if (!linkUp) cls.push('down');
    if (c.assumed) cls.push('assumed');
    const nm = (x) => (state.devices.find((d) => d.id === x) || {}).name || x;
    const tip = kind === 'power'
      ? `電源ケーブル: ${nm(c.from.dev)} のコンセント ${c.from.socket} → ${nm(c.to.dev)} の ${c.to.inlet}${c.assumed ? '（例）' : ''}`
      : `${S.cableName(state, c)}　${(S.CABLES[c.kind] || {}).label || ''}${c.assumed ? '（仮）' : ''}`;
    const ds = pieces.filter((pc) => pc.pts.length > 1).map((pc) => pathD(pc.pts.map((p) => ({ x: sideX(pc.panel, p.z), y: Y(p.y) })), mode === 'auto' ? 'poly' : mode));
    const jd = jumps.map((j) => `M${sideX(j.from, j.p.z)},${Y(j.p.y)} L${sideX(j.to, j.p.z)},${Y(j.p.y)}`);
    ds.forEach((d) => {
      if (hl) parts.push(`<path class="cable-hl" d="${d}"/>`);
      if (sel) parts.push(`<path class="cable-sel" d="${d}"/>`);
      cableStyle(kind === 'power' ? 'power' : c.kind, color).forEach((st) => {
        parts.push(`<path class="${cls.join(' ')}" d="${d}" stroke="${st.c}" stroke-width="${st.w}"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''} ${dataAttr}><title>${esc(tip)}</title></path>`);
      });
      parts.push(`<path d="${d}" stroke="transparent" stroke-width="26" fill="none" ${dataAttr} class="cable-hit"/>`);
    });
    jumps.forEach((j, i) => {
      const x1 = sideX(j.from, j.p.z);
      const x2 = sideX(j.to, j.p.z);
      const y = Y(j.p.y);
      const where = (pn) => (pn.rack ? pn.rack.name : 'ラックの外');
      const t = `${tip}\nラックをまたぐ所（${where(j.from)} → ${where(j.to)}）: 高さ ${Math.round(j.p.y)} mm・奥行 ${Math.round(j.p.z)} mm（ラックの中心から。＋が前）。点線の間は左右に進む区間で、高さと奥行は変わらない`;
      parts.push(`<g class="cable-jump${sel ? ' sel' : ''}${hl ? ' hl' : ''}" ${dataAttr}><title>${esc(t)}</title>` +
        `<path d="${jd[i]}" stroke="${kind === 'power' ? '#44403c' : color}"/>` +
        `<circle cx="${x1}" cy="${y}" r="7" stroke="${kind === 'power' ? '#44403c' : color}"/><circle cx="${x2}" cy="${y}" r="7" stroke="${kind === 'power' ? '#44403c' : color}"/>` +
        `<path d="${jd[i]}" class="cable-hit" stroke="transparent" stroke-width="20" fill="none"/></g>`);
    });
    if (sel && mode === 'manual') {
      (c.route.points || []).forEach((p, i) => {
        const q = P(p);
        parts.push(`<circle class="handle" cx="${q.x}" cy="${q.y}" r="13" data-handle="${i}" data-hkind="${kind}" data-hid="${id}"><title>経由点 ${i + 1}（ドラッグで奥行と高さを動かす・ダブルクリックで消す）</title></circle>`);
      });
    }
  }

  // ------------------------------------------------------------------ 描画
  function render(state, ctx, ui) {
    face = ['front', 'rear', 'left', 'right'].includes(ui.view) ? ui.view : 'front';
    last = { state, ctx, ui };
    const prevFace = svg.getAttribute('data-face');
    world = computeWorld(state);
    const parts = [];
    let cableEnd;
    if (isSide()) cableEnd = renderSide(parts, state, ctx, ui);
    else cableEnd = renderFace(parts, state, ctx, ui);
    // 選んだケーブルの経由点は機器の上に出す
    const handles = parts.slice(0, cableEnd).filter((x) => x.startsWith('<circle class="handle'));
    const body = parts.slice(0, cableEnd).filter((x) => !x.startsWith('<circle class="handle'));
    const pops = [];
    drawEndLabels(pops, state, ui);
    svg.innerHTML = body.join('') + parts.slice(cableEnd).join('') + handles.join('') + pops.join('') + '<g id="ghost" class="ghost"></g>';
    svg.setAttribute('data-face', face);
    svg.setAttribute('aria-label', { front: 'ラックの正面図', rear: 'ラックの背面図', left: 'ラックの左側面図', right: 'ラックの右側面図' }[face]);
    if (!view || prevFace !== face) fitView();
  }

  /** ケーブル（LAN と電源）を描く。機器の下に敷く */
  function drawCables(parts, state, ctx, ui) {
    const hl = new Set((ui.trace && ui.trace.result && ui.trace.result.cables) || []);
    const linkOf = new Map(ctx.links.map((l) => [l.id, l]));
    if (ui.layers.lan) {
      state.cables.forEach((c) => {
        const l = linkOf.get(c.id);
        drawCable(parts, state, c, 'lan', cableColor(state, ctx, c), ui, l && l.up, hl.has(c.id), ui.selected && ui.selected.kind === 'cable' && ui.selected.id === c.id);
      });
    }
    if (ui.layers.power) {
      (state.powerCables || []).forEach((c) => {
        const live = ctx.power.up.get(c.from.dev) && !c.failed;
        drawCable(parts, state, c, 'power', '#44403c', ui, live, false, ui.selected && ui.selected.kind === 'pcable' && ui.selected.id === c.id);
      });
    }
    drawVelcro(parts, state, ui);
  }
  /**
   * ベルクロ: 同じ種類のケーブルが 2 本以上同じ直線を通る所に、およそ 250 mm ごとに結束の印。
   * この図で見える向きの区間だけ描く（正面図・背面図では左右と上下、側面図では奥行と上下）
   */
  function drawVelcro(parts, state, ui) {
    const names = new Map([...state.cables, ...(state.powerCables || [])].map((c) => [c.id, c]));
    M.cableBundles(state, world.origins).forEach((v) => {
      if ((v.kind === 'lan' && !ui.layers.lan) || (v.kind === 'power' && !ui.layers.power)) return;
      if (isSide() ? v.axis === 'x' : v.axis === 'z') return;
      const q = P(v);
      const across = 18 + 5 * v.count;
      const along = 10;
      const vertical = v.axis === 'y';
      const w = vertical ? across : along;
      const h = vertical ? along : across;
      const what = v.kind === 'power' ? '電源ケーブル' : 'LAN ケーブル';
      const list = v.ids.map((id) => {
        const c = names.get(id);
        return c && c.a ? S.cableName(state, c) : c ? `${(state.devices.find((d) => d.id === c.from.dev) || {}).name || c.from.dev} → ${(state.devices.find((d) => d.id === c.to.dev) || {}).name || c.to.dev}` : id;
      }).join(' / ');
      parts.push(`<g class="velcro ${v.kind}" pointer-events="visiblePainted"><title>${esc(`ベルクロで束ねている: ${what} ${v.count} 本（${list}）`)}</title>` +
        `<rect x="${q.x - w / 2}" y="${q.y - h / 2}" width="${w}" height="${h}" rx="2.5"/>` +
        `<line x1="${vertical ? q.x - w / 2 + 3 : q.x}" y1="${vertical ? q.y : q.y - h / 2 + 3}" x2="${vertical ? q.x + w / 2 - 3 : q.x}" y2="${vertical ? q.y : q.y + h / 2 - 3}"/></g>`);
    });
  }
  /** ケーブルを選んだときの、両端の札（この端と対向）。札は端から少し離して、引き出し線でつなぐ */
  function drawEndLabels(parts, state, ui) {
    const s = ui.selected;
    if (!s || (s.kind !== 'cable' && s.kind !== 'pcable')) return;
    const kind = s.kind === 'pcable' ? 'power' : 'lan';
    const c = (kind === 'power' ? state.powerCables || [] : state.cables).find((x) => x.id === s.id);
    if (!c) return;
    const labels = M.cableEndLabels(state, c, kind, world.origins);
    const size = 15;
    const placed = [];
    labels.forEach((lb, i) => {
      const q = P(lb.pos);
      const hidden = !isSide() && lb.face && lb.face !== face;
      const l1 = `ここ: ${lb.here}${hidden ? `（${lb.face === 'rear' ? '背面' : '前面'}）` : ''}`;
      const l2 = `対向: ${lb.there}`;
      const w = Math.max(textW(l1, size), textW(l2, size)) + 16;
      const h = size * 2 + 16;
      // 札は端の左上か右上。もう片方の札と重なるなら上へずらす
      let x = q.x + (i === 0 ? -w - 30 : 30);
      let y = q.y - h - 40;
      placed.forEach((o) => {
        if (x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h) y = o.y - h - 10;
      });
      placed.push({ x, y, w, h });
      parts.push(`<g class="end-pop" data-end="${i}"><line x1="${q.x}" y1="${q.y}" x2="${x + (i === 0 ? w : 0)}" y2="${y + h}"/>` +
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/>` +
        `<text x="${x + 8}" y="${y + size + 4}" style="font-size:${size}px">${esc(l1)}</text>` +
        `<text x="${x + 8}" y="${y + size * 2 + 9}" style="font-size:${size}px" class="there">${esc(l2)}</text>` +
        `<circle cx="${q.x}" cy="${q.y}" r="6"/></g>`);
    });
  }

  /** 正面図・背面図 */
  function renderFace(parts, state, ctx, ui) {
    const o = world.origins;
    parts.push(`<line class="floor" x1="${world.x0}" y1="0" x2="${world.x1}" y2="0"/>`);
    // ラック
    state.racks.forEach((r) => {
      const x0 = o.get(r.id);
      const h = M.rackHeight(r);
      let top = h;
      state.devices.forEach((d) => {
        if (!d.placement || M.rootPlace(state, d) !== r.id) return;
        const b = M.deviceBox(state, d, o);
        if (b) top = Math.max(top, b.y + b.h + 40);
      });
      const vx0 = Math.min(X(x0), X(x0 + r.width_mm));
      const sel = ui.selected && ui.selected.kind === 'rack' && ui.selected.id === r.id;
      parts.push(`<g class="rack" data-rack="${esc(r.id)}">`);
      ['fl', 'fr'].forEach((pp) => {
        const pb = M.postBox(r, pp);
        const px = Math.min(X(x0 + pb.x), X(x0 + pb.x + pb.w));
        parts.push(`<rect class="rack-post" x="${px}" y="${-h}" width="${pb.w}" height="${h}" data-post="${pp}" data-prack="${esc(r.id)}"/>`);
      });
      if (r.kind === 'u19') {
        parts.push(`<rect class="rack-plate" x="${vx0}" y="${-h}" width="${r.width_mm}" height="${M.U19.top}"/>`);
        const [il, ir] = M.rackInner(r);
        for (let u = 1; u <= r.units; u++) {
          const y = -(M.U19.base + (u - 1) * M.U_MM);
          parts.push(`<line x1="${X(x0 + il)}" y1="${y}" x2="${X(x0 + ir)}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`);
          const leftRail = Math.min(X(x0 + il - M.U19.rail), X(x0 + il));
          const numX = face === 'rear' ? Math.min(X(x0 + ir), X(x0 + ir + M.U19.rail)) - 6 : leftRail - 6;
          parts.push(`<text class="u-num" x="${numX}" y="${y - 14}" text-anchor="end">${u}</text>`);
        }
      }
      M.rackShelves(r).forEach((sh) => {
        const [il, ir] = M.rackInner(r);
        const sx = r.kind === 'u19' ? Math.min(X(x0 + il), X(x0 + ir)) : vx0;
        const sw = r.kind === 'u19' ? ir - il : r.width_mm;
        parts.push(`<rect class="rack-plate" x="${sx}" y="${-sh.plate[1]}" width="${sw}" height="${sh.plate[1] - sh.plate[0]}"><title>${esc(sh.label)}</title></rect>`);
        if (r.kind !== 'u19') parts.push(`<text class="u-num" x="${vx0 - 10}" y="${-sh.plate[0] - 4}" text-anchor="end">${sh.plate[0]}</text>`);
      });
      parts.push(`<text class="rack-name" x="${vx0}" y="${-top - 70}">${esc(r.name)}</text>`);
      const dim = r.kind === 'u19'
        ? `${r.units}U・奥行 ${r.depth_mm} mm・棚板 ${(r.shelves || []).length} 枚（${face === 'rear' ? '背面' : '正面'}）`
        : `W${r.width_mm}×D${r.depth_mm}×H${r.height_mm} mm・棚 ${r.shelves.length} 段（${face === 'rear' ? '背面' : '正面'}）`;
      parts.push(`<text class="rack-dim" x="${vx0}" y="${-top - 30}">${esc(dim)}</text>`);
      if (sel) parts.push(`<rect x="${vx0 - 20}" y="${-top - 110}" width="${r.width_mm + 40}" height="${top + 110}" fill="none" stroke="var(--signal)" stroke-width="6" rx="10"/>`);
      parts.push(`<rect x="${vx0}" y="${-top - 110}" width="${r.width_mm}" height="80" fill="transparent" data-rack-hit="${esc(r.id)}" style="cursor:pointer"/>`);
      parts.push('</g>');
    });
    // ラックの外
    const oxa = X(world.outsideX - 60);
    const oxb = X(world.outsideX - 60 + world.outsideW);
    parts.push(`<rect class="outside-area" x="${Math.min(oxa, oxb)}" y="${-world.outsideH}" width="${world.outsideW}" height="${world.outsideH}" rx="20"/>`);
    parts.push(`<text class="outside-label" x="${Math.min(oxa, oxb) + 20}" y="${-world.outsideH + 40}">ラックの外（机・壁・天井・建物の設備など）</text>`);

    drawCables(parts, state, ctx, ui);
    const cableEnd = parts.length;

    // 機器: 奥のものから描く（手前のものが上に来る）。選んだ機器はいちばん上
    const boxes = state.devices.map((d) => ({ d, b: M.deviceBox(state, d, o) })).filter((x) => x.b);
    const near = (b) => (face === 'rear' ? -b.zMin : b.zMax);
    const selId = ui.selected && ui.selected.kind === 'device' ? ui.selected.id : null;
    boxes.sort((p, q) => (p.d.id === selId) - (q.d.id === selId) || near(p.b) - near(q.b));
    const covers = (p, q) => p.b.x < q.b.x + q.b.w - 1 && q.b.x < p.b.x + p.b.w - 1 && p.b.y < q.b.y + q.b.h - 1 && q.b.y < p.b.y + p.b.h - 1;
    const behind = new Map(); // 機器 → 手前にある機器
    boxes.forEach((p) => {
      const front = boxes.find((q) => q !== p && covers(p, q) && near(q.b) > near(p.b) + 1);
      if (front) behind.set(p.d.id, front.d);
    });
    const connected = new Set();
    state.cables.forEach((c) => {
      connected.add(`${c.a.dev}:${c.a.port}`);
      connected.add(`${c.b.dev}:${c.b.port}`);
    });
    const usedSock = new Set((state.powerCables || []).map((c) => `${c.from.dev}:${c.from.socket}`));
    const usedInlet = new Set((state.powerCables || []).map((c) => `${c.to.dev}:${c.to.inlet}`));
    boxes.forEach(({ d, b }) => {
      const up = ctx.power.up.get(d.id);
      const sel = d.id === selId;
      const bx = Math.min(X(b.x), X(b.x + b.w));
      const hidden = behind.get(d.id);
      parts.push(`<g class="dev${sel ? ' sel' : ''}${up ? '' : ' down'}${hidden && sel ? ' behind' : ''}" data-dev="${esc(d.id)}">`);
      parts.push(`<title>${esc(d.name)}${up ? '' : `（止まっている: ${ctx.power.why.get(d.id) || ''}）`}${hidden ? `（${hidden.name} の奥）` : ''}</title>`);
      parts.push(`<rect class="body" x="${bx}" y="${-(b.y + b.h)}" width="${b.w}" height="${b.h}" rx="3" fill="${esc(d.color || '#334155')}"/>`);
      // ラックマウントの耳（19 インチより狭い機器）
      if (b.u && b.w < 440) {
        const r = state.racks.find((k) => k.id === d.placement.rack);
        const [il, ir] = M.rackInner(r);
        const x0 = o.get(r.id);
        const e1 = Math.min(X(x0 + il - 15), X(x0 + il));
        const e2 = Math.min(X(x0 + ir), X(x0 + ir + 15));
        parts.push(`<rect x="${Math.min(e1, e2)}" y="${-(b.y + b.h)}" width="${Math.abs(X(x0 + ir + 15) - X(x0 + il - 15))}" height="${b.h}" fill="none" stroke="var(--steel)" stroke-width="2" stroke-dasharray="6 4"><title>ラックマウントキット</title></rect>`);
      }
      // 飾り（I/O・ドライブ・電源など）
      (d.deco || []).forEach((dc) => {
        const corner = ['io', 'bays', 'psu', 'fan'].includes(dc.kind);
        if (dc.kind === 'text') {
          const p = at(b, d, dc.face, dc.x_mm, dc.y_mm);
          if (p) parts.push(`<text x="${p.x}" y="${p.y}" class="deco-text" text-anchor="middle">${esc(dc.label)}</text>`);
          return;
        }
        const rr = corner
          ? faceRect(b, d, dc.face, dc.x_mm, dc.y_mm, dc.w_mm, dc.h_mm)
          : faceRect(b, d, dc.face, dc.x_mm - dc.w_mm / 2, dc.y_mm - dc.h_mm / 2, dc.w_mm, dc.h_mm);
        if (!rr) return;
        const fill = { io: 'rgba(255,255,255,.08)', bays: 'rgba(255,255,255,.07)', psu: 'rgba(0,0,0,.25)', fan: 'rgba(0,0,0,.25)' }[dc.kind] || '#0b0f14';
        parts.push(`<rect x="${rr.x}" y="${rr.y}" width="${rr.w}" height="${rr.h}" rx="${dc.kind === 'fan' ? rr.w / 2 : 2}" fill="${fill}" stroke="rgba(255,255,255,.25)" stroke-width="1"><title>${esc(dc.label || '')}</title></rect>`);
        // I/O の名前は、背の高い範囲（タワーなど）だけ下の端に出す（ポートと重ねない）
        if (corner && dc.label && (dc.kind === 'io' ? rr.h > 60 : rr.h > 14)) parts.push(`<text x="${rr.x + 4}" y="${dc.kind === 'io' ? rr.y + rr.h - 4 : rr.y + 10}" class="deco-text small">${esc(dc.label)}</text>`);
      });
      // 拡張スロット
      (d.slots || []).forEach((sl) => {
        const rr = faceRect(b, d, sl.face || 'rear', sl.x_mm, sl.y_mm, sl.w_mm, sl.h_mm);
        if (!rr) return;
        parts.push(`<g class="slot" data-slot="${esc(sl.id)}" data-sdev="${esc(d.id)}"><rect x="${rr.x}" y="${rr.y}" width="${rr.w}" height="${rr.h}" rx="1.5" fill="${sl.card ? '#0f766e' : 'rgba(0,0,0,.35)'}" stroke="#a8a29e" stroke-width="1"/>` +
          `<title>${esc(sl.label)}: ${esc(sl.card ? sl.card.label : '空き')}</title>` +
          `<text x="${rr.x + 3}" y="${rr.y + rr.h - 3}" class="deco-text small">${esc(sl.card ? sl.card.label : sl.label.replace(/（.*）/, sl.height === 'low' ? ' LP' : ''))}</text></g>`);
      });
      // I/O の範囲（選んだ機器だけ。手で足したポートはここに並ぶ）
      if (sel && d.ioAreas) {
        Object.entries(d.ioAreas).forEach(([f, ar]) => {
          const rr = faceRect(b, d, f, ar.x, ar.y, ar.w, ar.h);
          if (rr) parts.push(`<rect class="io-area" x="${rr.x}" y="${rr.y}" width="${rr.w}" height="${rr.h}" rx="2"><title>手で足したポートを並べる範囲</title></rect>`);
        });
      }
      // ポート
      const lay = M.portLayout(d);
      let firstX = Infinity; // こちらの面でいちばん左のポート（名札をそこまでにする）
      let lastX = -Infinity; // いちばん右のポート（右下の「背面に …」と重ねない）
      d.ports.forEach((p) => {
        const l = lay.get(p.id);
        if (!l) return;
        const pt = at(b, d, l.face, l.x_mm, l.y_mm);
        if (!pt) return;
        firstX = Math.min(firstX, pt.x - 9);
        lastX = Math.max(lastX, pt.x + 9);
        const con = connected.has(`${d.id}:${p.id}`);
        const fill = con ? portColor(state, ctx, d, p.id) : '#d4dae0';
        const pend = ui.pending && ui.pending.type === 'port' && ui.pending.dev === d.id && ui.pending.id === p.id;
        const media = S.mediaOf(p) === 'sfp' || p.media === 'sfp' ? 'sfp' : 'rj45';
        const tip = `${d.name} ${p.id}（${p.media === 'sfp' ? (p.module === 'rj45' ? 'SFP・RJ45 モジュール' : 'SFP') : 'RJ45'}・${S.fmtSpeed(p.speed)}・${p.on && p.on !== 'onboard' ? `拡張カード（${p.on}）` : 'オンボード'}）${con ? '' : ' 空き'}${sel && ui.mode === 'select' ? '。ドラッグで動かす' : ''}`;
        parts.push(`<g class="port${sel ? ' movable' : ''}" data-port="${esc(p.id)}" data-pdev="${esc(d.id)}"><title>${esc(tip)}</title>${media === 'sfp' ? sfpIcon(pt.x, pt.y, fill, pend) : rj45Icon(pt.x, pt.y, fill, pend)}` +
          (p.label && b.h >= 30 ? `<text x="${pt.x}" y="${l.y_mm > d.size.h / 2 ? pt.y - 6.5 : pt.y + 12.5}" class="port-label" text-anchor="middle">${esc(p.label)}</text>` : '') + '</g>');
      });
      // 電源の口
      const il = M.elementLayout(d, d.power && d.power.inlets);
      ((d.power && d.power.inlets) || []).forEach((i) => {
        const l = il.get(i.id);
        const pt = l && at(b, d, l.face, l.x_mm, l.y_mm);
        if (!pt) return;
        const pend = ui.pending && ui.pending.type === 'inlet' && ui.pending.dev === d.id && ui.pending.id === i.id;
        parts.push(`<g class="inlet${sel ? ' movable' : ''}" data-inlet="${esc(i.id)}" data-idev="${esc(d.id)}"><title>${esc(`${d.name} の電源の口 ${i.id}（${i.label || { c14: 'C14 インレット', dc: 'DC ジャック', plug: 'プラグ' }[i.kind] || ''}）${usedInlet.has(`${d.id}:${i.id}`) ? '' : ' 未接続'}`)}</title>${inletIcon(i.kind, pt.x, pt.y, pend)}</g>`);
      });
      // コンセントの口
      const sl2 = M.elementLayout(d, d.sockets);
      (d.sockets || []).forEach((sk) => {
        const l = sl2.get(sk.id);
        const pt = l && at(b, d, l.face, l.x_mm, l.y_mm);
        if (!pt) return;
        const pend = ui.pending && ui.pending.type === 'socket' && ui.pending.dev === d.id && ui.pending.id === sk.id;
        parts.push(`<g class="socket${sel ? ' movable' : ''}" data-socket="${esc(sk.id)}" data-sdev2="${esc(d.id)}"><title>${esc(`${d.name} のコンセント ${sk.id}${usedSock.has(`${d.id}:${sk.id}`) ? '' : ' 空き'}`)}</title>${socketIcon(pt.x, pt.y, usedSock.has(`${d.id}:${sk.id}`), pend)}</g>`);
      });
      // 名札（奥にある機器は、手前の機器の上に名前を重ねない。天面に機器が載っている機器は、名前を中に書く）
      const carrying = state.devices.some((x) => x.placement && x.placement.on === d.id);
      if (!M.showNames(state) || d.placement.post || (hidden && !sel)) {
        // 機器名を出さない設定・柱のタップ・奥の機器は名札を出さない（なぞると名前が出る）
      } else if (carrying && !b.u) {
        if (b.h >= 20 && b.w >= 50) {
          let size = Math.min(14, b.h * 0.35);
          while (size > 8 && textW(d.name, size) > b.w - 10) size -= 1;
          parts.push(`<text class="dev-tag-in" x="${bx + 5}" y="${-(b.y + b.h) + size + 3}" style="font-size:${size}px">${esc(fit(d.name, size, b.w - 10))}</text>`);
        }
      } else if (b.u) {
        // 名札は左の端から、いちばん左のポートの手前まで。入らなければ字を小さくする
        const room = Math.max(36, Math.min(b.w * 0.45, firstX - bx - 10));
        let size = Math.min(16, b.h * 0.35);
        while (size > 8 && textW(d.name, size) > room) size -= 1;
        parts.push(`<text class="dev-tag-in" x="${bx + 6}" y="${-(b.y + b.h) + size + 3}" style="font-size:${size}px">${esc(fit(d.name, size, room))}</text>`);
      } else {
        parts.push(`<text class="dev-tag" x="${bx}" y="${-(b.y + b.h) - 10}">${esc(fit(d.name, 20, Math.max(b.w + 60, 160)))}${hidden ? '（奥）' : ''}</text>`);
      }
      // 反対の面にあるもの
      const other = face === 'front' ? 'rear' : 'front';
      const onOther = (list) => (list || []).filter((e) => M.faceToWorld(b, e.face || 'rear', 0, 0, d).face === other).length;
      const np = d.ports.filter((p) => M.faceToWorld(b, p.face || 'front', 0, 0, d).face === other).length;
      const ni = onOther(d.power && d.power.inlets) + onOther(d.sockets);
      if ((np || ni) && b.h >= 40 && b.w >= 120 && !d.placement.post && lastX < bx + b.w - 110) {
        parts.push(`<text x="${bx + b.w - 6}" y="${-(b.y + 6)}" text-anchor="end" class="deco-text small">${esc(`${other === 'rear' ? '背面' : '前面'}に ${[np ? `ポート ${np}` : '', ni ? `電源 ${ni}` : ''].filter(Boolean).join('・')}`)}</text>`);
      }
      if (!up) parts.push(`<line x1="${bx}" y1="${-b.y}" x2="${bx + b.w}" y2="${-(b.y + b.h)}" stroke="var(--bad)" stroke-width="4" pointer-events="none"/>`);
      parts.push('</g>');
    });
    // 奥にある機器の輪郭（手前の機器に隠れているもの）
    boxes.forEach(({ d, b }) => {
      const front = behind.get(d.id);
      if (!front || d.id === selId) return;
      const bx = Math.min(X(b.x), X(b.x + b.w));
      parts.push(`<g class="behind-outline" pointer-events="none"><rect x="${bx}" y="${-(b.y + b.h)}" width="${b.w}" height="${b.h}" rx="3"/>` +
        (M.showNames(state) ? `<text x="${bx + 4}" y="${-b.y - 4}">${esc(fit(`奥: ${d.name}`, 11, Math.max(60, b.w - 8)))}</text>` : '') + '</g>');
    });
    return cableEnd;
  }

  /** 左側面図・右側面図。ラックごとに区切って、奥行（Z）を横にとる */
  function renderSide(parts, state, ctx, ui) {
    const o = world.origins;
    const front = face === 'left' ? 'right' : 'left'; // 前がどちらか（画面の上で）
    parts.push(`<line class="floor" x1="${world.x0}" y1="0" x2="${world.x1}" y2="0"/>`);
    panels.forEach((pn) => {
      const x0 = pn.off;
      const label = (z, text, anchor) => parts.push(`<text class="side-mark" x="${sideX(pn, z)}" y="56" text-anchor="${anchor}">${esc(text)}</text>`);
      if (!pn.rack) {
        const mh = world.outsideH;
        parts.push(`<rect class="outside-area" x="${x0}" y="${-mh}" width="${pn.depth}" height="${mh}" rx="20"/>`);
        parts.push(`<text class="outside-label" x="${x0 + 20}" y="${-mh + 40}">ラックの外</text>`);
        label(pn.half - 10, '前', front === 'right' ? 'end' : 'start');
        label(-pn.half + 10, '後ろ', front === 'right' ? 'start' : 'end');
        return;
      }
      const r = pn.rack;
      const h = M.rackHeight(r);
      const sel = ui.selected && ui.selected.kind === 'rack' && ui.selected.id === r.id;
      const pw = r.kind === 'u19' ? M.U19.rail : M.POST;
      parts.push(`<g class="rack" data-rack="${esc(r.id)}">`);
      [[pn.half - pw, pn.half], [-pn.half, -pn.half + pw]].forEach(([z1, z2], i) => {
        const a = sideX(pn, z1);
        const b = sideX(pn, z2);
        parts.push(`<rect class="rack-post" x="${Math.min(a, b)}" y="${-h}" width="${pw}" height="${h}"><title>${i === 0 ? '前の柱' : '後ろの柱'}</title></rect>`);
      });
      if (r.kind === 'u19') {
        parts.push(`<rect class="rack-plate" x="${x0}" y="${-h}" width="${pn.depth}" height="${M.U19.top}"/>`);
        // レールの U の目盛り（前のレールの外に番号）
        for (let u = 1; u <= r.units; u++) {
          const y = -(M.U19.base + (u - 1) * M.U_MM);
          const zf = pn.half;
          const xa = sideX(pn, zf);
          parts.push(`<line x1="${xa}" y1="${y}" x2="${xa + (front === 'right' ? 10 : -10)}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`);
          parts.push(`<text class="u-num" x="${xa + (front === 'right' ? 14 : -14)}" y="${y - 14}" text-anchor="${front === 'right' ? 'start' : 'end'}">${u}</text>`);
        }
      }
      M.rackShelves(r).forEach((sh) => {
        const [z1, z2] = r.kind === 'u19' ? [-pn.half + 20, pn.half - 20] : [-pn.half, pn.half];
        const a = sideX(pn, z1);
        const b = sideX(pn, z2);
        parts.push(`<rect class="rack-plate" x="${Math.min(a, b)}" y="${-sh.plate[1]}" width="${Math.abs(b - a)}" height="${sh.plate[1] - sh.plate[0]}"><title>${esc(sh.label)}</title></rect>`);
      });
      label(pn.half, '前', front === 'right' ? 'end' : 'start');
      label(-pn.half, '後ろ', front === 'right' ? 'start' : 'end');
      let top = h;
      state.devices.forEach((d) => {
        if (!d.placement || M.rootPlace(state, d) !== r.id) return;
        const b = M.deviceBox(state, d, o);
        if (b) top = Math.max(top, b.y + b.h + 40);
      });
      parts.push(`<text class="rack-name" x="${x0}" y="${-top - 70}">${esc(r.name)}</text>`);
      parts.push(`<text class="rack-dim" x="${x0}" y="${-top - 30}">${esc(`奥行 ${r.depth_mm} mm（${face === 'left' ? '左側面' : '右側面'}・${front === 'right' ? '右' : '左'}が前）`)}</text>`);
      if (sel) parts.push(`<rect x="${x0 - 20}" y="${-top - 110}" width="${pn.depth + 40}" height="${top + 110}" fill="none" stroke="var(--signal)" stroke-width="6" rx="10"/>`);
      parts.push(`<rect x="${x0}" y="${-top - 110}" width="${pn.depth}" height="80" fill="transparent" data-rack-hit="${esc(r.id)}" style="cursor:pointer"/>`);
      parts.push('</g>');
    });

    drawCables(parts, state, ctx, ui);
    const cableEnd = parts.length;

    // 機器: 見る人から遠いものから描く（左側面図は X の大きいものが遠い）。選んだ機器はいちばん上
    const selId = ui.selected && ui.selected.kind === 'device' ? ui.selected.id : null;
    const boxes = state.devices.map((d) => ({ d, b: M.deviceBox(state, d, o) })).filter((x) => x.b);
    const dist = (b) => (face === 'left' ? b.x + b.w : -b.x);
    boxes.sort((p, q) => (p.d.id === selId) - (q.d.id === selId) || dist(q.b) - dist(p.b));
    const rectOf = (b) => {
      const pn = panelOfX(b.x + b.w / 2);
      const a = sideX(pn, b.zMin);
      const c = sideX(pn, b.zMax);
      return { x: Math.min(a, c), y: -(b.y + b.h), w: Math.abs(c - a), h: b.h, pn };
    };
    const rects = boxes.map((x) => ({ ...x, r: rectOf(x.b) }));
    const overlapR = (p, q) => p.x < q.x + q.w - 1 && q.x < p.x + p.w - 1 && p.y < q.y + q.h - 1 && q.y < p.y + p.h - 1;
    rects.forEach(({ d, b, r }, i) => {
      const up = ctx.power.up.get(d.id);
      const sel = d.id === selId;
      // この機器より手前で重なっている機器の数
      const nearer = rects.slice(i + 1).filter((q) => overlapR(r, q.r)).length;
      const farther = rects.slice(0, i).filter((q) => overlapR(r, q.r));
      parts.push(`<g class="dev side-dev${sel ? ' sel' : ''}${up ? '' : ' down'}" data-dev="${esc(d.id)}">`);
      parts.push(`<title>${esc(d.name)}（奥行 ${Math.round(b.zMax - b.zMin)} mm${d.placement.post ? '・柱' : ''}）。ドラッグで奥行と高さを動かす</title>`);
      parts.push(`<rect class="body" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="3" fill="${esc(d.color || '#334155')}"/>`);
      // 面の印（ポート・電源の口・コンセントのある面）
      const ticks = (list, kind) => (list || []).forEach((e) => {
        const ff = M.faceToWorld(b, e.face || (kind === 'port' ? 'front' : 'rear'), 0, 0, d).face;
        const lay = kind === 'port' ? M.portLayout(d).get(e.id) : M.elementLayout(d, list).get(e.id);
        if (!lay) return;
        const wp = M.faceToWorld(b, lay.face, lay.x_mm, lay.y_mm, d);
        const sx = sideX(r.pn, ff === 'front' ? b.zMax : b.zMin);
        parts.push(`<rect class="tick ${kind}" x="${sx - 2}" y="${-wp.y - 4}" width="4" height="8"/>`);
      });
      ticks(d.ports, 'port');
      ticks(d.power && d.power.inlets, 'inlet');
      ticks(d.sockets, 'socket');
      // 名前（手前に重なる機器があれば出さない）
      if (M.showNames(state) && (!nearer || sel)) {
        const more = farther.length ? `（奥に ${farther.length} 台）` : '';
        if (r.h >= 26 && r.w >= 70) parts.push(`<text class="dev-tag-in" x="${r.x + 5}" y="${r.y + 15}" style="font-size:12px">${esc(fit(d.name + more, 12, r.w - 10))}</text>`);
        else parts.push(`<text class="dev-tag side-tag" x="${r.x}" y="${r.y - 6}">${esc(fit(d.name + more, 14, Math.max(r.w + 80, 140)))}</text>`);
      }
      if (!up) parts.push(`<line x1="${r.x}" y1="${r.y + r.h}" x2="${r.x + r.w}" y2="${r.y}" stroke="var(--bad)" stroke-width="4" pointer-events="none"/>`);
      parts.push('</g>');
    });
    return cableEnd;
  }

  // ------------------------------------------------------------------ ドラッグで置く
  /** 今の置き場所から引き継ぐもの（同じラックで動かすとき、向きと奥行の位置は変えない） */
  function keepOf(dev, rackId) {
    const p = dev.placement;
    if (p && p.on) return { flip: !!p.flip };
    if (!p || p.outside || p.post || p.rack !== rackId) return { flip: false };
    const out = { flip: !!p.flip };
    if (p.z_mm != null) out.z_mm = p.z_mm;
    return out;
  }
  /**
   * 重ねる先: 機器の下端 bottom が、ほかの機器の天面の近く（天面の 20 mm 下から 60 mm 上まで）で、左右が半分以上重なれば、
   * その機器の天面に載せる置き場所 {on, x_mm, z_mm, flip}。いくつもあれば、いちばん高い天面。置けなければ null
   */
  function stackTarget(state, dev, left, bottom, side) {
    const o = world.origins;
    const cur = dev.placement ? M.deviceBox(state, dev, o) : null;
    let best = null;
    state.devices.forEach((b) => {
      if (!M.canCarry(state, b, dev)) return;
      const bb = M.deviceBox(state, b, o);
      if (!bb) return;
      const top = bb.y + bb.h;
      if (bottom < top - 20 || bottom > top + 60) return;
      if (side) {
        // 側面図: 同じ区切りで、奥行が半分以上重なる。左右は今の位置（無ければ下の機器の左端）
        if (panelOfX(bb.x + bb.w / 2) !== side.panel) return;
        const ov = Math.min(side.zMax, bb.zMax) - Math.max(side.zMax - dev.size.d, bb.zMin);
        if (ov < Math.min(dev.size.d, bb.zMax - bb.zMin) * 0.5) return;
        if (cur && Math.min(cur.x + cur.w, bb.x + bb.w) - Math.max(cur.x, bb.x) <= 0) return;
      } else {
        const ov = Math.min(left + dev.size.w, bb.x + bb.w) - Math.max(left, bb.x);
        if (ov < Math.min(dev.size.w, bb.w) * 0.5) return;
      }
      if (!best || top > best.top) best = { b, bb, top };
    });
    if (!best) return null;
    const { b, bb } = best;
    const bd = bb.zMax - bb.zMin;
    const xFrom = side ? (cur ? cur.x : bb.x) : left;
    const p = {
      on: b.id,
      x_mm: Math.max(0, Math.min(Math.round(bb.w - dev.size.w), Math.round((xFrom - bb.x) / 5) * 5)),
      z_mm: side
        ? Math.max(0, Math.min(Math.floor(bd - dev.size.d), Math.round((bb.zMax - side.zMax) / 5) * 5))
        : dev.placement && dev.placement.on === b.id ? dev.placement.z_mm || 0 : 0,
    };
    if (dev.placement && dev.placement.flip) p.flip = true;
    return M.canPlace(state, dev, p) ? null : p;
  }
  /** 正面図・背面図: 機器の左下（世界の座標）から置き場所を決める */
  function placementAt(state, dev, left, bottom) {
    const o = world.origins;
    const tr = M.traits(dev);
    const onTop = !tr.postOnly && stackTarget(state, dev, left, bottom);
    if (onTop) return onTop;
    // 壁・側面に付けられる機器（無線 AP）: ラックの左右の側面の近くなら側面に付ける
    const cur = dev.placement || {};
    const curW = cur.side ? M.mountDims(dev, 'side').w : dev.size.w;
    if (tr.mount) {
      for (const r of state.racks) {
        const x0 = o.get(r.id);
        const mid = left + curW / 2;
        const side = mid > x0 - 260 && mid < x0 + 40 ? 'l' : mid > x0 + r.width_mm - 40 && mid < x0 + r.width_mm + 260 ? 'r' : null;
        if (!side) continue;
        const hmax = Math.max(0, M.rackHeight(r) - M.mountDims(dev, 'side').h);
        return { rack: r.id, side, y_mm: Math.max(0, Math.min(hmax, Math.round(bottom / 10) * 10)), z_mm: cur.side && cur.rack === r.id ? cur.z_mm || 0 : 0 };
      }
    }
    if (left >= world.outsideX - 200 && !tr.postOnly) {
      const p = dev.placement && dev.placement.outside ? dev.placement : {};
      const y = Math.round(bottom / 10) * 10;
      const out = { outside: true, x_mm: Math.max(0, Math.round((left - world.outsideX) / 10) * 10), y_mm: y < 60 ? 0 : y };
      // 無線 AP は、床から 300 mm より上なら壁に付ける
      if (tr.mount && out.y_mm >= 300) return { ...out, wall: true };
      if (p.z_mm != null) out.z_mm = p.z_mm;
      return out;
    }
    const cx = left + dev.size.w / 2;
    for (const r of state.racks) {
      const x0 = o.get(r.id);
      if (cx < x0 - 150 || cx > x0 + r.width_mm + 150) continue;
      const keep = keepOf(dev, r.id);
      // 柱に付ける（タップ・縦型 PDU）
      if (M.isPostMountable(dev)) {
        const sides = face === 'rear' ? ['rl', 'rr'] : ['fl', 'fr'];
        const near = sides
          .map((pp) => {
            const pb = M.postBox(r, pp);
            return { pp, dist: Math.abs(x0 + pb.x + pb.w / 2 - (tr.postOnly ? cx : left)) };
          })
          .sort((a, b) => a.dist - b.dist)[0];
        if (tr.postOnly || near.dist < 120) return { rack: r.id, post: near.pp, y_mm: Math.max(0, Math.round(bottom / 10) * 10) };
      }
      if (r.kind === 'u19' && dev.u) {
        let u = Math.round((bottom - M.U19.base) / M.U_MM) + 1;
        u = Math.max(1, Math.min(r.units - (dev.u || 1) + 1, u));
        const pu = { rack: r.id, u, ...keep };
        if (!M.canPlace(state, dev, pu)) return pu;
      }
      const shelves = M.rackShelves(r);
      const below = shelves.filter((sh) => sh.surface <= bottom + 80).sort((a, b) => b.surface - a.surface)[0] || shelves[0];
      if (!below) return null;
      const [il, ir] = M.rackInner(r);
      let x = Math.round((left - x0 - il) / 10) * 10;
      x = Math.max(0, Math.min(ir - il - dev.size.w, x));
      return { rack: r.id, shelf: below.id, x_mm: x, ...keep };
    }
    return null;
  }
  /**
   * 側面図: 機器の前端の Z（世界の座標）と下端の高さから置き場所を決める。左右の位置は今のまま。
   * 19 インチラックの U は前のレールか後ろのレール（近いほう）、柱のタップは前の柱か後ろの柱（近いほう）
   */
  function placementAtSide(state, dev, pn, zMax, bottom) {
    if (!pn) return null;
    const tr = M.traits(dev);
    const onTop = !tr.postOnly && stackTarget(state, dev, 0, bottom, { panel: pn, zMax });
    if (onTop) return onTop;
    const cur = dev.placement || {};
    const round10 = (v) => Math.round(v / 10) * 10;
    // 壁に付けた: 高さだけ動かす。側面に付けた: 同じラックなら高さと前後を動かす
    if (cur.wall && !pn.rack) return { ...cur, y_mm: Math.max(0, round10(bottom)) };
    if (cur.side && pn.rack && pn.rack.id === cur.rack) {
      const r = pn.rack;
      const m = M.mountDims(dev, 'side');
      return { ...cur, y_mm: Math.max(0, Math.min(Math.floor(M.rackHeight(r) - m.h), round10(bottom))), z_mm: Math.max(0, Math.min(r.depth_mm - m.d, round10(r.depth_mm / 2 - zMax))) };
    }
    if (!pn.rack) {
      if (tr.postOnly) return null;
      const di = M.depthInfo(state, dev, { outside: true });
      const z = Math.max(0, Math.min(di.inner - dev.size.d, round10(di.top - zMax)));
      const x = cur.outside ? cur.x_mm : nextOutsideX(state, dev);
      const y = round10(bottom);
      return { outside: true, x_mm: x, y_mm: y < 60 ? 0 : y, z_mm: z };
    }
    const r = pn.rack;
    if (M.isPostMountable(dev) && (tr.postOnly || cur.post)) {
      const lr = cur.post && cur.rack === r.id ? cur.post[1] : 'r';
      const fr = zMax > 0 ? 'f' : 'r';
      return { rack: r.id, post: fr + lr, y_mm: Math.max(0, round10(bottom)) };
    }
    const keep = keepOf(dev, r.id);
    const sameShelf = cur.rack === r.id && cur.shelf != null;
    if (r.kind === 'u19' && dev.u && (cur.u != null || !sameShelf)) {
      let u = Math.round((bottom - M.U19.base) / M.U_MM) + 1;
      u = Math.max(1, Math.min(r.units - (dev.u || 1) + 1, u));
      const base = { rack: r.id, u, flip: keep.flip };
      const di = M.depthInfo(state, dev, base);
      const want = di.top - zMax;
      const pu = { ...base, z_mm: want > (di.inner - di.d) / 2 ? Math.max(0, Math.floor(di.inner - di.d)) : 0 };
      if (!M.canPlace(state, dev, pu)) return pu;
    }
    const shelves = M.rackShelves(r);
    const below = shelves.filter((sh) => sh.surface <= bottom + 80).sort((a, b) => b.surface - a.surface)[0] || shelves[0];
    if (!below) return null;
    const base = { rack: r.id, shelf: below.id, x_mm: sameShelf || (cur.rack === r.id && cur.x_mm != null) ? cur.x_mm || 0 : 0, flip: keep.flip };
    const di = M.depthInfo(state, dev, base);
    base.z_mm = Math.max(0, Math.min(Math.floor(di.inner - di.d), round10(di.top - zMax)));
    return base;
  }
  function nextOutsideX(state, dev) {
    return Math.max(0, ...state.devices.filter((d) => d !== dev && d.placement && d.placement.outside).map((d) => d.placement.x_mm + d.size.w + 120));
  }
  function showGhost(state, dev, p) {
    const g = svg.querySelector('#ghost');
    if (!g) return;
    if (!p) {
      g.innerHTML = '';
      return;
    }
    const b = M.deviceBox(state, { ...dev, placement: p }, world.origins);
    const why = M.canPlace(state, dev, p);
    const col = why ? 'var(--bad)' : 'var(--ok)';
    if (!b) {
      g.innerHTML = '';
      return;
    }
    let rx;
    let rw;
    if (isSide()) {
      const pn = panelOfX(b.x + b.w / 2);
      const a = sideX(pn, b.zMin);
      const c = sideX(pn, b.zMax);
      rx = Math.min(a, c);
      rw = Math.abs(c - a);
    } else {
      rx = Math.min(X(b.x), X(b.x + b.w));
      rw = b.w;
    }
    const di = !p.post ? M.depthInfo(state, dev, p) : null;
    const baseName = p.on ? ((state.devices.find((x) => x.id === p.on) || {}).name || '?') : '';
    const where = p.on ? `${baseName} の上` : p.post ? `柱（${(M.POSTS.find((x) => x[0] === p.post) || [])[1]}）` : p.u != null ? `${p.u}U${di && di.z > 1 ? '（後ろのレール）' : ''}` : p.outside ? 'ラックの外' : '棚';
    const depth = isSide() && di ? `・前から ${Math.round(di.z)} mm` : '';
    g.innerHTML = `<rect x="${rx}" y="${-(b.y + b.h)}" width="${rw}" height="${b.h}" stroke="${col}"/><text x="${rx}" y="${-(b.y + b.h) - 34}" fill="${col}">${esc(why || `${where}に置ける${depth}`)}</text>`;
  }
  function startDrag(dev, evt, fromTray) {
    const p = toWorld(evt);
    const b = M.deviceBox(last.state, dev, world.origins);
    drag = {
      dev,
      dx: b && !fromTray ? p.x - b.x : dev.size.w / 2,
      dy: b && !fromTray ? p.y - b.y : 0,
      dz: b && !fromTray && isSide() ? b.zMax - p.z : dev.size.d / 2,
      moved: false,
      fromTray,
      start: { x: evt.clientX, y: evt.clientY },
      target: null,
    };
  }
  function moveDrag(evt) {
    if (!drag) return;
    if (!drag.moved && Math.hypot(evt.clientX - drag.start.x, evt.clientY - drag.start.y) < 4) return;
    drag.moved = true;
    const r = svg.getBoundingClientRect();
    const inside = evt.clientX >= r.left && evt.clientX <= r.right && evt.clientY >= r.top && evt.clientY <= r.bottom;
    if (!inside) {
      drag.target = null;
      showGhost(last.state, drag.dev, null);
      return;
    }
    const p = toWorld(evt);
    if (isSide()) drag.target = placementAtSide(last.state, drag.dev, p.panel, p.z + drag.dz, p.y - drag.dy);
    else drag.target = placementAt(last.state, drag.dev, p.x - drag.dx, p.y - drag.dy);
    showGhost(last.state, drag.dev, drag.target);
  }
  function endDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    showGhost(last.state, d.dev, null);
    if (!d.moved) {
      if (!d.fromTray) cb.onSelect && cb.onSelect('device', d.dev.id);
      return;
    }
    if (d.target) cb.onPlace && cb.onPlace(d.dev.id, d.target);
  }

  // ------------------------------------------------------------------ 面の部品を動かす（ポート・電源の口・コンセント）
  function elemList(dev, type) {
    if (type === 'port') return dev.ports;
    if (type === 'inlet') return (dev.power && dev.power.inlets) || [];
    return dev.sockets || [];
  }
  function moveElem(evt) {
    const ed = elemDrag;
    const dev = ed.dev;
    const b = M.deviceBox(last.state, dev, world.origins);
    const e = elemList(dev, ed.type).find((x) => x.id === ed.id);
    if (!b || !e) return;
    const p = toWorld(evt);
    const f = M.worldToFace(b, ed.face, p.x - ed.off.x, p.y - ed.off.y, dev);
    e.x_mm = Math.round(Math.max(4, Math.min(dev.size.w - 4, f.x_mm)) * 2) / 2;
    e.y_mm = Math.round(Math.max(4, Math.min(dev.size.h - 4, f.y_mm)) * 2) / 2;
    e.moved = true;
    ed.moved = true;
    cb.onRouteLive && cb.onRouteLive();
  }

  // ------------------------------------------------------------------ 経由点
  function routeTarget(kind, id) {
    const list = kind === 'power' ? last.state.powerCables : last.state.cables;
    return list.find((c) => c.id === id);
  }
  /** 自動などの経路を、手で動かせる経由点にする（端の点と、面から出す短い区間は除く） */
  function materialize(c, kind) {
    const pts = M.cablePath(last.state, c, kind, world.origins);
    if (!pts) return [];
    return pts.slice(2, pts.length - 2).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }));
  }
  function addPointAt(kind, id, evt) {
    const c = routeTarget(kind, id);
    if (!c) return;
    const p = toWorld(evt);
    const pts = (c.route && c.route.mode === 'manual' && c.route.points && c.route.points.length) ? c.route.points.slice() : materialize(c, kind);
    const full = M.cablePath(last.state, c, kind, world.origins);
    // いちばん近い区間を探して、そこに入れる（画面の上の距離で）
    const proj = full.map((q) => P(q));
    let best = 0;
    let bestT = 0;
    let bestD = Infinity;
    for (let i = 0; i < proj.length - 1; i++) {
      const a = proj[i];
      const b = proj[i + 1];
      const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((p.vx - a.x) * (b.x - a.x) + (p.vy - a.y) * (b.y - a.y)) / L2));
      const dd = Math.hypot(a.x + t * (b.x - a.x) - p.vx, a.y + t * (b.y - a.y) - p.vy);
      if (dd < bestD) {
        bestD = dd;
        best = i;
        bestT = t;
      }
    }
    // 画面に見えている 2 つの向きはクリックした位置、見えていない向き（正面図なら奥行、側面図なら左右）は区間の途中の値
    const A = full[best];
    const B = full[best + 1];
    const base = { x: A.x + (B.x - A.x) * bestT, y: A.y + (B.y - A.y) * bestT, z: A.z + (B.z - A.z) * bestT };
    const np = isSide() ? { x: base.x, y: p.y, z: p.z } : { x: p.x, y: p.y, z: base.z };
    // full の i 番目の区間 → points の何番目か（full = [A, a, ...points, b, B]）
    const insertAt = Math.max(0, Math.min(pts.length, best - 1));
    pts.splice(insertAt, 0, { x: Math.round(np.x), y: Math.round(Math.max(0, np.y)), z: Math.round(np.z) });
    cb.onRoute && cb.onRoute(kind, id, { mode: 'manual', points: pts });
  }

  function init(el, callbacks) {
    svg = el;
    cb = callbacks;
    svg.addEventListener('pointerdown', (e) => {
      const ui = last.ui || {};
      const h = e.target.closest('[data-handle]');
      if (h) {
        handleDrag = { kind: h.getAttribute('data-hkind'), id: h.getAttribute('data-hid'), i: Number(h.getAttribute('data-handle')), moved: false };
        svg.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      const port = e.target.closest('[data-port]');
      const sock = e.target.closest('[data-socket]');
      const inlet = e.target.closest('[data-inlet]');
      // 選んだ機器のポート・電源の口・コンセントは、ドラッグで面の中を動かす
      const el = port || sock || inlet;
      if (el && ui.mode === 'select' && !isSide()) {
        const devId = el.getAttribute(port ? 'data-pdev' : sock ? 'data-sdev2' : 'data-idev');
        if (ui.selected && ui.selected.kind === 'device' && ui.selected.id === devId) {
          const dev = last.state.devices.find((d) => d.id === devId);
          const type = port ? 'port' : sock ? 'socket' : 'inlet';
          const id = el.getAttribute(port ? 'data-port' : sock ? 'data-socket' : 'data-inlet');
          const item = elemList(dev, type).find((x) => x.id === id);
          const lay = type === 'port' ? M.portLayout(dev).get(id) : M.elementLayout(dev, elemList(dev, type)).get(id);
          const b = M.deviceBox(last.state, dev, world.origins);
          if (item && lay && b) {
            const wp = M.faceToWorld(b, lay.face, lay.x_mm, lay.y_mm, dev);
            const p = toWorld(e);
            elemDrag = { dev, type, id, face: lay.face, off: { x: p.x - wp.x, y: p.y - wp.y }, moved: false };
            svg.setPointerCapture(e.pointerId);
            e.preventDefault();
            return;
          }
        }
      }
      if (port && ui.mode === 'cable') {
        cb.onPort && cb.onPort(port.getAttribute('data-pdev'), port.getAttribute('data-port'));
        e.preventDefault();
        return;
      }
      if ((sock || inlet) && ui.mode === 'power') {
        if (sock) cb.onPower && cb.onPower(sock.getAttribute('data-sdev2'), 'socket', sock.getAttribute('data-socket'));
        else cb.onPower && cb.onPower(inlet.getAttribute('data-idev'), 'inlet', inlet.getAttribute('data-inlet'));
        e.preventDefault();
        return;
      }
      const cab = e.target.closest('[data-cable]');
      const pcab = e.target.closest('[data-pcable]');
      if (cab || pcab) {
        // ダブルクリックは自前で数える（1 回目のクリックで選ぶと描き直すので、ブラウザの dblclick が届かない）
        const kind = cab ? 'lan' : 'power';
        const id = (cab || pcab).getAttribute(cab ? 'data-cable' : 'data-pcable');
        const now = Date.now();
        if (lastCableDown && lastCableDown.id === id && now - lastCableDown.t < 450 && Math.hypot(e.clientX - lastCableDown.x, e.clientY - lastCableDown.y) < 8) {
          lastCableDown = null;
          addPointAt(kind, id, e);
          return;
        }
        lastCableDown = { id, t: now, x: e.clientX, y: e.clientY };
        const selKind = cab ? 'cable' : 'pcable';
        if (!(ui.selected && ui.selected.kind === selKind && ui.selected.id === id)) cb.onSelect && cb.onSelect(selKind, id);
        return;
      }
      const rk = e.target.closest('[data-rack-hit]');
      if (rk) {
        cb.onSelect && cb.onSelect('rack', rk.getAttribute('data-rack-hit'));
        return;
      }
      const g = e.target.closest('[data-dev]');
      if (g) {
        let dev = last.state.devices.find((d) => d.id === g.getAttribute('data-dev'));
        if (port || sock || inlet || ui.mode !== 'select') {
          cb.onSelect && cb.onSelect('device', dev.id);
          return;
        }
        // 側面図で重なっているところは、選んだ機器を先に動かす（奥の機器は正面図・一覧で選んでから動かす）
        if (isSide() && ui.selected && ui.selected.kind === 'device' && ui.selected.id !== dev.id) {
          const p = toWorld(e);
          const selDev = last.state.devices.find((d) => d.id === ui.selected.id);
          const b = selDev && M.deviceBox(last.state, selDev, world.origins);
          if (b && p.panel === panelOfX(b.x + b.w / 2) && p.z >= b.zMin && p.z <= b.zMax && p.y >= b.y && p.y <= b.y + b.h) dev = selDev;
        }
        startDrag(dev, e, false);
        svg.setPointerCapture(e.pointerId);
        return;
      }
      pan = { x: e.clientX, y: e.clientY, view: { ...view }, moved: false };
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', (e) => {
      if (elemDrag) return moveElem(e);
      if (handleDrag) {
        const c = routeTarget(handleDrag.kind, handleDrag.id);
        if (!c || !c.route || !c.route.points) return;
        const p = toWorld(e);
        const pt = c.route.points[handleDrag.i];
        // 側面図では奥行と高さ、正面図・背面図では左右と高さを動かす
        if (isSide()) pt.z = Math.round(p.z / 5) * 5;
        else pt.x = Math.round(p.x / 5) * 5;
        pt.y = Math.max(0, Math.round(p.y / 5) * 5);
        handleDrag.moved = true;
        cb.onRouteLive && cb.onRouteLive();
        return;
      }
      if (drag) return moveDrag(e);
      if (pan) {
        const r = svg.getBoundingClientRect();
        const k = view.w / r.width;
        const dx = (e.clientX - pan.x) * k;
        const dy = (e.clientY - pan.y) * k;
        if (Math.abs(dx) + Math.abs(dy) > 2) pan.moved = true;
        view = { ...pan.view, x: pan.view.x - dx, y: pan.view.y - dy };
        applyView();
      }
    });
    svg.addEventListener('pointerup', () => {
      if (elemDrag) {
        const ed = elemDrag;
        elemDrag = null;
        if (ed.moved) cb.onElemMoved && cb.onElemMoved(ed.dev.id, ed.type, ed.id);
        return;
      }
      if (handleDrag) {
        const hd = handleDrag;
        handleDrag = null;
        if (hd.moved) cb.onRouteDone && cb.onRouteDone();
        return;
      }
      if (drag) return endDrag();
      if (pan && !pan.moved) cb.onBackground && cb.onBackground();
      pan = null;
    });
    svg.addEventListener('dblclick', (e) => {
      const h = e.target.closest('[data-handle]');
      if (h) {
        const c = routeTarget(h.getAttribute('data-hkind'), h.getAttribute('data-hid'));
        if (!c) return;
        const pts = c.route.points.slice();
        pts.splice(Number(h.getAttribute('data-handle')), 1);
        cb.onRoute && cb.onRoute(h.getAttribute('data-hkind'), c.id, pts.length ? { mode: 'manual', points: pts } : { mode: M.DEFAULT_ROUTE });
        return;
      }
    });
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const p = toWorld(e);
        zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, p.vx, p.vy);
      },
      { passive: false }
    );
    window.addEventListener('resize', () => fitView());
  }
  /** トレイからのドラッグ（ページ全体で追う） */
  function trayDrag(dev, evt) {
    if (!world) return;
    startDrag(dev, evt, true);
    const mv = (e) => moveDrag(e);
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      endDrag();
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  }
  /** 世界の座標 → 画面の座標（試験と、手で経由点を足すとき用） */
  function worldToClient(x, y, z) {
    const m = svg.getScreenCTM();
    const pt = svg.createSVGPoint();
    const q = P({ x, y, z: z || 0 });
    pt.x = q.x;
    pt.y = q.y;
    const p = pt.matrixTransform(m);
    return { x: p.x, y: p.y };
  }

  window.RackView2D = { init, render, fitView, zoom: (f) => zoom(f), trayDrag, cableColor, portColor, colorOfDomain, cableStyle, worldToClient, materialize: (c, kind) => materialize(c, kind) };
})();
