/*
 * ラック図アプリの本体: 状態の持ち方、右の欄（選んだもの・通信を試す・確認・保存と読込）、左のトレイ
 * 状態はブラウザの localStorage に保存する（使えないときは保存しない）。書き出しは JSON をコピーする
 */
(function () {
  'use strict';
  const M = window.RackModel;
  const S = window.RackSim;
  const V2 = window.RackView2D;
  const V3 = window.RackView3D;
  const STORE = 'homelab-rack/1';

  let state;
  let ctx;
  const ui = {
    view: 'front', // front（正面図）/ rear（背面図）/ left・right（側面図）/ 3d / list（機器一覧）
    mode: 'select', // select / cable（LAN の配線）/ power（電源の配線）
    tab: 'sel',
    selected: null,
    pending: null, // 配線の 1 つ目: {type: 'port' | 'socket' | 'inlet', dev, id}
    outage: false,
    layers: { lan: true, power: true },
    listFilter: '',
    trace: { src: '', dst: '', proto: 'tcp', port: '22', result: null },
    matrix: null,
    flash: null,
    noticeHidden: false,
  };

  // ------------------------------------------------------------------ 小道具
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    kids.flat(Infinity).forEach((c) => {
      if (c == null || c === false) return;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return el;
  }
  const $ = (id) => document.getElementById(id);
  let fieldSeq = 0;
  const fid = (p) => `${p}-${++fieldSeq}`;
  function field(label, input) {
    if (!input.id) input.id = fid('f');
    return h('label', { class: 'f', for: input.id }, label, input);
  }
  function inp(value, onchange, attrs) {
    return h('input', { value: value ?? '', onchange: (e) => onchange(e.target.value, e), ...(attrs || {}) });
  }
  function num(value, onchange, attrs) {
    return inp(value, (v) => onchange(v === '' ? null : Number(v)), { type: 'number', ...(attrs || {}) });
  }
  /** 数の欄の値を範囲に収める（空や数でないものは def） */
  function within(v, min, max, def) {
    if (v == null || !Number.isFinite(v)) return def;
    return Math.max(min, Math.min(max, v));
  }
  function sel(value, options, onchange, attrs) {
    return h('select', { onchange: (e) => onchange(e.target.value), ...(attrs || {}) },
      options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value ?? '') ? 'selected' : null }, l)));
  }
  function check(value, onchange, label) {
    const id = fid('c');
    return h('label', { for: id, class: 'row', style: 'gap:6px;font-size:12.5px' },
      h('input', { id, type: 'checkbox', checked: !!value, onchange: (e) => onchange(e.target.checked) }), label);
  }
  function dev(id) {
    return state.devices.find((d) => d.id === id);
  }
  function typeLabel(d) {
    const t = M.CATALOG[d.type] || {};
    return t.real ? t.label : `${t.label || d.type}${t.hidden ? '' : '（汎用）'}`;
  }
  function flash(text, level) {
    ui.flash = { text, level: level || 'info' };
  }
  const is2d = () => ['front', 'rear', 'left', 'right'].includes(ui.view);
  const isSideView = () => ui.view === 'left' || ui.view === 'right';
  const VIEW_NAMES = { front: '正面図', rear: '背面図（左右が逆）', left: '左側面図（右が前）', right: '右側面図（左が前）' };

  // ------------------------------------------------------------------ 保存・起動
  function homelabState() {
    if (!window.HOMELAB_NETWORK) {
      const st = M.emptyState();
      st.racks.push(M.makeRack('shelf', { id: 'rack1', name: 'スチールラック（例）' }));
      return st;
    }
    const st = M.fromNetworkJson(window.HOMELAB_NETWORK);
    st.racks = [M.makeRack('shelf', { id: 'rack1', name: 'スチールラック（例）' })];
    M.addExamplePower(st);
    M.autoPlace(st);
    st.demo = true;
    return st;
  }
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(state));
    } catch (e) {
      /* 保存できない環境では何もしない */
    }
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE);
      if (!raw) return null;
      const v = M.validate(JSON.parse(raw));
      return v.state;
    } catch (e) {
      return null;
    }
  }
  function commit() {
    ctx = S.run(state, { outage: ui.outage });
    if (ui.trace.result && ui.trace.src) runTrace(true);
    save();
    renderAll();
  }

  // ------------------------------------------------------------------ 描画
  function renderAll() {
    renderHeader();
    renderTray();
    renderLegend();
    renderStage();
    renderPanel();
  }
  function counts() {
    const total = state.devices.length;
    const up = state.devices.filter((d) => ctx.power.up.get(d.id)).length;
    const lu = ctx.links.filter((l) => l.up).length;
    const err = ctx.checks.filter((c) => c.level === 'error').length;
    const warn = ctx.checks.filter((c) => c.level === 'warn').length;
    return { total, up, lu, lt: ctx.links.length, err, warn, watts: ctx.power.total, unknown: ctx.power.unknown.length };
  }
  function renderHeader() {
    const c = counts();
    $('docTitle').textContent = state.title || '';
    [['vFront', 'front'], ['vRear', 'rear'], ['vLeft', 'left'], ['vRight', 'right'], ['v3d', '3d'], ['vList', 'list']].forEach(([id, v]) => $(id).setAttribute('aria-pressed', ui.view === v));
    [['mSelect', 'select'], ['mCable', 'cable'], ['mPower', 'power']].forEach(([id, v]) => $(id).setAttribute('aria-pressed', ui.mode === v));
    $('outage').setAttribute('aria-pressed', ui.outage);
    $('outage').classList.toggle('on', ui.outage);
    $('outage').textContent = ui.outage ? '停電中（戻す）' : '停電にする';
    const chips = $('summaryChips');
    chips.replaceChildren(
      h('span', { class: `chip ${c.up < c.total ? 'warn' : 'ok'}` }, '動いている機器 ', h('b', {}, `${c.up}/${c.total}`)),
      h('span', { class: `chip ${c.lu < c.lt ? 'warn' : 'ok'}` }, 'リンク ', h('b', {}, `${c.lu}/${c.lt}`)),
      h('span', { class: `chip ${c.err ? 'bad' : c.warn ? 'warn' : 'ok'}` }, '確認 ', h('b', {}, `エラー ${c.err}・注意 ${c.warn}`)),
      h('span', { class: 'chip' }, '消費電力 ', h('b', {}, `${Math.round(c.watts * 10) / 10} W`), c.unknown ? ` ＋未入力 ${c.unknown} 台` : '')
    );
    $('notice').hidden = !state.demo || ui.noticeHidden;
  }
  function renderTray() {
    const list = state.devices.filter((d) => !d.placement);
    const tray = $('tray');
    tray.replaceChildren(
      ...(list.length
        ? list.map((d) =>
          h('div', {
            class: 'tray-item',
            tabindex: '0',
            role: 'button',
            'aria-label': `${d.name} を選ぶ（ドラッグで置く）`,
            onpointerdown: (e) => {
              if (!is2d()) return;
              e.preventDefault();
              V2.trayDrag(d, e);
            },
            onclick: () => select('device', d.id),
            onkeydown: (e) => e.key === 'Enter' && select('device', d.id),
          }, h('span', { class: 'sw', style: `background:${d.color}` }), h('span', {}, d.name, h('small', {}, `${typeLabel(d)}・${d.ports.length} ポート`))))
        : [h('p', { class: 'tray-empty' }, 'すべて置いてある')])
    );
  }
  function renderLegend() {
    const items = (state.zones || []).slice().sort((a, b) => a.vlan - b.vlan).map((z) => [M.vlanColor(state, z.vlan), `VLAN${z.vlan} ${(z.name || '').replace(/^VLAN\d+\s*/, '')}`]);
    items.push(['#7c3aed', 'ホスト内 NAT'], ['#64748b', 'WAN'], ['#9aa5b1', 'つながっていない・不明']);
    const swatch = (styles) => h('svg', { width: '30', height: '12', viewBox: '0 0 30 12', 'aria-hidden': 'true' },
      ...styles.map((s) => { const l = document.createElementNS('http://www.w3.org/2000/svg', 'line'); l.setAttribute('x1', '2'); l.setAttribute('y1', '6'); l.setAttribute('x2', '28'); l.setAttribute('y2', '6'); l.setAttribute('stroke', s.c); l.setAttribute('stroke-width', String(Math.max(1, s.w / 2.2))); if (s.dash) l.setAttribute('stroke-dasharray', '4 3'); return l; }));
    $('legend').replaceChildren(
      ...items.map(([c, l]) => h('span', {}, h('i', { style: `background:${c}` }), l)),
      h('span', { class: 'legend-kind' }, swatch(V2.cableStyle('cat6', '#2563eb')), 'LAN ケーブル（色 = VLAN）'),
      h('span', { class: 'legend-kind' }, swatch(V2.cableStyle('dac', '#2563eb')), 'DAC（SFP 直結、黒い太線）'),
      h('span', { class: 'legend-kind' }, swatch(V2.cableStyle('fiber', '#2563eb')), '光ファイバ（水色）'),
      h('span', { class: 'legend-kind' }, swatch(V2.cableStyle('power')), '電源ケーブル'),
      h('span', { class: 'legend-kind' }, h('b', { class: 'icon rj' }, ''), 'RJ45 のポート　', h('b', { class: 'icon sfp' }, ''), 'SFP のポート'),
      h('div', { class: 'row', style: 'gap:10px;margin-top:6px' },
        h('button', { class: 'btn', id: 'vlanEdit', onclick: () => select('vlans') }, 'VLAN を足す・直す'),
        h('span', { id: 'showNamesWrap' }, check(M.showNames(state), (v) => { state.display = { ...(state.display || {}), names: v }; flash(v ? '機器名を出す' : '機器名を出さない（なぞると名前が出る）。書き出す JSON にも入り、GitHub に載せる絵にも効く'); commit(); }, '機器名を出す')),
        check(ui.layers.lan, (v) => { ui.layers.lan = v; renderStage(); }, 'LAN の線を出す'),
        check(ui.layers.power, (v) => { ui.layers.power = v; renderStage(); }, '電源の線を出す'))
    );
  }
  function renderStage() {
    // SVG 要素には hidden のプロパティが無いので、属性で切り替える
    $('svg2d').toggleAttribute('hidden', !is2d());
    $('view3d').toggleAttribute('hidden', ui.view !== '3d');
    $('listView').toggleAttribute('hidden', ui.view !== 'list');
    $('stage').classList.toggle('is3d', ui.view === '3d');
    $('stage').classList.toggle('islist', ui.view === 'list');
    const hint = $('hint');
    hint.classList.toggle('active', ui.mode !== 'select');
    const pend = ui.pending && dev(ui.pending.dev);
    if (ui.mode !== 'select' && isSideView()) {
      hint.textContent = '側面図ではポートとコンセントを選べない。配線は正面図か背面図で（1 つ目を選んだまま切り替えてよい）';
    } else if (ui.mode === 'cable') {
      hint.textContent = pend ? `相手のポートをクリック（${pend.name} ${ui.pending.id} から）。Esc でやめる` : 'LAN の配線: ポートを 2 つ順にクリックすると、ケーブルでつなぐ。背面のポートは「背面図」で';
    } else if (ui.mode === 'power') {
      hint.textContent = pend
        ? `${ui.pending.type === 'socket' ? '機器の電源の口' : 'コンセント（タップ・壁・UPS）'}をクリック（${pend.name} ${ui.pending.id} から）。Esc でやめる`
        : '電源の配線: コンセントと機器の電源の口を順にクリックすると、電源ケーブルでつなぐ';
    } else {
      hint.textContent = isSideView()
        ? `${VIEW_NAMES[ui.view]}。機器をドラッグで奥行と高さを動かす（前後に重ねて置ける。重なったところは選んだ機器が動く）。ケーブルの経由点は奥行と高さが動く`
        : is2d()
          ? `${VIEW_NAMES[ui.view]}。機器をドラッグで動かす。選んだ機器のポート・電源の口はドラッグで動かせる。ケーブルを選ぶと経由点が出る（ドラッグで動かす・線をダブルクリックで点を足す・点をダブルクリックで消す）`
          : ui.view === '3d' ? 'ドラッグで回す、右ドラッグで移動、ホイールで拡大縮小。機器をクリックで選ぶ' : '機器一覧。行の「選ぶ」で右の欄に詳細が出る';
    }
    $('stageTools').hidden = ui.view === 'list';
    if (is2d()) V2.render(state, ctx, ui);
    else if (ui.view === '3d') V3.build(state, ctx, ui);
    else renderList();
  }

  // ------------------------------------------------------------------ 右の欄
  function renderPanel() {
    ['sel', 'sim', 'chk', 'data'].forEach((t) => $(`tab${t[0].toUpperCase()}${t.slice(1)}`).setAttribute('aria-selected', ui.tab === t));
    const p = $('panel');
    const keepScroll = p.scrollTop;
    const body = [];
    if (ui.flash) {
      body.push(h('div', { class: `result ${ui.flash.level === 'error' ? 'bad' : 'ok'}`, role: 'status' }, ui.flash.text));
    }
    if (ui.tab === 'sel') body.push(...panelSelected());
    if (ui.tab === 'sim') body.push(...panelSim());
    if (ui.tab === 'chk') body.push(...panelChecks());
    if (ui.tab === 'data') body.push(...panelData());
    p.replaceChildren(...body);
    p.scrollTop = keepScroll;
  }

  function panelSelected() {
    const s = ui.selected;
    if (s && s.kind === 'device' && dev(s.id)) return panelDevice(dev(s.id));
    if (s && s.kind === 'cable') {
      const c = state.cables.find((x) => x.id === s.id);
      if (c) return panelCable(c);
    }
    if (s && s.kind === 'pcable') {
      const c = (state.powerCables || []).find((x) => x.id === s.id);
      if (c) return panelPowerCable(c);
    }
    if (s && s.kind === 'rack') {
      const r = state.racks.find((x) => x.id === s.id);
      if (r) return panelRack(r);
    }
    if (s && s.kind === 'vlans') return panelVlans();
    return [
      h('div', { class: 'card' },
        h('h3', {}, state.title || 'ラック図'),
        h('p', { class: 'note' }, state.note || ''),
        field('題', inp(state.title, (v) => { state.title = v; commit(); })),
        h('p', {}, '機器をクリックすると、ここに置き場所・ポート・拡張カード・電源・IP・フィルタが出て、その場で直せる。'),
        h('ul', { class: 'note', style: 'margin:0;padding-left:18px' },
          h('li', {}, '上の「正面図」「背面図」で表と裏を切り替える。サーバの LAN と電源の多くは背面にある'),
          h('li', {}, '「左側面」「右側面」で奥行を見る。機器を前後に動かして重ねて置ける。ケーブルの経由点の奥行もここで動かす'),
          h('li', {}, '機器を足したら「構成」でポートの数・形・拡張スロットなどを決める'),
          h('li', {}, 'LAN は「LAN の配線」、電源は「電源の配線」にして、2 か所を順にクリック'),
          h('li', {}, 'ケーブルを選ぶと経路（柱・棚の縁に沿わせる、経由点）を選べる'),
          h('li', {}, '「通信を試す」で、送信元から宛先まで届くかと、どこで止まるかを見る'),
          h('li', {}, '機器やケーブルの「故障させる」「抜く」、上の「停電にする」で、止まったときの影響を見る'),
          h('li', {}, 'Tailscale・Cloudflare Tunnel・IPv6・NAT の戻りの通信はシミュレーションの対象外'))
      ),
    ];
  }

  /** 未設置に戻す。上に載っている機器も一緒に未設置に戻す。返り値: 一緒に戻した機器の名前 */
  function unplace(d) {
    const kids = M.stackedOn(state, d);
    d.placement = null;
    kids.forEach((k) => (k.placement = null));
    return kids.map((k) => k.name);
  }
  /**
   * ラックの U 数・寸法・棚板を変えたあと: 収まらなくなった棚板を外し、置けなくなった機器を未設置に戻す
   * （床・棚・柱に直接置いた機器を先に、上に重ねた機器をあとで確かめる）。説明は flash に出す
   */
  function recheckRack(r) {
    const msgs = [];
    if (r.kind === 'u19') {
      const out = (r.shelves || []).filter((s) => s.u > r.units);
      if (out.length) {
        r.shelves = r.shelves.filter((s) => !out.includes(s));
        msgs.push(`U 数の外になった棚板 ${out.map((s) => `${s.u}U`).join('・')} を外した`);
      }
    } else {
      const out = (r.shelves || []).filter((s) => s.z_mm > r.height_mm);
      if (out.length) {
        r.shelves = r.shelves.filter((s) => !out.includes(s));
        msgs.push(`高さの外になった棚板（${out.map((s) => `${s.z_mm} mm`).join('・')}）を外した`);
      }
    }
    const back = [];
    const inRack = () => state.devices.filter((d) => d.placement && M.rootPlace(state, d) === r.id);
    [inRack().filter((d) => !d.placement.on), inRack().filter((d) => d.placement.on)].forEach((list) => list.forEach((d) => {
      if (!d.placement) return;
      const why = M.canPlace(state, d, d.placement);
      if (!why) return;
      const kids = unplace(d);
      back.push(`${d.name}（${why}）${kids.length ? `と、上に載っていた ${kids.join('、')}` : ''}`);
    }));
    if (back.length) msgs.push(`置けなくなった機器を未設置に戻した: ${back.join('、')}`);
    if (msgs.length) flash(msgs.join('。'), 'error');
  }
  /** 寸法や構成を変えたあと: 置けなくなった機器（自分と、上に載っている機器）を未設置に戻す。返り値: 説明の文 */
  function recheckStack(d) {
    const msgs = [];
    if (d.placement) {
      const why = M.canPlace(state, d, d.placement);
      if (why) {
        const kids = unplace(d);
        msgs.push(`${d.name} を未設置に戻した（${why}）${kids.length ? `。上に載っていた ${kids.join('、')} も` : ''}`);
      }
    }
    M.stackedOn(state, d).forEach((k) => {
      if (!k.placement) return;
      const why = M.canPlace(state, k, k.placement);
      if (why) {
        const kids = unplace(k);
        msgs.push(`上に載っていた ${k.name} を未設置に戻した（${why}）${kids.length ? `。その上の ${kids.join('、')} も` : ''}`);
      }
    });
    return msgs.join('。');
  }
  function placementText(d) {
    const p = d.placement;
    if (!p) return '未設置';
    if (p.on) {
      const base = dev(p.on);
      const di = M.depthInfo(state, d, p);
      const depth = di && di.z > 0.5 ? `・前から ${Math.round(di.z)} mm 奥` : '';
      return `${base ? base.name : '?'} の天面（左から ${p.x_mm || 0} mm${depth}）${p.flip ? '・背面向き' : ''}${base && base.placement ? ` ← ${placementText(base)}` : ''}`;
    }
    if (p.outside && p.wall) return `壁（ラックの外の後ろ。左から ${p.x_mm} mm、高さ ${p.y_mm || 0} mm）`;
    if (p.outside) return `ラックの外（左から ${p.x_mm} mm${p.y_mm ? `、高さ ${p.y_mm} mm` : ''}）`;
    const r = state.racks.find((x) => x.id === p.rack);
    if (!r) return '?';
    if (p.side) return `${r.name} の${p.side === 'l' ? '左' : '右'}の側面（高さ ${p.y_mm} mm、前から ${p.z_mm || 0} mm）`;
    if (p.post) return `${r.name} の柱（${(M.POSTS.find((x) => x[0] === p.post) || [])[1]}）、高さ ${p.y_mm} mm`;
    const di = M.depthInfo(state, d, p);
    const depth = di && di.z > 0.5 ? `・前から ${Math.round(di.z)} mm 奥` : '';
    if (p.u != null) return `${r.name} の ${p.u}〜${p.u + (d.u || 1) - 1}U${di && di.z > 0.5 ? '・後ろのレール' : ''}${p.flip ? '（背面向き）' : ''}`;
    const sh = M.rackShelves(r).find((x) => x.id === p.shelf);
    return `${r.name} の ${sh ? sh.label : '?'}（左から ${p.x_mm} mm${depth}）${p.flip ? '・背面向き' : ''}`;
  }
  function relength(devId) {
    state.cables.forEach((c) => {
      if ((c.a.dev === devId || c.b.dev === devId) && c.autoLength) {
        const l = M.estimateLength(state, c, 'lan');
        if (l != null) c.length_m = l;
      }
    });
    (state.powerCables || []).forEach((c) => {
      if ((c.from.dev === devId || c.to.dev === devId) && c.autoLength) {
        const l = M.estimateLength(state, c, 'power');
        if (l != null) c.length_m = l;
      }
    });
  }
  function tryPlace(d, p) {
    const why = M.canPlace(state, d, p);
    if (why) {
      flash(`置けない: ${why}`, 'error');
      renderPanel();
      return;
    }
    d.placement = p;
    relength(d.id);
    commit();
  }

  function panelDevice(d) {
    const up = ctx.power.up.get(d.id);
    const t = M.CATALOG[d.type] || {};
    const out = [];
    // 見出し
    out.push(h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h3', {}, d.name),
        h('span', { class: `chip ${up ? 'ok' : 'bad'}` }, up ? '動いている' : `止まっている: ${ctx.power.why.get(d.id) || ''}`)),
      field('名前', inp(d.name, (v) => { d.name = v; commit(); })),
      h('div', { class: 'grid2' },
        h('div', {}, h('div', { class: 'note' }, '型'), h('div', {}, typeLabel(d))),
        field('型番（メモ）', inp(d.model, (v) => { d.model = v; commit(); }))),
      d.note ? h('p', { class: 'note' }, d.note) : null,
      d.ledger ? h('p', { class: 'note' }, h('a', { href: d.ledger, target: '_blank', rel: 'noopener' }, '構成台帳の行を開く')) : null,
      h('div', { class: 'row' },
        h('button', { class: `btn ${d.failed ? 'primary' : 'danger'}`, onclick: () => { d.failed = !d.failed; commit(); } }, d.failed ? '故障を直す' : '故障させる'),
        h('button', { class: 'btn', onclick: () => { d.power.on = d.power.on === false; commit(); } }, d.power.on === false ? '電源を入れる' : '電源を切る'),
        h('button', { class: 'btn danger', onclick: () => removeDevice(d) }, '機器を消す'))
    ));
    out.push(panelPlacement(d));
    out.push(panelSpec(d));
    out.push(panelPowerOf(d));
    if ((d.slots || []).length) out.push(panelSlots(d));
    if (d.ports.length || !M.isSource(d)) out.push(panelPorts(d));
    if (!M.isSource(d)) out.push(panelNet(d));
    return out;
  }

  function panelPlacement(d) {
    const p = d.placement;
    const tr = M.traits(d);
    // 天面に載せられる機器（大きさが合い、上に空きがあるもの）
    const bases = state.devices.filter((b) => (p && p.on === b.id) || (M.canCarry(state, b, d) && M.findSpotOn(state, d, b)));
    const rackOpts = [['', '未設置'], ['__outside__', 'ラックの外'], ...(tr.mount ? [['__wall__', '壁（ラックの外の後ろ）']] : []), ...state.racks.map((r) => [r.id, r.name]), ...(bases.length || (p && p.on) ? [['__on__', 'ほかの機器の天面']] : [])];
    const curRack = !p ? '' : p.on ? '__on__' : p.outside ? (p.wall ? '__wall__' : '__outside__') : p.rack;
    const r = p && !p.outside ? state.racks.find((x) => x.id === p.rack) : null;
    // 置き方: U / 棚 / 柱
    const how = !p || p.outside || p.on ? null : p.post ? 'post' : p.side ? 'side' : p.u != null ? 'u' : 'shelf';
    const howOpts = [];
    if (r && r.kind === 'u19' && d.u) howOpts.push(['u', 'U に付ける（ラックマウント）']);
    if (r && !tr.postOnly) howOpts.push(['shelf', r.kind === 'u19' ? '棚板か底に置く' : '棚に置く']);
    if (r && M.isPostMountable(d)) howOpts.push(['post', '柱に付ける']);
    if (r && tr.mount) howOpts.push(['side', '側面に付ける']);
    const firstSpot = (rk, mode) => {
      if (mode === 'side') {
        for (const side of ['l', 'r']) for (let y = 1200; y >= 0; y -= 100) {
          const q = { rack: rk.id, side, y_mm: Math.min(y, Math.max(0, Math.floor(M.rackHeight(rk) - M.mountDims(d, 'side').h))), z_mm: 0 };
          if (!M.canPlace(state, d, q)) return q;
        }
        return null;
      }
      if (mode === 'post') return M.POSTS.map(([pp]) => ({ rack: rk.id, post: pp, y_mm: 150 })).find((q) => !M.canPlace(state, d, q));
      if (mode === 'u') {
        for (let u = rk.units - (d.u || 1) + 1; u >= 1; u--) if (!M.canPlace(state, d, { rack: rk.id, u })) return { rack: rk.id, u };
        return null;
      }
      for (const sh of M.rackShelves(rk)) {
        const q = { rack: rk.id, shelf: sh.id, x_mm: 0 };
        if (!M.canPlace(state, d, q)) return q;
      }
      return null;
    };
    // 奥行の位置（前から何 mm 奥か。天面に載せたものは、下の機器の前の端から）
    const di = p && !p.post ? M.depthInfo(state, d, p) : null;
    const maxZ = di ? Math.max(0, Math.floor(di.inner - di.d)) : 0;
    const depthRow = di && how !== 'u' ? h('div', {},
      h('div', { class: 'grid2' },
        field(`奥行の位置（${p.on ? '下の機器の前の端から' : '前から'} mm、0〜${maxZ}）`, num(Math.round(di.z), (v) => tryPlace(d, { ...p, z_mm: Math.max(0, v || 0) }), { step: 10, min: 0, max: maxZ, id: 'depthZ' })),
        h('div', { class: 'row', style: 'align-self:end' },
          h('button', { class: 'btn', onclick: () => tryPlace(d, { ...p, z_mm: 0 }) }, '前に寄せる'),
          h('button', { class: 'btn', onclick: () => tryPlace(d, { ...p, z_mm: maxZ }) }, '後ろに寄せる'))),
      h('p', { class: 'note' }, '側面図でドラッグしても動かせる。前後に重ねて置ける（奥の機器は正面図で点線の輪郭になる）')) : null;
    return h('div', { class: 'card' },
      h('h3', {}, '置き場所'),
      h('p', { class: 'note' }, placementText(d)),
      h('div', { class: 'grid2' },
        field('どこに', sel(curRack, rackOpts, (v) => {
          if (!v) { const kids = unplace(d); if (kids.length) flash(`上に載っていた ${kids.join('、')} も未設置に戻した`); commit(); return; }
          if (v === '__on__') {
            // 同じラックの機器を先に試す
            const here = M.rootPlace(state, d);
            const order = bases.slice().sort((a, b) => (M.rootPlace(state, b) === here) - (M.rootPlace(state, a) === here));
            for (const b of order) {
              const spot = M.findSpotOn(state, d, b);
              if (spot) { tryPlace(d, spot); return; }
            }
            flash('天面に載せられる機器が無い（大きさ・上の棚板やほかの機器を確かめる）', 'error');
            renderPanel();
            return;
          }
          if (v === '__outside__') { tryPlace(d, { outside: true, x_mm: 0, y_mm: d.type === 'outlet' ? 250 : 0 }); return; }
          if (v === '__wall__') { tryPlace(d, { outside: true, x_mm: p && p.outside ? p.x_mm || 0 : 0, y_mm: 1800, wall: true }); return; }
          const rk = state.racks.find((x) => x.id === v);
          const spot = M.findSpot(state, d, rk);
          if (spot) tryPlace(d, spot);
          else { flash(`${rk.name} に空きが無い`, 'error'); renderPanel(); }
        })),
        howOpts.length > 1 ? field('置き方', sel(how, howOpts, (v) => {
          const spot = firstSpot(r, v);
          if (spot) tryPlace(d, spot);
          else { flash('その置き方で空いている場所が無い', 'error'); renderPanel(); }
        })) : h('span')),
      how === 'u' ? h('div', { class: 'grid2' },
        field('下端の U', num(p.u, (v) => tryPlace(d, { ...p, u: v || 1 }), { min: 1, max: r.units })),
        field('付けるレール', sel(di && di.z > 0.5 ? 'rear' : 'front', [['front', '前のレール'], ['rear', '後ろのレール']], (v) => tryPlace(d, { ...p, z_mm: v === 'rear' ? maxZ : 0 })))) : null,
      how === 'u' ? check(p.flip, (v) => tryPlace(d, { ...p, flip: v, z_mm: di ? Math.round(di.z) : 0 }), '背面向きに付ける（前面がラックの後ろ）') : null,
      how === 'shelf' ? h('div', { class: 'grid2' },
        field('棚', sel(p.shelf, M.rackShelves(r).map((sh) => [sh.id, sh.label]), (v) => tryPlace(d, { ...p, shelf: v }))),
        field('左からの位置（mm）', num(p.x_mm, (v) => tryPlace(d, { ...p, x_mm: v || 0 }), { step: 10, min: 0 }))) : null,
      how === 'shelf' ? check(p.flip, (v) => tryPlace(d, { ...p, flip: v, z_mm: di ? Math.round(di.z) : 0 }), '後ろ向きに置く（前面がラックの後ろ）') : null,
      how === 'side' ? h('div', { class: 'grid2' },
        field('側面', sel(p.side, [['l', '左'], ['r', '右']], (v) => tryPlace(d, { ...p, side: v }))),
        field('高さ（mm、下端）', num(p.y_mm, (v) => tryPlace(d, { ...p, y_mm: v || 0 }), { step: 10, min: 0 }))) : null,
      how === 'side' ? h('p', { class: 'note' }, '広い面をラックの側板に当てて付ける。正面図ではラックの横に縁が、側面図では広い面が見える。正面図で側面の近くへ、側面図で上下・前後へドラッグしても動かせる') : null,
      how === 'post' ? h('div', { class: 'grid2' },
        field('柱', sel(p.post, M.POSTS, (v) => tryPlace(d, { ...p, post: v }))),
        field('高さ（mm、下端）', num(p.y_mm, (v) => tryPlace(d, { ...p, y_mm: v || 0 }), { step: 10, min: 0 }))) : null,
      p && p.on ? h('div', { class: 'grid2' },
        field('載せる機器', sel(p.on, bases.map((b) => [b.id, b.name]), (v) => {
          const spot = M.findSpotOn(state, d, dev(v));
          if (spot) tryPlace(d, spot);
          else { flash(`${dev(v).name} の天面には載せられない（大きさ・上の棚板やほかの機器を確かめる）`, 'error'); renderPanel(); }
        })),
        field('左からの位置（mm、下の機器の左端から）', num(p.x_mm || 0, (v) => tryPlace(d, { ...p, x_mm: v || 0 }), { step: 5, min: 0 }))) : null,
      p && p.on ? check(p.flip, (v) => tryPlace(d, { ...p, flip: v }), '後ろ向きに置く（前面がラックの後ろ）') : null,
      p && p.on ? h('p', { class: 'note' }, '下の機器を動かすと一緒に動く。下の機器を未設置に戻す・消すと、これも未設置に戻る。正面図・側面図で、ほかの機器の天面にドラッグしても載せられる') : null,
      p && p.outside ? h('div', { class: 'grid2' },
        field('左からの位置（mm）', num(p.x_mm, (v) => tryPlace(d, { ...p, x_mm: v || 0 }), { step: 10, min: 0 })),
        field(p.wall ? '高さ（mm、下端）' : '高さ（mm、机や壁のコンセント）', num(p.y_mm, (v) => tryPlace(d, { ...p, y_mm: v || 0 }), { step: 10, min: 0 }))) : null,
      p && p.wall ? h('p', { class: 'note' }, '背面を壁に当て、広い面を部屋に向けて付ける。壁側のポートのケーブルは、壁に沿って下へ出す') : null,
      depthRow
    );
  }

  /** 構成（ポートの数・形・拡張スロットなど）。汎用の型だけ */
  function panelSpec(d) {
    const t = M.CATALOG[d.type] || {};
    if (!t.fields) {
      return h('div', { class: 'card' },
        h('h3', {}, '構成'),
        h('p', { class: 'note' }, t.real
          ? '実在の型（台帳から取り込んだ機器）。ポートの並びは型のまま。ポートの名前・種類・速度・位置は下の「ポート」で直せる'
          : '台帳の設備（寸法・ポートは不明）。ポートは下の「ポート」で足せる'));
    }
    const spec = { ...(t.defaults || {}), ...(d.spec || {}) };
    const set = (key, v) => {
      const gone = M.applySpec(d, { [key]: v });
      const lost = dropRefs(d, gone);
      renameRefs(d, gone.renamed);
      // 寸法や U が変わって、今の場所に置けなくなったら未設置に戻す（上に載っている機器も確かめる）
      const re = recheckStack(d);
      const moved = re ? `。${re}` : '';
      relength(d.id);
      flash(`構成を変えた${lost ? `。外したケーブル ${lost} 本（消えたポート・口につながっていた）` : ''}${moved}`, lost || moved ? 'error' : 'info');
      commit();
    };
    const fields = t.fields.map((f) => {
      const v = spec[f.key];
      if (f.type === 'check') return h('div', { class: 'li-check' }, check(v, (x) => set(f.key, x), f.label));
      if (f.type === 'select') return field(f.label, sel(v, f.options, (x) => set(f.key, f.num ? Number(x) : x), { 'data-spec': f.key }));
      return field(`${f.label}（${f.min}〜${f.max}）`, num(v, (x) => set(f.key, Math.max(f.min, Math.min(f.max, Math.round(x ?? f.min)))), { min: f.min, max: f.max, 'data-spec': f.key }));
    });
    return h('div', { class: 'card' },
      h('h3', {}, '構成'),
      h('div', { class: 'spec-grid' }, fields),
      d.specNote ? h('p', { class: 'note unk-note' }, d.specNote) : null,
      h('p', { class: 'note' }, '構成を変えると、寸法とポート・スロット・電源の口の並びを型から作り直す。型の番号のままのポートは新しい番号に付け直す（例: RJ45 を増やすと SFP は末尾の番号へ。ケーブルと VLAN も付いていく）。名前を変えたポート、手で動かした位置、手で足したポート、残ったスロットのカードはそのまま。消えたポートや口につながっていたケーブルは外れる'));
  }
  /** 消えたポート・電源の口・コンセントにつながっていたケーブルを外す。返り値: 外した本数 */
  function dropRefs(d, gone) {
    const gp = new Set(gone.ports || []);
    const gi = new Set(gone.inlets || []);
    const gs = new Set(gone.sockets || []);
    const n0 = state.cables.length + (state.powerCables || []).length;
    state.cables = state.cables.filter((c) => !((c.a.dev === d.id && gp.has(c.a.port)) || (c.b.dev === d.id && gp.has(c.b.port))));
    state.powerCables = (state.powerCables || []).filter((c) => !((c.to.dev === d.id && gi.has(c.to.inlet)) || (c.from.dev === d.id && gs.has(c.from.socket))));
    const net = d.net || {};
    if (net.portVlan) gp.forEach((id) => delete net.portVlan[id]);
    (net.ifaces || []).forEach((i) => { if (i.port && gp.has(i.port)) delete i.port; });
    (net.bridges || []).forEach((br) => { br.ports = (br.ports || []).filter((x) => !gp.has(x)); });
    return n0 - state.cables.length - state.powerCables.length;
  }

  /** 構成を変えて名前が付け直されたポート（{前: 新}）を、ケーブル・VLAN・IF・ブリッジの参照でも付け直す（同時に置き換える） */
  function renameRefs(d, map) {
    if (!map || !Object.keys(map).length) return;
    const to = (id) => (Object.prototype.hasOwnProperty.call(map, id) ? map[id] : id);
    state.cables.forEach((c) => [c.a, c.b].forEach((e) => { if (e.dev === d.id) e.port = to(e.port); }));
    const net = d.net || {};
    if (net.portVlan) {
      const pv = {};
      Object.entries(net.portVlan).forEach(([k, v]) => { pv[to(k)] = v; });
      net.portVlan = pv;
    }
    (net.ifaces || []).forEach((i) => { if (i.port) i.port = to(i.port); });
    (net.bridges || []).forEach((b) => { b.ports = (b.ports || []).map(to); });
  }
  /** 寸法と電源（電源の口・コンセント・UPS） */
  function panelPowerOf(d) {
    const inlets = d.power.inlets || [];
    const feed = (i) => (state.powerCables || []).find((c) => c.to.dev === d.id && c.to.inlet === i.id);
    const usedBy = (s) => (state.powerCables || []).find((c) => c.from.dev === d.id && c.from.socket === s.id);
    const src = ctx.power.sources.get(d.id);
    return h('div', { class: 'card' },
      h('h3', {}, '寸法と電源'),
      d.sizeNote ? h('p', { class: `note${/未確認/.test(d.sizeNote) ? ' unk-note' : ''}` }, d.sizeNote) : null,
      h('div', { class: 'grid3' },
        field('幅 W（mm）', num(d.size.w, (v) => { d.size.w = within(v, 5, 5000, 10); sizeChanged(d); }, { min: 5, max: 5000 })),
        field('奥行 D（mm）', num(d.size.d, (v) => { d.size.d = within(v, 5, 5000, 10); sizeChanged(d); }, { min: 5, max: 5000 })),
        field('高さ H（mm）', num(d.size.h, (v) => { d.size.h = within(v, 5, 5000, 10); sizeChanged(d); }, { min: 5, max: 5000 }))),
      h('div', { class: 'grid3' },
        field('ラックの U 数', num(d.u, (v) => { d.u = v == null || v < 1 ? null : Math.round(within(v, 1, 60, 1)); if (d.u) d.size.h = Math.round(d.u * M.U_MM); sizeChanged(d); }, { min: 1, max: 60, placeholder: '付けない' })),
        field('色', h('input', { type: 'color', value: d.color || '#334155', onchange: (e) => { d.color = e.target.value; commit(); } })),
        !M.isSource(d) || d.source.kind === 'ups'
          ? field('消費電力（W）', num(d.power.watts, (v) => { d.power.watts = v == null ? null : within(v, 0, 100000, null); d.power.note = '手で入力'; commit(); }, { placeholder: '未入力', step: 0.1, min: 0 }))
          : field('上限（W）', num(d.source.limit_w, (v) => { d.source.limit_w = within(v, 0, 100000, 0); commit(); }, { step: 100, min: 0 }))),
      d.power.note && d.power.note !== d.sizeNote ? h('p', { class: 'note' }, d.power.note) : null,
      inlets.length ? h('div', {},
        h('p', { class: 'note' }, `電源の口（${inlets.length}）`),
        h('table', { class: 'tbl' }, h('tbody', {}, inlets.map((i) => {
          const c = feed(i);
          return h('tr', {},
            h('td', { class: 'mono' }, i.id),
            h('td', {}, { c14: 'C14 インレット', dc: 'DC（AC アダプタ）', plug: 'プラグ（コード）' }[i.kind] || i.kind),
            h('td', {}, c ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); select('pcable', c.id); } }, `${dev(c.from.dev)?.name || c.from.dev} の ${c.from.socket}${c.assumed ? '（例）' : ''}`) : h('span', { class: 'note' }, '未接続')),
            h('td', {}, c ? h('button', { class: 'btn', onclick: () => { state.powerCables = state.powerCables.filter((x) => x !== c); commit(); } }, '外す') : null));
        }))),
        h('button', { class: 'btn', onclick: () => { let n = inlets.length + 1; while (inlets.some((x) => x.id === `PSU${n}`)) n++; inlets.push({ id: `PSU${n}`, kind: 'c14', face: 'rear', manual: true }); commit(); } }, '電源の口を足す（冗長電源など）')) : h('p', { class: 'note' }, '電源の口は無い（建物の設備など、電源を扱わないもの）'),
      !inlets.some((i) => feed(i)) && inlets.length && !M.isSource(d) ? h('p', { class: 'note' }, '電源ケーブルがつながっていないので、壁から給電しているとみなしている（停電では止まる）') : null,
      (d.sockets || []).length ? h('div', {},
        h('p', { class: 'note' }, `コンセントの口（${d.sockets.length}）・負荷 ${src ? src.load : 0} W / 上限 ${src ? src.limit : '—'} W${src && src.over ? '（超えている）' : ''}`),
        h('div', { class: 'row', style: 'gap:4px' }, d.sockets.map((s) => {
          const c = usedBy(s);
          return h('button', { class: `btn${c ? '' : ' ghost'}`, title: c ? `${dev(c.to.dev)?.name || c.to.dev} の ${c.to.inlet}` : '空き', onclick: () => (c ? select('pcable', c.id) : null) }, `${s.id}: ${c ? (dev(c.to.dev)?.name || c.to.dev) : '空き'}`);
        }))) : null,
      d.source && d.source.kind === 'ups' && d.ups ? h('div', { class: 'grid2' },
        field('出力の上限（W）', num(d.ups.watts, (v) => { d.ups.watts = within(v, 0, 100000, 0); d.source.limit_w = d.ups.watts; commit(); }, { min: 0 })),
        field('電池の容量（Wh）', num(d.ups.wh, (v) => { d.ups.wh = within(v, 0, 100000, 0); commit(); }, { min: 0 }))) : null,
      d.source && d.source.kind === 'ups' && ctx.power.ups.get(d.id) ? (() => {
        const u = ctx.power.ups.get(d.id);
        return h('p', { class: 'note' }, `停電時の持ち時間の目安 ${u.runtimeMin != null ? `${u.runtimeMin} 分` : '—'}（電池の容量 ÷ 負荷。変換の損失や電池の劣化は入れていない）`);
      })() : null
    );
  }

  function sizeChanged(d) {
    const re = recheckStack(d);
    if (re) flash(re, 'error');
    relength(d.id);
    commit();
  }

  /** 拡張スロットとカード */
  function panelSlots(d) {
    return h('div', { class: 'card' },
      h('h3', {}, `拡張スロット（${d.slots.length}）`),
      h('p', { class: 'note' }, 'カード（NIC）を挿すと、そのポートが背面のスロットの金具に出る。抜くと、そのポートにつながっていたケーブルも外れる。スロットの数と高さ（フルハイト・ロープロファイル）は「構成」で変える'),
      h('table', { class: 'tbl' }, h('tbody', {}, d.slots.map((s) => h('tr', {},
        h('td', {}, s.label),
        h('td', {}, sel(s.card ? s.card.type : '', [['', '空き'], ...Object.entries(M.NIC_CARDS).map(([k, c]) => [k, c.label])], (v) => {
          const gone = M.removeCard(d, s.id);
          dropRefs(d, { ports: gone });
          if (v) M.insertCard(d, s.id, v);
          flash(v ? `${s.label} に ${M.NIC_CARDS[v].label} を挿した` : `${s.label} のカードを抜いた`);
          commit();
        }, { 'aria-label': `${s.label} のカード` })))))));
  }

  function cableAt(devId, portId) {
    return state.cables.find((c) => (c.a.dev === devId && c.a.port === portId) || (c.b.dev === devId && c.b.port === portId));
  }
  const SPEED_OPTS = [['', '不明'], [100, '100M'], [1000, '1G'], [2500, '2.5G'], [5000, '5G'], [10000, '10G']];
  const MEDIA_OPTS = [['rj45', 'RJ45'], ['sfp', 'SFP / SFP+'], ['sfp-rj45', 'SFP（RJ45 モジュール）']];
  function panelPorts(d) {
    const linkOf = new Map(ctx.links.map((l) => [l.id, l]));
    const onLabel = (p) => (!p.on || p.on === 'onboard' ? 'オンボード' : ((d.slots || []).find((s) => s.id === p.on) || {}).label || p.on);
    const rows = d.ports.map((p) => {
      const c = cableAt(d.id, p.id);
      const other = c ? (c.a.dev === d.id && c.a.port === p.id ? c.b : c.a) : null;
      const l = c && linkOf.get(c.id);
      const mediaVal = p.media === 'sfp' ? (p.module === 'rj45' ? 'sfp-rj45' : 'sfp') : 'rj45';
      return h('tr', {},
        h('td', { class: 'mono' }, inp(p.id, (v) => renamePort(d, p, v), { 'aria-label': 'ポートの名前', style: 'width:64px' }), h('div', { class: 'note' }, onLabel(p))),
        h('td', {}, sel(mediaVal, MEDIA_OPTS, (v) => { p.media = v === 'rj45' ? 'rj45' : 'sfp'; p.module = v === 'sfp-rj45' ? 'rj45' : undefined; commit(); }, { 'aria-label': '種類' }),
          sel(p.speed ?? '', SPEED_OPTS, (v) => { p.speed = v === '' ? null : Number(v); commit(); }, { 'aria-label': '速度' })),
        h('td', {}, sel(p.face || 'front', [['front', '前'], ['rear', '背']], (v) => { p.face = v; delete p.x_mm; delete p.y_mm; delete p.moved; commit(); }, { 'aria-label': '面' }),
          p.moved ? h('button', { class: 'btn', title: '手で動かした位置をやめる（型の位置か、I/O の範囲の空きに戻す）', 'aria-label': `${p.id} の位置を戻す`, onclick: () => resetPortPos(d, p) }, '位置を戻す') : null),
        h('td', {}, c
          ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); select('cable', c.id); } },
            `${dev(other.dev)?.name || other.dev} ${other.port}`, h('br'), h('small', { class: l && l.up ? '' : 'note' }, l && l.up ? `${S.fmtSpeed(l.speed)}${l.downshift ? '（低下）' : ''}${c.assumed ? '・仮' : ''}` : 'つながらない'))
          : h('span', { class: 'note' }, '空き')),
        h('td', {}, c ? h('button', { class: 'btn', onclick: () => { state.cables = state.cables.filter((x) => x !== c); commit(); } }, '外す')
          : h('button', { class: 'btn', title: 'ポートを消す', 'aria-label': `${p.id} を消す`, onclick: () => { d.ports = d.ports.filter((x) => x !== p); dropRefs(d, { ports: [p.id] }); commit(); } }, '×')));
    });
    // つなぐ
    const freeMine = d.ports.filter((p) => !cableAt(d.id, p.id));
    const others = state.devices.filter((x) => x.id !== d.id && x.ports.length);
    const conn = { mine: freeMine[0]?.id || '', dev: '', port: '', kind: 'cat6' };
    const portSel = h('select', { 'aria-label': '相手のポート' });
    const fillPorts = () => {
      const od = dev(conn.dev);
      const free = od ? od.ports.filter((p) => !cableAt(od.id, p.id)) : [];
      portSel.replaceChildren(...free.map((p) => h('option', { value: p.id }, `${p.id}${p.media === 'sfp' ? '（SFP）' : ''}`)));
      conn.port = free[0]?.id || '';
    };
    portSel.addEventListener('change', (e) => (conn.port = e.target.value));
    return h('div', { class: 'card' },
      h('h3', {}, `ポート（${d.ports.length}）`),
      d.portNote ? h('p', { class: 'note' }, d.portNote) : null,
      h('div', { style: 'overflow-x:auto' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['名前', '種類・速度', '面', 'つながる先', ''].map((tt) => h('th', {}, tt)))), h('tbody', {}, rows))),
      h('div', { class: 'row' },
        h('button', { class: 'btn', id: 'addPort', onclick: () => addPort(d, 'rj45') }, 'RJ45 を足す'),
        h('button', { class: 'btn', onclick: () => addPort(d, 'sfp') }, 'SFP を足す')),
      h('p', { class: 'note' }, '足したポートは、その面の I/O の範囲（選ぶと点線の枠）の空いているところに並ぶ。正面図・背面図で、選んだ機器のポート・電源の口・コンセントはドラッグで動かせる'),
      freeMine.length && others.length ? h('div', { class: 'grid2' },
        field('このポート', sel(conn.mine, freeMine.map((p) => [p.id, p.id]), (v) => (conn.mine = v))),
        field('ケーブル', sel(conn.kind, Object.entries(S.CABLES).map(([k, c]) => [k, c.label]), (v) => (conn.kind = v))),
        field('相手の機器', sel('', [['', '選ぶ'], ...others.map((x) => [x.id, x.name])], (v) => { conn.dev = v; fillPorts(); })),
        field('相手のポート', portSel),
        h('button', { class: 'btn primary', onclick: () => {
          if (!conn.dev || !conn.port || !conn.mine) { flash('相手の機器とポートを選んでください', 'error'); renderPanel(); return; }
          addCable({ dev: d.id, port: conn.mine }, { dev: conn.dev, port: conn.port }, conn.kind);
        } }, 'ケーブルでつなぐ')) : null
    );
  }
  /** ポートを手で足す（manual: 構成を変えても残す）。面はオンボードのポートの多い面 */
  function addPort(d, media) {
    const onb = d.ports.filter((p) => !p.on || p.on === 'onboard');
    const rear = onb.filter((p) => p.face === 'rear').length;
    const faceDefault = onb.length ? (rear * 2 >= onb.length ? 'rear' : 'front') : d.ioAreas && d.ioAreas.rear && !d.ioAreas.front ? 'rear' : 'front';
    d.ports.push({ id: nextPortId(d), media, speed: media === 'sfp' ? 10000 : 1000, face: faceDefault, on: 'onboard', manual: true });
    commit();
  }
  /** 手で動かした位置をやめる。型のポートは型の位置に、手で足したポートは I/O の範囲の空きに */
  function resetPortPos(d, p) {
    delete p.moved;
    const t = M.CATALOG[d.type];
    const tpl = t && !p.manual && (!p.on || p.on === 'onboard') ? t.build({ ...(t.defaults || {}), ...(d.spec || {}) }).ports.find((x) => x.id === (p.key || p.id)) : null;
    if (tpl && tpl.x_mm != null) { p.x_mm = tpl.x_mm; p.y_mm = tpl.y_mm; p.face = tpl.face; }
    else { delete p.x_mm; delete p.y_mm; }
    commit();
  }
  function nextPortId(d) {
    let i = d.ports.length + 1;
    while (d.ports.some((p) => p.id === `p${i}`)) i++;
    return `p${i}`;
  }
  function renamePort(d, p, v) {
    v = v.trim();
    if (!v || d.ports.some((x) => x !== p && x.id === v)) { flash('ポートの名前が空か、重なっている', 'error'); renderPanel(); return; }
    state.cables.forEach((c) => [c.a, c.b].forEach((e) => { if (e.dev === d.id && e.port === p.id) e.port = v; }));
    const net = d.net || {};
    if (net.portVlan && p.id in net.portVlan) { net.portVlan[v] = net.portVlan[p.id]; delete net.portVlan[p.id]; }
    (net.ifaces || []).forEach((i) => { if (i.port === p.id) i.port = v; });
    (net.bridges || []).forEach((b) => { b.ports = (b.ports || []).map((x) => (x === p.id ? v : x)); });
    p.id = v;
    commit();
  }

  /** 一覧の編集（行の追加・削除・並べ替え）。右の欄は狭いので、1 行を小さなカードにして項目を折り返す */
  function editList(list, cols, opts) {
    opts = opts || {};
    const items = list.map((row, i) => {
      const fields = cols.map((c) => {
        let el;
        const set = (v) => { row[c.key] = v; if (opts.onRow) opts.onRow(row, c.key); commit(); };
        const put = c.onSet ? (v) => c.onSet(row, v) : set;
        if (c.type === 'select') el = sel(row[c.key] ?? '', c.options(row), (v) => put(c.num ? (v === '' ? null : Number(v)) : v || null));
        else if (c.type === 'check') return h('div', { class: 'li-check' }, check(row[c.key], put, c.label));
        else if (c.type === 'number') el = num(row[c.key], put, c.attrs || {});
        else if (c.type === 'color') el = h('input', { type: 'color', value: c.get ? c.get(row) : row[c.key] || '#888888', onchange: (e) => put(e.target.value) });
        else el = inp(c.get ? c.get(row) : row[c.key], (v) => (c.onSet ? c.onSet(row, v) : c.set ? (c.set(row, v), commit()) : set(v || null)), { placeholder: c.ph || '' });
        return h('label', { class: `f${c.wide ? ' wide' : ''}`, for: el.id || (el.id = fid('l')) }, c.label, el);
      });
      return h('div', { class: 'li' },
        h('div', { class: 'li-head' },
          opts.reorder ? h('span', { class: 'li-no mono' }, `${i + 1}`) : null,
          h('span', { class: 'li-title' }, opts.title ? opts.title(row) : ''),
          opts.reorder ? [
            h('button', { class: 'btn', 'aria-label': '上へ', title: '上へ（先に評価）', disabled: i === 0 ? true : null, onclick: () => { list.splice(i - 1, 0, list.splice(i, 1)[0]); opts.onReorder && opts.onReorder(); commit(); } }, '↑'),
            h('button', { class: 'btn', 'aria-label': '下へ', title: '下へ', disabled: i === list.length - 1 ? true : null, onclick: () => { list.splice(i + 1, 0, list.splice(i, 1)[0]); opts.onReorder && opts.onReorder(); commit(); } }, '↓'),
          ] : null,
          h('button', { class: 'btn', 'aria-label': '消す', title: '消す', onclick: () => { list.splice(i, 1); opts.onReorder && opts.onReorder(); commit(); } }, '×')),
        h('div', { class: 'li-body' }, fields));
    });
    return h('div', { class: 'list' }, items,
      h('button', { class: 'btn', style: 'justify-self:start', onclick: () => { list.push(opts.make ? opts.make() : {}); opts.onReorder && opts.onReorder(); commit(); } }, opts.addLabel || '足す'));
  }

  function panelNet(d) {
    const net = (d.net = d.net || { role: 'host' });
    const portOpts = () => [['', '—'], ...d.ports.map((p) => [p.id, p.id])];
    const parts = [
      h('h3', {}, 'ネットワーク'),
      h('div', { class: 'grid2' },
        field('役割', sel(net.role || 'host', [['host', '端末・サーバ'], ['switch', 'スイッチ'], ['ap', '無線 AP（ブリッジ）'], ['router', 'ルータ'], ['hypervisor', 'ハイパーバイザ'], ['patch', 'パッチパネル'], ['none', 'なし']], (v) => { net.role = v; if (v === 'router' || v === 'hypervisor') net.forward = true; commit(); })),
        check(net.forward, (v) => { net.forward = v; commit(); }, 'パケットを転送する（ルータとして動く）')),
    ];
    const vlanCol = { key: 'vlan', label: 'VLAN', type: 'select', num: true, options: (row) => vlanOptions(row.vlan) };
    if (net.role === 'switch' || net.role === 'ap' || net.role === 'router') {
      const managed = !!net.portVlan;
      if (net.role !== 'router') parts.push(check(managed, (v) => { net.portVlan = v ? Object.fromEntries(d.ports.map((p) => [p.id, 1])) : undefined; commit(); }, 'ポート VLAN を使う（マネージドスイッチ）'));
      if (net.role === 'router' || managed) {
        net.portVlan = net.portVlan || {};
        parts.push(h('p', { class: 'note' }, 'ポートごとの VLAN（空ならルータのポートとして単独で使う）'),
          h('div', { class: 'row', style: 'gap:4px' }, d.ports.map((p) => h('label', { class: 'f', style: 'width:76px' }, p.id,
            sel(net.portVlan[p.id] ?? '', vlanOptions(net.portVlan[p.id]), (v) => { if (v === '') delete net.portVlan[p.id]; else net.portVlan[p.id] = Number(v); commit(); }, { 'aria-label': `${p.id} の VLAN` })))),
          h('button', { class: 'btn', style: 'justify-self:start', onclick: () => select('vlans') }, 'VLAN を足す・直す'));
      }
    }
    if (net.role !== 'hypervisor' && net.role !== 'patch' && net.role !== 'none') {
      net.ifaces = net.ifaces || [];
      parts.push(h('p', { class: 'note' }, 'IP を持つインタフェース（VLAN を書くと、その VLAN のポートとつながる。書かなければポートを選ぶ）'),
        editList(net.ifaces, [
          // 名前を変えたら、その入口のフィルタもついていく
          { key: 'name', label: '名前', w: '70px', onSet: (row, v) => {
            const old = row.name;
            v = (v || '').trim();
            if (!v || (net.ifaces || []).some((x) => x !== row && x.name === v)) { flash('インタフェースの名前が空か、重なっている', 'error'); renderPanel(); return; }
            row.name = v;
            (net.filters || []).forEach((f) => { if (f.iface === old) f.iface = v; });
            commit();
          } },
          ...(net.role === 'router' || net.portVlan ? [vlanCol] : []),
          { key: 'port', label: 'ポート', type: 'select', options: portOpts },
          { key: 'ip', label: 'IP/長さ', ph: '192.168.1.10/24', wide: true },
          { key: 'gw', label: 'ゲートウェイ', ph: '192.168.1.1' },
        ], { title: (r) => `${r.name || ''}${r.ip ? `　${r.ip}` : ''}`, make: () => ({ name: `if${net.ifaces.length + 1}`, ip: '' }), addLabel: 'インタフェースを足す' }));
    }
    if (net.role === 'hypervisor') {
      net.bridges = net.bridges || [];
      net.guests = net.guests || [];
      parts.push(h('p', { class: 'note' }, 'ブリッジ（物理ポートはカンマ区切り。NAT は外へ出るブリッジの名前）'),
        editList(net.bridges, [
          // 名前を変えたら、ゲストのブリッジと NAT の参照もついていく
          { key: 'name', label: '名前', w: '70px', onSet: (row, v) => {
            const old = row.name;
            v = (v || '').trim();
            if (!v || net.bridges.some((x) => x !== row && x.name === v)) { flash('ブリッジの名前が空か、重なっている', 'error'); renderPanel(); return; }
            row.name = v;
            net.guests.forEach((g) => { if (g.bridge === old) g.bridge = v; });
            net.bridges.forEach((b) => { if (b.nat === old) b.nat = v; });
            commit();
          } },
          { key: 'ports', label: 'ポート', get: (r) => (r.ports || []).join(','), set: (r, v) => (r.ports = v.split(',').map((x) => x.trim()).filter(Boolean)) },
          { key: 'ip', label: 'IP/長さ' },
          { key: 'gw', label: 'GW' },
          { key: 'nat', label: 'NAT', type: 'select', options: () => [['', '—'], ...net.bridges.map((b) => [b.name, b.name])] },
        ], { title: (r) => `${r.name || ''}${r.ip ? `　${r.ip}` : ''}`, make: () => ({ name: `vmbr${net.bridges.length}`, ports: [] }), addLabel: 'ブリッジを足す' }),
        h('p', { class: 'note' }, `ゲスト（${net.guests.length}）`),
        editList(net.guests, [
          { key: 'name', label: '名前' },
          { key: 'vmid', label: 'ID', type: 'number', w: '58px' },
          { key: 'bridge', label: 'ブリッジ', type: 'select', options: () => net.bridges.map((b) => [b.name, b.name]) },
          { key: 'ip', label: 'IP/長さ' },
          { key: 'gw', label: 'GW' },
          { key: 'status', label: '状態', type: 'select', options: () => [['running', '稼働'], ['stopped', '停止']] },
          { key: 'firewall', label: 'fw=1', type: 'check' },
        ], { title: (r) => `${r.vmid ?? ''} ${r.name || ''}`, make: () => ({ id: M.uid('g'), name: '新しいゲスト', bridge: net.bridges[0]?.name || '', ip: '', status: 'running' }), addLabel: 'ゲストを足す' }));
    }
    if (net.forward) {
      net.routes = net.routes || [];
      parts.push(h('p', { class: 'note' }, '経路（直結のサブネット以外。0.0.0.0/0 は既定の経路）'),
        editList(net.routes, [{ key: 'dst', label: '宛先', ph: '0.0.0.0/0' }, { key: 'via', label: '次の機器（IP）' }], { title: (r) => `${r.dst || ''} → ${r.via || ''}`, make: () => ({ dst: '0.0.0.0/0', via: '' }), addLabel: '経路を足す' }));
    }
    if (net.role === 'router') parts.push(panelFilters(d));
    if (net.role === 'host' || net.role === 'hypervisor') {
      const fw = net.fw;
      const ta = h('textarea', { class: 'json', style: 'min-height:120px', id: fid('fw') });
      ta.value = fw ? JSON.stringify(fw, null, 1) : '';
      parts.push(h('p', { class: 'note' }, 'ホストのファイアウォール（宛先がこの機器自身のときに見る。JSON。空なら無し）'),
        fw ? h('p', { class: 'note' }, `${fw.enabled ? '有効' : '無効'}・既定 ${fw.policyIn || 'DROP'}・規則 ${(fw.builtin || []).length + (fw.rules || []).length} 件${fw.source ? `（${fw.source}）` : ''}`) : null,
        h('details', {}, h('summary', {}, 'JSON で直す'), ta,
          h('button', { class: 'btn', onclick: () => {
            const v = ta.value.trim();
            if (!v) { delete net.fw; commit(); return; }
            try { net.fw = JSON.parse(v); commit(); } catch (e) { flash(`JSON が読めない: ${e.message}`, 'error'); renderPanel(); }
          } }, '反映する')));
    }
    return h('div', { class: 'card' }, parts);
  }

  function panelFilters(d) {
    const net = d.net;
    net.filters = net.filters || [];
    const renumber = (set) => set.rules.forEach((r, i) => (r.order = i + 1));
    const sets = net.filters.map((set) => {
      set.rules.sort((a, b) => a.order - b.order);
      return h('div', { class: 'card', style: 'padding:8px' },
        h('div', { class: 'row', style: 'justify-content:space-between' },
          h('b', {}, `入口 ${set.iface}`),
          h('label', { class: 'f', style: 'grid-auto-flow:column;align-items:center' }, 'どれにも当たらない時',
            sel(set.implicit || 'reject', [['reject', '破棄'], ['pass', '通す']], (v) => { set.implicit = v; commit(); }))),
        editList(set.rules, [
          { key: 'id', label: '番号', w: '64px' },
          { key: 'action', label: '動作', type: 'select', options: () => [['pass', '通す'], ['reject', '止める']] },
          { key: 'src', label: '送信元', ph: '*' },
          { key: 'dst', label: '宛先', ph: '*' },
          { key: 'established', label: '戻りの通信だけ（established）', type: 'check' },
          { key: 'note', label: 'メモ', wide: true },
        ], { title: (r) => `${r.id || '（番号なし）'}　${r.action === 'reject' ? '✕ 止める' : '○ 通す'}`, reorder: true, onReorder: () => renumber(set), make: () => ({ id: '', action: 'pass', src: '*', dst: '*', order: set.rules.length + 1 }), addLabel: 'フィルタを足す' }),
        h('button', { class: 'btn danger', style: 'justify-self:start', onclick: () => { net.filters = net.filters.filter((x) => x !== set); commit(); } }, 'この入口のフィルタをやめる'));
    });
    const ifs = (net.ifaces || []).map((i) => i.name).filter((n) => !net.filters.some((s) => s.iface === n));
    return h('div', { style: 'display:grid;gap:8px' },
      h('p', { class: 'note' }, 'フィルタは上から順に評価し、最初に当たったもので決まる。どれにも当たらなければ「どれにも当たらない時」の動作（RTX の secure filter は破棄）'),
      sets,
      ifs.length ? h('div', { class: 'row' }, h('span', { class: 'note' }, '入口を足す:'),
        ifs.map((n) => h('button', { class: 'btn', onclick: () => { net.filters.push({ iface: n, implicit: 'reject', rules: [] }); commit(); } }, n))) : null);
  }

  // ------------------------------------------------------------------ VLAN
  /** VLAN を選ぶ欄の選択肢（一覧に無い番号を使っていれば、それも出す） */
  function vlanOptions(cur) {
    const zs = (state.zones || []).slice().sort((a, b) => a.vlan - b.vlan);
    const opts = [['', '—'], ...zs.map((z) => [z.vlan, `${z.vlan} ${(z.name || '').replace(/^VLAN\d+\s*/, '')}`])];
    if (cur != null && !zs.some((z) => z.vlan === cur)) opts.push([cur, `${cur}（一覧に無い）`]);
    return opts;
  }
  /** VLAN の番号を変える。ポート VLAN・インタフェース・フィルタの入口の名前も一緒に変える */
  function renumberVlan(z, v) {
    v = Math.round(Number(v));
    if (!Number.isFinite(v) || v < 1 || v > 4094) { flash('VLAN の番号は 1〜4094', 'error'); renderPanel(); return; }
    if (state.zones.some((x) => x !== z && x.vlan === v)) { flash(`VLAN ${v} はもうある`, 'error'); renderPanel(); return; }
    const old = z.vlan;
    if (!z.color) z.color = M.vlanColor(state, old);
    z.vlan = v;
    if (/^VLAN\d+$/.test(z.name || '')) z.name = `VLAN${v}`;
    state.devices.forEach((d) => {
      const net = d.net || {};
      Object.keys(net.portVlan || {}).forEach((k) => { if (net.portVlan[k] === old) net.portVlan[k] = v; });
      (net.ifaces || []).forEach((i) => {
        if (i.vlan !== old) return;
        i.vlan = v;
        if (i.name === `vlan${old}`) {
          (net.filters || []).forEach((f) => { if (f.iface === i.name) f.iface = `vlan${v}`; });
          i.name = `vlan${v}`;
        }
      });
    });
    flash(`VLAN ${old} を ${v} にした（ポート VLAN・インタフェース・フィルタの入口も直した）`);
    commit();
  }
  function firstHost(cidr) {
    const c = S.parseCidr(cidr);
    return c && c.prefix < 31 ? S.ipStr(c.net + 1) : null;
  }
  function panelVlans() {
    state.zones = state.zones || [];
    const zs = state.zones;
    zs.sort((a, b) => a.vlan - b.vlan);
    const routers = state.devices.filter((d) => d.net && d.net.role === 'router' && d.net.portVlan);
    const newZone = () => {
      let n = 1;
      while (zs.some((z) => z.vlan === n)) n++;
      return { vlan: n, name: `VLAN${n}`, subnet: '', gateway: '', kind: 'lan', color: M.nextVlanColor(state) };
    };
    const helpers = [];
    zs.forEach((z) => {
      const use = M.vlanUsage(state, z.vlan);
      helpers.push(h('div', { class: 'li', 'data-vlan': z.vlan },
        h('div', { class: 'li-head' }, h('span', { class: 'vlan-dot', style: `background:${M.vlanColor(state, z.vlan)}` }), h('span', { class: 'li-title' }, `VLAN${z.vlan} ${(z.name || '').replace(/^VLAN\d+\s*/, '')}　${z.subnet || 'サブネット未入力'}`)),
        h('p', { class: 'note', style: 'margin:0' }, use.length ? `使っているところ: ${use.map((u) => u.what).join('、')}` : 'まだどこでも使っていない（ルータやスイッチのポートで、この VLAN を選ぶ）'),
        routers.filter((rt) => !(rt.net.ifaces || []).some((i) => i.vlan === z.vlan)).map((rt) => {
          const c = z.subnet ? S.parseCidr(z.subnet) : null;
          const gw = z.gateway || (z.subnet ? firstHost(z.subnet) : null);
          return c && gw
            ? h('button', { class: 'btn', style: 'justify-self:start', onclick: () => {
              rt.net.ifaces = rt.net.ifaces || [];
              rt.net.ifaces.push({ name: `vlan${z.vlan}`, vlan: z.vlan, ip: `${gw}/${c.prefix}` });
              if (!z.gateway) z.gateway = gw;
              flash(`${rt.name} に vlan${z.vlan}（${gw}/${c.prefix}）を足した。ポートをこの VLAN にするには、${rt.name} の「ポートごとの VLAN」で選ぶ`);
              commit();
            } }, `${rt.name} に vlan${z.vlan} のインタフェースを足す（${gw}/${c.prefix}）`)
            : h('p', { class: 'note', style: 'margin:0' }, `${rt.name} にこの VLAN のインタフェースが無い（サブネットを入れると、ここで足せる）`);
        })));
    });
    return [h('div', { class: 'card' },
      h('h3', {}, `VLAN（${zs.length}）`),
      h('p', { class: 'note' }, 'VLAN の一覧。色はケーブルとポートの色になる。番号はルータとスイッチの「ポートごとの VLAN」と、IP を持つインタフェースで選ぶ。番号を変えると、使っているところも一緒に変える。'),
      editList(zs, [
        { key: 'vlan', label: '番号', type: 'number', attrs: { min: 1, max: 4094 }, onSet: (row, v) => renumberVlan(row, v) },
        { key: 'name', label: '名前' },
        { key: 'subnet', label: 'サブネット', ph: '192.168.4.0/24', onSet: (row, v) => {
          const c = v ? S.parseCidr(v) : null;
          if (v && !c) { flash(`サブネットが読めない: ${v}`, 'error'); renderPanel(); return; }
          row.subnet = c ? c.cidr : '';
          commit();
        } },
        { key: 'gateway', label: 'ゲートウェイ', ph: '192.168.4.1' },
        { key: 'color', label: '色', type: 'color', get: (row) => M.vlanColor(state, row.vlan) },
      ], { title: (z) => `VLAN${z.vlan} ${(z.name || '').replace(/^VLAN\d+\s*/, '')}`, make: newZone, addLabel: 'VLAN を足す' })),
    h('div', { class: 'card' },
      h('h3', {}, '使っているところ・ルータのインタフェース'),
      h('p', { class: 'note' }, 'VLAN どうしの通信はルータのインタフェースを通る。インタフェースが無い VLAN は、ほかの VLAN やインターネットに出られない（シミュレーションでも同じ）。フィルタはルータのインタフェースの「入口」で足す'),
      helpers.length ? helpers : h('p', { class: 'note' }, 'VLAN が無い'))];
  }

  /** 経路の選び方（ケーブル・電源ケーブル共通） */
  function routeCard(c, kind) {
    const mode = M.routeMode(c);
    return h('div', { class: 'card' },
      h('h3', {}, '経路'),
      field('通し方', sel(mode, M.ROUTE_MODES, (v) => {
        if (v === 'manual') {
          const pts = V2.materialize(c, kind);
          c.route = { mode: 'manual', points: pts.length ? pts : [] };
        } else c.route = { mode: v };
        if (c.autoLength) c.length_m = M.estimateLength(state, c, kind);
        commit();
      })),
      mode === 'post' || mode === 'shelf'
        ? h('div', { class: 'grid2' },
          field('通す柱', sel((c.route && c.route.post) || 'auto', M.ROUTE_POSTS, (v) => { c.route = { ...c.route, post: v }; if (c.autoLength) c.length_m = M.estimateLength(state, c, kind); commit(); })),
          field('柱のどの面に沿わせるか', sel((c.route && c.route.face) || 'auto', M.POST_FACES, (v) => { c.route = { ...c.route, face: v === 'auto' ? undefined : v }; if (c.autoLength) c.length_m = M.estimateLength(state, c, kind); commit(); }, { 'aria-label': '柱の面' })))
        : null,
      mode === 'post' ? h('p', { class: 'note' }, '棚に置いた機器のポートからは、ポートの高さで柱へ渡さず、機器の前（背面のポートは後ろ）を棚板まで下ろし、棚板の縁に沿わせて柱へ行く。同じ棚の同じ縁どうしは柱へ行かず縁でつなぐ。機器の面が縁から遠い（80 mm より奥）なら棚の上に這わせる。19 インチラックの U に付けた機器は、ポートの高さで柱へ') : null,
      mode === 'post' || mode === 'shelf' ? h('p', { class: 'note' }, `柱の中ではなく、選んだ面の外側（面から 6 mm）を通す。いまは「${(M.POST_FACES.find((f) => f[0] === ((c.route && c.route.face) || 'auto')) || [])[1]}」。同じ面では LAN と電源を少し離して並べ、同じ種類が 2 本以上重なる所にはベルクロ（およそ 250 mm ごと）を描く`) : null,
      mode === 'manual'
        ? h('p', { class: 'note' }, `経由点 ${(c.route.points || []).length} 個。点をドラッグして動かす（正面図・背面図では左右と高さ、側面図では奥行と高さ）。線をダブルクリックで点を足し、点をダブルクリックで消す`)
        : h('p', { class: 'note' }, { auto: '両端の低いほうより下にたるませて結ぶ', post: '面から出して柱まで横に → 柱の面に沿って上下 → 相手の面の奥行まで → 相手へ。前後の行き来は両端の奥行の間で済ませる（ラックが違えば床を通る）', shelf: '下の棚板の高さまで下ろして横に通す。奥行を変えるのは棚の脇、段を変えるのは柱の面' }[mode] || ''),
      mode === 'manual' ? h('button', { class: 'btn', onclick: () => { c.route = { mode: M.DEFAULT_ROUTE }; commit(); } }, '経由点を消して柱に沿わせる（既定）に戻す') : null,
      h('p', { class: 'note' }, `経路の長さから出した目安: ${M.estimateLength(state, c, kind) ?? '—'} m（経路 × 1.1 ＋ 0.2 m を、よく売っている長さに切り上げ）`));
  }

  function panelCable(c) {
    const l = ctx.links.find((x) => x.id === c.id);
    const est = M.estimateLength(state, c, 'lan');
    return [h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h3', {}, 'LAN ケーブル'),
        h('span', { class: `chip ${l && l.up ? 'ok' : 'bad'}` }, l && l.up ? `${S.fmtSpeed(l.speed)} でつながる` : 'つながらない')),
      h('p', {}, S.cableName(state, c)),
      l && l.reason ? h('p', { class: 'note' }, l.reason) : null,
      c.note ? h('p', { class: 'note' }, c.note) : null,
      h('div', { class: 'grid2' },
        field('種類', sel(c.kind, Object.entries(S.CABLES).map(([k, x]) => [k, x.label]), (v) => { c.kind = v; commit(); })),
        field('長さ（m）', num(c.length_m, (v) => { c.length_m = v; c.autoLength = false; commit(); }, { step: 0.5, min: 0, placeholder: '不明' }))),
      h('p', { class: 'note' }, 'RJ45 どうしは LAN ケーブル（Cat5e / 6 / 6A）、SFP どうしは DAC か光ファイバ（モジュール）'),
      est != null ? h('button', { class: 'btn', onclick: () => { c.length_m = est; c.autoLength = true; commit(); } }, `長さを目安（${est} m）にする`) : null,
      h('div', { class: 'grid2' },
        field('色（空なら L2 の色）', h('input', { type: 'color', value: c.color || V2.cableColor(state, ctx, c), onchange: (e) => { c.color = e.target.value; commit(); } })),
        h('button', { class: 'btn', onclick: () => { c.color = null; commit(); } }, '色を既定に戻す')),
      check(c.assumed, (v) => { c.assumed = v; commit(); }, '仮の配線（実際のポートは未確認）'),
      field('メモ', inp(c.note, (v) => { c.note = v; commit(); })),
      h('div', { class: 'row' },
        h('button', { class: `btn ${c.failed ? 'primary' : 'danger'}`, onclick: () => { c.failed = !c.failed; commit(); } }, c.failed ? '挿し直す' : '抜く（故障）'),
        h('button', { class: 'btn danger', onclick: () => { state.cables = state.cables.filter((x) => x !== c); ui.selected = null; commit(); } }, 'ケーブルを消す'))
    ), routeCard(c, 'lan')];
  }

  function panelPowerCable(c) {
    const src = dev(c.from.dev);
    const dst = dev(c.to.dev);
    const live = ctx.power.up.get(c.from.dev) && !c.failed;
    return [h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h3', {}, '電源ケーブル'),
        h('span', { class: `chip ${live ? 'ok' : 'bad'}` }, live ? '電気が来ている' : '来ていない')),
      h('p', {}, `${src ? src.name : c.from.dev} のコンセント ${c.from.socket} → ${dst ? dst.name : c.to.dev} の ${c.to.inlet}`),
      c.note ? h('p', { class: 'note' }, c.note) : null,
      field('長さ（m）', num(c.length_m, (v) => { c.length_m = v; c.autoLength = false; commit(); }, { step: 0.5, min: 0, placeholder: '不明' })),
      check(c.assumed, (v) => { c.assumed = v; commit(); }, '仮の配線（例。実際は未確認）'),
      field('メモ', inp(c.note, (v) => { c.note = v; commit(); })),
      h('div', { class: 'row' },
        h('button', { class: `btn ${c.failed ? 'primary' : 'danger'}`, onclick: () => { c.failed = !c.failed; commit(); } }, c.failed ? '挿し直す' : '抜く'),
        h('button', { class: 'btn danger', onclick: () => { state.powerCables = state.powerCables.filter((x) => x !== c); ui.selected = null; commit(); } }, '電源ケーブルを消す'))
    ), routeCard(c, 'power')];
  }

  function panelRack(r) {
    const on = state.devices.filter((d) => d.placement && M.rootPlace(state, d) === r.id);
    return [h('div', { class: 'card' },
      h('h3', {}, r.name),
      field('名前', inp(r.name, (v) => { r.name = v; commit(); })),
      r.kind === 'u19'
        ? [h('div', { class: 'grid2' },
          field('U 数', num(r.units, (v) => { r.units = Math.round(within(v, 1, 60, 1)); recheckRack(r); commit(); }, { min: 1, max: 60 })),
          field('奥行（mm）', num(r.depth_mm, (v) => { r.depth_mm = within(v, 100, 3000, 600); recheckRack(r); commit(); }, { min: 100, max: 3000 }))),
        h('p', { class: 'note' }, '底（床）にはタワー型サーバなどを直接置ける。棚板（1U）を付けると、その上にラックマウントでない機器を置ける'),
        h('div', {}, h('div', { class: 'note' }, `棚板（${(r.shelves || []).length} 枚）`),
          h('div', { class: 'row', style: 'gap:4px' }, (r.shelves || []).slice().sort((a, b) => a.u - b.u).map((s) => h('span', { class: 'chip' }, `${s.u}U`,
            h('button', { class: 'btn', 'aria-label': `${s.u}U の棚板を外す`, onclick: () => {
              r.shelves = r.shelves.filter((x) => x !== s);
              state.devices.forEach((d) => { if (d.placement && d.placement.rack === r.id && d.placement.shelf === s.id) unplace(d); });
              commit();
            } }, '×'))))),
        (() => {
          const box = num(null, () => {}, { min: 1, max: r.units, placeholder: 'U', 'aria-label': '棚板を付ける U', id: 'shelfU' });
          return h('div', { class: 'row' }, box, h('button', { class: 'btn', id: 'addShelfU', onclick: () => {
            const u = Number(box.value);
            if (!u || u < 1 || u > r.units) { flash(`1〜${r.units} の U を入れてください`, 'error'); renderPanel(); return; }
            const hit = state.devices.find((d) => d.placement && d.placement.rack === r.id && d.placement.u != null && u >= d.placement.u && u < d.placement.u + (d.u || 1));
            if (hit) { flash(`${u}U には ${hit.name} が付いている`, 'error'); renderPanel(); return; }
            r.shelves = r.shelves || [];
            r.shelves.push({ id: M.uid('sh'), u });
            recheckRack(r);
            commit();
          } }, '棚板を付ける'));
        })()]
        : [h('div', { class: 'grid3' },
          field('幅（mm）', num(r.width_mm, (v) => { r.width_mm = within(v, 100, 10000, 900); recheckRack(r); commit(); }, { min: 100, max: 10000 })),
          field('奥行（mm）', num(r.depth_mm, (v) => { r.depth_mm = within(v, 100, 3000, 450); recheckRack(r); commit(); }, { min: 100, max: 3000 })),
          field('高さ（mm）', num(r.height_mm, (v) => { r.height_mm = within(v, 100, 5000, 1800); recheckRack(r); commit(); }, { min: 100, max: 5000 }))),
        field('棚板の高さ（mm、下から、カンマ区切り）', inp(r.shelves.map((s) => s.z_mm).join(', '), (v) => {
          const zs = [...new Set(v.split(',').map((x) => x.trim()).filter((x) => x !== '').map(Number).filter((x) => Number.isFinite(x) && x >= 0))].sort((a, b) => a - b);
          if (!zs.length) return;
          const old = r.shelves;
          r.shelves = zs.map((z, i) => ({ id: old[i] ? old[i].id : `s${i + 1}-${M.uid('x').slice(2)}`, z_mm: z }));
          state.devices.forEach((d) => { if (d.placement && d.placement.rack === r.id && d.placement.shelf && !r.shelves.some((s) => s.id === d.placement.shelf)) unplace(d); });
          recheckRack(r);
          commit();
        }))],
      h('p', { class: 'note' }, `載っている機器: ${on.length ? on.map((d) => d.name).join('、') : 'なし'}`),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => moveRack(r, -1) }, '← 左へ'),
        h('button', { class: 'btn', onclick: () => moveRack(r, 1) }, '右へ →'),
        h('button', { class: 'btn danger', onclick: () => {
          state.devices.filter((d) => d.placement && M.rootPlace(state, d) === r.id).forEach((d) => unplace(d));
          state.racks = state.racks.filter((x) => x !== r);
          ui.selected = null;
          flash(`${r.name} を消した。載っていた機器は「未設置」に戻した`);
          commit();
        } }, 'ラックを消す'))
    )];
  }
  function moveRack(r, dir) {
    const i = state.racks.indexOf(r);
    const j = i + dir;
    if (j < 0 || j >= state.racks.length) return;
    state.racks.splice(j, 0, state.racks.splice(i, 1)[0]);
    commit();
  }
  function removeDevice(d) {
    const kids = M.stackedOn(state, d);
    kids.forEach((k) => (k.placement = null));
    state.cables = state.cables.filter((c) => c.a.dev !== d.id && c.b.dev !== d.id);
    state.powerCables = (state.powerCables || []).filter((c) => c.from.dev !== d.id && c.to.dev !== d.id);
    state.devices = state.devices.filter((x) => x !== d);
    state.devices.forEach((x) => { if (x.power && x.power.feed === d.id) x.power.feed = 'wall'; });
    if (ui.selected && ui.selected.kind === 'device' && ui.selected.id === d.id) ui.selected = null;
    flash(`${d.name} を消した（つながっていた LAN と電源のケーブルも消した${kids.length ? `。上に載っていた ${kids.map((k) => k.name).join('、')} は未設置に戻した` : ''}）`);
    commit();
  }

  // ------------------------------------------------------------------ 機器一覧
  function renderList() {
    const q = ui.listFilter.trim().toLowerCase();
    const devs = state.devices.filter((d) => !q || `${d.name} ${(M.CATALOG[d.type] || {}).label || ''} ${d.model || ''}`.toLowerCase().includes(q));
    const portsUsed = (d) => d.ports.filter((p) => cableAt(d.id, p.id)).length;
    const powerOf = (d) => {
      if (d.source) {
        const s = ctx.power.sources.get(d.id);
        return `負荷 ${s ? s.load : 0} / ${d.source.limit_w || '—'} W・口 ${s ? s.used : 0}/${(d.sockets || []).length}`;
      }
      const feeds = (state.powerCables || []).filter((c) => c.to.dev === d.id).map((c) => dev(c.from.dev)?.name || c.from.dev);
      const w = d.power.watts != null ? `${d.power.watts} W` : '未入力';
      return `${w}・${feeds.length ? feeds.join('、') : (d.power.inlets || []).length ? '配線なし' : '—'}`;
    };
    const rows = devs.map((d) => {
      const up = ctx.power.up.get(d.id);
      return h('tr', { class: ui.selected && ui.selected.id === d.id ? 'sel' : '' },
        h('td', {}, h('span', { class: 'sw', style: `background:${d.color}` }), ' ', d.name),
        h('td', {}, typeLabel(d)),
        h('td', {}, placementText(d)),
        h('td', { class: 'mono' }, `${portsUsed(d)}/${d.ports.length}`),
        h('td', {}, powerOf(d)),
        h('td', {}, h('span', { class: `chip ${up ? 'ok' : 'bad'}` }, up ? '動いている' : ctx.power.why.get(d.id) || '止まっている')),
        h('td', { style: 'white-space:nowrap' },
          h('button', { class: 'btn', onclick: () => select('device', d.id) }, '選ぶ'),
          d.placement ? h('button', { class: 'btn', onclick: () => { const kids = unplace(d); flash(`${d.name} を未設置に戻した${kids.length ? `（上に載っていた ${kids.join('、')} も）` : ''}`); commit(); } }, '未設置へ') : null,
          ui.confirm === `del:${d.id}`
            ? h('button', { class: 'btn danger', onclick: () => { ui.confirm = null; removeDevice(d); } }, 'もう一度で消す')
            : h('button', { class: 'btn danger', 'aria-label': `${d.name} を消す`, onclick: () => { ui.confirm = `del:${d.id}`; renderList(); } }, '消す')));
    });
    const box = $('listView');
    const filter = h('input', { id: 'listFilter', type: 'search', placeholder: '名前・型で絞り込む', value: ui.listFilter, oninput: (e) => { ui.listFilter = e.target.value; renderList(); const f = $('listFilter'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); } });
    const sum = (k) => state.devices.filter(k).length;
    box.replaceChildren(
      h('div', { class: 'list-head' },
        h('h2', {}, `機器一覧（${state.devices.length} 台）`),
        h('span', { class: 'note' }, `置いてある ${sum((d) => d.placement)}・未設置 ${sum((d) => !d.placement)}・電源 ${sum((d) => d.source)}`),
        filter),
      h('div', { class: 'list-scroll' }, h('table', { class: 'tbl list-tbl' },
        h('thead', {}, h('tr', {}, ['名前', '型', '置き場所', 'ポート（使用/全）', '電源', '状態', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows))));
  }

  // ------------------------------------------------------------------ 通信を試す
  function epOptions() {
    const groups = new Map();
    ctx.endpoints.forEach((e) => {
      const g = e.guest ? `${e.devName} のゲスト` : e.devName;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(e);
    });
    return groups;
  }
  function runTrace(quiet) {
    const t = ui.trace;
    if (!t.src || !t.dst) {
      if (!quiet) flash('送信元と宛先を選んでください', 'error');
      t.result = null;
      return;
    }
    t.result = S.trace(state, ctx, t.src, t.dst, { proto: t.proto, port: t.proto === 'icmp' ? null : t.port });
  }
  function panelSim() {
    const c = counts();
    const out = [];
    out.push(h('div', { class: 'tiles' },
      h('div', { class: `tile ${c.up < c.total ? 'warn' : 'ok'}` }, h('div', { class: 'n' }, `${c.up}/${c.total}`), h('div', { class: 'l' }, '動いている機器')),
      h('div', { class: `tile ${c.lu < c.lt ? 'warn' : 'ok'}` }, h('div', { class: 'n' }, `${c.lu}/${c.lt}`), h('div', { class: 'l' }, 'リンクが上がっているケーブル')),
      h('div', { class: 'tile' }, h('div', { class: 'n' }, `${ctx.domains.size}`), h('div', { class: 'l' }, 'L2 のまとまり（IP を持つもの）')),
      h('div', { class: `tile ${c.err ? 'bad' : c.warn ? 'warn' : 'ok'}` }, h('div', { class: 'n' }, `${c.err}・${c.warn}`), h('div', { class: 'l' }, 'エラー・注意（確認のタブ）'))));
    out.push(h('div', { class: 'card' },
      h('h3', {}, '停電'),
      h('p', { class: 'note' }, ui.outage ? '停電中。壁のコンセントから給電している機器は止まっている。UPS に載せた機器だけが、電池で動く。' : '壁のコンセントの給電を止めて、何が残るかを見る。台帳では UPS は無い（2026-08-20 の確認）。'),
      h('button', { class: `btn ${ui.outage ? 'primary' : 'danger'}`, onclick: () => { ui.outage = !ui.outage; commit(); } }, ui.outage ? '停電を戻す' : '停電にする'),
      [...ctx.power.ups.entries()].map(([id, u]) => h('p', { class: 'note' }, `${dev(id).name}: 負荷 ${u.load} W、持ち時間の目安 ${u.runtimeMin != null ? `${u.runtimeMin} 分` : '—'}`))));
    // 経路
    const t = ui.trace;
    const groups = epOptions();
    const srcSel = h('select', { id: 'traceSrc', onchange: (e) => (t.src = e.target.value) },
      h('option', { value: '' }, '選ぶ'),
      [...groups.entries()].map(([g, list]) => h('optgroup', { label: g }, list.map((e) => h('option', { value: e.key, selected: e.key === t.src ? 'selected' : null }, `${e.guest ? e.label : `${e.devName} ${e.name}`}　${e.ipText}${e.alive ? '' : '（停止）'}`)))));
    const dl = h('datalist', { id: 'dstList' }, h('option', { value: '1.1.1.1' }, 'インターネットの例'), ctx.endpoints.map((e) => h('option', { value: e.ipText }, e.label)));
    const presets = [['icmp', '', 'ping'], ['tcp', '22', 'SSH'], ['tcp', '8006', 'PVE の画面'], ['tcp', '443', 'HTTPS'], ['udp', '53', 'DNS']];
    out.push(h('div', { class: 'card' },
      h('h3', {}, '届くかを試す'),
      field('送信元', srcSel),
      field('宛先の IP', h('input', { id: 'traceDst', list: 'dstList', value: t.dst, placeholder: '172.16.20.10 や 1.1.1.1', onchange: (e) => (t.dst = e.target.value.trim()) })), dl,
      h('div', { class: 'grid2' },
        field('種類', sel(t.proto, [['icmp', 'ping（ICMP）'], ['tcp', 'TCP'], ['udp', 'UDP']], (v) => { t.proto = v; renderPanel(); })),
        t.proto !== 'icmp' ? field('宛先ポート', inp(t.port, (v) => (t.port = v), { inputmode: 'numeric' })) : h('span')),
      h('div', { class: 'row' }, presets.map(([p, port, l]) => h('button', { class: 'btn', onclick: () => { t.proto = p; t.port = port; renderPanel(); } }, l))),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', id: 'traceRun', onclick: () => { runTrace(); renderStage(); renderPanel(); } }, '調べる'),
        t.result ? h('button', { class: 'btn', onclick: () => { t.result = null; renderStage(); renderPanel(); } }, '結果を消す') : null),
      t.result ? h('div', { class: `result ${t.result.ok ? 'ok' : 'bad'}`, id: 'traceResult' },
        h('b', {}, t.result.ok ? (t.result.reason === '届く' ? '届く' : `届く（${t.result.reason}）`) : `届かない: ${t.result.reason}`),
        h('ol', {}, t.result.hops.map((x) => h('li', {}, h('b', {}, x.at), '　', x.text))),
        t.result.cables.length ? h('p', { class: 'note' }, `通るケーブル ${t.result.cables.length} 本を黄色で示している`) : null) : null,
      h('p', { class: 'note' }, '対象外: Tailscale・Cloudflare Tunnel、NAT の戻り、IPv6、ポート番号ごとのルータのフィルタ（この台帳のフィルタは全ポート）')));
    // 到達表
    out.push(h('div', { class: 'card' },
      h('h3', {}, '到達表'),
      h('p', { class: 'note' }, `上の「種類・宛先ポート」（${t.proto}${t.proto !== 'icmp' ? ` ${t.port}` : ''}）で、全部の組み合わせを試す。行が送信元、列が宛先。`),
      h('button', { class: 'btn', id: 'matrixRun', onclick: () => {
        const keys = ctx.endpoints.filter((e) => e.alive).map((e) => e.key);
        ui.matrix = { keys, cells: S.matrix(state, ctx, keys, { proto: t.proto, port: t.proto === 'icmp' ? null : t.port }), proto: t.proto, port: t.port };
        renderPanel();
      } }, '表を作る'),
      ui.matrix ? matrixTable(ui.matrix) : null));
    return out;
  }
  function matrixTable(mx) {
    const label = (k) => {
      const e = ctx.endpoints.find((x) => x.key === k);
      return e ? (e.guest ? e.label : `${e.devName} ${e.name}`) : k;
    };
    return h('div', { style: 'overflow:auto;max-height:420px' },
      h('table', { class: 'matrix' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), mx.keys.map((k) => h('th', { class: 'c' }, label(k))))),
        h('tbody', {}, mx.keys.map((k, i) => h('tr', {}, h('th', {}, label(k)),
          mx.cells[i].map((cell, j) => cell.self ? h('td', { class: 's' }) :
            h('td', { class: cell.ok ? 'y' : 'n', title: `${label(k)} → ${label(mx.keys[j])}: ${cell.ok ? '届く' : cell.reason}`, onclick: () => {
              ui.trace.src = k;
              ui.trace.dst = ctx.endpoints.find((x) => x.key === mx.keys[j]).ipText;
              runTrace();
              renderStage();
              renderPanel();
            } }, cell.ok ? '○' : '×')))))));
  }

  function panelChecks() {
    const lv = { error: 'エラー', warn: '注意', info: '情報' };
    const list = ctx.checks.slice().sort((a, b) => ['error', 'warn', 'info'].indexOf(a.level) - ['error', 'warn', 'info'].indexOf(b.level));
    return [h('div', { class: 'card' },
      h('h3', {}, `確認（${list.length}）`),
      h('p', { class: 'note' }, 'IP の重複、ゲートウェイの間違い、1 ポートに 2 本、L2 のループ、速度の低下、ケーブルとポートの種類（RJ45 / SFP）、効かないフィルタ、タップ・回路・UPS の容量、電源の配線の抜け、仮の配線、未設置の機器を見る。クリックで該当するものを選ぶ。'),
      list.length ? h('ul', { class: 'checks' }, list.map((c) => h('li', { tabindex: '0', onclick: () => {
        if (c.ref.cable) select('cable', c.ref.cable);
        else if (c.ref.pcable) select('pcable', c.ref.pcable);
        else if (c.ref.dev) select('device', c.ref.dev);
      } }, h('span', { class: `lv ${c.level}` }, lv[c.level]), h('span', {}, c.text)))) : h('p', {}, '気になるところは見つからない'))];
  }

  function panelData() {
    const json = JSON.stringify(state, null, 1);
    const exp = h('textarea', { class: 'json', id: 'exportJson', readonly: true, 'aria-label': '書き出す JSON' });
    exp.value = json;
    const imp = h('textarea', { class: 'json', id: 'importJson', placeholder: 'ここに JSON を貼る（このアプリで書き出したもの、または diagrams/network.json）', 'aria-label': '読み込む JSON' });
    const file = h('input', { type: 'file', accept: '.json,application/json', id: 'importFile', onchange: (e) => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then((txt) => { imp.value = txt; });
    } });
    return [
      h('div', { class: 'card' },
        h('h3', {}, '書き出す'),
        h('p', { class: 'note' }, `この画面の内容（ラック・機器・配線・VLAN・フィルタ）を JSON にしたもの。${(json.length / 1024).toFixed(1)} KiB。コピーして、リポジトリの apps/rack/layouts/ などに保存する。`),
        exp,
        h('div', { class: 'row' }, h('button', { class: 'btn primary', id: 'copyJson', onclick: (e) => copyText(json, e.target) }, 'JSON をコピー')),
        (() => {
          // ファイルに保存。名前は rack-<名前>-<年月日>-<時分秒>.json の形（apps/rack/tools/push_layout.sh が読む）
          const name = ui.saveName || 'home';
          const preview = h('div', { class: 'note mono', id: 'saveFileName' }, M.layoutFileName(name) || '名前は英数字と _ - だけ（40 字まで）');
          const nameBox = h('input', { id: 'saveName', value: name, 'aria-label': 'レイアウトの名前', style: 'width:120px', oninput: (e) => {
            ui.saveName = e.target.value.trim();
            preview.textContent = M.layoutFileName(ui.saveName) || '名前は英数字と _ - だけ（40 字まで）';
          } });
          return h('div', { style: 'display:grid;gap:4px' },
            h('div', { class: 'row' }, h('label', { for: 'saveName', class: 'note' }, 'レイアウトの名前'), nameBox,
              h('button', { class: 'btn', id: 'saveFile', onclick: () => {
                const nm = (nameBox.value || 'home').trim();
                const now = new Date(); // ファイル名と savedAt は同じ時刻
                const file = M.layoutFileName(nm, now);
                if (!file) { flash('名前は英数字と _ - だけにする（40 字まで）。ファイル名は rack-<名前>-<年月日>-<時分秒>.json になる', 'error'); renderPanel(); return; }
                // 保存した日時と名前を JSON にも入れる（ファイル名が変わっても分かるように）
                const out = { ...state, layoutName: nm, savedAt: M.layoutStamp(now).iso };
                try {
                  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(out, null, 1) + '\n'], { type: 'application/json' })), download: file });
                  document.body.append(a);
                  a.click();
                  a.remove();
                  flash(`${file} を保存した（ブラウザのダウンロードの場所）。手元の端末で bash apps/rack/tools/push_layout.sh を動かすと、取り込んで push する`);
                } catch (e) {
                  flash(`保存できない（${e.message}）。「JSON をコピー」を使う`, 'error');
                }
                renderPanel();
              } }, 'ファイルに保存')),
            h('div', { class: 'row' }, h('span', { class: 'note' }, '保存するファイル名（時刻は押したとき）:'), preview),
            h('p', { class: 'note' }, 'ファイル名の形: rack-<名前>-<年月日>-<時分秒>.json（時刻はこの端末の時計）。リポジトリでは apps/rack/layouts/<名前>.json になる'));
        })(),
        h('p', { class: 'note' }, 'GitHub で見るには: 保存したあと、手元のリポジトリで bash apps/rack/tools/push_layout.sh（いちばん新しいファイルを取り込んで push し、GitHub Actions が作った 3D と絵を取り込むまで待つ）。--watch を付けると、保存するたびに自動で push する')),
      h('div', { class: 'card' },
        h('h3', {}, '読み込む'),
        file, imp,
        h('div', { class: 'row' }, h('button', { class: 'btn primary', id: 'importRun', onclick: () => {
          let obj;
          try { obj = JSON.parse(imp.value); } catch (e) { flash(`JSON が読めない: ${e.message}`, 'error'); renderPanel(); return; }
          const v = M.validate(obj);
          if (!v.state) { flash(`読み込めない: ${v.errors.join(' / ')}`, 'error'); renderPanel(); return; }
          state = v.state;
          if (v.converted) {
            if (!state.racks.length) state.racks.push(M.makeRack('shelf', { id: 'rack1', name: 'スチールラック（例）' }));
            M.addExamplePower(state);
            M.autoPlace(state);
            state.demo = true;
          }
          ui.selected = null; ui.matrix = null; ui.trace.result = null; ui.trace.src = '';
          flash(v.converted ? 'network.json から取り込み、未設置の機器を自動で並べた（配置は例）' : '読み込んだ');
          V3.refit();
          commit();
          V2.fitView();
        } }, '読み込む'))),
      h('div', { class: 'card' },
        h('h3', {}, '最初からやり直す'),
        h('p', { class: 'note' }, 'このブラウザに保存した内容は消える。先に書き出しておくこと。'),
        h('div', { class: 'row' },
          ui.confirm === 'homelab'
            ? h('button', { class: 'btn danger', id: 'resetHomelab', onclick: () => {
              state = homelabState(); ui.selected = null; ui.matrix = null; ui.trace.result = null; ui.trace.src = ''; ui.noticeHidden = false; ui.confirm = null;
              V3.refit(); commit(); V2.fitView();
            } }, 'もう一度押すと作り直す（今の配置と配線は消える）')
            : h('button', { class: 'btn', onclick: () => { ui.confirm = 'homelab'; renderPanel(); } }, '台帳から作り直す'),
          ui.confirm === 'empty'
            ? h('button', { class: 'btn danger', id: 'resetEmpty', onclick: () => {
              state = M.emptyState(); state.racks.push(M.makeRack('shelf', { id: 'rack1' })); ui.selected = null; ui.matrix = null; ui.trace.result = null; ui.trace.src = ''; ui.confirm = null;
              V3.refit(); commit(); V2.fitView();
            } }, 'もう一度押すと空にする（今の配置と配線は消える）')
            : h('button', { class: 'btn danger', onclick: () => { ui.confirm = 'empty'; renderPanel(); } }, '空から始める'),
          ui.confirm ? h('button', { class: 'btn', onclick: () => { ui.confirm = null; renderPanel(); } }, 'やめる') : null),
        h('p', { class: 'note' }, `台帳の写し: ${window.HOMELAB_NETWORK ? `${window.HOMELAB_NETWORK.generated_at} の network.json` : '読み込めていない'}`)),
      panelLedgerRestore(),
    ];
  }
  /** 台帳にあって図に無い機器（消してしまったもの）を戻す。実在の型は「機器を足す」に無いので、ここで戻す */
  function panelLedgerRestore() {
    const miss = M.ledgerMissing(state, window.HOMELAB_NETWORK);
    return h('div', { class: 'card' },
      h('h3', {}, '台帳の機器を戻す'),
      h('p', { class: 'note' }, '台帳（network.json）にある機器は、取り込みのときに台帳の台数だけ作る。消してしまったらここで戻す（配線は戻らない）。'),
      miss.length
        ? h('div', { class: 'row' }, miss.map((d) => h('button', { class: 'btn', 'data-restore': d.id, onclick: () => {
          state.devices.push(d);
          ui.selected = { kind: 'device', id: d.id };
          flash(`${d.name} を戻した（未設置。配線は戻していない）`);
          commit();
        } }, `${d.name} を戻す`)))
        : h('p', { class: 'note' }, '台帳の機器はすべて図にある'));
  }
  function copyText(text, btn) {
    const done = () => { btn.textContent = 'コピーした'; setTimeout(() => (btn.textContent = 'JSON をコピー'), 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallback());
    } else fallback();
    function fallback() {
      const ta = document.getElementById('exportJson');
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { btn.textContent = '選択したので Ctrl+C でコピー'; }
    }
  }

  // ------------------------------------------------------------------ 操作
  function select(kind, id) {
    ui.selected = kind ? { kind, id } : null;
    ui.flash = null;
    if (kind) ui.tab = 'sel';
    renderStage();
    renderPanel();
  }
  function addCable(a, b, kind) {
    if (cableAt(a.dev, a.port) || cableAt(b.dev, b.port)) {
      flash('そのポートには、もうケーブルがつながっている（先に外す）', 'error');
      renderPanel();
      return;
    }
    if (a.dev === b.dev && a.port === b.port) return;
    // 両端が SFP なら DAC を既定にする
    const pa = (dev(a.dev).ports || []).find((p) => p.id === a.port);
    const pb = (dev(b.dev).ports || []).find((p) => p.id === b.port);
    if (!kind) kind = S.mediaOf(pa) === 'sfp' && S.mediaOf(pb) === 'sfp' ? 'dac' : 'cat6';
    const c = { id: M.uid('c'), a, b, kind, length_m: null, color: null, assumed: false, autoLength: true };
    c.length_m = M.estimateLength(state, c, 'lan');
    state.cables.push(c);
    ui.selected = { kind: 'cable', id: c.id };
    ui.tab = 'sel';
    flash(`つないだ: ${S.cableName(state, c)}（${S.CABLES[kind].label}）`);
    commit();
  }
  function onPort(devId, portId) {
    if (!ui.pending || ui.pending.type !== 'port') {
      ui.pending = { type: 'port', dev: devId, id: portId };
      renderStage();
      return;
    }
    const a = ui.pending;
    ui.pending = null;
    if (a.dev === devId && a.id === portId) { renderStage(); return; }
    addCable({ dev: a.dev, port: a.id }, { dev: devId, port: portId });
  }
  function addPowerCable(from, to) {
    const pcs = (state.powerCables = state.powerCables || []);
    if (from.dev === to.dev) { flash('自分自身のコンセントからは取れない', 'error'); renderPanel(); return; }
    if (pcs.some((c) => c.from.dev === from.dev && c.from.socket === from.socket)) { flash('そのコンセントは使われている（先に外す）', 'error'); renderPanel(); return; }
    if (pcs.some((c) => c.to.dev === to.dev && c.to.inlet === to.inlet)) { flash('その電源の口は、もうつながっている（先に外す）', 'error'); renderPanel(); return; }
    const c = { id: M.uid('pc'), from, to, length_m: null, assumed: false, autoLength: true };
    c.length_m = M.estimateLength(state, c, 'power');
    pcs.push(c);
    ui.selected = { kind: 'pcable', id: c.id };
    ui.tab = 'sel';
    flash(`電源をつないだ: ${dev(from.dev).name} の ${from.socket} → ${dev(to.dev).name} の ${to.inlet}`);
    commit();
  }
  function onPower(devId, type, id) {
    if (!ui.pending || ui.pending.type === 'port' || ui.pending.type === type) {
      ui.pending = { type, dev: devId, id };
      renderStage();
      return;
    }
    const a = ui.pending;
    ui.pending = null;
    if (a.type === 'socket') addPowerCable({ dev: a.dev, socket: a.id }, { dev: devId, inlet: id });
    else addPowerCable({ dev: devId, socket: id }, { dev: a.dev, inlet: a.id });
  }
  function setView(v) {
    // 配線の 1 つ目は残す（背面のポートから前面のポートへつなぐため）
    ui.view = v;
    renderAll();
    if (is2d()) V2.fitView();
  }

  function boot(snapshot) {
    state = (snapshot && snapshot.state && M.validate(snapshot.state).state) || load() || homelabState();
    if (snapshot && snapshot.ui) Object.assign(ui, snapshot.ui, { pending: null, flash: null });
    if (ui.view === '2d') ui.view = 'front';
    ui.layers = ui.layers || { lan: true, power: true };
    ctx = S.run(state, { outage: ui.outage });
    V2.init($('svg2d'), {
      onSelect: select,
      onBackground: () => { if (ui.pending) { ui.pending = null; renderStage(); } else if (ui.selected) select(null); },
      onPlace: (id, p) => { const d = dev(id); if (d) { ui.selected = { kind: 'device', id }; tryPlace(d, p); } },
      onPort,
      onPower,
      onRoute: (kind, id, route) => {
        const list = kind === 'power' ? state.powerCables : state.cables;
        const c = list.find((x) => x.id === id);
        if (!c) return;
        c.route = route;
        if (c.autoLength) c.length_m = M.estimateLength(state, c, kind);
        ui.selected = { kind: kind === 'power' ? 'pcable' : 'cable', id };
        commit();
      },
      onRouteLive: () => V2.render(state, ctx, ui),
      onElemMoved: (devId) => { relength(devId); commit(); },
      onRouteDone: () => {
        [...state.cables.map((c) => [c, 'lan']), ...(state.powerCables || []).map((c) => [c, 'power'])].forEach(([c, k]) => {
          if (c.autoLength && c.route && c.route.mode === 'manual') c.length_m = M.estimateLength(state, c, k);
        });
        commit();
      },
    });
    V3.init($('view3d'), { onSelect: select, onBackground: () => ui.selected && select(null) });
    $('vFront').onclick = () => setView('front');
    $('vRear').onclick = () => setView('rear');
    $('vLeft').onclick = () => setView('left');
    $('vRight').onclick = () => setView('right');
    $('v3d').onclick = () => setView('3d');
    $('vList').onclick = () => setView('list');
    $('mSelect').onclick = () => { ui.mode = 'select'; ui.pending = null; renderAll(); };
    $('mCable').onclick = () => { ui.mode = 'cable'; ui.pending = null; renderAll(); };
    $('mPower').onclick = () => { ui.mode = 'power'; ui.pending = null; ui.layers.power = true; renderAll(); };
    $('outage').onclick = () => { ui.outage = !ui.outage; commit(); };
    $('auto').onclick = () => {
      if (!state.racks.length) state.racks.push(M.makeRack('shelf', { id: M.uid('rack'), name: 'スチールラック' }));
      const failed = M.autoPlace(state);
      flash(failed.length ? `置けなかった: ${failed.join('、')}（棚や U の空きが足りない）` : '未設置の機器を並べた');
      V3.refit();
      commit();
      V2.fitView();
    };
    $('noticeClose').onclick = () => { ui.noticeHidden = true; renderHeader(); };
    $('addShelf').onclick = () => { state.racks.push(M.makeRack('shelf', { name: `スチールラック ${state.racks.length + 1}` })); V3.refit(); commit(); V2.fitView(); };
    $('addU19').onclick = () => { state.racks.push(M.makeRack('u19', { name: `19 インチラック ${state.racks.length + 1}`, units: 24 })); V3.refit(); commit(); V2.fitView(); };
    $('zoomIn').onclick = () => (is2d() ? V2.zoom(1 / 1.25) : null);
    $('zoomOut').onclick = () => (is2d() ? V2.zoom(1.25) : null);
    $('zoomFit').onclick = () => (is2d() ? V2.fitView() : (V3.refit(), renderStage()));
    // 機器を足す: 汎用の型だけ（ポートの数などは足したあとに「構成」で決める）
    $('addDevice').replaceChildren(...M.ADD_KINDS.map(([cat, label, kinds]) => h('div', { class: 'add-group' },
      h('div', { class: 'add-head' }, label),
      h('div', { class: 'add-grid' }, kinds.map((k) => {
        const t = M.CATALOG[k];
        return h('button', {
          title: `${t.src || ''}。足したあと「構成」で決める: ${(t.fields || []).map((f) => f.label).join('・')}`,
          'data-kind': k,
          onclick: () => {
            const d = M.makeDevice(k);
            state.devices.push(d);
            ui.selected = { kind: 'device', id: d.id };
            ui.tab = 'sel';
            flash(`${t.label} を足した（未設置）。右の「構成」でポートの数などを決め、左の「未設置の機器」からドラッグで置く`);
            commit();
            // 足した機器はトレイの中。左の欄が下までスクロールしていると見えないので、そこまで戻す
            const items = document.querySelectorAll('#tray .tray-item');
            const lastItem = items[items.length - 1];
            if (lastItem) {
              lastItem.scrollIntoView({ block: 'nearest' });
              lastItem.classList.add('fresh');
              setTimeout(() => lastItem.classList.remove('fresh'), 1600);
            }
          },
        }, t.label);
      })))));
    [['tabSel', 'sel'], ['tabSim', 'sim'], ['tabChk', 'chk'], ['tabData', 'data']].forEach(([id, t]) => {
      $(id).onclick = () => { ui.tab = t; ui.flash = null; ui.confirm = null; renderPanel(); };
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (ui.pending) { ui.pending = null; renderStage(); }
        else if (ui.mode !== 'select') { ui.mode = 'select'; renderAll(); }
      }
    });
    window.claude?.hot?.snapshot?.(() => ({ state, ui: { view: ui.view, tab: ui.tab, outage: ui.outage, mode: ui.mode, layers: ui.layers } }));
    renderAll();
    window.RackApp = { get state() { return state; }, get ctx() { return ctx; }, ui, select, commit, setView };
  }

  if (window.claude?.hot?.ready) window.claude.hot.ready(boot);
  else boot(window.claude?.hot?.data ?? {});
})();
