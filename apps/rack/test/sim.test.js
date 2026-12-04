// シミュレーションの試験（node --test apps/rack/test/）
// diagrams/network.json（架空の見本）を取り込んで、見本に書いた通りの結果になるかを見る
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Sim = require('../sim.js');
const Model = require('../model.js');

const nj = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../diagrams/network.json'), 'utf8'));
function lab() {
  const st = Model.fromNetworkJson(nj);
  Model.autoPlace(st);
  return st;
}
const key = (st, ctx, label) => {
  const e = ctx.endpoints.find((x) => x.label.startsWith(label) || x.key === label);
  assert.ok(e, `端点 ${label} が無い: ${ctx.endpoints.map((x) => x.label).join(' / ')}`);
  return e.key;
};

test('IP の計算', () => {
  assert.equal(Sim.ipStr(Sim.parseIp('172.16.20.102')), '172.16.20.102');
  const c = Sim.parseCidr('172.16.30.10/24');
  assert.equal(c.cidr, '172.16.30.0/24');
  assert.ok(Sim.inNet(Sim.parseIp('172.16.30.200'), c));
  assert.ok(!Sim.inNet(Sim.parseIp('192.168.3.1'), c));
  assert.equal(Sim.parseCidr('*').prefix, 0);
  assert.equal(Sim.parseIp('300.1.1.1'), null);
});

test('取り込み: 機器・ゲスト・配線', () => {
  const st = lab();
  const ids = st.devices.map((d) => d.id).sort();
  for (const id of ['rt1', 'sw1', 'pve1', 'nas1', 'upstream', 'ap', 'pc01']) assert.ok(ids.includes(id), id);
  const pve = st.devices.find((d) => d.id === 'pve1');
  // 見本のゲスト: VM 100 / 150 と LXC 101 – 103
  assert.equal(pve.net.guests.length, 5);
  const known = st.cables.filter((c) => !c.assumed).map((c) => `${c.a.dev}:${c.a.port}-${c.b.dev}:${c.b.port}`);
  assert.ok(known.includes('pve1:nic0-rt1:port2'));
  assert.ok(known.includes('pve1:nic1-rt1:port4'));
  assert.ok(known.includes('nas1:nic0-rt1:port3'));
  assert.ok(known.includes('upstream:lan-rt1:wan'));
  const sw = st.cables.find((c) => c.a.dev === 'sw1');
  assert.ok(!sw.assumed, 'スイッチの上流は台帳どおりの配線');
  assert.equal(sw.b.port, 'port1');
  assert.deepEqual(Model.autoPlace(lab()), []);
});

test('リンク: WAN と port3 は 1G', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const lk = (a, p) => ctx.links.find((l) => {
    const c = st.cables.find((x) => x.id === l.id);
    return (c.a.dev === a && c.a.port === p) || (c.b.dev === a && c.b.port === p);
  });
  assert.equal(lk('upstream', 'lan').speed, 1000);
  assert.equal(lk('nas1', 'nic0').speed, 1000);
  assert.ok(ctx.links.every((l) => l.up), ctx.links.filter((l) => !l.up).map((l) => l.reason).join(' / '));
});

test('IoT → サーバはフィルタ 300010 で止まる（広い pass より前にある）', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '172.16.20.10', { proto: 'tcp', port: 8006 });
  assert.equal(t.ok, false);
  assert.match(t.reason, /300010/);
  const t2 = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '172.16.20.30', { proto: 'tcp', port: 445 });
  assert.equal(t2.ok, false);
});

test('IoT → 家庭は 300020 で止まる（300005 は戻りの通信だけ）', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '172.16.10.120', { proto: 'tcp', port: 22 });
  assert.equal(t.ok, false);
  assert.match(t.reason, /300020/);
});

test('IoT → インターネットとルータ自身（DNS）は 300030 で通る', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '1.1.1.1', { proto: 'tcp', port: 443 });
  assert.equal(t.ok, true, t.reason);
  const dns = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '172.16.30.1', { proto: 'udp', port: 53 });
  assert.equal(dns.ok, true, dns.reason);
});

test('広い pass を先に並べると IoT → サーバが通ってしまう（確認にも出る）', () => {
  const st = lab();
  const rtx = st.devices.find((d) => d.id === 'rt1');
  const set = rtx.net.filters.find((s) => s.iface === 'vlan30');
  set.rules.find((r) => r.id === '300030').order = 2;
  set.rules.find((r) => r.id === '300010').order = 4;
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'homeassistant'), '172.16.20.10', { proto: 'tcp', port: 8006 });
  assert.equal(t.ok, false, 'ここは pve-firewall で止まる（IoT は management に入っていない）');
  assert.match(t.reason, /ファイアウォール/);
  assert.ok(ctx.checks.some((c) => c.level === 'error' && /300010/.test(c.text)), '広い pass が先にある警告');
});

test('pve-firewall: 家庭から 8006 は届く、同じ区画の nas1 からは届かない（9100 は届く）', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const ok = Sim.trace(st, ctx, key(st, ctx, 'PC-01'), '172.16.20.10', { proto: 'tcp', port: 8006 });
  assert.equal(ok.ok, true, ok.reason);
  const ng = Sim.trace(st, ctx, key(st, ctx, 'nas1'), '172.16.20.10', { proto: 'tcp', port: 8006 });
  assert.equal(ng.ok, false);
  const exp = Sim.trace(st, ctx, key(st, ctx, 'nas1'), '172.16.20.10', { proto: 'tcp', port: 9100 });
  assert.equal(exp.ok, true, exp.reason);
});

test('vmbr9 のゲストは NAT でインターネットへ出られる。家庭から 10.99.0.x へは経路がない', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const out = Sim.trace(st, ctx, key(st, ctx, 'sandbox'), '1.1.1.1', { proto: 'tcp', port: 443 });
  assert.equal(out.ok, true, out.reason);
  const inb = Sim.trace(st, ctx, key(st, ctx, 'PC-01'), '10.99.0.50', { proto: 'tcp', port: 443 });
  assert.equal(inb.ok, false);
});

test('停止中のゲストには届かない', () => {
  const st = lab();
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'wiki'), '172.16.20.13', {});
  assert.equal(t.ok, false);
  assert.match(t.reason, /止まっている/);
});

test('故障: port2 のケーブルを抜くと pve1 の管理面に届かない', () => {
  const st = lab();
  st.cables.find((c) => c.a.dev === 'pve1' && c.a.port === 'nic0').failed = true;
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, key(st, ctx, 'PC-01'), '172.16.20.10', { proto: 'tcp', port: 8006 });
  assert.equal(t.ok, false);
});

test('停電: UPS が無いので全部止まる。UPS に載せた機器は動く', () => {
  const st = lab();
  let ctx = Sim.run(st, { outage: true });
  assert.ok(st.devices.every((d) => !ctx.power.up.get(d.id)));
  const ups = Model.makeDevice('ups', { id: 'ups1', name: 'UPS（例）' });
  st.devices.push(ups);
  const rt = st.devices.find((d) => d.id === 'rt1');
  rt.power.watts = 14.5; // 汎用のルータは消費電力が未入力なので、試験のために決める
  rt.power.feed = 'ups1';
  ctx = Sim.run(st, { outage: true });
  assert.equal(ctx.power.up.get('rt1'), true);
  assert.equal(ctx.power.up.get('pve1'), false);
  assert.equal(ctx.power.ups.get('ups1').runtimeMin, Math.round((100 / 14.5) * 60));
});

test('ケーブル: Cat5e では 10G に届かない。長すぎるとリンクしない', () => {
  const st = Model.emptyState();
  const a = Model.makeDevice('server1u', { id: 'a' });
  const b = Model.makeDevice('sw10gt_8', { id: 'b' });
  a.ports[0].speed = 10000;
  st.devices.push(a, b);
  st.cables.push({ id: 'c1', a: { dev: 'a', port: a.ports[0].id }, b: { dev: 'b', port: '1' }, kind: 'cat5e', length_m: 3 });
  let ctx = Sim.run(st);
  assert.equal(ctx.links[0].speed, 5000);
  assert.ok(ctx.links[0].downshift);
  st.cables[0].kind = 'cat6';
  st.cables[0].length_m = 70;
  ctx = Sim.run(st);
  assert.equal(ctx.links[0].speed, 5000);
  st.cables[0].length_m = 120;
  ctx = Sim.run(st);
  assert.equal(ctx.links[0].up, false);
});

