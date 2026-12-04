// GitHub で見るための書き出し（STL と README）の試験。node --test apps/rack/test/tools.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildMesh, loadLayout } = require('../tools/export_stl.js');

const nj = fs.readFileSync(path.join(__dirname, '../../../diagrams/network.json'), 'utf8');

test('STL: バイナリの形が正しく、床より下に潜らない。Z が上', () => {
  const state = loadLayout(nj);
  const { mesh, counts } = buildMesh(state);
  assert.equal(counts.devices, state.devices.filter((d) => d.placement).length);
  assert.equal(counts.cables, state.cables.length + state.powerCables.length);
  const buf = mesh.toBuffer('t');
  const n = buf.readUInt32LE(80);
  assert.equal(n, counts.triangles);
  assert.equal(buf.length, 84 + 50 * n);
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const z = buf.readFloatLE(84 + i * 50 + 12 + k * 12 + 8);
      zMin = Math.min(zMin, z);
      zMax = Math.max(zMax, z);
    }
  }
  assert.ok(zMin >= -6.01, `床の板の下端より下が無い: ${zMin}`);
  assert.ok(zMax >= 1700, `ラックの高さが Z に出る: ${zMax}`);
  assert.ok(buf.length < 10 * 1024 * 1024, 'GitHub で表示できる大きさ（10 MB 未満）');
});

test('STL: 箱の三角形は外向き（法線が箱の中心から外を向く）', () => {
  const { Mesh } = require('../tools/export_stl.js');
  const m = new Mesh();
  m.box(0, 0, 0, 10, 20, 30);
  assert.equal(m.tris.length, 12);
  const c = [5, 10, 15];
  m.tris.forEach(([a, b, d]) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const mid = [(a[0] + b[0] + d[0]) / 3 - c[0], (a[1] + b[1] + d[1]) / 3 - c[1], (a[2] + b[2] + d[2]) / 3 - c[2]];
    assert.ok(nrm[0] * mid[0] + nrm[1] * mid[1] + nrm[2] * mid[2] > 0);
  });
});

test('レイアウト: 置いてある JSON（apps/rack/layouts/*.json）はどれも読める', () => {
  const dir = path.join(__dirname, '../layouts');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  files.forEach((f) => {
    assert.match(f, /^[A-Za-z0-9._-]+\.json$/, `名前は英数字と . _ - だけ: ${f}`);
    const st = loadLayout(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(st.devices.length > 0, f);
  });
});

// ---------------------------------------------------------------- 保存するファイル名と push_layout.sh
const M = require('../model.js');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

test('ファイル名: rack-<名前>-<年月日>-<時分秒>.json。名前は英数字と _ -', () => {
  const d = new Date(2026, 9, 31, 14, 58, 7);
  assert.equal(M.layoutFileName('home', d), 'rack-home-20261031-145807.json');
  assert.equal(M.layoutFileName('my-lab_2', d), 'rack-my-lab_2-20261031-145807.json');
  assert.equal(M.layoutFileName('../x', d), null);
  assert.equal(M.layoutFileName('', d), null);
  assert.deepEqual(M.parseLayoutFileName('C:\\Users\\x\\Downloads\\rack-my-lab-20261031-145807.json'), { name: 'my-lab', ymd: '20261031', hms: '145807' });
  assert.equal(M.parseLayoutFileName('rack-home-20261031-145807 (1).json'), null);
  assert.match(M.layoutStamp(d).iso, /^2026-10-31T14:58:07[+-]\d\d:\d\d$/);
});

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv() });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function gitEnv(extra) {
  return { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', ...(extra || {}) };
}
function layoutJson(savedAt, extra) {
  return JSON.stringify({ schema: 'homelab-rack/2', title: 't', layoutName: 'home', savedAt, racks: [], devices: [], cables: [], powerCables: [], ...(extra || {}) }, null, 1) + '\n';
}

test('push_layout.sh: いちばん新しいレイアウトを取り込んで commit・push する。同じなら何もしない。古いものは --force が要る', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rackpush-'));
  const remote = path.join(tmp, 'remote.git');
  const work = path.join(tmp, 'work');
  const dl = path.join(tmp, 'dl');
  fs.mkdirSync(dl);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  git(tmp, 'init', '-q', '-b', 'main', work);
  fs.mkdirSync(path.join(work, 'apps/rack/tools'), { recursive: true });
  fs.mkdirSync(path.join(work, 'apps/rack/layouts'), { recursive: true });
  fs.mkdirSync(path.join(work, '.githooks'));
  fs.copyFileSync(path.join(__dirname, '../tools/push_layout.sh'), path.join(work, 'apps/rack/tools/push_layout.sh'));
  fs.copyFileSync(path.join(__dirname, '../../../.githooks/pre-commit'), path.join(work, '.githooks/pre-commit'));
  fs.writeFileSync(path.join(work, 'apps/rack/layouts/README.md'), 'x\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'init');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '-q', '-u', 'origin', 'main');
  // 関係ない変更（コミットに入れないもの）
  fs.writeFileSync(path.join(work, 'apps/rack/layouts/README.md'), 'changed\n');
  fs.writeFileSync(path.join(dl, 'rack-home-20261031-120000.json'), layoutJson('2026-10-31T12:00:00+09:00'));
  fs.writeFileSync(path.join(dl, 'rack-home-20261031-130000.json'), layoutJson('2026-10-31T13:00:00+09:00'));
  fs.writeFileSync(path.join(dl, 'rack-home-20261031-125959 (1).json'), layoutJson('2026-10-31T14:00:00+09:00'));
  const run = (...args) => spawnSync('bash', [path.join(work, 'apps/rack/tools/push_layout.sh'), '--no-wait', ...args], { cwd: work, encoding: 'utf8', env: gitEnv({ RACK_DOWNLOADS: dl }) });

  let r = run();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /rack-home-20261031-130000\.json/);
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'ラック図: home の配置を更新（2026-10-31 13:00:00 に保存）');
  assert.equal(git(remote, 'show', 'main:apps/rack/layouts/home.json'), layoutJson('2026-10-31T13:00:00+09:00').trim());
  assert.deepEqual(git(remote, 'show', '--name-only', '--format=', 'main').split('\n'), ['apps/rack/layouts/home.json'], 'ほかの変更はコミットに入れない');
  assert.equal(fs.readFileSync(path.join(work, 'apps/rack/layouts/README.md'), 'utf8'), 'changed\n', '手元の変更は残す');

  r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /同じ内容/);
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '2');

  r = run(path.join(dl, 'rack-home-20261031-120000.json'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /のほうが新しい/);
  r = run('--force', path.join(dl, 'rack-home-20261031-120000.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '3');

  fs.writeFileSync(path.join(dl, 'rack-bad-20261031-150000.json'), '{"schema": "other"}\n');
  r = run(path.join(dl, 'rack-bad-20261031-150000.json'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /homelab-rack\/2/);
  // 認証情報らしいものが入っていたら止まる
  fs.writeFileSync(path.join(dl, 'rack-home-20261031-160000.json'), layoutJson('2026-10-31T16:00:00+09:00', { note: ['tsk', 'ey-auth-abcdef123456'].join('') }));
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /認証情報の検査/);
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '3');
  r = run('--dry-run', path.join(dl, 'rack-home-20261031-130000.json'));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /dry-run/);
});

