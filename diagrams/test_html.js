// 構成図の HTML の試験（Playwright）。node diagrams/test_html.js [network.html]
// - どの機器をなぞっても、上の帯の高さと図の位置が変わらない（説明の長さで図が上下に動かない）
// - なぞっていない機器（フィルタの欄を含む ルータ も）は薄くなる
// - Cloudflare / Tailscale をなぞると、そこから届く機器が強調される
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert/strict');
const file = path.resolve(process.argv[2] || path.join(__dirname, 'network.html'));
const shots = process.env.SHOTS || null;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + file);
  const step = async (name, fn) => {
    try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n     ', e.message.split('\n')[0]); process.exitCode = 1; }
  };
  const on = () => page.evaluate(() => [...document.querySelectorAll('svg .node.on')].map((g) => g.dataset.id).sort());

  await step('どの機器をなぞっても、上の帯の高さと図の位置が変わらない', async () => {
    const ids = await page.evaluate(() => [...document.querySelectorAll('svg .node')].map((g) => g.dataset.id));
    const base = await page.evaluate(() => [document.querySelector('.bar').getBoundingClientRect().height, document.querySelector('#wrap').getBoundingClientRect().top]);
    for (const id of ids) {
      await page.dispatchEvent(`svg .node[data-id="${id}"]`, 'mouseenter');
      const now = await page.evaluate(() => [document.querySelector('.bar').getBoundingClientRect().height, document.querySelector('#wrap').getBoundingClientRect().top]);
      assert.deepEqual(now, base, `${id} をなぞると変わる`);
      await page.dispatchEvent(`svg .node[data-id="${id}"]`, 'mouseleave');
    }
  });

  await step('狭い幅（Notion の埋め込みくらい）で実際にマウスを動かしても、図の位置が動かない', async () => {
    await page.setViewportSize({ width: 900, height: 600 });
    const pos = () => page.evaluate(() => Math.round(document.querySelector('#wrap').getBoundingClientRect().top));
    const seen = new Set();
    for (let y = 80; y < 590; y += 16) for (let x = 10; x < 890; x += 48) { await page.mouse.move(x, y); seen.add(await pos()); }
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(seen.size, 1, `図の上端が ${[...seen].join(', ')} と動いた`);
  });

  await step('関係ない機器をなぞると、ルータ（フィルタの欄を含む）も薄くなる', async () => {
    // AP はスイッチの下にあり、ルータ とは直接つながっていない
    await page.dispatchEvent('svg .node[data-id="ap"]', 'mouseenter');
    await page.waitForTimeout(300);
    const op = await page.evaluate(() => getComputedStyle(document.querySelector('svg .node[data-id="rt1"]')).opacity);
    assert.equal(Number(op) < 0.5, true, `opacity=${op}`);
    if (shots) await page.screenshot({ path: path.join(shots, 'dim.png') });
    await page.dispatchEvent('svg .node[data-id="ap"]', 'mouseleave');
  });

  await step('Cloudflare をなぞると、Tunnel のゲスト（102）とそのホストが強調される', async () => {
    await page.dispatchEvent('svg .node[data-id="cloudflare"]', 'mouseenter');
    const ids = await on();
    assert.ok(ids.includes('ct102') && ids.includes('pve1'), ids.join(','));
    assert.ok(!ids.includes('ct101'), '101 は Tunnel ではない');
    assert.match(await page.locator('#info').innerText(), /wiki/);
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, 'cloudflare.png') });
    await page.dispatchEvent('svg .node[data-id="cloudflare"]', 'mouseleave');
  });

  await step('Tailscale をなぞると、tailnet のノードと subnet router の先が強調される', async () => {
    await page.dispatchEvent('svg .node[data-id="tailscale"]', 'mouseenter');
    const ids = await on();
    for (const id of ['pc01', 'ct101', 'pve1', 'nas1', 'ct102']) assert.ok(ids.includes(id), `${id} が無い: ${ids.join(',')}`);
    for (const id of ['ap', 'vm100', 'vm150', 'sw1']) assert.ok(!ids.includes(id), `${id} は届かないはず`);
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, 'tailscale.png'), fullPage: true });
    await page.dispatchEvent('svg .node[data-id="tailscale"]', 'mouseleave');
  });

  await step('公開サービス（102）をなぞると、Cloudflare と、ホストの先の ルータ も強調される', async () => {
    await page.dispatchEvent('svg .node[data-id="ct102"]', 'mouseenter');
    const ids = await on();
    assert.ok(ids.includes('cloudflare') && ids.includes('rt1') && ids.includes('pve1'), ids.join(','));
    await page.dispatchEvent('svg .node[data-id="ct102"]', 'mouseleave');
  });

  await step('ページの中でエラーが出ていない', async () => assert.deepEqual(errors, []));
  await browser.close();
})();