test('確認: IP の重複・L2 のループ・1 ポートに 2 本', () => {
  const st = lab();
  const pbs = st.devices.find((d) => d.id === 'nas1');
  pbs.net.ifaces[0].ip = '172.16.20.10/24';
  const sw = st.devices.find((d) => d.id === 'sw1');
  const rtxFree = st.devices.find((d) => d.id === 'rt1').ports.find((p) => p.id === 'port1');
  st.cables.push({ id: 'loop', a: { dev: 'sw1', port: '5' }, b: { dev: 'rt1', port: rtxFree.id }, kind: 'cat6', length_m: 1 });
  st.cables.push({ id: 'dup', a: { dev: 'sw1', port: '5' }, b: { dev: 'sw1', port: '4' }, kind: 'cat6', length_m: 1 });
  const ctx = Sim.run(st);
  const texts = ctx.checks.map((c) => c.text).join('\n');
  assert.match(texts, /IP の重複: 172\.16\.20\.10/);
  assert.match(texts, /L2 のループ/);
  assert.match(texts, /5 に 2 本/);
  void sw;
});

test('置き場所の確認: 棚の高さ・重なり・U の範囲', () => {
  const st = lab();
  const rack = st.racks[0];
  const tower = st.devices.find((d) => d.id === 'pve1');
  const top = rack.shelves[rack.shelves.length - 1];
  const rtx = st.devices.find((d) => d.id === 'rt1');
  assert.match(Model.canPlace(st, tower, { ...rtx.placement }), /重なる/);
  const tall = { ...tower, id: 'tall', size: { ...tower.size, h: 700 } };
  assert.match(Model.canPlace(st, tall, { rack: rack.id, shelf: rack.shelves[0].id, x_mm: 500 }), /に当たる/);
  const r19 = Model.makeRack('u19', { id: 'r19', units: 4 });
  st.racks.push(r19);
  const s2 = Model.makeDevice('server2u', { id: 's2' });
  st.devices.push(s2);
  assert.equal(Model.canPlace(st, s2, { rack: 'r19', u: 3 }), '');
  assert.match(Model.canPlace(st, s2, { rack: 'r19', u: 4 }), /収まらない/);
  assert.match(Model.canPlace(st, tower, { rack: 'r19', u: 1 }), /ラックマウントの型ではない/);
  void top;
});

test('pve1: デスクトップ PC の形・NIC 2 つ・拡張スロット 1 つ・BMC なし（network.json の hw）', () => {
  const st = lab();
  const d = st.devices.find((x) => x.id === 'pve1');
  assert.equal(d.type, 'pc', 'hw.form で形を選べる');
  assert.equal(st.devices.find((x) => x.id === 'nas1').type, 'nas');
  assert.deepEqual(d.ports.map((x) => x.id), ['nic0', 'nic1']);
  assert.ok(!d.ports.find((x) => x.id === 'bmc'), 'BMC は無い');
  assert.equal(d.slots.length, 1);
  assert.ok(d.slots.every((x) => !x.card));
  const sw = st.devices.find((x) => x.id === 'sw1');
  assert.equal(sw.type, 'switch');
  assert.equal(sw.spec.poe, false, '名前に PoE が無ければ PoE なし');
  assert.equal(sw.ports.length, 5, '台帳のポートの数（portCount）');
});

test('19 インチラック: 底にタワー、棚板にミニ PC。棚板の U にはラックマウントを付けられない', () => {
  const st = Model.emptyState();
  const r = Model.makeRack('u19', { id: 'r', units: 20 });
  r.shelves.push({ id: 'sh1', u: 14 });
  st.racks.push(r);
  const tower = Model.makeDevice('tower', { id: 't' });
  const mini = Model.makeDevice('minipc', { id: 'm' });
  const sw = Model.makeDevice('sw1u_24', { id: 'sw' });
  st.devices.push(tower, mini, sw);
  assert.equal(Model.canPlace(st, tower, { rack: 'r', shelf: 'floor', x_mm: 0 }), '');
  tower.placement = { rack: 'r', shelf: 'floor', x_mm: 0 };
  assert.match(Model.canPlace(st, sw, { rack: 'r', u: 2 }), /重なる/, 'タワーの上の U は使えない');
  assert.equal(Model.canPlace(st, sw, { rack: 'r', u: 12 }), '');
  assert.match(Model.canPlace(st, sw, { rack: 'r', u: 14 }), /棚板に当たる/);
  assert.equal(Model.canPlace(st, mini, { rack: 'r', shelf: 'sh1', x_mm: 10 }), '');
  assert.match(Model.canPlace(st, mini, { rack: 'r', u: 1 }), /ラックマウントの型ではない/);
});

test('電源: 壁 → タップ → 機器。停電で止まり、UPS を挟むと電池で動く', () => {
  const st = Model.emptyState();
  const wall = Model.makeDevice('outlet2', { id: 'wall' });
  const tap = Model.makeDevice('tap6', { id: 'tap' });
  const ups = Model.makeDevice('ups', { id: 'ups' });
  const a = Model.makeDevice('minipc', { id: 'a' });
  const b = Model.makeDevice('minipc', { id: 'b' });
  a.power.watts = 30;
  b.power.watts = 20;
  st.devices.push(wall, tap, ups, a, b);
  st.powerCables = [
    { id: 'p1', from: { dev: 'wall', socket: '1' }, to: { dev: 'tap', inlet: 'plug' } },
    { id: 'p2', from: { dev: 'tap', socket: '1' }, to: { dev: 'a', inlet: 'DC' } },
    { id: 'p3', from: { dev: 'wall', socket: '2' }, to: { dev: 'ups', inlet: 'plug' } },
    { id: 'p4', from: { dev: 'ups', socket: '1' }, to: { dev: 'b', inlet: 'DC' } },
  ];
  let ctx = Sim.run(st);
  assert.equal(ctx.power.up.get('a'), true);
  assert.equal(ctx.power.sources.get('tap').load, 30);
  assert.equal(ctx.power.sources.get('wall').load, 50);
  ctx = Sim.run(st, { outage: true });
  assert.equal(ctx.power.up.get('a'), false);
  assert.match(ctx.power.why.get('a'), /止まっている/);
  assert.equal(ctx.power.up.get('b'), true, 'UPS の電池で動く');
  assert.equal(ctx.power.ups.get('ups').runtimeMin, Math.round((100 / 20) * 60));
  // タップのプラグを抜く
  st.powerCables[0].failed = true;
  ctx = Sim.run(st);
  assert.equal(ctx.power.up.get('a'), false);
  // 過負荷
  st.powerCables[0].failed = false;
  a.power.watts = 1600;
  ctx = Sim.run(st);
  assert.ok(ctx.checks.some((c) => c.level === 'error' && /上限を超える/.test(c.text)));
  // UPS の過負荷は出力が止まる
  b.power.watts = 900;
  ctx = Sim.run(st);
  assert.equal(ctx.power.up.get('b'), false);
});

test('電源の配線が無い機器は、壁から給電しているとみなす（確認に出る）', () => {
  const st = Model.emptyState();
  st.devices.push(Model.makeDevice('minipc', { id: 'a' }));
  const ctx = Sim.run(st);
  assert.equal(ctx.power.up.get('a'), true);
  assert.ok(ctx.checks.some((c) => /電源の配線が未入力/.test(c.text)));
});

test('パッチパネルは前と後ろの同じ番号がつながる', () => {
  const st = Model.emptyState();
  const pp = Model.makeDevice('patch24', { id: 'pp' });
  const a = Model.makeDevice('minipc', { id: 'a' });
  const b = Model.makeDevice('minipc', { id: 'b' });
  a.net.ifaces = [{ name: 'eth0', port: 'eth0', ip: '192.0.2.1/24' }];
  b.net.ifaces = [{ name: 'eth0', port: 'eth0', ip: '192.0.2.2/24' }];
  st.devices.push(pp, a, b);
  st.cables.push({ id: 'c1', a: { dev: 'a', port: 'eth0' }, b: { dev: 'pp', port: 'f3' }, kind: 'cat6', length_m: 1 });
  st.cables.push({ id: 'c2', a: { dev: 'pp', port: 'r3' }, b: { dev: 'b', port: 'eth0' }, kind: 'cat6', length_m: 1 });
  const ctx = Sim.run(st);
  const t = Sim.trace(st, ctx, 'a:eth0', '192.0.2.2', {});
  assert.equal(t.ok, true, t.reason);
  st.cables[1].b = { dev: 'b', port: 'eth0' };
  st.cables[1].a = { dev: 'pp', port: 'r4' };
  assert.equal(Sim.trace(st, Sim.run(st), 'a:eth0', '192.0.2.2', {}).ok, false);
});

