// 画面の試験（Playwright）。node apps/rack/test/e2e.js [index.html のパス]
// クラウドセッションでは Playwright と Chromium が入っている。three.js と字体は CDN から読む
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert/strict');

const pageUrl = 'file://' + path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'));
const shots = process.env.SHOTS || null;

(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 920 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(pageUrl);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.RackApp && window.RackApp.state);
  const step = async (name, fn) => {
    await page.evaluate(() => { RackApp.ui.mode = 'select'; RackApp.ui.pending = null; RackApp.setView('front'); }).catch(() => {});
    try { await fn(); console.log('ok  ', name); }
    catch (e) { console.log('FAIL', name, '\n     ', e.message.split('\n')[0]); process.exitCode = 1; }
  };
  const app = (fn, arg) => page.evaluate(fn, arg);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  /** 世界の座標（mm）の点を、画面の上でクリックできる位置にする */
  const clientOf = (x, y) => app(([x, y]) => window.RackView2D.worldToClient(x, y), [x, y]);

  await step('起動: 機器が置かれ、正面図に描かれる。電源の例（壁とタップ）もある', async () => {
    const n = await app(() => RackApp.state.devices.filter((d) => d.placement).length);
    assert.equal(await page.locator('#svg2d g.dev').count(), n);
    assert.ok(await app(() => RackApp.state.devices.some((d) => d.source && d.source.kind === 'tap')));
    assert.ok(await app(() => RackApp.state.powerCables.length >= 4));
    await shot('front');
  });

  await step('ルータ のポートが台帳の名前（port1 – port5・wan）で前面に出る', async () => {
    const box = async (id) => page.locator(`#svg2d g.port[data-pdev="rt1"][data-port="${id}"] .pi`).boundingBox();
    for (const id of ['port1', 'port5', 'wan']) assert.ok(await box(id), `${id} が前面に無い`);
    // 前面には電源の口が無い（背面にある）
    assert.equal(await page.locator('#svg2d g.inlet[data-idev="rt1"]').count(), 0);
  });

  await step('背面図: 左右が逆になり、背面のポート・電源の口が出る', async () => {
    const x1 = (await page.locator('#svg2d g.dev[data-dev="rt1"] rect.body').boundingBox()).x;
    const x2 = (await page.locator('#svg2d g.dev[data-dev="sw1"] rect.body').boundingBox()).x;
    await page.click('#vRear');
    const r1 = (await page.locator('#svg2d g.dev[data-dev="rt1"] rect.body').boundingBox()).x;
    const r2 = (await page.locator('#svg2d g.dev[data-dev="sw1"] rect.body').boundingBox()).x;
    assert.ok((x1 < x2) !== (r1 < r2), '左右が入れ替わる');
    assert.equal(await page.locator('#svg2d g.inlet[data-idev="rt1"]').count(), 1);
    assert.equal(await page.locator('#svg2d g.port[data-pdev="rt1"]').count(), 0, '前面のポートは背面図に出ない');
    assert.equal(await page.locator('#svg2d g.port[data-pdev="pve1"]').count(), 3, 'nic0・nic1・BMC（専用）');
    await shot('rear');
  });

  await step('機器を選ぶと右の欄に出る', async () => {
    await page.locator('#svg2d g.dev[data-dev="nas1"] rect.body').click({ position: { x: 3, y: 3 } });
    assert.match(await page.locator('#panel h3').first().innerText(), /nas1/);
    assert.match(await page.locator('#panel').innerText(), /nic0/);
  });

  await step('通信を試す: Home Assistant → pve1:8006 はフィルタ 300010 で止まる', async () => {
    await page.click('#tabSim');
    const key = await app(() => RackApp.ctx.endpoints.find((e) => e.name === 'homeassistant').key);
    await page.selectOption('#traceSrc', key);
    await page.fill('#traceDst', '172.16.20.10');
    await page.locator('#traceDst').dispatchEvent('change');
    await page.getByRole('button', { name: 'PVE の画面' }).click();
    await page.click('#traceRun');
    const t = await page.locator('#traceResult').innerText();
    assert.match(t, /届かない/);
    assert.match(t, /300010/);
  });

  await step('到達表を作れる', async () => {
    await page.click('#matrixRun');
    const n = await app(() => RackApp.ctx.endpoints.filter((e) => e.alive).length);
    assert.equal(await page.locator('table.matrix td').count(), n * n);
  });

  await step('停電: 壁から給電している機器は全部止まり、戻すと戻る', async () => {
    await page.click('#outage');
    assert.match(await page.locator('#summaryChips').innerText(), /動いている機器\s*0\//);
    await page.click('#outage');
    assert.doesNotMatch(await page.locator('#summaryChips').innerText(), /動いている機器\s*0\//);
  });

  await step('機器一覧: 全部の機器が出て、そこから消せる（2 回押す）', async () => {
    await page.click('#vList');
    const n = await app(() => RackApp.state.devices.length);
    assert.equal(await page.locator('#listView tbody tr').count(), n);
    await page.locator('#listView tr', { hasText: 'その他の端末' }).getByRole('button', { name: /消す/ }).click();
    await page.locator('#listView tr', { hasText: 'その他の端末' }).getByRole('button', { name: 'もう一度で消す' }).click();
    assert.equal(await app(() => RackApp.state.devices.length), n - 1);
    assert.equal(await page.locator('#listView tbody tr').count(), n - 1);
    await shot('list');
    await page.click('#vFront');
  });

  await step('機器を足して、トレイから棚へドラッグで置く', async () => {
    await page.click('#addDevice button[data-kind="minipc"]');
    const item = page.locator('.tray-item').first();
    await item.waitFor();
    assert.ok((await item.boundingBox()).y >= 0, '足した機器がトレイの見える位置にある');
    const target = await app(() => {
      const st = RackApp.state;
      const r = st.racks[0];
      const used = (sid) => st.devices.filter((d) => d.placement && d.placement.shelf === sid).reduce((a, d) => Math.max(a, d.placement.x_mm + d.size.w), 0);
      const sh = RackModel.rackShelves(r).slice().sort((a, b) => used(a.id) - used(b.id))[0];
      return window.RackView2D.worldToClient(30 + used(sh.id) + 200, sh.surface + 25);
    });
    const box = await item.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(target.x - 50, target.y, { steps: 5 });
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await page.mouse.up();
    const placed = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].placement);
    assert.ok(placed && placed.shelf, `置けていない: ${JSON.stringify(placed)}`);
  });

  await step('LAN の配線: 背面図でミニ PC のポート → 正面図でスイッチの空きポート', async () => {
    const before = await app(() => RackApp.state.cables.length);
    const newId = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    await page.click('#mCable');
    await page.click('#vRear');
    await page.locator(`#svg2d g.port[data-pdev="${newId}"] .pi`).first().click({ force: true });
    await page.click('#vFront');
    const free = await app(() => {
      const sw = RackApp.state.devices.find((d) => d.id === 'sw1');
      return sw.ports.find((p) => !RackApp.state.cables.some((c) => (c.a.dev === 'sw1' && c.a.port === p.id) || (c.b.dev === 'sw1' && c.b.port === p.id))).id;
    });
    await page.locator(`#svg2d g.port[data-pdev="sw1"][data-port="${free}"] .pi`).click({ force: true });
    assert.equal(await app(() => RackApp.state.cables.length), before + 1);
    assert.match(await page.locator('#panel').innerText(), /LAN ケーブル/);
    await page.click('#mSelect');
  });

  await step('ケーブルの経路: 柱に沿わせる → 手で決める（線のダブルクリックで点を足し、点をドラッグで動かす）', async () => {
    const id = await app(() => RackApp.state.cables[RackApp.state.cables.length - 1].id);
    await app((id) => RackApp.select('cable', id), id);
    await page.locator('#panel select').filter({ hasText: '柱に沿わせる' }).selectOption('post');
    assert.equal(await app((id) => RackApp.state.cables.find((c) => c.id === id).route.mode, id), 'post');
    await page.locator('#panel select').filter({ hasText: '柱に沿わせる' }).selectOption('manual');
    const n0 = await app((id) => RackApp.state.cables.find((c) => c.id === id).route.points.length, id);
    assert.ok(n0 >= 2);
    // 1 つ目の経由点をドラッグで動かす
    const h = page.locator('#svg2d circle.handle').first();
    const hb = await h.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 60, hb.y - 40, { steps: 4 });
    await page.mouse.up();
    const moved = await app((id) => RackApp.state.cables.find((c) => c.id === id).route.points[0], id);
    assert.ok(moved, '点がある');
    // 線をダブルクリックで点を足す（線の上で、ほかの機器に隠れていない点を探す）
    const p = await page.evaluate((id) => {
      const path = document.querySelector(`#svg2d path.cable-hit[data-cable="${id}"]`);
      const L = path.getTotalLength();
      for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
        const pt = path.getPointAtLength(L * f);
        const sp = new DOMPoint(pt.x, pt.y).matrixTransform(path.getScreenCTM());
        const el = document.elementFromPoint(sp.x, sp.y);
        if (el && el.closest(`[data-cable="${id}"]`)) return { x: sp.x, y: sp.y };
      }
      return null;
    }, id);
    assert.ok(p, '線の上にダブルクリックできる点が無い');
    await page.mouse.dblclick(p.x, p.y);
    const n1 = await app((id) => RackApp.state.cables.find((c) => c.id === id).route.points.length, id);
    assert.equal(n1, n0 + 1, `点の数 ${n0} → ${n1}`);
    await shot('route');
  });

  await step('電源の配線: タップの空きコンセント → 新しいミニ PC の電源の口（背面）', async () => {
    const before = await app(() => RackApp.state.powerCables.length);
    const newId = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    await page.click('#mPower');
    const freeSock = await app(() => {
      const tap = RackApp.state.devices.find((d) => d.id === 'tap1');
      return tap.sockets.find((s) => !RackApp.state.powerCables.some((c) => c.from.dev === 'tap1' && c.from.socket === s.id)).id;
    });
    await page.locator(`#svg2d g.socket[data-sdev2="tap1"][data-socket="${freeSock}"] .pi`).click({ force: true });
    await page.click('#vRear');
    await page.locator(`#svg2d g.inlet[data-idev="${newId}"] .pi`).click({ force: true });
    assert.equal(await app(() => RackApp.state.powerCables.length), before + 1);
    assert.match(await page.locator('#panel').innerText(), /電源ケーブル/);
    await page.click('#mSelect');
    await page.click('#vFront');
  });

  await step('タップのプラグを抜くと、タップにつないだ機器が止まる', async () => {
    const pc = await app(() => RackApp.state.powerCables.find((c) => c.to.dev === 'tap1').id);
    await app((id) => RackApp.select('pcable', id), pc);
    await page.getByRole('button', { name: '抜く' }).click();
    assert.equal(await app(() => RackApp.ctx.power.up.get('rt1')), false);
    await page.getByRole('button', { name: '挿し直す' }).click();
    assert.equal(await app(() => RackApp.ctx.power.up.get('rt1')), true);
  });

  await step('拡張カード: pve1 に SFP+ × 2 を挿すと、背面のスロットに SFP のポートが出る', async () => {
    await app(() => RackApp.select('device', 'pve1'));
    const slotSel = page.locator('#panel select[aria-label^="PCIe 1"]');
    await slotSel.selectOption('nicsfp2');
    assert.equal(await app(() => RackApp.state.devices.find((d) => d.id === 'pve1').ports.filter((p) => p.media === 'sfp').length), 2);
    await page.click('#vRear');
    assert.equal(await page.locator('#svg2d g.port[data-pdev="pve1"]').count(), 5);
    await shot('nic');
  });

  await step('19 インチラック: 棚板を付け、タワーは底に置ける', async () => {
    await page.click('#addU19');
    const rid = await app(() => RackApp.state.racks[RackApp.state.racks.length - 1].id);
    await app((id) => RackApp.select('rack', id), rid);
    await page.fill('#shelfU', '18');
    await page.click('#addShelfU');
    assert.equal(await app((id) => RackApp.state.racks.find((r) => r.id === id).shelves.length, rid), 1);
    await page.click('#addDevice button[data-kind="tower"]');
    const tid = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    await page.locator('#panel select').first().selectOption(rid);
    const p = await app((id) => RackApp.state.devices.find((d) => d.id === id).placement, tid);
    assert.equal(p.rack, rid);
    assert.equal(p.shelf, 'floor');
    await shot('u19');
  });

  await step('3D: 描かれ、方眼は 3D の床だけ（画面の方眼は消える）', async () => {
    await page.click('#v3d');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#view3d canvas').count(), 1);
    assert.equal(await page.locator('#svg2d').isVisible(), false);
    const bg = await page.evaluate(() => getComputedStyle(document.getElementById('stage')).backgroundImage);
    assert.equal(bg, 'none');
    await shot('3d');
    await page.click('#vFront');
  });

  await step('書き出して、読み込み直せる（localStorage にも残る）', async () => {
    await page.click('#tabData');
    const obj = JSON.parse(await page.locator('#exportJson').inputValue());
    assert.equal(obj.schema, 'homelab-rack/2');
    obj.title = '読み込みの試験';
    await page.fill('#importJson', JSON.stringify(obj));
    await page.click('#importRun');
    assert.equal(await app(() => RackApp.state.title), '読み込みの試験');
    await page.reload();
    await page.waitForFunction(() => window.RackApp && window.RackApp.state);
    assert.equal(await app(() => RackApp.state.title), '読み込みの試験');
    assert.ok(await app(() => RackApp.state.powerCables.length > 0));
  });

  await step('ルータのフィルタの順番を入れ替えると、確認に「効かない」と出る', async () => {
    await app(() => RackApp.select('device', 'rt1'));
    const before = await app(() => RackApp.ctx.checks.filter((c) => /効かない/.test(c.text)).length);
    await page.getByRole('button', { name: '上へ' }).nth(3).click();
    const after = await app(() => RackApp.ctx.checks.filter((c) => /効かない/.test(c.text)).length);
    assert.equal(before, 0);
    assert.ok(after >= 1);
  });

  await step('側面図: 左は右が前、右は左が前。ラックごとに区切って奥行を描く', async () => {
    await page.click('#vLeft');
    assert.equal(await page.locator('#svg2d').getAttribute('data-face'), 'left');
    const n = await app(() => RackApp.state.devices.filter((d) => d.placement).length);
    assert.equal(await page.locator('#svg2d g.dev.side-dev').count(), n);
    // ルータ は前に寄せてあるので、左側面図では右寄り、右側面図では左寄り
    const posts = async () => (await page.locator('#svg2d g.rack .rack-post').all()).length;
    assert.ok((await posts()) >= 2);
    const xL = await app(() => { const r = RackApp.state.racks[0]; const b = document.querySelector('#svg2d g.dev[data-dev="rt1"] rect.body').getBBox(); return b.x + b.width / 2 - 0 - 0; });
    const midL = await app(() => { const r = RackApp.state.racks[0]; return r.depth_mm / 2; });
    assert.ok(xL > midL, '左側面図: 前（ルータ）が右');
    await shot('left');
    await page.click('#vRight');
    const xR = await app(() => { const b = document.querySelector('#svg2d g.dev[data-dev="rt1"] rect.body').getBBox(); return b.x + b.width / 2; });
    assert.ok(xR < midL, '右側面図: 前が左');
    await shot('right');
  });

  await step('側面図: 機器をドラッグで奥へ動かし、前後に重ねて置ける', async () => {
    await page.click('#vLeft');
    await app(() => RackApp.select('device', 'nas1'));
    const before = await app(() => RackModel.depthInfo(RackApp.state, RackApp.state.devices.find((d) => d.id === 'nas1')).z);
    const box = await page.locator('#svg2d g.dev[data-dev="nas1"] rect.body').boundingBox();
    // 選んだ機器は、ほかの機器と重なっていても、つかめばそれが動く
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const k = await app(() => { const svg = document.getElementById('svg2d'); return svg.getBoundingClientRect().width / svg.viewBox.baseVal.width; });
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 150 * k, cy, { steps: 6 }); // 左側面図は右が前なので、左へ動かすと奥へ
    await page.mouse.move(cx - 300 * k, cy, { steps: 6 });
    await page.mouse.up();
    const after = await app(() => RackModel.depthInfo(RackApp.state, RackApp.state.devices.find((d) => d.id === 'nas1')).z);
    assert.ok(after > before + 200, `奥へ ${before} → ${after}`);
    assert.equal(await app(() => RackModel.canPlace(RackApp.state, RackApp.state.devices.find((d) => d.id === 'nas1'), RackApp.state.devices.find((d) => d.id === 'nas1').placement)), '');
    await shot('side-drag');
    // 正面図では奥の機器が点線の輪郭になる（手前に重なる機器があるとき）
    await page.click('#vFront');
    await app(() => RackApp.select(null));
  });

  await step('側面図: 手で決めた経由点は、奥行と高さが動く', async () => {
    const id = await app(() => RackApp.state.cables[RackApp.state.cables.length - 1].id);
    await app((id) => { const c = RackApp.state.cables.find((x) => x.id === id); c.route = { mode: 'manual', points: [{ x: 300, y: 900, z: 100 }] }; RackApp.commit(); RackApp.select('cable', id); }, id);
    await page.click('#vLeft');
    const h = page.locator('#svg2d circle.handle').first();
    const hb = await h.boundingBox();
    const k = await app(() => { const svg = document.getElementById('svg2d'); return svg.getBoundingClientRect().width / svg.viewBox.baseVal.width; });
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 - 120 * k, hb.y + hb.height / 2, { steps: 4 });
    await page.mouse.up();
    const pt = await app((id) => RackApp.state.cables.find((x) => x.id === id).route.points[0], id);
    assert.equal(pt.x, 300, '左右は変わらない');
    assert.ok(pt.z < 0, `奥へ動いた: z=${pt.z}`);
  });

  await step('機器を足す: 汎用の型を足してから「構成」でポートの数を決める', async () => {
    assert.equal(await page.locator('#addDevice button').count(), 14);
    await page.click('#addDevice button[data-kind="switch"]');
    const id = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    assert.equal(await app((id) => RackApp.state.devices.find((d) => d.id === id).ports.length, id), 8);
    await page.locator('#panel select[data-spec="form"]').selectOption('1u');
    await page.locator('#panel input[data-spec="rj45"]').fill('24');
    await page.locator('#panel input[data-spec="rj45"]').dispatchEvent('change');
    await page.locator('#panel input[data-spec="sfp"]').fill('4');
    await page.locator('#panel input[data-spec="sfp"]').dispatchEvent('change');
    const d = await app((id) => RackApp.state.devices.find((d) => d.id === id), id);
    assert.equal(d.ports.length, 28);
    assert.equal(d.ports.filter((p) => p.media === 'sfp').length, 4);
    assert.equal(d.u, 1);
    assert.equal(d.size.w, 440);
    assert.match(d.name, /1U スイッチ 24 ポート＋SFP 4/);
    // コンセントの口の数も構成で決める
    await page.click('#addDevice button[data-kind="tap"]');
    await page.locator('#panel input[data-spec="sockets"]').fill('10');
    await page.locator('#panel input[data-spec="sockets"]').dispatchEvent('change');
    assert.equal(await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].sockets.length), 10);
  });

  await step('PC の拡張スロット: 数とロープロファイル・フルハイトを構成で決める', async () => {
    await app(() => RackApp.select('device', 'pc01'));
    await page.locator('#panel input[data-spec="slots"]').fill('5');
    await page.locator('#panel input[data-spec="slots"]').dispatchEvent('change');
    await page.locator('#panel select[data-spec="slotHeight"]').selectOption('low');
    const slots = await app(() => RackApp.state.devices.find((d) => d.id === 'pc01').slots);
    assert.equal(slots.length, 5);
    assert.ok(slots.every((s) => s.w_mm === 80 && s.height === 'low'));
  });

  await step('ポート: 手で足すと I/O の範囲に並び、選んだ機器のポートはドラッグで動かせる', async () => {
    await app(() => RackApp.select('device', 'pve1'));
    await page.click('#addPort');
    await page.click('#addPort');
    const lay = await app(() => { const d = RackApp.state.devices.find((x) => x.id === 'pve1'); return [...RackModel.portLayout(d).values()].filter((v) => v.face === 'rear'); });
    for (let i = 0; i < lay.length; i++) for (let j = i + 1; j < lay.length; j++) {
      assert.ok(Math.abs(lay[i].x_mm - lay[j].x_mm) >= 13.9 || Math.abs(lay[i].y_mm - lay[j].y_mm) >= 10.9, '重ならない');
    }
    await page.click('#vRear');
    const pi = page.locator('#svg2d g.port[data-pdev="pve1"][data-port="nic0"] .pi');
    const b = await pi.boundingBox();
    const before = await app(() => RackApp.state.devices.find((x) => x.id === 'pve1').ports.find((p) => p.id === 'nic0').x_mm);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    const p = await app(() => RackApp.state.devices.find((x) => x.id === 'pve1').ports.find((p) => p.id === 'nic0'));
    assert.ok(p.moved && p.x_mm !== before, `動いた: ${before} → ${p.x_mm}`);
    assert.ok(await app(() => RackApp.state.cables.some((c) => c.a.dev === 'pve1' && c.a.port === 'nic0')), 'ケーブルはつながったまま');
    await page.getByRole('button', { name: 'nic0 の位置を戻す' }).click();
    assert.equal(await app(() => RackApp.state.devices.find((x) => x.id === 'pve1').ports.find((p) => p.id === 'nic0').x_mm), before);
  });

  await step('VLAN: 足して、ルータ にインタフェースを足し、ポートに割り当てられる', async () => {
    await page.click('#vlanEdit');
    const n = await app(() => RackApp.state.zones.length);
    await page.getByRole('button', { name: 'VLAN を足す', exact: true }).click();
    assert.equal(await app(() => RackApp.state.zones.length), n + 1);
    const z = await app(() => RackApp.state.zones[RackApp.state.zones.length - 1]);
    assert.equal(z.vlan, 4);
    const sub = page.locator('#panel .li').filter({ hasText: 'VLAN4' }).first().locator('input[placeholder="192.168.4.0/24"]');
    await sub.fill('192.168.4.0/24');
    await sub.dispatchEvent('change');
    await page.getByRole('button', { name: /ルータ に vlan4 のインタフェースを足す/ }).click();
    const itf = await app(() => RackApp.state.devices.find((d) => d.id === 'rt1').net.ifaces.find((i) => i.vlan === 4));
    assert.deepEqual(itf, { name: 'vlan4', vlan: 4, ip: '192.168.4.1/24' });
    await app(() => RackApp.select('device', 'rt1'));
    await page.locator('#panel select[aria-label="port5 の VLAN"]').selectOption('4');
    assert.equal(await app(() => RackApp.state.devices.find((d) => d.id === 'rt1').net.portVlan['port5']), 4);
    assert.equal(await app(() => RackApp.ctx.checks.filter((c) => /VLAN/.test(c.text) && c.level !== 'info').length), 0);
    await shot('vlan');
  });

  await step('台帳の機器を戻す: ルータ を消しても、保存・読込から戻せる', async () => {
    await page.click('#vList');
    await page.locator('#listView tr', { hasText: 'ルータ' }).getByRole('button', { name: /消す/ }).click();
    await page.locator('#listView tr', { hasText: 'ルータ' }).getByRole('button', { name: 'もう一度で消す' }).click();
    assert.equal(await app(() => RackApp.state.devices.some((d) => d.id === 'rt1')), false);
    await page.click('#tabData');
    await page.click('#panel button[data-restore="rt1"]');
    assert.equal(await app(() => RackApp.state.devices.filter((d) => d.type === 'router').length), 1);
    await page.click('#vFront');
  });

  await step('ファイルに保存: rack-<名前>-<年月日>-<時分秒>.json で保存し、中に名前と保存した日時が入る', async () => {
    await page.click('#tabData');
    await page.fill('#saveName', 'home');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#saveFile')]);
    assert.match(dl.suggestedFilename(), /^rack-home-\d{8}-\d{6}\.json$/, 'rack-<名前>-<年月日>-<時分秒>.json');
    const obj = JSON.parse(require('fs').readFileSync(await dl.path(), 'utf8'));
    assert.equal(obj.schema, 'homelab-rack/2');
    assert.equal(obj.layoutName, 'home');
    assert.match(obj.savedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.equal(dl.suggestedFilename().slice(5 + 'home-'.length, -5), obj.savedAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-'), 'ファイル名の日時と savedAt が同じ');
    assert.match(await page.locator('#saveFileName').innerText(), /^rack-home-\d{8}-\d{6}\.json$/);
    await page.fill('#saveName', '../bad name');
    await page.click('#saveFile');
    assert.match(await page.locator('#panel').innerText(), /英数字/);
  });

  await step('側面図: ラックをまたぐケーブルは、境目で切り、同じ高さ・奥行の点どうしを点線でつなぐ', async () => {
    const info = await app(() => {
      const st = RackApp.state;
      const M = RackModel;
      const r2 = M.makeRack('u19', { id: 'rx2', name: 'ラック X', units: 24, depth_mm: 800 });
      st.racks.push(r2);
      const sw = M.makeDevice('switch', { id: 'swx', spec: { form: '1u', rj45: 24 } });
      st.devices.push(sw);
      sw.placement = { rack: 'rx2', u: 18 };
      const free = st.devices.find((d) => d.id === 'sw1').ports.find((p) => !st.cables.some((c) => (c.a.dev === 'sw1' && c.a.port === p.id) || (c.b.dev === 'sw1' && c.b.port === p.id))).id;
      st.cables.push({ id: 'cxr', a: { dev: 'sw1', port: free }, b: { dev: 'swx', port: '1' }, kind: 'cat6', length_m: 3, route: { mode: 'post' } });
      RackApp.commit();
      RackApp.setView('left');
      return { racks: st.racks.length };
    });
    assert.ok(info.racks >= 2);
    const circles = await page.evaluate(() => [...document.querySelectorAll('#svg2d .cable-jump[data-cable="cxr"] circle')].map((c) => [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]));
    assert.ok(circles.length >= 2 && circles.length % 2 === 0, `つなぎの点: ${JSON.stringify(circles)}`);
    for (let i = 0; i < circles.length; i += 2) {
      assert.equal(circles[i][1], circles[i + 1][1], '同じ高さでつなぐ');
      assert.notEqual(circles[i][0], circles[i + 1][0], '別の区切りへ');
    }
    // 柱に沿わせた経路は床（30 mm）を通るので、つなぎも床の高さ
    assert.ok(circles.some(([, y]) => y === -30), `床の高さでまたぐ: ${JSON.stringify(circles)}`);
    // 正面図ではつなぎの点線を出さない（左右の位置がそのまま見えるので）
    await page.click('#vFront');
    assert.equal(await page.locator('#svg2d .cable-jump').count(), 0);
    await page.click('#vLeft');
    await shot('side-jump');
  });

  await step('重ねる: ミニ PC を pve1 の天面にドラッグで載せる。下を動かすと一緒に動き、下を未設置に戻すと一緒に戻る', async () => {
    await page.click('#vFront');
    await page.click('#addDevice button[data-kind="minipc"]');
    const id = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    const target = await app(() => {
      const st = RackApp.state;
      const b = RackModel.deviceBox(st, st.devices.find((x) => x.id === 'pve1'));
      return window.RackView2D.worldToClient(b.x + b.w / 2, b.y + b.h + 15);
    });
    const item = page.locator('.tray-item').last();
    await item.scrollIntoViewIfNeeded();
    assert.match(await item.innerText(), /ミニ PC/);
    const box = await item.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(target.x - 40, target.y, { steps: 5 });
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await page.mouse.up();
    const p = await app((id) => RackApp.state.devices.find((d) => d.id === id).placement, id);
    assert.equal(p && p.on, 'pve1', `天面に載る: ${JSON.stringify(p)}`);
    assert.match(await page.locator('#panel').innerText(), /pve1 の天面/);
    const dx = await app((id) => {
      const st = RackApp.state;
      const pve = st.devices.find((d) => d.id === 'pve1');
      const before = RackModel.deviceBox(st, st.devices.find((d) => d.id === id)).x;
      pve.placement = { ...pve.placement, x_mm: pve.placement.x_mm + 300 };
      RackApp.commit();
      return RackModel.deviceBox(st, st.devices.find((d) => d.id === id)).x - before;
    }, id);
    assert.equal(dx, 300, '下と一緒に動く');
    await page.click('#vList');
    // 名前の欄が pve1 の行（ミニ PC の行の置き場所にも「pve1 の天面」と出るので、名前の欄で選ぶ）
    await page.locator('#listView tbody tr').filter({ has: page.locator('td:first-child', { hasText: /^\s*pve1\s*$/ }) }).getByRole('button', { name: '未設置へ' }).click();
    assert.equal(await app((id) => RackApp.state.devices.find((d) => d.id === id).placement, id), null);
    await page.click('#vFront');
  });

  await step('ケーブルを選ぶと、両端に「ここ」と「対向」の札が出る（2D と 3D）', async () => {
    await page.click('#vFront');
    // この時点にあるケーブル（前の段で ルータ を消して戻したので、台帳の配線の一部は無い）
    const { id, exp } = await app(() => {
      const c = RackApp.state.cables[0];
      return { id: c.id, exp: RackModel.cableEndLabels(RackApp.state, c, 'lan').map((x) => [x.here, x.there]) };
    });
    await app((id) => RackApp.select('cable', id), id);
    const texts = await page.evaluate(() => [...document.querySelectorAll('#svg2d g.end-pop')].map((g) => g.textContent));
    assert.equal(texts.length, 2);
    exp.forEach(([here, there]) => assert.ok(texts.some((t) => t.includes(`ここ: ${here}`) && t.includes(`対向: ${there}`)), `${here} ⇄ ${there}: ${texts.join(' / ')}`));
    assert.notEqual(exp[0][0], exp[1][0], '両端で違う');
    await page.click('#v3d');
    await page.waitForTimeout(600);
    const pops = await page.locator('#view3d .pop3d').allInnerTexts();
    assert.equal(pops.length, 2);
    assert.ok(pops.some((t) => t.includes(`対向: ${exp[0][1]}`)));
    // 選ぶのをやめると消える
    await app(() => RackApp.select(null));
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#view3d .pop3d').count(), 0);
    await page.click('#vFront');
    assert.equal(await page.locator('#svg2d g.end-pop').count(), 0);
  });

  await step('柱の面を選べ、同じ柱を通る電源ケーブルにはベルクロが描かれる', async () => {
    const pc = await app(() => {
      const st = RackApp.state;
      st.powerCables.forEach((c) => (c.route = { mode: 'post', post: 'fl' }));
      RackApp.commit();
      return st.powerCables[0].id;
    });
    await app((id) => RackApp.select('pcable', id), pc);
    const faceSel = page.locator('#panel select[aria-label="柱の面"]');
    await faceSel.selectOption('outer');
    assert.equal(await app((id) => RackApp.state.powerCables.find((c) => c.id === id).route.face, pc), 'outer');
    await faceSel.selectOption('auto');
    assert.equal(await app((id) => RackApp.state.powerCables.find((c) => c.id === id).route.face, pc), undefined);
    assert.ok((await page.locator('#svg2d g.velcro.power').count()) > 0, 'ベルクロ');
    const tip = await page.locator('#svg2d g.velcro.power title').first().textContent();
    assert.match(tip, /ベルクロで束ねている: 電源ケーブル \d+ 本/);
    await page.click('#vLeft');
    assert.ok((await page.locator('#svg2d g.velcro.power').count()) > 0, '側面図にも');
    await shot('velcro');
    await page.click('#vFront');
  });

  await step('機器名の表示を切り替えられ、書き出す JSON にも入る（GitHub に載せる絵にも効く）', async () => {
    await page.click('#vFront');
    const before = await page.locator('#svg2d .dev-tag, #svg2d .dev-tag-in').count();
    assert.ok(before > 0);
    await page.locator('#showNamesWrap input').uncheck();
    assert.equal(await page.locator('#svg2d .dev-tag, #svg2d .dev-tag-in').count(), 0, '正面図に名札が無い');
    assert.equal(await app(() => RackApp.state.display.names), false);
    await page.click('#vLeft');
    assert.equal(await page.locator('#svg2d .dev-tag, #svg2d .dev-tag-in').count(), 0, '側面図にも無い');
    assert.ok((await page.locator('#svg2d g.dev title').count()) > 0, 'なぞると名前は出る');
    await page.click('#tabData');
    assert.equal(JSON.parse(await page.locator('#exportJson').inputValue()).display.names, false);
    await page.locator('#showNamesWrap input').check();
    await page.click('#vFront');
    assert.equal(await page.locator('#svg2d .dev-tag, #svg2d .dev-tag-in').count(), before);
  });

  await step('見直し: ラックの U 数を減らすと、はみ出した機器は未設置に戻る。寸法の欄の負の数は受け付けない', async () => {
    await page.click('#addU19');
    const rid = await app(() => RackApp.state.racks[RackApp.state.racks.length - 1].id);
    await app((rid) => {
      const st = RackApp.state;
      const d = window.RackModel.makeDevice('rackserver', { id: 'srvTop', spec: { u: 2 } });
      st.devices.push(d);
      d.placement = { rack: rid, u: st.racks.find((r) => r.id === rid).units - 1 };
      RackApp.commit();
      RackApp.select('rack', rid);
    }, rid);
    const u = page.locator('#panel label:has-text("U 数") input');
    await u.fill('10'); await u.press('Tab');
    assert.equal(await app(() => RackApp.state.devices.find((d) => d.id === 'srvTop').placement), null);
    assert.match(await page.locator('#panel .result').first().textContent(), /未設置に戻した/);
    await app(() => RackApp.select('device', 'srvTop'));
    const w = page.locator('#panel label:has-text("幅 W") input');
    await w.fill('-50'); await w.press('Tab');
    assert.equal(await app(() => RackApp.state.devices.find((d) => d.id === 'srvTop').size.w), 5);
  });

  await step('見直し: ルータ のインタフェースの名前を変えると、その入口のフィルタもついていき、通信の結果が変わらない', async () => {
    await app(() => RackApp.select('device', 'rt1'));
    const traceOf = () => app(() => { const e = RackApp.ctx.endpoints.find((x) => x.label.startsWith('homeassistant')); const t = window.RackSim.trace(RackApp.state, RackApp.ctx, e.key, '172.16.20.10', { proto: 'tcp', port: 8006 }); return `${t.ok} ${t.reason}`; });
    const before = await traceOf();
    const boxes = page.locator('#panel .li label:has-text("名前") input');
    const vals = await boxes.evaluateAll((els) => els.map((e) => e.value));
    const i = vals.indexOf('vlan30');
    assert.ok(i >= 0);
    await boxes.nth(i).fill('vlan30-iot'); await boxes.nth(i).press('Tab');
    assert.ok(await app(() => RackApp.state.devices.find((d) => d.id === 'rt1').net.filters.some((f) => f.iface === 'vlan30-iot')));
    // 前の手順でフィルタの順番を入れ替えているので、止まる・通るは問わない。名前を変える前と同じ結果になること
    assert.equal((await traceOf()).replaceAll('vlan30-iot', 'vlan30'), before);
    assert.ok(!(await app(() => RackApp.ctx.checks.some((c) => /のフィルタは、その名前のインタフェースが無い/.test(c.text)))));
    // 戻しておく
    const j = (await boxes.evaluateAll((els) => els.map((e) => e.value))).indexOf('vlan30-iot');
    await boxes.nth(j).fill('vlan30'); await boxes.nth(j).press('Tab');
  });

  await step('無線 AP: 置き場所で「壁」と「ラックの側面」を選べ、正面図に描かれる', async () => {
    await page.click('#addDevice button[data-kind="ap"]');
    const id = await app(() => RackApp.state.devices[RackApp.state.devices.length - 1].id);
    const where = page.locator('#panel .card:has(h3:text-is("置き場所")) select').first();
    await where.selectOption('__wall__');
    assert.equal(await app((id) => RackApp.state.devices.find((d) => d.id === id).placement.wall, id), true);
    await where.selectOption(await app(() => RackApp.state.racks[0].id));
    await page.locator('#panel .card:has(h3:text-is("置き場所")) label:has-text("置き方") select').selectOption('side');
    const p = await app((id) => RackApp.state.devices.find((d) => d.id === id).placement, id);
    assert.ok(p.side === 'l' || p.side === 'r');
    await page.click('#vFront');
    assert.equal(await page.locator(`#svg2d g.dev[data-dev="${id}"]`).count(), 1);
  });

  await step('ページの中でエラーが出ていない', async () => assert.deepEqual(errors, []));
  await browser.close();
})();