test('STL のケーブル: 自動の経路をなめらかにしても、輪や尖りで大きくはみ出さない（タップ → RTX1210 など全部）', () => {
  const { roundCorners, cableLine } = require('../tools/export_stl.js');
  const state = loadLayout(nj);
  // 柱・棚の縁の経路も混ぜる
  state.powerCables.forEach((c, i) => { if (i % 2) c.route = { mode: 'post' }; });
  state.powerCables.concat(state.cables).forEach((c) => {
    const kind = c.from ? 'power' : 'lan';
    const pts = M.cablePath(state, c, kind).map((p) => [p.x, p.y, p.z]);
    const line = cableLine(state, c, kind, undefined, 3.5);
    // STL に書く線は、経路の点の囲み（各軸の最小・最大）から 25 mm 以上はみ出さない
    // （前の一様な Catmull-Rom では、面から出した短い区間のあとで 130 mm ほど飛び出して輪になっていた）
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(...pts.map((p) => p[k]));
      const hi = Math.max(...pts.map((p) => p[k]));
      line.forEach((p) => assert.ok(p[k] >= lo - 25 && p[k] <= hi + 25, `${c.id} 軸 ${'xyz'[k]}: ${p[k].toFixed(1)} が ${lo.toFixed(1)}〜${hi.toFixed(1)} の外`));
    }
    assert.ok(Math.hypot(...line[0].map((v, k) => v - pts[0][k])) < 4, '始まりはポート');
    assert.ok(Math.hypot(...line[line.length - 1].map((v, k) => v - pts[pts.length - 1][k])) < 4, '終わりはポート');
  });
  // 角を丸めても端は同じ
  const r = roundCorners([[0, 0, 0], [100, 0, 0], [100, 100, 0]], 25);
  assert.deepEqual(r[0], [0, 0, 0]);
  assert.deepEqual(r[r.length - 1], [100, 100, 0]);
  assert.ok(r.every((p) => p[0] <= 100.01 && p[1] >= -0.01), '角の内側を通る');
});

test('STL のケーブル: 1 本の続いた管（断面の数 × 区間 × 2 ＋ 両端のふた）', () => {
  const { Mesh } = require('../tools/export_stl.js');
  const m = new Mesh();
  m.tube([[0, 0, 0], [100, 0, 0], [200, 50, 0], [300, 50, 80]], 3.5, 8);
  assert.equal(m.tris.length, 8 * 3 * 2 + 8 * 2);
});