test('SFP: DAC なら 10G。LAN ケーブルは差せない。RJ45 モジュールを挿せば LAN ケーブルでつながる', () => {
  const st = Model.emptyState();
  const s1 = Model.makeDevice('swsfp_8', { id: 's1' });
  const s2 = Model.makeDevice('swsfp_8', { id: 's2' });
  st.devices.push(s1, s2);
  st.cables.push({ id: 'c', a: { dev: 's1', port: '1' }, b: { dev: 's2', port: '1' }, kind: 'dac', length_m: 1 });
  let ctx = Sim.run(st);
  assert.equal(ctx.links[0].speed, 10000);
  st.cables[0].kind = 'cat6';
  ctx = Sim.run(st);
  assert.equal(ctx.links[0].up, false);
  assert.match(ctx.links[0].reason, /RJ45 モジュール/);
  s1.ports[0].module = 'rj45';
  s2.ports[0].module = 'rj45';
  ctx = Sim.run(st);
  assert.equal(ctx.links[0].up, true);
});

test('拡張カード（NIC）を挿すとポートが増え、抜くと消える', () => {
  const d = Model.makeDevice('tower');
  const before = d.ports.length;
  const added = Model.insertCard(d, 'slot1', 'nicsfp2');
  assert.equal(added.length, 2);
  assert.equal(d.ports.length, before + 2);
  assert.ok(d.ports.every((p) => p.on));
  assert.equal(d.slots.find((s) => s.id === 'slot1').card.type, 'nicsfp2');
  const lay = Model.portLayout(d);
  assert.ok(lay.get('slot1p1').y_mm > 200, 'カードのポートはスロットの金具の上');
  assert.deepEqual(Model.removeCard(d, 'slot1'), ['slot1p1', 'slot1p2']);
  assert.equal(d.ports.length, before);
});

test('ケーブルの経路: 自動・柱・棚の縁・手で決める', () => {
  const st = lab();
  const c = st.cables.find((x) => x.a.dev === 'pve1' && x.a.port === 'nic0');
  for (const mode of ['auto', 'post', 'shelf']) {
    c.route = { mode };
    const pts = Model.cablePath(st, c, 'lan');
    assert.ok(pts && pts.length >= 4, mode);
  }
  c.route = { mode: 'manual', points: [{ x: 100, y: 500, z: 300 }, { x: 120, y: 900, z: 300 }] };
  const pts = Model.cablePath(st, c, 'lan');
  assert.deepEqual(pts.slice(2, 4).map((p) => p.y), [500, 900]);
  assert.ok(Model.estimateLength(st, c, 'lan') >= 1);
});

test('v1 で保存した JSON を読み込める（電源の口と電源ケーブルの欄を足す）', () => {
  const v1 = { schema: 'homelab-rack/1', title: 't', racks: [{ id: 'r', kind: 'u19', units: 4, width_mm: 600, depth_mm: 600 }], devices: [{ id: 'a', name: 'a', type: 'switch1u', size: { w: 440, d: 200, h: 44 }, u: 1, ports: [{ id: 'p1', media: 'rj45', speed: 1000, face: 'front' }], power: { watts: 10, feed: 'wall', on: true }, net: { role: 'switch' }, placement: { rack: 'r', u: 1 } }], cables: [], circuits: [] };
  const v = Model.validate(v1);
  assert.deepEqual(v.errors, []);
  assert.equal(v.state.schema, 'homelab-rack/2');
  assert.equal(v.state.devices[0].type, 'switch');
  assert.deepEqual([v.state.devices[0].spec.form, v.state.devices[0].spec.rj45], ['1u', 16]);
  assert.equal(v.state.devices[0].power.inlets.length, 1);
  assert.deepEqual(v.state.racks[0].shelves, []);
  assert.ok(Sim.run(v.state).power.up.get('a'));
});

test('書き出した JSON を読み戻せる', () => {
  const st = lab();
  const back = Model.validate(JSON.parse(JSON.stringify(st)));
  assert.deepEqual(back.errors, []);
  const conv = Model.validate(nj);
  assert.ok(conv.converted);
});

// ---------------------------------------------------------------- 改修 2（側面図・奥行・構成・ポートの置き場所・スロット・VLAN）
function labPower() {
  const st = Model.fromNetworkJson(nj);
  st.racks = [Model.makeRack('shelf', { id: 'rack1' })];
  Model.addExamplePower(st);
  Model.autoPlace(st);
  return st;
}

test('経路の既定は「柱に沿わせる」（route の無いケーブル）', () => {
  const st = lab();
  const c = st.cables[0];
  delete c.route;
  assert.equal(Model.routeMode(c), 'post');
  c.route = {};
  assert.equal(Model.routeMode(c), 'post');
  assert.deepEqual(Model.cablePath(st, c, 'lan'), Model.cablePath(st, { ...c, route: { mode: 'post' } }, 'lan'));
  c.route = { mode: 'auto' };
  assert.equal(Model.routeMode(c), 'auto');
});

test('経路: 柱に沿わせても、前の柱 → 後ろの柱 → 機器の背面、と折り返さない（前のタップ → ルータ の背面の電源の口）', () => {
  const st = labPower();
  const c = st.powerCables.find((x) => x.to.dev === 'rt1');
  for (const mode of ['post', 'shelf']) {
    c.route = { mode };
    const pts = Model.cablePath(st, c, 'power');
    const a = pts[1];
    const b = pts[pts.length - 2];
    const zs = pts.map((p) => p.z);
    assert.ok(Math.min(...zs) >= Math.min(a.z, b.z) - 1, `${mode}: 後ろへ行きすぎない ${JSON.stringify(zs)}`);
    assert.ok(Math.max(...zs) <= Math.max(a.z, b.z) + 1, `${mode}: 前へ行きすぎない`);
  }
  // 柱を決め打ち（後ろ・右）にすると、その柱の Z を通る
  c.route = { mode: 'post', post: 'rr' };
  const pts = Model.cablePath(st, c, 'power');
  assert.ok(pts.some((p) => p.z < -250), '後ろの柱を通る');
});

test('奥行: 前後に重ねて置ける。奥行の範囲からはみ出すと置けない', () => {
  const st = Model.emptyState();
  const r = Model.makeRack('shelf', { id: 'r', depth_mm: 610 });
  st.racks.push(r);
  const a = Model.makeDevice('minipc', { id: 'a' });
  const b = Model.makeDevice('minipc', { id: 'b' });
  st.devices.push(a, b);
  a.placement = { rack: 'r', shelf: 's2', x_mm: 0 };
  assert.match(Model.canPlace(st, b, { rack: 'r', shelf: 's2', x_mm: 0 }), /重なる/);
  assert.equal(Model.canPlace(st, b, { rack: 'r', shelf: 's2', x_mm: 0, z_mm: 300 }), '', '後ろに重ねて置ける');
  assert.match(Model.canPlace(st, b, { rack: 'r', shelf: 's2', x_mm: 0, z_mm: 500 }), /奥行の範囲/);
  b.placement = { rack: 'r', shelf: 's2', x_mm: 0, z_mm: 300 };
  const ba = Model.deviceBox(st, a);
  const bb = Model.deviceBox(st, b);
  assert.ok(bb.zMax < ba.zMin, 'b は a の後ろ');
  assert.equal(Model.depthInfo(st, b).z, 300);
  // U: 後ろのレールに短い機器を付けると、前の機器と同じ U に付く
  const r19 = Model.makeRack('u19', { id: 'r19', units: 4, depth_mm: 800 });
  st.racks.push(r19);
  const s1 = Model.makeDevice('switch', { id: 's1', spec: { form: '1u', rj45: 24 } });
  const s2 = Model.makeDevice('switch', { id: 's2', spec: { form: '1u', rj45: 24 } });
  st.devices.push(s1, s2);
  s1.placement = { rack: 'r19', u: 2 };
  const rear = Model.depthInfo(st, s2, { rack: 'r19', u: 2 });
  assert.equal(Model.canPlace(st, s2, { rack: 'r19', u: 2, z_mm: rear.inner - rear.d }), '');
  // 自動で並べると、前が埋まっていれば後ろに置く
  const st2 = Model.emptyState();
  st2.racks.push(Model.makeRack('u19', { id: 'x', units: 1, depth_mm: 800 }));
  const f = Model.makeDevice('switch', { id: 'f', spec: { form: '1u' } });
  const g = Model.makeDevice('switch', { id: 'g', spec: { form: '1u' } });
  st2.devices.push(f, g);
  assert.deepEqual(Model.autoPlace(st2), []);
  assert.ok(Model.depthInfo(st2, g).z > 0, '2 台目は後ろのレール');
});

