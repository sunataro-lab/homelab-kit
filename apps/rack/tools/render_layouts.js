#!/usr/bin/env node
/*
 * apps/rack/layouts/*.json（アプリで書き出したレイアウト）から、GitHub で見るためのものを作る。
 *   apps/rack/layouts/render/<名前>/
 *     <名前>.stl  … 3D。GitHub でこのファイルを開くと、ブラウザの中で回して見られる（色は付かない）
 *     3d.png・front.png・rear.png・left.png・right.png … アプリで描いた絵（色つき）
 *     README.md  … 上の絵と、機器の一覧・確認の結果
 *   apps/rack/layouts/render/README.md … レイアウトの一覧
 *
 * 使い方: node apps/rack/tools/render_layouts.js [--no-png] [--only <名前>]
 *   --no-png: 絵（Playwright と Chromium が要る）を作らず、STL と README だけ
 * GitHub Actions（.github/workflows/rack-render.yml）が、レイアウトを push したときに動かす。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const M = require('../model.js');
const S = require('../sim.js');
const { buildMesh, loadLayout } = require('./export_stl.js');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const APP = path.resolve(__dirname, '..');
// レイアウトの置き場所（試験のときだけ RACK_LAYOUTS_DIR で変える）
const LAYOUTS = process.env.RACK_LAYOUTS_DIR ? path.resolve(process.env.RACK_LAYOUTS_DIR) : path.join(APP, 'layouts');
const OUT = path.join(LAYOUTS, 'render');
const VIEWS = [
  ['3d', '立体（3D）'],
  ['front', '正面図'],
  ['rear', '背面図（左右が逆）'],
  ['left', '左側面図（右が前）'],
  ['right', '右側面図（左が前）'],
];
const GENERATED = '<!-- このファイルは apps/rack/tools/render_layouts.js が作る（.github/workflows/rack-render.yml）。手で直さない -->';

const args = process.argv.slice(2);
const noPng = args.includes('--no-png');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;

function git(...a) {
  try {
    return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    return '';
  }
}
const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function placementText(state, d) {
  const p = d.placement;
  if (!p) return '未設置';
  if (p.on) {
    const base = state.devices.find((x) => x.id === p.on);
    return `${base ? base.name : '?'} の天面${base ? `（${placementText(state, base)}）` : ''}`;
  }
  if (p.outside) return 'ラックの外';
  const r = state.racks.find((x) => x.id === p.rack);
  if (!r) return '?';
  if (p.post) return `${r.name} の柱（${(M.POSTS.find((x) => x[0] === p.post) || [])[1]}）`;
  const di = M.depthInfo(state, d, p);
  const depth = di && di.z > 0.5 ? `・前から ${Math.round(di.z)} mm 奥` : '';
  if (p.u != null) return `${r.name} の ${p.u}〜${p.u + (d.u || 1) - 1}U${depth}`;
  const sh = M.rackShelves(r).find((x) => x.id === p.shelf);
  return `${r.name} の ${sh ? sh.label : '?'}${depth}`;
}
function typeLabel(d) {
  const t = M.CATALOG[d.type] || {};
  return t.real ? t.label : `${t.label || d.type}${t.hidden ? '' : '（汎用）'}`;
}

/** 1 つのレイアウトの README */
function readme(name, state, counts, pngs) {
  const ctx = S.run(state);
  const used = (d) => d.ports.filter((p) => state.cables.some((c) => (c.a.dev === d.id && c.a.port === p.id) || (c.b.dev === d.id && c.b.port === p.id))).length;
  const sha = git('log', '-1', '--format=%h', '--', path.relative(ROOT, path.join(LAYOUTS, `${name}.json`))) || '（未コミット）';
  const checks = ctx.checks.filter((c) => c.level !== 'info');
  const lines = [
    GENERATED,
    `# ${state.title || name}`,
    '',
    `元のレイアウト: [\`apps/rack/layouts/${name}.json\`](../../${name}.json)（コミット \`${sha}\`${state.savedAt ? `、アプリで保存した日時 ${state.savedAt.replace('T', ' ')}` : ''}）。ラック ${counts.racks}・機器 ${state.devices.length} 台（置いてある ${counts.devices} 台）・LAN ケーブル ${state.cables.length} 本・電源ケーブル ${(state.powerCables || []).length} 本`,
    '',
  ];
  if (state.demo) lines.push('> **配置は例。** 台帳（network.json）から自動で並べたもの。アプリで実物に合わせて動かし、書き出した JSON でこのファイルを置き換える。', '');
  lines.push(
    '## 3D（回して見る）',
    '',
    `**[${name}.stl](${name}.stl)** を開くと、GitHub の画面の中でドラッグして回し、ホイールで拡大できる。色は付かない（箱が機器、細い管がケーブル、いちばん下の薄い板が床）。`,
    '',
  );
  if (pngs) {
    lines.push('![立体（3D）](3d.png)', '', '## 正面図・背面図・側面図', '', '| 正面図 | 背面図（左右が逆） |', '|---|---|', '| ![正面図](front.png) | ![背面図](rear.png) |', '| **左側面図（右が前）** | **右側面図（左が前）** |', '| ![左側面図](left.png) | ![右側面図](right.png) |', '');
  } else {
    lines.push('（絵は作っていない。Playwright のある環境で `node apps/rack/tools/render_layouts.js` を動かすと作る）', '');
  }
  lines.push(`## 機器（${state.devices.length} 台）`, '', '| 名前 | 型 | 置き場所 | ポート（使用/全） | 消費電力 |', '|---|---|---|---|---|');
  state.devices.forEach((d) => {
    lines.push(`| ${md(d.name)} | ${md(typeLabel(d))} | ${md(placementText(state, d))} | ${used(d)}/${d.ports.length} | ${d.power && d.power.watts != null ? `${d.power.watts} W` : '—'} |`);
  });
  lines.push('', `## 確認（エラー ${checks.filter((c) => c.level === 'error').length}・注意 ${checks.filter((c) => c.level === 'warn').length}）`, '');
  if (checks.length) checks.forEach((c) => lines.push(`- ${c.level === 'error' ? '**エラー**' : '注意'}: ${md(c.text)}`));
  else lines.push('- 気になるところは見つからない');
  lines.push('', 'アプリ（`apps/rack/index.html`）で開くには、「保存・読込」→「読み込む」に元の JSON を貼る。', '');
  return lines.join('\n');
}

