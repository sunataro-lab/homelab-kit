/*
 * 立体（3D）。three.js（r147、CDN）で、ラック・機器・ケーブル・電源ケーブルを描く。単位は m（mm / 1000）
 * 機器の前面と背面の絵（ポート・SFP・電源の口・コンセント・拡張スロット）は、2D と同じ位置から作る。
 * three.js が読めないとき（オフラインなど）は、その旨を出して 2D だけで使えるようにする
 */
(function () {
  'use strict';
  const M = window.RackModel;
  let el;
  let renderer;
  let scene;
  let camera;
  let controls;
  let cb = {};
  let pickables = [];
  let pops = []; // ケーブルを選んだときの両端の札: [{el, pos}]
  let needsFit = true;
  let fitScale = 1; // 全体を表示するときのカメラの距離の倍率（絵を作るときに寄せる）
  let lastKey = '';

  const mm = (v) => v / 1000;

  function available() {
    return typeof window.THREE !== 'undefined' && typeof window.THREE.OrbitControls !== 'undefined';
  }
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  }

  function init(container, callbacks) {
    el = container;
    cb = callbacks;
    if (!available()) {
      el.innerHTML = '<p style="padding:24px;max-width:46ch">3D の表示には three.js が要ります。CDN（cdn.jsdelivr.net）から読み込めませんでした。ネットにつないだ状態で開き直してください。2D の正面図・背面図とシミュレーションはこのまま使えます。</p>';
      return;
    }
    const T = window.THREE;
    renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    el.appendChild(renderer.domElement);
    scene = new T.Scene();
    camera = new T.PerspectiveCamera(40, 1, 0.05, 100);
    controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    scene.add(new T.HemisphereLight(0xffffff, 0x445566, 0.85));
    const sun = new T.DirectionalLight(0xffffff, 0.75);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    const back = new T.DirectionalLight(0xffffff, 0.35);
    back.position.set(-3, 3, -4);
    scene.add(back);
    const ray = new T.Raycaster();
    let down = null;
    renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    renderer.domElement.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const r = renderer.domElement.getBoundingClientRect();
      const v = new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(v, camera);
      const hit = ray.intersectObjects(pickables, false)[0];
      if (hit && hit.object.userData.dev) cb.onSelect && cb.onSelect('device', hit.object.userData.dev);
      else if (hit && hit.object.userData.cable) cb.onSelect && cb.onSelect('cable', hit.object.userData.cable);
      else if (hit && hit.object.userData.pcable) cb.onSelect && cb.onSelect('pcable', hit.object.userData.pcable);
      else cb.onBackground && cb.onBackground();
    });
    new ResizeObserver(() => resize()).observe(el);
    const loop = () => {
      requestAnimationFrame(loop);
      if (el.hidden) return;
      controls.update();
      renderer.render(scene, camera);
      placePops();
    };
    loop();
  }

  function resize() {
    if (!renderer) return;
    const w = el.clientWidth || 1;
    const h = el.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /** 機器の 1 つの面（世界の前 / 後ろ）の絵。部品の世界の位置から描く */
  function faceTexture(state, ctx, dev, box, worldFace) {
    const T = window.THREE;
    const k = 2.5; // px / mm
    const wpx = Math.max(32, Math.round(box.w * k));
    const hpx = Math.max(16, Math.round(box.h * k));
    const c = document.createElement('canvas');
    c.width = wpx;
    c.height = hpx;
    const g = c.getContext('2d');
    g.fillStyle = dev.color || '#334155';
    g.fillRect(0, 0, wpx, hpx);
    g.strokeStyle = 'rgba(255,255,255,.25)';
    g.lineWidth = 2;
    g.strokeRect(1, 1, wpx - 2, hpx - 2);
    const U = (p) => (worldFace === 'front' ? (p.x - box.x) * k : (box.x + box.w - p.x) * k);
    const V = (p) => hpx - (p.y - box.y) * k;
    const W = (f, x, y) => M.faceToWorld(box, f, x, y, dev);
    const rectOf = (f, x, y, w, h) => {
      const a = W(f, x, y);
      const b = W(f, x + w, y + h);
      if (a.face !== worldFace) return null;
      const xs = [U(a), U(b)];
      const ys = [V(a), V(b)];
      return [Math.min(...xs), Math.min(...ys), Math.abs(xs[1] - xs[0]), Math.abs(ys[1] - ys[0])];
    };
    (dev.deco || []).forEach((d) => {
      if (d.kind === 'text') return;
      const corner = ['io', 'bays', 'psu', 'fan'].includes(d.kind);
      const r = corner ? rectOf(d.face, d.x_mm, d.y_mm, d.w_mm, d.h_mm) : rectOf(d.face, d.x_mm - d.w_mm / 2, d.y_mm - d.h_mm / 2, d.w_mm, d.h_mm);
      if (!r) return;
      g.fillStyle = corner ? 'rgba(255,255,255,.08)' : '#0b0f14';
      g.fillRect(...r);
    });
    (dev.slots || []).forEach((s) => {
      const r = rectOf(s.face || 'rear', s.x_mm, s.y_mm, s.w_mm, s.h_mm);
      if (!r) return;
      g.fillStyle = s.card ? '#0f766e' : 'rgba(0,0,0,.35)';
      g.fillRect(...r);
      g.strokeStyle = '#a8a29e';
      g.strokeRect(...r);
    });
    const lay = M.portLayout(dev);
    const connected = new Set();
    state.cables.forEach((cc) => {
      connected.add(`${cc.a.dev}:${cc.a.port}`);
      connected.add(`${cc.b.dev}:${cc.b.port}`);
    });
    dev.ports.forEach((p) => {
      const l = lay.get(p.id);
      if (!l) return;
      const w = W(l.face, l.x_mm, l.y_mm);
      if (w.face !== worldFace) return;
      const x = U(w);
      const y = V(w);
      const col = connected.has(`${dev.id}:${p.id}`) ? window.RackView2D.portColor(state, ctx, dev, p.id) : '#d4dae0';
      if (p.media === 'sfp') {
        g.fillStyle = '#9ca3af';
        g.fillRect(x - 7 * k, y - 4.5 * k, 14 * k, 9 * k);
        g.fillStyle = col === '#d4dae0' ? '#1f2937' : col;
        g.fillRect(x - 5.5 * k, y - 3 * k, 11 * k, 6 * k);
      } else {
        g.fillStyle = col;
        g.fillRect(x - 5.5 * k, y - 4.5 * k, 11 * k, 9 * k);
        g.fillStyle = 'rgba(0,0,0,.45)';
        g.fillRect(x - 2.5 * k, y + 2.5 * k, 5 * k, 2 * k);
      }
    });
    const drawAt = (list, fn) => {
      const ll = M.elementLayout(dev, list);
      (list || []).forEach((e) => {
        const l = ll.get(e.id);
        const w = l && W(l.face, l.x_mm, l.y_mm);
        if (w && w.face === worldFace) fn(U(w), V(w), e);
      });
    };
    drawAt(dev.power && dev.power.inlets, (x, y, e) => {
      g.fillStyle = '#111827';
      if (e.kind === 'dc') {
        g.beginPath();
        g.arc(x, y, 5 * k, 0, Math.PI * 2);
        g.fill();
      } else g.fillRect(x - 8 * k, y - 6 * k, 16 * k, 12 * k);
    });
    drawAt(dev.sockets, (x, y) => {
      g.fillStyle = '#fafaf9';
      g.fillRect(x - 8 * k, y - 10 * k, 16 * k, 20 * k);
      g.fillStyle = '#292524';
      g.fillRect(x - 4.5 * k, y - 5 * k, 2 * k, 7 * k);
      g.fillRect(x + 2.5 * k, y - 5 * k, 2 * k, 7 * k);
    });
    // 名前は機器の前面に
    const nameFace = box.flip ? 'rear' : 'front';
    if (worldFace === nameFace && !box.rot && M.showNames(state)) {
      const size = Math.max(12, Math.min(hpx * 0.28, 36));
      g.font = `700 ${size}px ${getComputedStyle(document.body).fontFamily}`;
      g.fillStyle = '#ffffff';
      g.textBaseline = 'top';
      g.fillText(dev.name, 6, 4, wpx - 12);
    }
    const tex = new T.CanvasTexture(c);
    tex.anisotropy = 4;
    return tex;
  }

  function build(state, ctx, ui) {
    if (!renderer) return;
    const T = window.THREE;
    const paper = cssVar('--paper');
    renderer.setClearColor(new T.Color(paper), 1);
    const key = JSON.stringify(state.racks.map((r) => [r.id, r.width_mm])) + state.devices.filter((d) => d.placement).length;
    if (key !== lastKey) {
      needsFit = true;
      lastKey = key;
    }
    for (let i = scene.children.length - 1; i >= 0; i--) {
      const o = scene.children[i];
      if (o.userData && o.userData.dyn) {
        scene.remove(o);
        o.traverse((x) => {
          if (x.geometry) x.geometry.dispose();
          if (x.material) {
            (Array.isArray(x.material) ? x.material : [x.material]).forEach((m) => {
              if (m.map) m.map.dispose();
              m.dispose();
            });
          }
        });
      }
    }
    pickables = [];
    const root = new T.Group();
    root.userData.dyn = true;
    scene.add(root);
    const origins = M.rackOrigins(state);
    const steel = new T.MeshStandardMaterial({ color: cssVar('--steel'), metalness: 0.4, roughness: 0.55 });
    const plate = new T.MeshStandardMaterial({ color: cssVar('--steel'), metalness: 0.3, roughness: 0.7, transparent: true, opacity: 0.85 });
    let maxX = 0;
    let maxH = 0;
    const box = (w, h, d, x, y, zMax, mat) => {
      const m = new T.Mesh(new T.BoxGeometry(mm(w), mm(h), mm(d)), mat);
      m.position.set(mm(x + w / 2), mm(y + h / 2), mm(zMax - d / 2));
      root.add(m);
      return m;
    };
    state.racks.forEach((r) => {
      const x0 = origins.get(r.id);
      const h = M.rackHeight(r);
      const half = r.depth_mm / 2;
      maxX = Math.max(maxX, x0 + r.width_mm);
      maxH = Math.max(maxH, h);
      M.POSTS.forEach(([pp]) => {
        const pb = M.postBox(r, pp);
        box(pb.w, h, pb.w, x0 + pb.x, 0, pb.front ? half : -half + pb.w, steel);
      });
      if (r.kind === 'u19') box(r.width_mm, M.U19.top, r.depth_mm, x0, h - M.U19.top, half, plate);
      M.rackShelves(r).forEach((sh) => {
        const [il, ir] = M.rackInner(r);
        if (r.kind === 'u19') box(ir - il, sh.plate[1] - sh.plate[0], r.depth_mm - 40, x0 + il, sh.plate[0], half - 20, plate);
        else box(r.width_mm, sh.plate[1] - sh.plate[0], r.depth_mm, x0, sh.plate[0], half, plate);
      });
    });
    const ox = origins.get('__outside__');
    const outs = state.devices.filter((dv) => dv.placement && dv.placement.outside);
    const outW = Math.max(1400, ...outs.map((dv) => (dv.placement.x_mm || 0) + dv.size.w + 200));
    maxX = Math.max(maxX, ox + outW);
    const grid = new T.GridHelper(mm(maxX + 2000) * 1.4, 28, 0x8a96a3, 0xc3ccd5);
    grid.position.set(mm(maxX / 2), 0, 0);
    grid.material.opacity = 0.5;
    grid.material.transparent = true;
    root.add(grid);
    const outArea = new T.Mesh(new T.PlaneGeometry(mm(outW), mm(900)), new T.MeshBasicMaterial({ color: cssVar('--line'), transparent: true, opacity: 0.35, side: T.DoubleSide }));
    outArea.rotation.x = -Math.PI / 2;
    outArea.position.set(mm(ox - 60 + outW / 2), 0.001, 0);
    root.add(outArea);

    // 機器
    const selId = ui.selected && ui.selected.kind === 'device' ? ui.selected.id : null;
    state.devices.forEach((dv) => {
      const b = M.deviceBox(state, dv, origins);
      if (!b) return;
      maxH = Math.max(maxH, b.y + b.h);
      const up = ctx.power.up.get(dv.id);
      const fade = (m) => Object.assign(m, { transparent: !up, opacity: up ? 1 : 0.45 });
      const side = fade(new T.MeshStandardMaterial({ color: dv.color || '#334155', roughness: 0.6, metalness: 0.2 }));
      const front = fade(new T.MeshStandardMaterial({ map: faceTexture(state, ctx, dv, b, 'front'), roughness: 0.55 }));
      const rear = fade(new T.MeshStandardMaterial({ map: faceTexture(state, ctx, dv, b, 'rear'), roughness: 0.55 }));
      const d = b.zMax - b.zMin;
      const m = new T.Mesh(new T.BoxGeometry(mm(b.w), mm(b.h), mm(d)), [side, side, side, side, front, rear]);
      m.position.set(mm(b.x + b.w / 2), mm(b.y + b.h / 2), mm(b.zMax - d / 2));
      m.userData.dev = dv.id;
      root.add(m);
      pickables.push(m);
      if (dv.id === selId) {
        const e = new T.LineSegments(new T.EdgesGeometry(m.geometry), new T.LineBasicMaterial({ color: cssVar('--signal') }));
        e.position.copy(m.position);
        e.scale.setScalar(1.02);
        root.add(e);
      }
    });

    // ケーブル
    const hl = new Set((ui.trace && ui.trace.result && ui.trace.result.cables) || []);
    const linkOf = new Map(ctx.links.map((l) => [l.id, l]));
    const tube = (pts, mode, color, radius, opacity, data) => {
      const v = pts.map((p) => new T.Vector3(mm(p.x), mm(Math.max(8, p.y)), mm(p.z)));
      let curve;
      if (mode === 'auto') curve = new T.CatmullRomCurve3(v, false, 'centripetal');
      else {
        curve = new T.CurvePath();
        for (let i = 1; i < v.length; i++) if (v[i].distanceTo(v[i - 1]) > 1e-6) curve.add(new T.LineCurve3(v[i - 1], v[i]));
        if (!curve.curves.length) return;
      }
      const mat = new T.MeshStandardMaterial({ color, roughness: 0.5, transparent: opacity < 1, opacity });
      const t = new T.Mesh(new T.TubeGeometry(curve, Math.max(24, v.length * 16), mm(radius), 8, false), mat);
      Object.assign(t.userData, data);
      root.add(t);
      pickables.push(t);
    };
    if (ui.layers.lan) {
      state.cables.forEach((c) => {
        const pts = M.cablePath(state, c, 'lan', origins);
        if (!pts) return;
        const l = linkOf.get(c.id);
        const sel = ui.selected && ui.selected.kind === 'cable' && ui.selected.id === c.id;
        const vcol = window.RackView2D.cableColor(state, ctx, c);
        const col = hl.has(c.id) || sel ? cssVar('--signal') : c.kind === 'dac' ? '#0b0f14' : c.kind === 'fiber' ? '#22d3ee' : vcol;
        const radius = (hl.has(c.id) || sel ? 6 : c.kind === 'dac' ? 4.5 : c.kind === 'fiber' ? 2.2 : 3.5);
        tube(pts, M.routeMode(c), col, radius, l && l.up ? 1 : 0.35, { cable: c.id });
      });
    }
    if (ui.layers.power) {
      (state.powerCables || []).forEach((c) => {
        const pts = M.cablePath(state, c, 'power', origins);
        if (!pts) return;
        const sel = ui.selected && ui.selected.kind === 'pcable' && ui.selected.id === c.id;
        tube(pts, M.routeMode(c), sel ? cssVar('--signal') : '#3f3a36', 4.5, c.failed ? 0.35 : 1, { pcable: c.id });
      });
    }

    // ベルクロ（同じ種類のケーブルが 2 本以上同じ直線を通る所）
    const velcro = { lan: new T.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.9 }), power: new T.MeshStandardMaterial({ color: 0x292524, roughness: 0.9 }) };
    M.cableBundles(state, origins).forEach((v) => {
      if ((v.kind === 'lan' && !ui.layers.lan) || (v.kind === 'power' && !ui.layers.power)) return;
      const a = 14 + 4 * v.count;
      const t = 8;
      const m = new T.Mesh(new T.BoxGeometry(mm(v.axis === 'x' ? t : a), mm(v.axis === 'y' ? t : a), mm(v.axis === 'z' ? t : a)), velcro[v.kind]);
      m.position.set(mm(v.x), mm(Math.max(8, v.y)), mm(v.z));
      root.add(m);
    });
    // ケーブルを選んだら、両端に「ここ」と「対向」の札
    const sc = ui.selected && (ui.selected.kind === 'cable' || ui.selected.kind === 'pcable') ? ui.selected : null;
    const scKind = sc && sc.kind === 'pcable' ? 'power' : 'lan';
    const scCable = sc && (scKind === 'power' ? state.powerCables || [] : state.cables).find((c) => c.id === sc.id);
    setPops(scCable ? M.cableEndLabels(state, scCable, scKind, origins) : []);

    if (needsFit) {
      const cx = mm(maxX / 2);
      const span = Math.max(mm(maxX), mm(maxH));
      const tx = cx;
      const ty = mm(maxH) * 0.42;
      camera.position.set(tx + span * 0.35 * fitScale, ty + (mm(maxH) * 0.75 - ty) * fitScale, (span * 1.25 + 1) * fitScale);
      controls.target.set(tx, ty, 0);
      controls.update();
      needsFit = false;
    }
    resize();
  }

  /** 次に描くときに全体を表示する。k: カメラの距離の倍率（1 より小さいと寄る） */
  /** 両端の札を、端の位置（画面に写した位置）の上に置く */
  function placePops() {
    if (!pops.length || !camera) return;
    const T = window.THREE;
    const w = el.clientWidth;
    const h = el.clientHeight;
    pops.forEach((p) => {
      const v = new T.Vector3(mm(p.pos.x), mm(p.pos.y), mm(p.pos.z)).project(camera);
      const off = v.z > 1 || v.x < -1.2 || v.x > 1.2 || v.y < -1.2 || v.y > 1.2;
      p.el.hidden = off;
      if (off) return;
      const x = ((v.x + 1) / 2) * w;
      const y = ((1 - v.y) / 2) * h;
      // 札は表示の範囲の中に収める（端の近くでも切れないように）
      const bw = p.el.offsetWidth;
      const bh = p.el.offsetHeight;
      const px = Math.max(4, Math.min(w - bw - 4, x + (p.i === 0 ? -bw - 14 : 14)));
      const py = Math.max(4, Math.min(h - bh - 4, y - bh - 14));
      p.el.style.transform = `translate(${Math.round(px)}px, ${Math.round(py)}px)`;
    });
  }
  function setPops(list) {
    pops.forEach((p) => p.el.remove());
    pops = (list || []).map((lb, i) => {
      const d = document.createElement('div');
      d.className = 'pop3d';
      d.setAttribute('data-end', String(i));
      const a = document.createElement('div');
      a.textContent = `ここ: ${lb.here}`;
      const b = document.createElement('div');
      const bb = document.createElement('b');
      bb.textContent = `対向: ${lb.there}`;
      b.append(bb);
      d.append(a, b);
      el.appendChild(d);
      return { el: d, pos: lb.pos, i };
    });
    placePops();
  }
  function refit(k) {
    needsFit = true;
    fitScale = k || 1;
  }

  window.RackView3D = { init, build, available, refit, resize };
})();