test('構成: スイッチのポートの数を変えると作り直し、消えたポートを返す。名前を変えたポートは残る', () => {
  const d = Model.makeDevice('switch', { spec: { form: 'desk', rj45: 8 } });
  assert.equal(d.ports.length, 8);
  d.ports[0].id = 'uplink';
  const gone = Model.applySpec(d, { rj45: 5, sfp: 2 });
  assert.deepEqual(gone.ports, ['6', '7', '8']);
  assert.deepEqual(d.ports.map((p) => p.id), ['uplink', '2', '3', '4', '5', '6', '7']);
  assert.equal(d.ports.filter((p) => p.media === 'sfp').length, 2);
  const g2 = Model.applySpec(d, { form: '1u' });
  assert.equal(d.u, 1);
  assert.equal(d.size.w, 440);
  assert.deepEqual(g2.ports, []);
  // pve1: NIC の名前（nic0 / nic1）は、NIC の数を変えても残る
  const st = lab();
  const pve = st.devices.find((x) => x.id === 'pve1');
  const g3 = Model.applySpec(pve, { nics: 3 });
  assert.deepEqual(g3.ports, []);
  assert.deepEqual(pve.ports.filter((p) => p.id !== 'bmc').map((p) => p.id), ['nic0', 'nic1', 'eth2']);
});

test('構成: RJ45 12＋SFP 4 のあとに RJ45 を増やすと、SFP は末尾の番号に付け直され、ポートの数が合う', () => {
  const d = Model.makeDevice('switch', { spec: { form: '1u', rj45: 12, sfp: 4 } });
  assert.deepEqual(d.ports.filter((p) => p.media === 'sfp').map((p) => p.id), ['13', '14', '15', '16']);
  const g = Model.applySpec(d, { rj45: 16 });
  assert.equal(d.ports.length, 20);
  assert.equal(new Set(d.ports.map((p) => p.id)).size, 20, 'ポートの名前がぶつからない');
  assert.deepEqual(d.ports.filter((p) => p.media === 'rj45').map((p) => p.id), Array.from({ length: 16 }, (_, i) => String(i + 1)));
  assert.deepEqual(d.ports.filter((p) => p.media === 'sfp').map((p) => [p.id, p.label]), [['17', '17'], ['18', '18'], ['19', '19'], ['20', '20']]);
  assert.deepEqual(g.ports, []);
  assert.deepEqual(g.renamed, { 13: '17', 14: '18', 15: '19', 16: '20' });
  // 減らすと戻る。消えた RJ45 13〜16 と、付け直された SFP の名前は別に返る
  const g2 = Model.applySpec(d, { rj45: 12 });
  assert.deepEqual(g2.ports, ['13', '14', '15', '16']);
  assert.deepEqual(g2.renamed, { 17: '13', 18: '14', 19: '15', 20: '16' });
  // 名前を変えた SFP は名前を残し、型の名前とぶつかれば型のほうをずらす
  d.ports.find((p) => p.id === '13').id = 'up1';
  d.ports.find((p) => p.id === '1').id = '15';
  Model.applySpec(d, { rj45: 16 });
  const ids = d.ports.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('up1') && ids.includes('15') && ids.includes('15-2'));
});

test('ポートの置き場所: 手で足したポートは I/O の範囲の空きに並び、重ならない', () => {
  const d = Model.makeDevice('tower');
  for (let i = 0; i < 8; i++) d.ports.push({ id: `m${i}`, media: i % 3 === 0 ? 'sfp' : 'rj45', speed: 1000, face: 'rear', on: 'onboard', manual: true });
  const lay = Model.portLayout(d);
  const area = d.ioAreas.rear;
  const pos = d.ports.filter((p) => p.face === 'rear' && p.on === 'onboard').map((p) => lay.get(p.id));
  pos.forEach((p) => {
    assert.ok(p.x_mm >= area.x && p.x_mm <= area.x + area.w && p.y_mm >= area.y && p.y_mm <= area.y + area.h, `範囲の中 ${JSON.stringify(p)}`);
  });
  for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
    assert.ok(Math.abs(pos[i].x_mm - pos[j].x_mm) >= 13.9 || Math.abs(pos[i].y_mm - pos[j].y_mm) >= 10.9, `重ならない ${i} ${j}`);
  }
  // 面の座標 ⇔ 世界の座標
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'r' }));
  d.placement = { rack: 'r', shelf: 's1', x_mm: 100, flip: true };
  st.devices.push(d);
  const b = Model.deviceBox(st, d);
  const w = Model.faceToWorld(b, 'rear', 40, 300, d);
  assert.deepEqual(Model.worldToFace(b, 'rear', w.x, w.y, d), { x_mm: 40, y_mm: 300 });
});

test('拡張スロット: 数と高さ（フルハイト・ロープロファイル）を構成で決める。入らない分は知らせる', () => {
  const pc = Model.makeDevice('pc', { spec: { slots: 5, slotHeight: 'low' } });
  assert.equal(pc.slots.length, 5);
  assert.ok(pc.slots.every((s) => s.w_mm === 80 && s.height === 'low'));
  Model.insertCard(pc, 'slot2', 'nic1g4');
  const lay = Model.portLayout(pc);
  const s2 = pc.slots[1];
  pc.ports.filter((p) => p.on === 'slot2').forEach((p) => {
    const l = lay.get(p.id);
    assert.ok(l.x_mm + 5.5 <= s2.x_mm + s2.w_mm, 'ロープロファイルの金具に 4 ポートが収まる');
  });
  Model.applySpec(pc, { slotHeight: 'full' });
  assert.ok(pc.slots.every((s) => s.w_mm === 120));
  assert.equal(pc.slots[1].card.type, 'nic1g4', 'カードは挿したまま');
  const s1u = Model.makeDevice('rackserver', { spec: { u: 1, slots: 6, slotHeight: 'full' } });
  assert.ok(s1u.slots.length < 6);
  assert.match(s1u.specNote, /入らない/);
  const s2u = Model.makeDevice('rackserver', { spec: { u: 2, slots: 3, slotHeight: 'full' } });
  assert.equal(s2u.slots.length, 3);
  assert.equal(s2u.u, 2);
});

test('機器を足す: 取り込み用の型は出さない。取り込みは台帳の台数だけ。消したものは台帳から戻せる', () => {
  const kinds = Model.ADD_KINDS.flatMap(([, , ks]) => ks);
  assert.ok(!kinds.some((k) => Model.CATALOG[k].real || Model.CATALOG[k].hidden));
  assert.ok(kinds.length <= 14);
  const st = lab();
  assert.equal(st.devices.filter((d) => d.type === 'router').length, 1);
  assert.equal(st.devices.filter((d) => d.type === 'switch').length, 1);
  st.devices = st.devices.filter((d) => d.id !== 'rt1');
  assert.deepEqual(Model.ledgerMissing(st, nj).map((d) => d.id), ['rt1']);
});

test('古い型の名前で保存したもの: 新しい型と構成にする。台帳の名前に変えたポートも構成の変更で残る', () => {
  const old = JSON.parse(JSON.stringify(lab()));
  const pve = old.devices.find((d) => d.id === 'pve1');
  pve.ports.forEach((p) => delete p.key);
  delete pve.spec;
  old.devices.push({ id: 'oldsw', name: 'old', type: 'sw1u_24', size: { w: 440, d: 250, h: 44 }, u: 1, ports: [{ id: '1', media: 'rj45', speed: 1000, face: 'front', on: 'onboard', x_mm: 70, y_mm: 29 }], power: { watts: null, on: true, inlets: [] }, net: { role: 'switch' }, placement: null });
  const v = Model.validate(old);
  assert.deepEqual(v.errors, []);
  const sw = v.state.devices.find((d) => d.id === 'oldsw');
  assert.equal(sw.type, 'switch');
  assert.equal(sw.spec.rj45, 24);
  const p2 = v.state.devices.find((d) => d.id === 'pve1');
  Model.applySpec(p2, { slots: 2 });
  assert.ok(p2.ports.some((p) => p.id === 'nic0') && p2.ports.some((p) => p.id === 'nic1'));
});

