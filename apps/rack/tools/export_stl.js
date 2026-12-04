#!/usr/bin/env node
/*
 * ラック図のレイアウト（homelab-rack/2 の JSON）を、3D の STL にする。
 * GitHub はリポジトリの .stl を、ブラウザの中で回して見られる形で表示する（色は付かない）。
 *
 * 使い方: node apps/rack/tools/export_stl.js <レイアウト.json> <出力.stl> [--no-cables]
 *
 * 形: ラックの柱・棚板・天板、機器の箱、LAN と電源のケーブル（細い管）、床（薄い板）。単位は mm。
 * アプリの座標（Y が上・Z が手前）を、STL でよく使う向き（Z が上・手前が -Y）に回して書く。
 * 出力はバイナリの STL（三角形ごとに 50 バイト）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../model.js');

// ------------------------------------------------------------------ 三角形を集める
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a) { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

class Mesh {
  constructor() { this.tris = []; }
  /** 四角形（a, b, c, d の順に一周）。inside の点から見て外向きになるように向きをそろえる */
  quad(a, b, c, d, inside) {
    let n = cross(sub(b, a), sub(c, a));
    const mid = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
    if (inside && dot(n, sub(mid, inside)) < 0) { [b, d] = [d, b]; n = [-n[0], -n[1], -n[2]]; }
    this.tris.push([a, b, c], [a, c, d]);
  }
  /** 箱（世界の座標の mm。x0 < x1 など） */
  box(x0, y0, z0, x1, y1, z1) {
    if (x1 - x0 < 0.01 || y1 - y0 < 0.01 || z1 - z0 < 0.01) return;
    const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const v = (x, y, z) => [x, y, z];
    this.quad(v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0), c);
    this.quad(v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1), v(x1, y0, z1), c);
    this.quad(v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1), c);
    this.quad(v(x0, y1, z0), v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), c);
    this.quad(v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0), v(x1, y0, z0), c);
    this.quad(v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1), c);
  }
  /**
   * 点の列に沿った 1 本の続いた管（断面は sides 角形、両端はふさぐ）。
   * 断面の向きは前の断面から少しずつ回す（平行移動の枠）ので、つなぎ目で管がねじれない
   */
  tube(pts, r, sides) {
    sides = sides || 8;
    const P = [];
    pts.forEach((p) => { if (!P.length || Math.hypot(...sub(p, P[P.length - 1])) > 0.3) P.push(p); });
    if (P.length < 2) return;
    const n = P.length;
    const T = P.map((p, i) => norm(sub(P[Math.min(n - 1, i + 1)], P[Math.max(0, i - 1)])));
    // 最初の断面の向き: 接線に垂直なもの
    const ref = Math.abs(T[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let N = norm(cross(T[0], ref));
    const rings = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        // 前の向きから、いまの接線の成分を除く（平行移動）
        const d = dot(N, T[i]);
        let m = [N[0] - d * T[i][0], N[1] - d * T[i][1], N[2] - d * T[i][2]];
        if (Math.hypot(...m) < 1e-6) m = cross(T[i], Math.abs(T[i][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
        N = norm(m);
      }
      const B = cross(T[i], N);
      rings.push(Array.from({ length: sides }, (_, k) => {
        const a = (2 * Math.PI * k) / sides;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        return [P[i][0] + r * (c * N[0] + sn * B[0]), P[i][1] + r * (c * N[1] + sn * B[1]), P[i][2] + r * (c * N[2] + sn * B[2])];
      }));
    }
    for (let i = 0; i < n - 1; i++) {
      const mid = [(P[i][0] + P[i + 1][0]) / 2, (P[i][1] + P[i + 1][1]) / 2, (P[i][2] + P[i + 1][2]) / 2];
      for (let k = 0; k < sides; k++) {
        const k2 = (k + 1) % sides;
        this.quad(rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k], mid);
      }
    }
    // 両端のふた（中心からの三角形）
    [[0, 1], [n - 1, -1]].forEach(([i, dir]) => {
      const c = P[i];
      const out = [c[0] - dir * T[i][0], c[1] - dir * T[i][1], c[2] - dir * T[i][2]];
      for (let k = 0; k < sides; k++) {
        let a = rings[i][k];
        let b = rings[i][(k + 1) % sides];
        const nn = cross(sub(a, c), sub(b, c));
        if (dot(nn, sub(out, c)) < 0) [a, b] = [b, a];
        this.tris.push([c, a, b]);
      }
    });
  }
  /** バイナリの STL。世界の (x, y, z) → STL の (x, -z, y)（Z が上、手前が -Y） */
  toBuffer(header) {
    const tr = (v) => [v[0], -v[2], v[1]];
    const buf = Buffer.alloc(84 + this.tris.length * 50);
    buf.write((header || 'homelab-rack').slice(0, 79), 0, 'ascii');
    buf.writeUInt32LE(this.tris.length, 80);
    let o = 84;
    this.tris.forEach((t) => {
      const [a, b, c] = t.map(tr);
      const n = norm(cross(sub(b, a), sub(c, a)));
      [n, a, b, c].forEach((v) => v.forEach((x) => { buf.writeFloatLE(Math.round(x * 100) / 100, o); o += 4; }));
      buf.writeUInt16LE(0, o);
      o += 2;
    });
    return buf;
  }
}

/** 自動の経路をなめらかにする（model.js の smoothPath。アプリの 3D・側面図と同じ計算） */
const smooth = M.smoothPath;
/** 折れ線の角を丸める（2D の図と同じ、半径 25 mm まで）。柱・棚の縁・経由点の経路に使う */
function roundCorners(pts, rad) {
  if (pts.length < 3) return pts.slice();
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const p = pts[i];
    const c = pts[i + 1];
    const la = Math.hypot(...sub(p, a));
    const lc = Math.hypot(...sub(c, p));
    const r = Math.min(rad, la / 2, lc / 2);
    if (r < 0.5) { out.push(p); continue; }
    const u = norm(sub(p, a));
    const v = norm(sub(c, p));
    const s0 = [p[0] - u[0] * r, p[1] - u[1] * r, p[2] - u[2] * r];
    const s1 = [p[0] + v[0] * r, p[1] + v[1] * r, p[2] + v[2] * r];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const m = (x, y) => x * (1 - t) * (1 - t) + 2 * y * (1 - t) * t;
      out.push([0, 1, 2].map((j) => m(s0[j], p[j]) + s1[j] * t * t));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * ケーブル 1 本の、STL に書く線（世界の座標の [x, y, z] の列）。
 * 自動の経路は centripetal Catmull-Rom でなめらかに、ほかは角を丸める。床（管の半径）より下は切り詰める
 */
function cableLine(state, c, kind, origins, r) {
  const pts = M.cablePath(state, c, kind, origins);
  if (!pts) return null;
  let line = pts.map((p) => [p.x, p.y, p.z]);
  line = M.routeMode(c) === 'auto' ? smooth(line) : roundCorners(line, 25);
  return line.map((p) => [p[0], Math.max(r || 0, p[1]), p[2]]);
}

// ------------------------------------------------------------------ レイアウト → 形
/**
 * state（homelab-rack/2）から三角形を作る。opts.cables: false でケーブルを出さない
 * 返り値: {mesh, counts}
 */
function buildMesh(state, opts) {
  opts = opts || {};
  const mesh = new Mesh();
  const o = M.rackOrigins(state);
  const B = (w, h, d, x, y, zMax) => mesh.box(x, y, zMax - d, x + w, y + h, zMax);
  let maxX = 0;
  let maxD = 600;
  state.racks.forEach((r) => {
    const x0 = o.get(r.id);
    const h = M.rackHeight(r);
    const half = r.depth_mm / 2;
    maxX = Math.max(maxX, x0 + r.width_mm);
    maxD = Math.max(maxD, r.depth_mm);
    M.POSTS.forEach(([pp]) => {
      const pb = M.postBox(r, pp);
      B(pb.w, h, pb.w, x0 + pb.x, 0, pb.front ? half : -half + pb.w);
    });
    if (r.kind === 'u19') B(r.width_mm, M.U19.top, r.depth_mm, x0, h - M.U19.top, half);
    M.rackShelves(r).forEach((sh) => {
      const [il, ir] = M.rackInner(r);
      if (r.kind === 'u19') B(ir - il, sh.plate[1] - sh.plate[0], r.depth_mm - 40, x0 + il, sh.plate[0], half - 20);
      else B(r.width_mm, sh.plate[1] - sh.plate[0], r.depth_mm, x0, sh.plate[0], half);
    });
  });
  let devices = 0;
  state.devices.forEach((d) => {
    const b = M.deviceBox(state, d, o);
    if (!b) return;
    devices++;
    maxX = Math.max(maxX, b.x + b.w);
    mesh.box(b.x, b.y, b.zMin, b.x + b.w, b.y + b.h, b.zMax);
  });
  let cables = 0;
  if (opts.cables !== false) {
    const add = (c, kind, r) => {
      const line = cableLine(state, c, kind, o, r);
      if (!line) return;
      mesh.tube(line, r, 8);
      cables++;
    };
    state.cables.forEach((c) => add(c, 'lan', 3.5));
    (state.powerCables || []).forEach((c) => add(c, 'power', 4.5));
  }
  // ベルクロ（同じ種類のケーブルが 2 本以上同じ直線を通る所）
  if (opts.cables !== false) {
    M.cableBundles(state, o).forEach((v) => {
      const a = (14 + 4 * v.count) / 2;
      const t = 4;
      const hx = v.axis === 'x' ? t : a;
      const hy = v.axis === 'y' ? t : a;
      const hz = v.axis === 'z' ? t : a;
      const y = Math.max(hy, v.y);
      mesh.box(v.x - hx, y - hy, v.z - hz, v.x + hx, y + hy, v.z + hz);
    });
  }
  // 床（向きが分かるように薄い板を敷く）
  const fz = maxD / 2 + 300;
  mesh.box(-300, -6, -fz, maxX + 300, 0, fz);
  return { mesh, counts: { racks: state.racks.length, devices, cables, triangles: mesh.tris.length } };
}

/** JSON（文字列かオブジェクト）を読み、確かめて state を返す */
function loadLayout(obj) {
  const v = M.validate(typeof obj === 'string' ? JSON.parse(obj) : obj);
  if (!v.state) throw new Error(`レイアウトを読めない: ${v.errors.join(' / ')}`);
  if (v.converted) {
    // network.json を渡されたときは、アプリの「台帳から作り直す」と同じく例の配置にする
    if (!v.state.racks.length) v.state.racks.push(M.makeRack('shelf', { id: 'rack1', name: 'スチールラック（例）' }));
    M.addExamplePower(v.state);
    M.autoPlace(v.state);
    v.state.demo = true;
  }
  return v.state;
}

module.exports = { buildMesh, loadLayout, Mesh, smooth, roundCorners, cableLine };

if (require.main === module) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (args.length < 2) {
    console.error('使い方: node apps/rack/tools/export_stl.js <レイアウト.json> <出力.stl> [--no-cables]');
    process.exit(2);
  }
  const state = loadLayout(fs.readFileSync(args[0], 'utf8'));
  const { mesh, counts } = buildMesh(state, { cables: !process.argv.includes('--no-cables') });
  fs.writeFileSync(args[1], mesh.toBuffer(`homelab-rack ${path.basename(args[0])}`));
  console.log(`${args[1]}: ラック ${counts.racks}・機器 ${counts.devices}・ケーブル ${counts.cables}・三角形 ${counts.triangles}`);
}
