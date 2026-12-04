/*
 * ラック図アプリの機器の型
 *
 * 「機器を足す」に出すのは汎用の型だけ（スイッチ・ルータ・サーバなど 14 種）。ポートの数・形（卓上 / 1U）・
 * 拡張スロットの数と高さ・コンセントの口の数などは、足したあとに機器の「構成」で決める（spec）。
 * 実在の機種の型は持たない。network.json の機器は、汎用の型（ルータ・スイッチなど）に台帳のポートの名前を当てて取り込む。
 *
 * 面の部品（ポート・電源の口・コンセント・拡張スロット・飾り）の位置は、「その面を正面から見たときの左下からの mm」。
 * ioAreas は、手で足したポートを自動で並べる範囲（面ごと）。
 * ブラウザでは window.RackCatalog、Node.js では module.exports。
 */
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RackCatalog = m;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const U_MM = 44.45; // 1U = 1.75 インチ

  // ------------------------------------------------------------------ 部品の並べ方
  /** n 個を、左から x0、間隔 dx で 1 段に並べる */
  function row(ids, x0, y, dx, extra) {
    return ids.map((id, i) => ({ id, x_mm: x0 + i * dx, y_mm: y, ...(extra || {}) }));
  }
  /** 2 段の格子。order: 'split'（上が前半・下が後半）か 'zigzag'（上が奇数・下が偶数） */
  function grid2(ids, x0, yTop, yBot, dx, order, groupEvery, groupGap, extra) {
    const cols = Math.ceil(ids.length / 2);
    const colX = (c) => x0 + c * dx + (groupEvery ? Math.floor(c / groupEvery) * groupGap : 0);
    return ids.map((id, i) => {
      const zig = order === 'zigzag';
      const c = zig ? Math.floor(i / 2) : i % cols;
      const top = zig ? i % 2 === 0 : i < cols;
      return { id, x_mm: colX(c), y_mm: top ? yTop : yBot, ...(extra || {}) };
    });
  }
  const nums = (n, prefix, start) => Array.from({ length: n }, (_, i) => `${prefix || ''}${i + (start ?? 1)}`);
  const lan = (p, speed, extra) => ({ media: 'rj45', speed: speed === undefined ? 1000 : speed, face: 'front', on: 'onboard', ...p, ...(extra || {}) });
  const sfp = (p, speed, extra) => ({ media: 'sfp', speed: speed === undefined ? 10000 : speed, face: 'front', on: 'onboard', ...p, ...(extra || {}) });
  const r1 = (v) => Math.round(v * 10) / 10;
  function clampInt(v, lo, hi, dflt) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return dflt ?? lo;
    return Math.max(lo, Math.min(hi, n));
  }
  /** 格子の中に、上の段から左から順に並べる。返り値: [{x_mm, y_mm}] */
  function fillGrid(n, area, cols, pitchX, pitchY) {
    return Array.from({ length: n }, (_, i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      return { x_mm: r1(area.x + 14 + c * pitchX), y_mm: r1(area.y + area.h - 12 - r * pitchY) };
    });
  }

  const SPEEDS = [[100, '100M'], [1000, '1G'], [2500, '2.5G'], [5000, '5G'], [10000, '10G']];
  const SFP_SPEEDS = [[1000, '1G（SFP）'], [10000, '10G（SFP+）']];
  const SLOT_HEIGHTS = [['full', 'フルハイト'], ['low', 'ロープロファイル']];
  const POWER_IN = [['auto', '形に合わせる'], ['ac', 'AC（電源コード・C14）'], ['dc', 'AC アダプタ（DC）']];

  // ------------------------------------------------------------------ 汎用の型の作り方
  /** スイッチ: 卓上 / 1U ハーフ幅 / 1U（19 インチ幅）。RJ45 と SFP の数・速度、PoE */
  function buildSwitch(s) {
    const nR = clampInt(s.rj45, 0, 52, 8);
    const nS = clampInt(s.sfp, 0, 8, 0);
    const form = ['desk', 'half', '1u'].includes(s.form) ? s.form : 'desk';
    const n = nR + nS;
    const twoRows = form === 'desk' ? n > 10 : form === 'half' ? n > 8 : n > 12;
    const colsR = twoRows ? Math.ceil(nR / 2) : nR;
    const colsS = twoRows ? Math.ceil(nS / 2) : nS;
    let w;
    let h;
    let d;
    let u = null;
    if (form === '1u') { w = 440; h = 44; d = nR > 24 ? 300 : 250; u = 1; }
    else if (form === 'half') { w = 210; h = 44; d = 200; u = 1; }
    else {
      h = twoRows ? 40 : 28;
      w = Math.max(100, Math.round(18 + colsR * 16 + (colsS ? 12 + colsS * 18 : 0) + 34));
      d = n > 8 ? 120 : 100;
    }
    const x0 = form === 'desk' ? 18 : 40;
    const xEnd = w - 32;
    // 列の並び（RJ45 は 15 mm、SFP は 17 mm の間隔。1U で列が多ければ 6 列ごとに少し空ける）。入らなければ縮める
    const groupEvery = form === '1u' && colsR > 8 ? 6 : 0;
    const cols = [];
    for (let c = 0; c < colsR; c++) cols.push({ k: 'r', gap: c > 0 && groupEvery && c % groupEvery === 0 ? 6 : 0 });
    for (let c = 0; c < colsS; c++) cols.push({ k: 's', gap: c === 0 && colsR ? 12 : 0 });
    let span = 0;
    cols.forEach((c, i) => { if (i) span += (c.k === 'r' ? 15 : 17) + c.gap; });
    const k = span > 0 ? Math.min(1, (xEnd - x0) / span) : 1;
    let x = form === 'desk' || k < 1 ? x0 : x0 + ((xEnd - x0) - span) / 2;
    const cx = cols.map((c, i) => { if (i) x += ((c.k === 'r' ? 15 : 17) + c.gap) * k; return r1(x); });
    const yT = twoRows ? h / 2 + 7 : h / 2;
    const yB = h / 2 - 7;
    const ports = [];
    const rjSpeed = Number(s.rj45Speed) || 1000;
    const sfSpeed = Number(s.sfpSpeed) || 10000;
    for (let i = 0; i < nR; i++) {
      const c = twoRows ? Math.floor(i / 2) : i;
      const id = String(i + 1);
      ports.push(lan({ id, key: `r${i + 1}`, label: id, x_mm: cx[c], y_mm: twoRows ? (i % 2 === 0 ? yT : yB) : yT, poe: s.poe ? true : undefined }, rjSpeed));
    }
    for (let j = 0; j < nS; j++) {
      const c = colsR + (twoRows ? Math.floor(j / 2) : j);
      const id = String(nR + j + 1);
      ports.push(sfp({ id, key: `s${j + 1}`, label: id, x_mm: cx[c], y_mm: twoRows ? (j % 2 === 0 ? yT : yB) : yT }, sfSpeed));
    }
    const dc = s.power === 'dc' || ((s.power || 'auto') === 'auto' && form === 'desk');
    const inlets = [dc
      ? { id: 'DC', kind: 'dc', face: 'rear', x_mm: w - 18, y_mm: r1(h / 2), label: 'AC アダプタ' }
      : { id: 'AC', kind: 'c14', face: 'rear', x_mm: w - 40, y_mm: r1(h / 2) }];
    const deco = [];
    // 間隔を縮めないと入らないときは、注意を出す（RJ45 の口の幅は 12 mm ほど。これより詰めると重なって描かれる）
    const pitch = r1(15 * k);
    const formName = { desk: '卓上', half: '1U ハーフ幅', '1u': '1U' }[form];
    const note = pitch < 12 ? `${formName}スイッチの幅に ${n} ポートは入りきらない（間隔を ${pitch} mm に縮めて描いた。実在の機種なら、形かポートの数を見直す）` : '';
    return {
      size: { w, d, h }, u, ports, inlets, deco,
      ioAreas: { front: { x: x0 - 9, y: 3, w: xEnd + 9 - (x0 - 9), h: h - 6 } },
      note,
    };
  }

  /** ルータ: 卓上 / 1U。WAN と LAN の数 */
  function buildRouter(s) {
    const nW = clampInt(s.wan, 1, 2, 1);
    const nL = clampInt(s.lan, 1, 16, 4);
    const rack = s.form === '1u';
    const w = rack ? 440 : Math.max(160, Math.round(30 + (nW + nL) * 18 + 12 + 40));
    const h = rack ? 44 : 35;
    const x0 = rack ? 60 : 30;
    const speed = Number(s.speed) || 1000;
    const wanIds = nW === 1 ? ['wan'] : ['wan1', 'wan2'];
    // key: 数を変えても同じポートとして扱うための名前（WAN が 1 つなら wan、2 つなら wan1 / wan2 だが、1 つ目はどちらも w1）
    const ports = wanIds.map((id, i) => lan({ id, key: `w${i + 1}`, label: id.toUpperCase(), x_mm: x0 + i * 18, y_mm: r1(h / 2) }, speed));
    // LAN は WAN の右に、少し空けて左から詰める（入らなければ間隔を縮める）
    const pitch = nL > 1 ? Math.min(18, (w - 50 - (x0 + nW * 18 + 12)) / (nL - 1)) : 0;
    for (let i = 0; i < nL; i++) ports.push(lan({ id: `lan${i + 1}`, label: `${i + 1}`, x_mm: r1(x0 + nW * 18 + 12 + i * pitch), y_mm: r1(h / 2) }, speed));
    const dc = s.power === 'dc' || ((s.power || 'auto') === 'auto' && !rack);
    return {
      size: { w, d: rack ? 250 : 150, h }, u: rack ? 1 : null, ports,
      inlets: [dc ? { id: 'DC', kind: 'dc', face: 'rear', x_mm: w - 30, y_mm: r1(h / 2), label: 'AC アダプタ' } : { id: 'AC', kind: 'c14', face: 'rear', x_mm: w - 40, y_mm: r1(h / 2) }],
      deco: [],
      ioAreas: { front: { x: 18, y: 3, w: w - 70, h: h - 6 } },
    };
  }

  function buildAp(s) {
    const n = clampInt(s.lan, 1, 2, 1);
    const ports = [lan({ id: 'lan', x_mm: 60, y_mm: 20, face: 'rear', label: 'LAN（PoE）' })];
    if (n > 1) ports.push(lan({ id: 'lan2', x_mm: 78, y_mm: 20, face: 'rear', label: 'LAN2' }));
    return {
      size: { w: 160, d: 160, h: 40 }, ports,
      inlets: [{ id: 'DC', kind: 'dc', face: 'rear', x_mm: 115, y_mm: 20, label: 'AC アダプタ' }],
      deco: [], ioAreas: { rear: { x: 40, y: 6, w: 64, h: 28 } },
    };
  }

  function buildMediaconv(s) {
    const nR = clampInt(s.rj45, 1, 4, 1);
    const nS = clampInt(s.sfp, 1, 4, 1);
    const w = Math.max(70, 16 + (nR + nS) * 24 + 8);
    const ids = (n, p) => (n === 1 ? [p] : nums(n, `${p}-`));
    const sfSpeed = Number(s.sfpSpeed) || 1000;
    const ports = [
      ...ids(nR, 'rj45').map((id, i) => lan({ id, key: `r${i + 1}`, label: nR === 1 ? 'RJ45' : `RJ45-${i + 1}`, x_mm: 20 + i * 24, y_mm: 12.5 })),
      ...ids(nS, 'sfp').map((id, i) => sfp({ id, key: `s${i + 1}`, label: nS === 1 ? 'SFP' : `SFP-${i + 1}`, x_mm: 20 + (nR + i) * 24, y_mm: 12.5 }, sfSpeed)),
    ];
    return {
      size: { w, d: 100, h: 25 }, ports,
      inlets: [{ id: 'DC', kind: 'dc', face: 'rear', x_mm: r1(w / 2), y_mm: 12.5, label: 'AC アダプタ' }],
      deco: [], ioAreas: { front: { x: 6, y: 3, w: w - 12, h: 19 } },
    };
  }

  /** パッチパネル: 前面 fN と背面 rN が 1 対 1 でつながる */
  function buildPatch(s) {
    const n = [12, 16, 24, 48].includes(Number(s.ports)) ? Number(s.ports) : 24;
    const two = n > 24;
    const cols = two ? n / 2 : n;
    const pitch = Math.min(15.6, 360 / Math.max(1, cols - 1));
    const at = (i) => (two ? { x_mm: r1(40 + (i % cols) * pitch), y_mm: i < cols ? 29 : 15 } : { x_mm: r1(40 + i * pitch), y_mm: 22 });
    const ports = [];
    for (let i = 0; i < n; i++) ports.push(lan({ id: `f${i + 1}`, label: String(i + 1), ...at(i) }, 10000));
    for (let i = 0; i < n; i++) ports.push(lan({ id: `r${i + 1}`, label: String(i + 1), face: 'rear', ...at(i) }, 10000));
    return { size: { w: 440, d: 60, h: 44 }, u: 1, ports, inlets: [], deco: [], ioAreas: { front: { x: 30, y: 3, w: 380, h: 38 }, rear: { x: 30, y: 3, w: 380, h: 38 } } };
  }

  /** 拡張スロットの金具（横長の帯）。full: フルハイト（120 mm）/ low: ロープロファイル（80 mm） */
  function slotStrip(i, full, x, y, prefix) {
    return {
      id: `slot${i + 1}`, label: `${prefix || 'PCIe'} ${i + 1}（${full ? 'フルハイト' : 'ロープロファイル'}）`,
      orient: 'h', face: 'rear', x_mm: r1(x), y_mm: r1(y), w_mm: full ? 120 : 80, h_mm: 16, height: full ? 'full' : 'low',
    };
  }
  /** オンボードの NIC と BMC のポート（I/O の範囲に格子で並べる） */
  function onboardNics(nN, bmc, names, area, cols, speed) {
    const pos = fillGrid(nN + (bmc ? 1 : 0), area, cols, 17, 15);
    const ports = [];
    for (let i = 0; i < nN; i++) ports.push(lan({ id: names(i), face: 'rear', ...pos[i] }, speed));
    if (bmc) ports.push(lan({ id: 'bmc', label: 'BMC', face: 'rear', ...pos[nN] }, 1000));
    return ports;
  }

  /** ラックマウントのサーバ（1U / 2U / 4U）。背面は左にオンボードの I/O、まん中に拡張スロット、右に電源 */
  function buildRackServer(s) {
    const uN = [1, 2, 4].includes(Number(s.u)) ? Number(s.u) : 1;
    const h = Math.round(uN * U_MM);
    const w = 440;
    const nN = clampInt(s.nics, 0, 8, 2);
    const bmc = !!s.bmc;
    const full = s.slotHeight === 'full';
    const nP = clampInt(s.psu, 1, 2, 2);
    const nIo = nN + (bmc ? 1 : 0);
    const ioRows = nIo > 4 || h > 60 ? 2 : 1;
    const ioCols = Math.max(2, Math.ceil(nIo / ioRows));
    const io = { x: 15, y: 5, w: Math.max(60, 16 + ioCols * 17 + 8), h: Math.min(h - 10, 34) };
    const ports = onboardNics(nN, bmc, (i) => `eno${i + 1}`, io, ioCols, Number(s.nicSpeed) || 1000);
    // 電源（右から）
    const psuX = (i) => w - 60 - (nP - 1 - i) * 55;
    const inlets = [];
    const deco = [{ face: 'rear', kind: 'io', x_mm: io.x, y_mm: io.y, w_mm: io.w, h_mm: io.h, label: 'オンボード' }];
    for (let i = 0; i < nP; i++) {
      deco.push({ face: 'rear', kind: 'psu', x_mm: psuX(i), y_mm: 4, w_mm: 50, h_mm: h - 8, label: `電源 ${i + 1}` });
      inlets.push({ id: `PSU${i + 1}`, kind: 'c14', face: 'rear', x_mm: psuX(i) + 25, y_mm: r1(h / 2) });
    }
    // 拡張スロット（上から下へ、入らなければ右の列へ）
    const sx0 = io.x + io.w + 12;
    const sx1 = psuX(0) - 10;
    const slotW = full ? 120 : 80;
    const rowsMax = Math.max(1, Math.floor((h - 6) / 19));
    const colsMax = Math.max(0, Math.floor((sx1 - sx0 + 6) / (slotW + 6)));
    const cap = rowsMax * colsMax;
    const want = clampInt(s.slots, 0, 8, 1);
    const nSl = Math.min(want, cap);
    const slots = [];
    for (let i = 0; i < nSl; i++) {
      const col = Math.floor(i / rowsMax);
      const rw = i % rowsMax;
      slots.push(slotStrip(i, full, sx0 + col * (slotW + 6), h - 4 - 16 - rw * 19));
    }
    deco.push({ face: 'front', kind: 'bays', x_mm: 40, y_mm: 6, w_mm: 300, h_mm: h - 12, label: 'ドライブ' });
    return {
      size: { w, d: uN === 1 ? 600 : uN === 2 ? 650 : 700, h }, u: uN, ports, slots, inlets, deco,
      ioAreas: { rear: io },
      note: want > cap ? `${uN}U の背面に入る${full ? 'フルハイト' : 'ロープロファイル'}のスロットは ${cap} 本まで（${want} 本は入らない）` : '',
    };
  }

  /** 縦置きの筐体（タワー型サーバ・デスクトップ PC）。背面の上がオンボードの I/O、その下が拡張スロット、いちばん下が電源 */
  function buildUpright(s, o) {
    const W = o.w;
    const H = o.h;
    const nN = clampInt(s.nics, o.minNics, 8, o.minNics);
    const bmc = !!s.bmc && o.bmc;
    const full = s.slotHeight !== 'low';
    const nP = o.psu ? clampInt(s.psu, 1, 2, 1) : 1;
    const io = { x: 20, y: H - 115, w: 70, h: 100 };
    const ports = onboardNics(nN, bmc, o.names, io, 3, Number(s.nicSpeed) || 1000);
    const want = clampInt(s.slots, 0, 7, 3);
    // スロットは I/O の下から電源の上まで（22 mm ずつ）
    const top = io.y - 35;
    const cap = Math.max(0, Math.floor((top - (nP === 2 ? 85 : 80)) / 22) + 1);
    const nSl = Math.min(want, cap);
    const slots = Array.from({ length: nSl }, (_, i) => slotStrip(i, full, 20, top - i * 22));
    const deco = [{ face: 'rear', kind: 'io', x_mm: io.x, y_mm: io.y, w_mm: io.w, h_mm: io.h, label: 'オンボード' }];
    const inlets = [];
    if (nP === 1) {
      deco.push({ face: 'rear', kind: 'psu', x_mm: 15, y_mm: 15, w_mm: W - 30, h_mm: 60, label: '電源' });
      inlets.push({ id: o.psuId || 'PSU1', kind: 'c14', face: 'rear', x_mm: W - 50, y_mm: 45 });
    } else {
      [12, 46].forEach((y, i) => {
        deco.push({ face: 'rear', kind: 'psu', x_mm: 15, y_mm: y, w_mm: W - 30, h_mm: 30, label: `電源 ${i + 1}` });
        inlets.push({ id: `PSU${i + 1}`, kind: 'c14', face: 'rear', x_mm: W - 50, y_mm: y + 15 });
      });
    }
    if (o.bays) deco.push({ face: 'front', kind: 'bays', x_mm: 30, y_mm: H - 180, w_mm: W - 60, h_mm: 120, label: 'ドライブ' });
    return {
      size: { w: W, d: o.d, h: H }, ports, slots, inlets, deco, ioAreas: { rear: io },
      note: want > cap ? `この筐体の背面に入るスロットは ${cap} 本まで（${want} 本は入らない）` : '',
    };
  }

  function buildMiniPc(s) {
    const nN = clampInt(s.nics, 1, 4, 1);
    const ports = Array.from({ length: nN }, (_, i) => lan({ id: `eth${i}`, face: 'rear', x_mm: 18 + i * 17, y_mm: 25 }, Number(s.nicSpeed) || 1000));
    return {
      size: { w: 130, d: 130, h: 50 }, ports,
      inlets: [{ id: 'DC', kind: 'dc', face: 'rear', x_mm: 112, y_mm: 25, label: 'AC アダプタ' }],
      deco: [{ face: 'rear', kind: 'usb', x_mm: 18 + nN * 17 + 8, y_mm: 25, w_mm: 11, h_mm: 4, label: 'USB' }],
      ioAreas: { rear: { x: 8, y: 8, w: 92, h: 34 } },
    };
  }

  function buildNas(s) {
    const bays = [2, 4, 6, 8].includes(Number(s.bays)) ? Number(s.bays) : 4;
    const nL = clampInt(s.lan, 1, 4, 2);
    const W = 70 + bays * 25;
    const ports = Array.from({ length: nL }, (_, i) => lan({ id: `lan${i + 1}`, face: 'rear', x_mm: 40 + i * 20, y_mm: 70 }, Number(s.lanSpeed) || 1000));
    return {
      size: { w: W, d: 230, h: 200 }, ports,
      inlets: [{ id: 'AC', kind: 'c14', face: 'rear', x_mm: W - 40, y_mm: 30 }],
      deco: [{ face: 'front', kind: 'bays', x_mm: 15, y_mm: 15, w_mm: W - 30, h_mm: 160, label: `ドライブ ${bays} 台` }, { face: 'rear', kind: 'fan', x_mm: r1(W / 2), y_mm: 140, w_mm: 90, h_mm: 90 }],
      ioAreas: { rear: { x: 20, y: 50, w: W - 70, h: 40 } },
    };
  }

  // ---------------------------------------------------------------- 電源
  function buildOutlet(s) {
    const n = clampInt(s.sockets, 1, 6, 2);
    const H = 20 + n * 50;
    return {
      size: { w: 70, d: 10, h: H }, ports: [], inlets: [], deco: [],
      sockets: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), face: 'front', x_mm: 35, y_mm: H - 35 - i * 50 })),
      source: { kind: 'wall', limit_w: 1500 },
    };
  }
  function buildTap(s) {
    const n = clampInt(s.sockets, 2, 12, 6);
    return {
      size: { w: 52 + 48 * n, d: 50, h: 40 }, ports: [], deco: [],
      sockets: row(nums(n), 60, 20, 48, { face: 'front' }),
      inlets: [{ id: 'plug', kind: 'plug', cord: true, face: 'front', x_mm: 14, y_mm: 20, label: 'プラグ（コード）' }],
      source: { kind: 'tap', limit_w: 1500 },
    };
  }
  function buildPdu(s) {
    if (s.form === '0u') {
      const n = clampInt(s.sockets, 4, 24, 12);
      const H = 140 + n * 62;
      return {
        size: { w: 55, d: 50, h: H }, ports: [], deco: [],
        sockets: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), face: 'front', x_mm: 27, y_mm: H - 80 - i * 62 })),
        inlets: [{ id: 'plug', kind: 'plug', cord: true, face: 'front', x_mm: 27, y_mm: H - 30, label: 'プラグ（コード）' }],
        source: { kind: 'tap', limit_w: 1500 },
      };
    }
    const n = clampInt(s.sockets, 4, 16, 8);
    const pitch = Math.min(45, 340 / Math.max(1, n - 1));
    return {
      size: { w: 440, d: 60, h: 44 }, u: 1, ports: [], deco: [],
      sockets: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), face: 'front', x_mm: r1(70 + i * pitch), y_mm: 22 })),
      inlets: [{ id: 'plug', kind: 'plug', cord: true, face: 'front', x_mm: 25, y_mm: 22, label: 'プラグ（コード）' }],
      source: { kind: 'tap', limit_w: 1500 },
    };
  }
  function buildUps(s) {
    if (s.form === '2u') {
      const n = clampInt(s.sockets, 2, 10, 6);
      const pitch = Math.min(45, 250 / Math.max(1, n - 1));
      return {
        size: { w: 440, d: 450, h: 88 }, u: 2, ports: [], deco: [],
        sockets: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), face: 'rear', x_mm: r1(120 + i * pitch), y_mm: 44 })),
        inlets: [{ id: 'plug', kind: 'plug', cord: true, face: 'rear', x_mm: 400, y_mm: 44, label: 'プラグ（コード）' }],
        source: { kind: 'ups', limit_w: 1200 }, ups: { watts: 1200, wh: 200 },
      };
    }
    const n = clampInt(s.sockets, 2, 8, 4);
    return {
      size: { w: 150, d: 400, h: 230 }, ports: [], deco: [],
      sockets: Array.from({ length: n }, (_, i) => ({ id: String(i + 1), face: 'rear', x_mm: i % 2 === 0 ? 50 : 100, y_mm: 200 - Math.floor(i / 2) * 45 })),
      inlets: [{ id: 'plug', kind: 'plug', cord: true, face: 'rear', x_mm: 75, y_mm: 25, label: 'プラグ（コード）' }],
      source: { kind: 'ups', limit_w: 600 }, ups: { watts: 600, wh: 100 },
    };
  }

  // ------------------------------------------------------------------ 型の一覧
  /*
   * label: 型の名前。category: net / server / power。role: ネットワークでの役割
   * fields: 「構成」で決められる項目。defaults: その既定値。build(spec): 寸法と部品。title(spec): 足したときの名前
   * real: 実在の型（「機器を足す」に出さない）。hidden: 取り込み用（「機器を足す」に出さない）
   * traits(spec): {postMount（柱にも付けられる）, postOnly（柱にだけ付ける）, outside（自動で並べるときラックの外へ）}
   */
  const CATALOG = {
    upstream: {
      label: '上位機器（管理外）', category: 'net', role: 'router', hidden: true, color: '#64748b', src: '建物の設備。寸法・ポートの数は不明',
      traits: { outside: true },
      build: () => ({ size: { w: 200, d: 150, h: 40 }, ports: [lan({ id: 'lan', x_mm: 100, y_mm: 20, label: 'LAN' }, null)], inlets: [], deco: [] }),
    },
    clients: {
      label: '端末（まとめ）', category: 'net', role: 'host', hidden: true, color: '#94a3b8', src: '何台かの端末をまとめた箱',
      traits: { outside: true },
      build: () => ({ size: { w: 160, d: 100, h: 60 }, ports: [lan({ id: 'lan', x_mm: 80, y_mm: 30 }, null)], inlets: [], deco: [] }),
    },

    // ---------------------------------------------------------------- 汎用の型（ネットワーク）
    switch: {
      label: 'スイッチ', category: 'net', role: 'switch', color: '#475569', src: '汎用の型（実在の機種ではない）',
      defaults: { form: 'desk', rj45: 8, rj45Speed: 1000, sfp: 0, sfpSpeed: 10000, poe: false, power: 'auto' },
      fields: [
        { key: 'form', label: '形', type: 'select', options: [['desk', '卓上'], ['half', '1U ハーフ幅'], ['1u', '1U（19 インチ幅）']] },
        { key: 'rj45', label: 'RJ45 の数', type: 'number', min: 0, max: 52 },
        { key: 'rj45Speed', label: 'RJ45 の速度', type: 'select', options: SPEEDS, num: true },
        { key: 'sfp', label: 'SFP の数', type: 'number', min: 0, max: 8 },
        { key: 'sfpSpeed', label: 'SFP の速度', type: 'select', options: SFP_SPEEDS, num: true },
        { key: 'poe', label: 'PoE で給電する', type: 'check' },
        { key: 'power', label: '電源', type: 'select', options: POWER_IN },
      ],
      build: buildSwitch,
      title: (s) => `${{ desk: '卓上スイッチ', half: '1U ハーフ幅スイッチ', '1u': '1U スイッチ' }[s.form] || 'スイッチ'} ${s.rj45 ? `${s.rj45} ポート` : ''}${s.sfp ? `${s.rj45 ? '＋' : ''}SFP ${s.sfp}` : ''}${s.poe ? '・PoE' : ''}`.trim(),
    },
    router: {
      label: 'ルータ', category: 'net', role: 'router', color: '#334155', src: '汎用の型（実在の機種ではない）',
      defaults: { form: 'desk', wan: 1, lan: 4, speed: 1000, power: 'auto' },
      fields: [
        { key: 'form', label: '形', type: 'select', options: [['desk', '卓上'], ['1u', '1U（19 インチ幅）']] },
        { key: 'wan', label: 'WAN の数', type: 'number', min: 1, max: 2 },
        { key: 'lan', label: 'LAN の数', type: 'number', min: 1, max: 16 },
        { key: 'speed', label: '速度', type: 'select', options: SPEEDS, num: true },
        { key: 'power', label: '電源', type: 'select', options: POWER_IN },
      ],
      build: buildRouter,
      title: (s) => `ルータ（${s.form === '1u' ? '1U' : '卓上'}・LAN ${s.lan}）`,
    },
    ap: {
      label: '無線 AP', category: 'net', role: 'ap', color: '#e2e8f0', src: '汎用の型（実在の機種ではない）',
      // mount: 壁（ラックの外の後ろ）とラックの側面に付けられる。付けると広い面（幅 × 奥行）を壁・側板に当てる
      traits: { outside: true, mount: true },
      defaults: { lan: 1 },
      fields: [{ key: 'lan', label: 'LAN の数', type: 'number', min: 1, max: 2 }],
      build: buildAp,
      title: () => '無線 AP',
    },
    mediaconv: {
      label: 'メディアコンバータ', category: 'net', role: 'switch', color: '#475569', src: '汎用の型（実在の機種ではない）',
      defaults: { rj45: 1, sfp: 1, sfpSpeed: 1000 },
      fields: [
        { key: 'rj45', label: 'RJ45 の数', type: 'number', min: 1, max: 4 },
        { key: 'sfp', label: 'SFP の数', type: 'number', min: 1, max: 4 },
        { key: 'sfpSpeed', label: 'SFP の速度', type: 'select', options: SFP_SPEEDS, num: true },
      ],
      build: buildMediaconv,
      title: () => 'メディアコンバータ（RJ45 ⇔ SFP）',
    },
    patch: {
      label: 'パッチパネル', category: 'net', role: 'patch', color: '#3f3f46', src: '汎用の型。前面 fN と背面 rN が 1 対 1 でつながる',
      defaults: { ports: 24 },
      fields: [{ key: 'ports', label: 'ポートの数', type: 'select', options: [[12, '12'], [16, '16'], [24, '24'], [48, '48（2 段）']], num: true }],
      build: buildPatch,
      title: (s) => `パッチパネル ${s.ports} ポート（1U）`,
    },

    // ---------------------------------------------------------------- 汎用の型（サーバ・PC）
    rackserver: {
      label: 'ラックマウントサーバ', category: 'server', role: 'host', color: '#1e3a5f', src: '汎用の型（実在の機種ではない）',
      defaults: { u: 1, nics: 2, nicSpeed: 1000, bmc: true, slots: 1, slotHeight: 'low', psu: 2 },
      fields: [
        { key: 'u', label: '高さ', type: 'select', options: [[1, '1U'], [2, '2U'], [4, '4U']], num: true },
        { key: 'nics', label: 'オンボードの NIC の数', type: 'number', min: 0, max: 8 },
        { key: 'nicSpeed', label: 'NIC の速度', type: 'select', options: SPEEDS, num: true },
        { key: 'bmc', label: 'BMC の専用 LAN がある', type: 'check' },
        { key: 'slots', label: 'PCIe スロットの数', type: 'number', min: 0, max: 8 },
        { key: 'slotHeight', label: 'スロットの高さ', type: 'select', options: SLOT_HEIGHTS },
        { key: 'psu', label: '電源の数', type: 'number', min: 1, max: 2 },
      ],
      build: buildRackServer,
      title: (s) => `${s.u}U サーバ`,
    },
    tower: {
      label: 'タワー型サーバ', category: 'server', role: 'host', color: '#1f2937', src: '汎用の型（実在の機種ではない）。背面の上がオンボードの I/O、下が拡張スロット、いちばん下が電源',
      defaults: { nics: 2, nicSpeed: 1000, bmc: true, slots: 4, slotHeight: 'full', psu: 1 },
      fields: [
        { key: 'nics', label: 'オンボードの NIC の数', type: 'number', min: 0, max: 8 },
        { key: 'nicSpeed', label: 'NIC の速度', type: 'select', options: SPEEDS, num: true },
        { key: 'bmc', label: 'BMC の専用 LAN がある', type: 'check' },
        { key: 'slots', label: 'PCIe スロットの数', type: 'number', min: 0, max: 7 },
        { key: 'slotHeight', label: 'スロットの高さ', type: 'select', options: SLOT_HEIGHTS },
        { key: 'psu', label: '電源の数', type: 'number', min: 1, max: 2 },
      ],
      build: (s) => buildUpright(s, { w: 200, h: 420, d: 500, minNics: 0, bmc: true, psu: true, bays: true, names: (i) => `eno${i + 1}` }),
      title: () => 'タワー型サーバ',
    },
    pc: {
      label: 'デスクトップ PC', category: 'server', role: 'host', color: '#27272a', src: '汎用の型（実在の機種ではない）',
      traits: { outside: true },
      defaults: { nics: 1, nicSpeed: 1000, slots: 3, slotHeight: 'full' },
      fields: [
        { key: 'nics', label: 'オンボードの NIC の数', type: 'number', min: 1, max: 4 },
        { key: 'nicSpeed', label: 'NIC の速度', type: 'select', options: SPEEDS, num: true },
        { key: 'slots', label: 'PCIe スロットの数', type: 'number', min: 0, max: 7 },
        { key: 'slotHeight', label: 'スロットの高さ', type: 'select', options: SLOT_HEIGHTS },
      ],
      build: (s) => buildUpright(s, { w: 200, h: 400, d: 400, minNics: 1, bmc: false, psu: false, psuId: 'PSU', names: (i) => `eth${i}` }),
      title: () => 'デスクトップ PC',
    },
    minipc: {
      label: 'ミニ PC', category: 'server', role: 'host', color: '#374151', src: '汎用の型（実在の機種ではない）',
      defaults: { nics: 1, nicSpeed: 1000 },
      fields: [
        { key: 'nics', label: 'NIC の数', type: 'number', min: 1, max: 4 },
        { key: 'nicSpeed', label: 'NIC の速度', type: 'select', options: SPEEDS, num: true },
      ],
      build: buildMiniPc,
      title: () => 'ミニ PC',
    },
    nas: {
      label: 'NAS', category: 'server', role: 'host', color: '#3f3f46', src: '汎用の型（実在の機種ではない）',
      defaults: { bays: 4, lan: 2, lanSpeed: 1000 },
      fields: [
        { key: 'bays', label: 'ドライブの数', type: 'select', options: [[2, '2'], [4, '4'], [6, '6'], [8, '8']], num: true },
        { key: 'lan', label: 'LAN の数', type: 'number', min: 1, max: 4 },
        { key: 'lanSpeed', label: 'LAN の速度', type: 'select', options: SPEEDS, num: true },
      ],
      build: buildNas,
      title: (s) => `NAS ${s.bays} ベイ`,
    },

    // ---------------------------------------------------------------- 汎用の型（電源）
    outlet: {
      label: '壁のコンセント', category: 'power', role: 'none', color: '#e7e5e4', src: '15 A の分岐回路（1500 W）を例にした。実際の回路の容量は分電盤で確かめる',
      // wall: 奥行を決めていなければ、ラックの外の後ろ（壁）に付ける
      traits: { outside: true, wall: true },
      defaults: { sockets: 2 },
      fields: [{ key: 'sockets', label: '口の数', type: 'number', min: 1, max: 6 }],
      build: buildOutlet,
      title: (s) => `壁のコンセント（${s.sockets} 口）`,
    },
    tap: {
      label: '電源タップ', category: 'power', role: 'none', color: '#f5f5f4', src: '汎用の型。定格 15 A（1500 W）を例にした。棚に置くか、柱に付ける',
      traits: { postMount: true },
      defaults: { sockets: 6 },
      fields: [{ key: 'sockets', label: '口の数', type: 'number', min: 2, max: 12 }],
      build: buildTap,
      title: (s) => `電源タップ（${s.sockets} 口）`,
    },
    pdu: {
      label: 'ラック用 PDU', category: 'power', role: 'none', color: '#18181b', src: '汎用の型。定格 15 A（1500 W）を例にした。縦型（0U）はラックの柱に付ける',
      traits: (s) => (s.form === '0u' ? { postOnly: true } : {}),
      defaults: { form: '1u', sockets: 8 },
      fields: [
        { key: 'form', label: '形', type: 'select', options: [['1u', '1U（横）'], ['0u', '縦型（0U・柱に付ける）']] },
        { key: 'sockets', label: '口の数', type: 'number', min: 4, max: 24 },
      ],
      build: buildPdu,
      title: (s) => `${s.form === '0u' ? '縦型 PDU（0U' : 'ラック用 PDU（1U'}・${s.sockets} 口）`,
    },
    ups: {
      label: 'UPS', category: 'power', role: 'none', color: '#111827', src: '汎用の型。出力と電池の容量は例（実在の機種の値ではない）',
      defaults: { form: 'desk', sockets: 4 },
      fields: [
        { key: 'form', label: '形', type: 'select', options: [['desk', '卓上'], ['2u', 'ラック 2U']] },
        { key: 'sockets', label: '口の数', type: 'number', min: 2, max: 10 },
      ],
      build: buildUps,
      title: (s) => `UPS（${s.form === '2u' ? 'ラック 2U' : '卓上'}）`,
    },
  };

  /** 「機器を足す」に出す型（分類ごと） */
  const ADD_KINDS = [
    ['net', 'ネットワーク', ['switch', 'router', 'ap', 'mediaconv', 'patch']],
    ['server', 'サーバ・PC', ['rackserver', 'tower', 'pc', 'minipc', 'nas']],
    ['power', '電源', ['outlet', 'tap', 'pdu', 'ups']],
  ];
  const CATEGORIES = ADD_KINDS.map(([k, l]) => [k, l]);

  /** 古い型の名前（v1 と、この改修の前の v2 で保存したデータ）→ 新しい型と構成 */
  const LEGACY = {
    sw1u_24: ['switch', { form: '1u', rj45: 24, sfp: 4, sfpSpeed: 1000 }],
    sw1u_48: ['switch', { form: '1u', rj45: 48, sfp: 4, sfpSpeed: 10000 }],
    sw1u_16: ['switch', { form: '1u', rj45: 16, sfp: 0 }],
    switch1u: ['switch', { form: '1u', rj45: 16, sfp: 0 }],
    sw10gt_8: ['switch', { form: 'half', rj45: 8, rj45Speed: 10000, sfp: 0 }],
    swsfp_8: ['switch', { form: 'half', rj45: 0, sfp: 8, sfpSpeed: 10000 }],
    swdesk_5: ['switch', { form: 'desk', rj45: 5, sfp: 0 }],
    swdesk_8: ['switch', { form: 'desk', rj45: 8, sfp: 0 }],
    switchdesk: ['switch', { form: 'desk', rj45: 8, sfp: 0 }],
    swdesk_25g5: ['switch', { form: 'desk', rj45: 5, rj45Speed: 2500, sfp: 0 }],
    patch24: ['patch', { ports: 24 }],
    patch1u: ['patch', { ports: 24 }],
    server1u: ['rackserver', { u: 1, nics: 2, bmc: true, slots: 1, slotHeight: 'low', psu: 2 }],
    server2u: ['rackserver', { u: 2, nics: 2, bmc: true, slots: 3, slotHeight: 'full', psu: 2 }],
    nas4: ['nas', { bays: 4, lan: 2 }],
    nas: ['nas', { bays: 4, lan: 2 }],
    outlet2: ['outlet', { sockets: 2 }],
    tap6: ['tap', { sockets: 6 }],
    pdu1u: ['pdu', { form: '1u', sockets: 8 }],
    pdu0u: ['pdu', { form: '0u', sockets: 12 }],
    ups2u: ['ups', { form: '2u', sockets: 6 }],
  };

  // 拡張カード（NIC）の型。すべて汎用（ポートの数と種類だけ）
  const NIC_CARDS = {
    nic1g1: { label: '1GbE × 1（RJ45）', ports: [['rj45', 1000]] },
    nic1g2: { label: '1GbE × 2（RJ45）', ports: [['rj45', 1000], ['rj45', 1000]] },
    nic1g4: { label: '1GbE × 4（RJ45）', ports: [['rj45', 1000], ['rj45', 1000], ['rj45', 1000], ['rj45', 1000]] },
    nic25g1: { label: '2.5GbE × 1（RJ45）', ports: [['rj45', 2500]] },
    nic10gt1: { label: '10GBASE-T × 1（RJ45）', ports: [['rj45', 10000]] },
    nic10gt2: { label: '10GBASE-T × 2（RJ45）', ports: [['rj45', 10000], ['rj45', 10000]] },
    nicsfp1: { label: 'SFP+ × 1（10GbE）', ports: [['sfp', 10000]] },
    nicsfp2: { label: 'SFP+ × 2（10GbE）', ports: [['sfp', 10000], ['sfp', 10000]] },
  };

  return { U_MM, CATALOG, ADD_KINDS, CATEGORIES, LEGACY, NIC_CARDS, SPEEDS, lan, sfp, nums, grid2, row, clampInt };
});