test('VLAN: 一覧に無い番号を使うと確認に出る。色は一覧の色、新しい VLAN は既存と違う色', () => {
  const st = lab();
  const rtx = st.devices.find((d) => d.id === 'rt1');
  rtx.net.portVlan['port5'] = 9;
  let ctx = Sim.run(st);
  assert.ok(ctx.checks.some((c) => /VLAN 9 が、VLAN の一覧に無い/.test(c.text)));
  st.zones.push({ vlan: 9, name: 'VLAN9', subnet: '192.168.9.0/24', color: Model.nextVlanColor(st) });
  ctx = Sim.run(st);
  assert.ok(!ctx.checks.some((c) => /VLAN 9 が、VLAN の一覧に無い/.test(c.text)));
  assert.ok(ctx.checks.some((c) => /VLAN 9.*ルータのインタフェースが無い/.test(c.text)));
  const used = st.zones.filter((z) => z.vlan !== 9).map((z) => Model.vlanColor(st, z.vlan));
  assert.ok(!used.includes(Model.vlanColor(st, 9)));
  rtx.net.ifaces.push({ name: 'vlan9', vlan: 9, ip: '192.168.9.1/24' });
  ctx = Sim.run(st);
  assert.ok(!ctx.checks.some((c) => /VLAN 9.*ルータのインタフェースが無い/.test(c.text)));
  assert.deepEqual(Model.vlanUsage(st, 9).map((u) => u.what), ['ルータ の port5', 'ルータ の vlan9']);
});

// ---------------------------------------------------------------- 機器の上に機器を重ねる
test('重ねる: 機器の天面に載せると、下の機器の上に乗り、下を動かすと一緒に動く', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'r', depth_mm: 610 }));
  const sw = Model.makeDevice('switch', { id: 'sw', spec: { form: '1u', rj45: 24 } });
  const mini = Model.makeDevice('minipc', { id: 'mini' });
  const mc = Model.makeDevice('mediaconv', { id: 'mc' });
  const ap = Model.makeDevice('ap', { id: 'ap' });
  st.devices.push(sw, mini, mc, ap);
  sw.placement = { rack: 'r', shelf: 's2', x_mm: 0 };
  assert.equal(Model.canPlace(st, mini, { on: 'sw', x_mm: 20, z_mm: 10 }), '');
  mini.placement = { on: 'sw', x_mm: 20, z_mm: 10 };
  const bs = Model.deviceBox(st, sw);
  const bm = Model.deviceBox(st, mini);
  assert.equal(bm.y, bs.y + bs.h, '天面に乗る');
  assert.equal(bm.x, bs.x + 20);
  assert.equal(bm.zMax, bs.zMax - 10);
  assert.equal(Model.rootPlace(st, mini), 'r');
  // さらに重ねる（3 段）。大きいもの（AP 160 mm 角）は小さいもの（ミニ PC 130 mm 角）からはみ出す
  assert.equal(Model.canPlace(st, mc, { on: 'mini', x_mm: 0, z_mm: 0 }), '', 'ミニ PC の上にメディアコンバータも載る');
  assert.match(Model.canPlace(st, ap, { on: 'mini', x_mm: 0, z_mm: 0 }), /ミニ PC の天面.*からはみ出す/);
  mc.placement = { on: 'mini', x_mm: 0, z_mm: 0 };
  assert.deepEqual(Model.stackedOn(st, sw).map((d) => d.id), ['mini', 'mc']);
  // 下を動かすと一緒に動く
  sw.placement = { rack: 'r', shelf: 's2', x_mm: 300 };
  assert.equal(Model.deviceBox(st, mini).x, Model.deviceBox(st, sw).x + 20);
});

test('重ねる: 天面からのはみ出し・自分の上・上の棚板・下を動かしたときの上の機器のぶつかりを止める', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'r', depth_mm: 610 }));
  const a = Model.makeDevice('minipc', { id: 'a' });
  const b = Model.makeDevice('minipc', { id: 'b' });
  const tower = Model.makeDevice('tower', { id: 't' });
  const sw = Model.makeDevice('switch', { id: 'sw', spec: { form: '1u', rj45: 24 } });
  st.devices.push(a, b, tower, sw);
  a.placement = { rack: 'r', shelf: 's1', x_mm: 0 };
  assert.match(Model.canPlace(st, b, { on: 'a', x_mm: 50, z_mm: 0 }), /天面.*からはみ出す/);
  assert.match(Model.canPlace(st, a, { on: 'a', x_mm: 0 }), /自分の上/);
  b.placement = { on: 'a', x_mm: 0, z_mm: 0 };
  assert.match(Model.canPlace(st, a, { on: 'b', x_mm: 0 }), /自分に載っている機器の上/);
  assert.match(Model.canPlace(st, tower, { on: 'a', x_mm: 0 }), /はみ出す/);
  // 上の棚板に当たる: 棚 s1（100 mm）と s2 の間はおよそ 550 mm。タワー（420 mm）を 1U スイッチの上に載せると当たる
  sw.placement = { rack: 'r', shelf: 's1', x_mm: 300 };
  const big = Model.makeDevice('switch', { id: 'big', spec: { form: '1u', rj45: 24 } });
  big.size.h = 520;
  st.devices.push(big);
  assert.match(Model.canPlace(st, big, { on: 'sw', x_mm: 0, z_mm: 0 }), /棚に当たる|段目.*に当たる/);
  // 下の機器を動かすと、上に載っている機器が上の棚板に当たる場所なら止める
  const st2 = Model.emptyState();
  const r2 = Model.makeRack('shelf', { id: 'r' });
  r2.shelves = [{ id: 'lo', z_mm: 100 }, { id: 'mid', z_mm: 700 }, { id: 'hi', z_mm: 1000 }];
  st2.racks.push(r2);
  const base = Model.makeDevice('switch', { id: 'base', spec: { form: '1u', rj45: 24 } });
  const tall = Model.makeDevice('minipc', { id: 'tall' });
  tall.size.h = 450;
  st2.devices.push(base, tall);
  base.placement = { rack: 'r', shelf: 'lo', x_mm: 0 };
  assert.equal(Model.canPlace(st2, tall, { on: 'base', x_mm: 0, z_mm: 0 }), '');
  tall.placement = { on: 'base', x_mm: 0, z_mm: 0 };
  assert.match(Model.canPlace(st2, base, { rack: 'r', shelf: 'mid', x_mm: 0 }), /上に載っている ミニ PC が .*に当たる/);
  assert.equal(Model.canPlace(st2, base, { rack: 'r', shelf: 'hi', x_mm: 0 }), '', 'いちばん上の棚なら当たらない');
});

test('重ねる: 下の機器が無いものは読み込むときに未設置に戻す。3D と STL にも出る', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'r' }));
  const a = Model.makeDevice('minipc', { id: 'a' });
  const b = Model.makeDevice('minipc', { id: 'b' });
  st.devices.push(a, b);
  a.placement = { rack: 'r', shelf: 's1', x_mm: 0 };
  b.placement = { on: 'a', x_mm: 0, z_mm: 0 };
  const json = JSON.parse(JSON.stringify(st));
  json.devices[1].placement.on = 'gone';
  const v = Model.validate(json);
  assert.equal(v.state.devices[1].placement, null);
  const { buildMesh } = require('../tools/export_stl.js');
  assert.equal(buildMesh(st, { cables: false }).counts.devices, 2);
});

test('側面図の線: 自動の経路は 3D・STL と同じ曲げ方の線（cablePolyline）。床より下に潜らない', () => {
  const st = lab();
  const c = st.cables[0];
  c.route = { mode: 'auto' };
  const line = Model.cablePolyline(st, c, 'lan');
  const pts = Model.cablePath(st, c, 'lan');
  assert.ok(line.length > pts.length, 'なめらかにした点の列');
  assert.ok(line.every((p) => p.y >= 5));
  c.route = { mode: 'post' };
  assert.deepEqual(Model.cablePolyline(st, c, 'lan'), Model.cablePath(st, c, 'lan'));
});