async function renderPngs(jobs) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (e) {
    throw new Error('Playwright が無い（npm install playwright と npx playwright install chromium）。絵を作らないなら --no-png');
  }
  // 3D は WebGL。GPU の無い環境（GitHub Actions など）ではソフトウェアで描く
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'light' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const url = `file://${path.join(APP, 'index.html')}`;
  for (const job of jobs) {
    await page.goto(url);
    await page.evaluate((json) => { localStorage.clear(); localStorage.setItem('homelab-rack/1', json); }, job.json);
    await page.reload();
    await page.waitForFunction(() => window.RackApp && window.RackApp.state);
    await page.evaluate(() => document.fonts && document.fonts.ready);
    // 図だけを画面いっぱいに出す（上の帯・左右の欄・説明を隠す）
    await page.addStyleTag({ content: 'header,.notice,main>aside,main>section.side,.hint,.stage-tools{display:none!important} body{grid-template-rows:1fr!important} main{grid-template-columns:minmax(0,1fr)!important;height:100vh}' });
    for (const [view] of VIEWS) {
      await page.evaluate((v) => {
        RackApp.ui.selected = null;
        RackApp.ui.mode = 'select';
        RackApp.ui.layers = { lan: true, power: true };
        if (v === '3d') window.RackView3D.refit(0.8);
        RackApp.setView(v);
        if (v !== '3d') window.RackView2D.fitView();
      }, view);
      if (view === '3d') {
        const ok = await page.evaluate(() => window.RackView3D.available());
        if (!ok) throw new Error('three.js を読めない（cdn.jsdelivr.net に届かない）ので、3D の絵を作れない');
        await page.waitForTimeout(1500);
      } else {
        await page.waitForTimeout(200);
        // 置いてある機器が全部、見える形で描かれているか（隠す指定が機器に当たっていないか）
        const seen = await page.evaluate(() => ({
          placed: RackApp.state.devices.filter((d) => window.RackModel.deviceBox(RackApp.state, d)).length,
          shown: [...document.querySelectorAll('#svg2d g.dev')].filter((g) => getComputedStyle(g).display !== 'none' && g.getBoundingClientRect().width > 0).length,
        }));
        if (seen.shown !== seen.placed) throw new Error(`${job.name} の ${view}: 置いてある機器 ${seen.placed} 台のうち、描けたのは ${seen.shown} 台`);
      }
      await page.locator('#stage').screenshot({ path: path.join(job.dir, `${view}.png`) });
    }
  }
  await browser.close();
  if (errors.length) throw new Error(`ページの中でエラー: ${errors.join(' / ')}`);
}

