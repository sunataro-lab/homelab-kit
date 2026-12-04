// network.svg を PNG にする（/network-diagram で使う。Notion に画像として貼るため）
//
// 使い方:
//   node diagrams/to_png.js [diagrams/network.svg] [diagrams/network.png] [倍率=2]
//
// Playwright（chromium）が必要。クラウドセッションには入っている。
// 手元の端末に入っていなければ、PNG は作らず、HTML の埋め込みだけで済ませる。
const path = require('path');
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('playwright が見つかりません。PNG は作らずに進めてください（HTML の埋め込みだけで足ります）');
  process.exit(2);
}
(async () => {
  const src = path.resolve(process.argv[2] || path.join(__dirname, 'network.svg'));
  const out = path.resolve(process.argv[3] || path.join(__dirname, 'network.png'));
  const scale = Number(process.argv[4] || 2);
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: scale });
  await page.goto('file://' + src);
  const box = await page.evaluate(() => {
    const s = document.querySelector('svg');
    return { w: Math.ceil(s.width.baseVal.value), h: Math.ceil(s.height.baseVal.value) };
  });
  await page.setViewportSize({ width: box.w, height: box.h });
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: box.w, height: box.h } });
  await browser.close();
  console.log(`書き出しました: ${out}（${box.w}×${box.h}、${scale} 倍）`);
})();