// ---------------------------------------------------------------- 柱の面・ベルクロ・両端の札
function powerPost(face) {
  const st = Model.fromNetworkJson(nj);
  st.racks = [Model.makeRack('shelf', { id: 'rack1' })];
  Model.addExamplePower(st);
  Model.autoPlace(st);
  const c = st.powerCables.find((x) => x.to.dev === 'rt1');
  c.route = { mode: 'post', ...(face ? { face } : {}) };
  return { st, c };
}
test('柱に沿わせる: 柱の中ではなく、選んだ面の外側を通る（自動は両端に近い面）', () => {
  const { st, c } = powerPost();
  const r = st.racks[0];
  const vert = (pts) => pts.find((p, i) => i > 0 && Math.abs(p.x - pts[i - 1].x) < 0.5 && Math.abs(p.z - pts[i - 1].z) < 0.5 && Math.abs(p.y - pts[i - 1].y) > 100);
  // 前・左の柱: X は 0〜30、Z は 275〜305（奥行 610 のラックの中心から）
  const inPost = (p) => p.x > -0.5 && p.x < 30.5 && p.z > r.depth_mm / 2 - 30.5 && p.z < r.depth_mm / 2 + 0.5;
  const auto = vert(Model.cablePath(st, c, 'power'));
  assert.ok(auto && !inPost(auto), `自動でも柱の中を通らない: ${JSON.stringify(auto)}`);
  const at = {};
  for (const f of ['inner', 'outer', 'front', 'rear']) {
    c.route.face = f;
    at[f] = vert(Model.cablePath(st, c, 'power'));
    assert.ok(at[f] && !inPost(at[f]), `${f}: 柱の中を通らない ${JSON.stringify(at[f])}`);
  }
  assert.ok(at.inner.x > 30, '内側はラックの中寄り');
  assert.ok(at.outer.x < 0, '外側はラックの横');
  assert.ok(at.front.z > r.depth_mm / 2, '前の面は柱より前');
  assert.ok(at.rear.z < r.depth_mm / 2 - 30, '後ろの面は柱より後ろ');
  // LAN と電源は同じ面でも重ならない
  const lan = st.cables[0];
  lan.route = { mode: 'post', post: 'fl', face: 'inner' };
  c.route = { mode: 'post', post: 'fl', face: 'inner' };
  const vl = vert(Model.cablePath(st, lan, 'lan'));
  const vp = vert(Model.cablePath(st, c, 'power'));
  assert.ok(Math.abs(vl.x - vp.x) >= 5 && Math.abs(vl.z - vp.z) >= 5, `LAN ${JSON.stringify(vl)} と電源 ${JSON.stringify(vp)} を離す`);
});

test('ベルクロ: 同じ種類が 2 本以上同じ直線を通る所に、およそ 250 mm ごと。種類が違えば束ねない', () => {
  const { st } = powerPost();
  st.cables.forEach((x) => (x.route = { mode: 'auto' })); // LAN はたるませて、電源の束だけを見る
  st.powerCables.forEach((x) => (x.route = { mode: 'post', post: 'fl', face: 'inner' }));
  const b = Model.cableBundles(st);
  const power = b.filter((v) => v.kind === 'power');
  assert.ok(power.length > 0, '電源の束がある');
  assert.ok(power.every((v) => v.count >= 2 && v.ids.length === v.count));
  // 同じ直線の上の印は 250 mm 前後の間隔
  const ys = power.filter((v) => v.axis === 'y' && Math.abs(v.x - power[0].x) < 1 && Math.abs(v.z - power[0].z) < 1).map((v) => v.y).sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] <= 260, `間隔 ${ys[i] - ys[i - 1]}`);
  // LAN 1 本だけを同じ柱に沿わせても、電源と束ねない
  st.cables[0].route = { mode: 'post', post: 'fl', face: 'inner' };
  assert.ok(!Model.cableBundles(st).some((v) => v.kind === 'lan'));
  assert.ok(Model.cableBundles(st).filter((v) => v.ids.includes(st.cables[0].id)).length === 0);
  // 自動（たるませる）だけなら束は無い
  st.powerCables.forEach((x) => (x.route = { mode: 'auto' }));
  st.cables[0].route = { mode: 'auto' };
  assert.equal(Model.cableBundles(st).length, 0);
});

test('両端の札: それぞれの端に「ここ」と「対向」（LAN はポートと種類、電源はコンセントと電源の口）', () => {
  const { st, c } = powerPost();
  const lan = st.cables.find((x) => x.a.dev === 'pve1' && x.a.port === 'nic0');
  const L = Model.cableEndLabels(st, lan, 'lan');
  assert.equal(L.length, 2);
  assert.match(L[0].here, /^pve1 nic0/);
  assert.match(L[0].there, /^ルータ port2（RJ45）/);
  assert.equal(L[1].here, L[0].there);
  assert.equal(L[1].there, L[0].here);
  const P = Model.cableEndLabels(st, c, 'power');
  assert.match(P[0].here, /のコンセント/);
  assert.match(P[0].there, /ルータ の電源の口 AC/);
});

// ---------------------------------------------------------------- 柱・棚板・機器を通り抜けない
function hitsOf(st, list) {
  const o = Model.rackOrigins(st);
  const out = [];
  list.forEach(([c, k]) => {
    const pts = Model.cablePath(st, c, k, o);
    // 両端の機器も含める（端から面の外へ出した区間だけは調べない）
    const obs = st.racks.flatMap((r) => Model.rackObstacles(st, r, o, null));
    for (let i = 2; i < pts.length - 1; i++) {
      obs.filter((b) => Model.segHits(pts[i - 1], pts[i], b)).forEach((b) => out.push(`${c.id} ${c.route.mode}/${c.route.face || 'auto'}: ${b.kind} ${b.label || ''}`));
    }
  });
  return out;
}
test('柱・棚板の縁に沿わせる: どの面を選んでも、柱・棚板・ほかの機器を通り抜けない（スチールラック）', () => {
  const { st } = powerPost();
  const all = [...st.cables.map((c) => [c, 'lan']), ...st.powerCables.map((c) => [c, 'power'])];
  for (const mode of ['post', 'shelf']) {
    for (const face of [undefined, 'inner', 'outer', 'front', 'rear']) {
      all.forEach(([c]) => (c.route = { mode, ...(face ? { face } : {}) }));
      assert.deepEqual(hitsOf(st, all), [], `${mode}/${face || 'auto'}`);
    }
  }
});
test('柱・棚板の縁に沿わせる: 19 インチラック（U の機器・棚板・棚の上の機器）でも通り抜けない', () => {
  const st = Model.emptyState();
  const r = Model.makeRack('u19', { id: 'r', units: 24, depth_mm: 800 });
  r.shelves.push({ id: 'sh', u: 6 });
  st.racks.push(r);
  const sw = Model.makeDevice('switch', { id: 'sw', spec: { form: '1u', rj45: 24 } });
  const srv = Model.makeDevice('rackserver', { id: 'srv', spec: { u: 2 } });
  const mini = Model.makeDevice('minipc', { id: 'mini' });
  const pdu = Model.makeDevice('pdu', { id: 'pdu', spec: { form: '1u' } });
  st.devices.push(sw, srv, mini, pdu);
  sw.placement = { rack: 'r', u: 20 };
  srv.placement = { rack: 'r', u: 12 };
  mini.placement = { rack: 'r', shelf: 'sh', x_mm: 100 };
  pdu.placement = { rack: 'r', u: 2 };
  st.cables.push({ id: 'c1', a: { dev: 'srv', port: 'eno1' }, b: { dev: 'sw', port: '1' }, kind: 'cat6' });
  st.cables.push({ id: 'c2', a: { dev: 'mini', port: 'eth0' }, b: { dev: 'sw', port: '2' }, kind: 'cat6' });
  st.powerCables.push({ id: 'p1', from: { dev: 'pdu', socket: '1' }, to: { dev: 'sw', inlet: 'AC' } });
  st.powerCables.push({ id: 'p2', from: { dev: 'pdu', socket: '2' }, to: { dev: 'mini', inlet: 'DC' } });
  const all = [...st.cables.map((c) => [c, 'lan']), ...st.powerCables.map((c) => [c, 'power'])];
  for (const mode of ['post', 'shelf']) {
    for (const face of [undefined, 'inner', 'outer', 'front', 'rear']) {
      all.forEach(([c]) => (c.route = { mode, ...(face ? { face } : {}) }));
      assert.deepEqual(hitsOf(st, all), [], `${mode}/${face || 'auto'}`);
    }
  }
});

// ------------------------------------------------------------------ 見直しで見つけた不具合（2026-11-01）
test('構成: ルータの WAN・メディアコンバータの口を 1 → 2 に増やしても、1 つ目のケーブルは外れず名前が付け直される', () => {
  const r = Model.makeDevice('router', { id: 'r' });
  const g = Model.applySpec(r, { wan: 2 });
  assert.deepEqual(g.ports, []);
  assert.deepEqual(g.renamed, { wan: 'wan1' });
  assert.deepEqual(r.ports.slice(0, 2).map((p) => [p.id, p.label]), [['wan1', 'WAN1'], ['wan2', 'WAN2']]);
  const g2 = Model.applySpec(r, { wan: 1 });
  assert.deepEqual(g2.ports, ['wan2']);
  assert.deepEqual(g2.renamed, { wan1: 'wan' });
  const mc = Model.makeDevice('mediaconv', { id: 'm' });
  const g3 = Model.applySpec(mc, { rj45: 2, sfp: 2 });
  assert.deepEqual(g3.ports, []);
  assert.deepEqual(g3.renamed, { rj45: 'rj45-1', sfp: 'sfp-1' });
});