async function main() {
  const files = fs.readdirSync(LAYOUTS).filter((f) => f.endsWith('.json')).sort();
  const names = files.map((f) => f.replace(/\.json$/, '')).filter((n) => !only || n === only);
  fs.mkdirSync(OUT, { recursive: true });
  const jobs = [];
  const index = [];
  for (const name of names) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`レイアウトの名前は英数字と . _ - だけにする: ${name}.json`);
    const raw = fs.readFileSync(path.join(LAYOUTS, `${name}.json`), 'utf8');
    const state = loadLayout(raw);
    const dir = path.join(OUT, name);
    fs.mkdirSync(dir, { recursive: true });
    const { mesh, counts } = buildMesh(state);
    fs.writeFileSync(path.join(dir, `${name}.stl`), mesh.toBuffer(`homelab-rack ${name}`));
    jobs.push({ name, dir, json: JSON.stringify(state), state, counts });
    index.push({ name, title: state.title || name, counts, demo: !!state.demo });
    console.log(`${name}: STL（三角形 ${counts.triangles}）`);
  }
  if (!noPng && jobs.length) {
    await renderPngs(jobs);
    console.log(`絵: ${jobs.length} 件 × ${VIEWS.length} 枚`);
  }
  jobs.forEach((j) => fs.writeFileSync(path.join(j.dir, 'README.md'), readme(j.name, j.state, j.counts, !noPng || fs.existsSync(path.join(j.dir, '3d.png')))));
  if (!only) {
    // 消えたレイアウトの絵を片づける
    fs.readdirSync(OUT, { withFileTypes: true }).forEach((e) => {
      if (e.isDirectory() && !names.includes(e.name)) fs.rmSync(path.join(OUT, e.name), { recursive: true, force: true });
    });
    const lines = [GENERATED, '# ラック図（レイアウトごとの 3D と絵）', '', '`apps/rack/layouts/*.json` を push すると、GitHub Actions がここを作り直す。名前をクリックすると、絵と機器の一覧、3D（STL）へのリンクが出る。', ''];
    index.forEach((x) => {
      lines.push(`## [${md(x.title)}](${x.name}/)`, '', `\`${x.name}.json\`・ラック ${x.counts.racks}・機器 ${x.counts.devices} 台・ケーブル ${x.counts.cables} 本${x.demo ? '・**配置は例**' : ''}　[3D（STL）を開く](${x.name}/${x.name}.stl)`, '');
      if (fs.existsSync(path.join(OUT, x.name, '3d.png'))) lines.push(`[![${md(x.title)}](${x.name}/3d.png)](${x.name}/)`, '');
    });
    if (!index.length) lines.push('（レイアウトがまだ無い）', '');
    fs.writeFileSync(path.join(OUT, 'README.md'), lines.join('\n'));
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