test('読込: 前の版で保存したルータ（key が wan のまま）も、WAN を増やしてケーブルが外れない', () => {
  const st = { schema: Model.SCHEMA, racks: [], cables: [], devices: [{ id: 'R', type: 'router', name: 'r', spec: { form: 'desk', wan: 1, lan: 4, speed: 1000, power: 'auto' }, size: { w: 160, d: 150, h: 35 }, ports: [{ id: 'wan', key: 'wan', media: 'rj45' }, ...[1, 2, 3, 4].map((i) => ({ id: `lan${i}`, key: `lan${i}`, media: 'rj45' }))], power: { inlets: [{ id: 'DC', kind: 'dc' }] } }] };
  Model.migrate(st);
  const g = Model.applySpec(st.devices[0], { wan: 2 });
  assert.deepEqual(g.ports, []);
  assert.deepEqual(g.renamed, { wan: 'wan1' });
});

test('構成: 手で足したポートは、型の番号と同じ名前でも消えない（型のほうをずらす）', () => {
  const d = Model.makeDevice('switch', { spec: { form: '1u', rj45: 4 } });
  d.ports.push({ id: '6', media: 'rj45', speed: 1000, face: 'front', on: 'onboard', manual: true });
  const g = Model.applySpec(d, { rj45: 8 });
  assert.deepEqual(g.ports, []);
  assert.ok(d.ports.some((p) => p.manual && p.id === '6'));
  assert.ok(d.ports.some((p) => !p.manual && p.id === '6-2'));
  assert.equal(new Set(d.ports.map((p) => p.id)).size, d.ports.length);
});

test('構成: 手で動かした位置は機器の中に収め、電源の口の位置と「電源の口を足す」で足した口は残る', () => {
  const d = Model.makeDevice('switch', { spec: { form: '1u', rj45: 8 } });
  Object.assign(d.ports[7], { x_mm: 400, y_mm: 30, moved: true });
  Object.assign(d.power.inlets[0], { x_mm: 30, y_mm: 20, moved: true });
  d.power.inlets.push({ id: 'PSU2', kind: 'c14', face: 'rear', manual: true });
  const g = Model.applySpec(d, { form: 'half', power: 'ac' });
  assert.deepEqual(g.inlets, []);
  assert.ok(d.ports[7].x_mm <= d.size.w - 4 && d.ports[7].y_mm <= d.size.h - 4, '面の中に収まる');
  assert.deepEqual(d.power.inlets.map((i) => [i.id, i.x_mm]), [['AC', 30], ['PSU2', undefined]]);
  // 型が同じ名前の口を作るようになったら、型のほうになる（重ならない）
  const s = Model.makeDevice('rackserver', { spec: { psu: 1 } });
  s.power.inlets.push({ id: 'PSU2', kind: 'c14', face: 'rear', manual: true });
  Model.applySpec(s, { psu: 2 });
  assert.deepEqual(s.power.inlets.map((i) => i.id), ['PSU1', 'PSU2']);
});

test('構成: スイッチの形に入りきらないポートの数なら、注意を出す', () => {
  assert.equal(Model.makeDevice('switch', { spec: { form: '1u', rj45: 48, sfp: 4 } }).specNote || '', '');
  assert.match(Model.makeDevice('switch', { spec: { form: 'half', rj45: 48 } }).specNote, /入りきらない/);
});

test('読込: NAS の構成が、保存して読み込み直しても既定に戻らない（古い型の名前 nas と同じだった）', () => {
  const st = Model.emptyState();
  const nas = Model.makeDevice('nas', { id: 'n', spec: { bays: 8, lan: 4, lanSpeed: 10000 } });
  st.devices.push(nas);
  const v = Model.validate(JSON.parse(JSON.stringify(st)));
  const back = v.state.devices[0];
  assert.deepEqual(back.spec, nas.spec);
  assert.deepEqual(back.ports.map((p) => [p.id, !!p.manual]), nas.ports.map((p) => [p.id, false]));
  // 構成の無い古いデータの nas は、これまでどおり読み替える
  const old = { schema: Model.SCHEMA, racks: [], cables: [], devices: [{ id: 'o', type: 'nas', name: 'NAS', size: { w: 170, d: 230, h: 200 }, ports: [], power: { inlets: [] } }] };
  assert.equal(Model.validate(old).state.devices[0].spec.bays, 4);
});

test('自動で並べる: ラックマウントの機器は 19 インチラックへ、それ以外は棚へ。縦型 PDU は柱の下に詰めてでも付ける', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'S' }), Model.makeRack('u19', { id: 'U', units: 24 }));
  const srv = Model.makeDevice('rackserver', { id: 'srv' });
  const mini = Model.makeDevice('minipc', { id: 'mini' });
  const pdu = Model.makeDevice('pdu', { id: 'pdu', spec: { form: '0u', sockets: 12 } });
  st.devices.push(srv, mini, pdu);
  assert.deepEqual(Model.autoPlace(st), []);
  assert.equal(srv.placement.rack, 'U');
  assert.equal(mini.placement.rack, 'S');
  assert.equal(pdu.placement.rack, 'U');
  // 柱の下端（0 mm）に付けられる（前は 0 が 100 mm 扱いだった）
  pdu.placement = { rack: 'U', post: 'rr', y_mm: 0 };
  assert.equal(Model.deviceBox(st, pdu).y, 0);
});

test('確認: 電源の配線の輪、入口のインタフェースが無いフィルタ、ブリッジが無いゲストを出す', () => {
  const st = Model.emptyState();
  const a = Model.makeDevice('tap', { id: 'A' });
  const b = Model.makeDevice('tap', { id: 'B' });
  st.devices.push(a, b);
  st.powerCables = [{ id: '1', from: { dev: 'A', socket: '1' }, to: { dev: 'B', inlet: 'plug' } }, { id: '2', from: { dev: 'B', socket: '1' }, to: { dev: 'A', inlet: 'plug' } }];
  assert.ok(Sim.run(st).checks.some((c) => /輪になっている/.test(c.text)));
  const lab1 = lab();
  const rtx = lab1.devices.find((d) => d.id === 'rt1');
  assert.ok(!Sim.run(lab1).checks.some((c) => /インタフェースが無い/.test(c.text)), '台帳どおりなら出ない');
  rtx.net.ifaces.find((i) => i.name === 'vlan30').name = 'vlan30x';
  assert.ok(Sim.run(lab1).checks.some((c) => /入口 vlan30 のフィルタは、その名前のインタフェースが無い/.test(c.text)));
  const pve = lab1.devices.find((d) => d.id === 'pve1');
  pve.net.guests[0].bridge = 'vmbr7';
  assert.ok(Sim.run(lab1).checks.some((c) => /ブリッジ vmbr7 が無い/.test(c.text)));
});

test('柱に沿わせる: ラックの外へ床を通るケーブルは、間にある別のラックの床・棚板を突き抜けない', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'S' }), Model.makeRack('u19', { id: 'U', units: 24 }));
  const sw = Model.makeDevice('switch', { id: 'sw' });
  const pc = Model.makeDevice('pc', { id: 'pc' });
  st.devices.push(sw, pc);
  sw.placement = { rack: 'S', shelf: 's4', x_mm: 0 };
  pc.placement = { outside: true, x_mm: 0, y_mm: 0 };
  st.cables.push({ id: 'c', a: { dev: 'sw', port: '1' }, b: { dev: 'pc', port: 'eth0' }, kind: 'cat6' });
  assert.ok(Model.rackOrigins(st).get('U') > 0, '19 インチラックは棚と外の間にある');
  for (const face of [undefined, 'inner', 'outer', 'front', 'rear']) {
    st.cables[0].route = { mode: 'post', ...(face ? { face } : {}) };
    assert.deepEqual(hitsOf(st, [[st.cables[0], 'lan']]), [], face || 'auto');
  }
});

test('柱に沿わせる: 棚に置いた機器のポートは、棚板の縁まで下ろして縁に沿わせる（同じ縁どうしは柱へ行かない）', () => {
  const st = Model.emptyState();
  const r = Model.makeRack('shelf', { id: 'S' });
  st.racks.push(r);
  const [s1, s2] = Model.rackShelves(r).slice(-2); // 上の 2 段
  const sw = Model.makeDevice('switch', { id: 'sw' });
  const mini = Model.makeDevice('minipc', { id: 'mini' });
  const nas = Model.makeDevice('nas', { id: 'nas', spec: { lan: 1 } });
  st.devices.push(sw, mini, nas);
  sw.placement = { rack: 'S', shelf: s2.id, x_mm: 300 };
  nas.placement = { rack: 'S', shelf: s2.id, x_mm: 500, z_mm: 300 }; // 奥に置いた（背面は後ろの縁に近い）
  mini.placement = { rack: 'S', shelf: s1.id, x_mm: 100 };
  const half = r.depth_mm / 2;
  const lipY = (s) => (s.plate[0] + s.plate[1]) / 2;
  const o = Model.rackOrigins(st);
  // 同じ段の前面どうし（スイッチの 1 と 2 を 1 本でつないだ例）: 縁に沿って、柱の列（x < 40 か x > 870）へは行かない
  const c1 = { id: 'c1', a: { dev: 'sw', port: '1' }, b: { dev: 'sw', port: '8' }, kind: 'cat6' };
  const p1 = Model.cablePath(st, c1, 'lan', o);
  assert.ok(p1.some((p) => Math.abs(p.y - lipY(s2)) < 0.5 && Math.abs(p.z - (half + 6)) < 0.5), '前の縁（板の厚みのまん中・縁から 6 mm）を通る');
  assert.ok(p1.every((p) => p.x > 40 && p.x < 870), '柱へ行かない');
  // 段が違う: 縁 → 柱 → 縁。ポートの高さで横に渡らない（横の区間はどれも縁の高さ）
  const c2 = { id: 'c2', a: { dev: 'sw', port: '1' }, b: { dev: 'mini', port: 'eth0' }, kind: 'cat6' };
  const p2 = Model.cablePath(st, c2, 'lan', o);
  const horiz = p2.slice(1, -1).filter((p, i, arr) => i > 0 && Math.abs(p.x - arr[i - 1].x) > 50);
  assert.ok(horiz.length >= 2);
  horiz.forEach((p) => assert.ok([lipY(s1), lipY(s2), s1.surface + 6, s2.surface + 6].some((y) => Math.abs(p.y - y) < 1), `横の区間の高さ ${p.y}`));
  assert.deepEqual(hitsOf(st, [[{ ...c2, route: { mode: 'post' } }, 'lan']]), []);
  // ミニ PC の背面（棚の前に置いた小さい機器。後ろの縁から遠い）は、棚の上に下ろす（後ろの縁まで行って戻らない）
  const zMin = Math.min(...p2.map((p) => p.z));
  assert.ok(zMin > -half + 50, `後ろの縁まで行かない（${zMin}）`);
});

test('柱に沿わせる: 19 インチラックの U に付けた機器は、これまでどおりポートの高さで柱へ', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('u19', { id: 'U', units: 24 }));
  const sw = Model.makeDevice('switch', { id: 'sw', spec: { form: '1u', rj45: 24 } });
  const srv = Model.makeDevice('rackserver', { id: 'srv' });
  st.devices.push(sw, srv);
  sw.placement = { rack: 'U', u: 20 };
  srv.placement = { rack: 'U', u: 10 };
  const c = { id: 'c', a: { dev: 'sw', port: '1' }, b: { dev: 'srv', port: 'eno1' }, kind: 'cat6' };
  const pts = Model.cablePath(st, c, 'lan');
  const [A] = Model.cableEnds(st, c, 'lan');
  assert.ok(pts.slice(1, 4).every((p) => Math.abs(p.y - A.y) < 0.5), 'ポートの高さのまま柱の列へ');
});

test('壁のコンセント: 奥行を決めていなければ、ラックの外の後ろ（壁）に付く。ほかの外の機器はまん中のまま', () => {
  const st = Model.emptyState();
  const wall = Model.makeDevice('outlet', { id: 'w' });
  const pc = Model.makeDevice('pc', { id: 'pc' });
  st.devices.push(wall, pc);
  wall.placement = { outside: true, x_mm: 0, y_mm: 250 };
  pc.placement = { outside: true, x_mm: 300, y_mm: 0 };
  const bw = Model.deviceBox(st, wall);
  const bp = Model.deviceBox(st, pc);
  assert.equal(Math.round(bw.zMin), -Model.OUT_D / 2, '後ろの端に付く');
  assert.equal(Math.round((bp.zMin + bp.zMax) / 2), 0, 'PC はまん中');
  // 手で奥行を決めたら、その位置
  wall.placement.z_mm = 100;
  assert.equal(Math.round(Model.deviceBox(st, wall).zMax), Model.OUT_D / 2 - 100);
});

test('無線 AP: 壁（ラックの外の後ろ）とラックの側面に付けられる。ほかの機器は付けられない', () => {
  const st = Model.emptyState();
  st.racks.push(Model.makeRack('shelf', { id: 'S' }));
  const sw = Model.makeDevice('switch', { id: 'sw' });
  sw.placement = { rack: 'S', shelf: 's4', x_mm: 0 };
  const ap = Model.makeDevice('ap', { id: 'ap' });
  st.devices.push(sw, ap);
  const s = ap.size;
  // 壁: 広い面を部屋に向け、背面は壁（ラックの外の後ろの端）
  ap.placement = { outside: true, x_mm: 0, y_mm: 1800, wall: true };
  assert.equal(Model.canPlace(st, ap, ap.placement), '');
  const bw = Model.deviceBox(st, ap);
  assert.deepEqual([bw.w, bw.h, Math.round(bw.zMax - bw.zMin), bw.zMin], [s.w, s.d, s.h, -Model.OUT_D / 2]);
  // 壁側のポートのケーブルは、壁の中へ出さずに下へ
  st.cables.push({ id: 'c', a: { dev: 'ap', port: 'lan' }, b: { dev: 'sw', port: '1' }, kind: 'cat6' });
  const pw = Model.cablePath(st, st.cables[0], 'lan');
  assert.ok(pw[1].y < pw[0].y && pw[1].z >= pw[0].z, '下へ出す');
  assert.ok(pw.every((p) => p.z >= -Model.OUT_D / 2 - 0.5), '壁の向こうへ行かない');
  // 側面: 広い面を側板に当てる。付けたラックの柱に沿って上がり、床まで下りない
  ap.placement = { rack: 'S', side: 'l', y_mm: 1200, z_mm: 100 };
  assert.equal(Model.canPlace(st, ap, ap.placement), '');
  const bs = Model.deviceBox(st, ap);
  const x0 = Model.rackOrigins(st).get('S');
  assert.deepEqual([bs.x + bs.w, bs.w, bs.h, Math.round(bs.zMax - bs.zMin)], [x0, s.h, s.d, s.w]);
  const ps = Model.cablePath(st, st.cables[0], 'lan');
  assert.ok(Math.min(...ps.map((p) => p.y)) > 1000, '床まで下りない');
  assert.deepEqual(hitsOf(st, [[{ ...st.cables[0], route: { mode: 'post' } }, 'lan']]), []);
  assert.match(Model.canPlace(st, ap, { rack: 'S', side: 'r', y_mm: 1750 }), /高さ/);
  // ほかの機器は壁・側面に付けられない。付けた AP の上には載せられない
  const mini = Model.makeDevice('minipc', { id: 'mini' });
  st.devices.push(mini);
  assert.match(Model.canPlace(st, mini, { outside: true, x_mm: 0, y_mm: 1000, wall: true }), /無線 AP だけ/);
  assert.match(Model.canPlace(st, mini, { rack: 'S', side: 'l', y_mm: 0 }), /無線 AP だけ/);
  assert.equal(Model.canCarry(st, ap, mini), false);
  // 保存と読込で変わらない
  const v = Model.validate(JSON.parse(JSON.stringify(st)));
  assert.deepEqual(v.state.devices.find((d) => d.id === 'ap').placement, ap.placement);
});

test('自動で並べる: 無線 AP は壁の高いところに付ける', () => {
  const st = Model.emptyState();
  const ap = Model.makeDevice('ap', { id: 'ap' });
  st.devices.push(ap);
  Model.autoPlace(st);
  assert.equal(ap.placement.wall, true);
  assert.ok(ap.placement.y_mm >= 1000);
});
