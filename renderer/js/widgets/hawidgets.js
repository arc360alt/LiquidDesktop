// Home Assistant's widgets: desktop / Notification Center widgets (Home Controls, Home Sensors), Control Center
// controls (Home Device, Home Sensor) and menu bar items (Home Assistant, Home Sensor). Each one shows the devices
// chosen for it (right-click › Choose Devices…), kept by its own key in store 'haConfig':
//   { [key]: { ids: [entity ids] } }   key: 'desk:<widget id>', 'nc:<n>', a Control Center control id, a menu bar id
// With none chosen yet, the controls show your lights (and switches), the gauges your temperature/humidity sensors.
// The connection itself is Settings › Home Assistant (main/connectivity/homeassistant.js).
import { h } from '../core/util.js';
import { store } from '../core/store.js';
import { showMenu } from '../shell/menus.js';
import { haWatch, haStart, haStatus, haConnected, haEntity, haAll, nameOf, domainOf, controllable, numeric, isOn, haTap, brightness, setBrightness,
  fmtState, haGauge, gaugeColor, iconOf, HA_ICONS, pickEntities, unavailable, deviceControls, deviceSummary } from '../devices/homeassistant.js';

export const HA_ICON = HA_ICONS.ha;
const conf = (key) => (key && (store.get('haConfig') || {})[key]) || {};
const setConf = (key, patch) => store.set('haConfig', { ...(store.get('haConfig') || {}), [key]: { ...conf(key), ...patch } });
/** Forget a widget's choices (it was removed). */
export const forgetHa = (key) => { const all = { ...(store.get('haConfig') || {}) }; if (key in all) { delete all[key]; store.set('haConfig', all); } };

// the devices a widget shows: its own choice, else a sensible default
function chosen(key, kind, max) {
  const ids = conf(key).ids;
  if (Array.isArray(ids) && ids.length) return ids.map(haEntity).filter(Boolean).slice(0, max);
  const all = haAll();
  if (kind === 'control') {
    const order = ['light', 'switch', 'fan', 'cover', 'lock', 'scene'];
    return all.filter(controllable).sort((a, b) => order.indexOf(domainOf(a.entity_id)) - order.indexOf(domainOf(b.entity_id)) || nameOf(a).localeCompare(nameOf(b)))
      .filter((e) => order.includes(domainOf(e.entity_id))).slice(0, max);
  }
  const pref = (e) => ({ temperature: 0, humidity: 1, battery: 3, power: 2 })[e.attributes?.device_class] ?? 9;
  return all.filter(numeric).sort((a, b) => pref(a) - pref(b) || nameOf(a).localeCompare(nameOf(b))).filter((e) => pref(e) < 9).slice(0, max);
}
const choose = async (key, kind, max, title) => {
  const ids = await pickEntities({ title, kind, max, selected: (conf(key).ids || chosen(key, kind, max).map((e) => e.entity_id)) });
  if (ids) setConf(key, { ids });
};
// a widget's live redraw: on every Home Assistant change and when its choice changes; stops once it's gone
function liveDraw(el, draw) {
  let built = false;
  const go = () => { if (built && !el.isConnected) { off(); offCfg(); return; } built = true; draw(); };
  const off = haWatch(go);
  const offCfg = store.on('change:haConfig', go);
  haStart().then(go);
  go();
}
// shown instead of devices
function notice() {
  const st = haStatus();
  if (!st.configured) return ['Home Assistant isn’t set up', 'Settings › Home Assistant'];
  if (st.state === 'error') return ['Can’t reach Home Assistant', st.error || ''];
  if (!haConnected()) return ['Connecting to Home Assistant…', ''];
  return null;
}

/* ------------------------------------------------------------------ desktop widgets */
const COUNTS = { s: 4, m: 6, l: 12 };
function controlsWidget(el, size, key) {
  const pad = h('div.w-pad.w-ha.' + size);
  const grid = h('div.w-ha-grid');
  pad.append(h('div.w-ha-head', h('span.w-ha-logo', { html: HA_ICON }), h('span', 'Home'), h('div.spacer'), h('small.w-ha-sub')), grid);
  el.append(pad);
  const tiles = new Map();
  const draw = () => {
    const n = notice();
    if (n) { tiles.clear(); grid.replaceChildren(h('div.w-ha-none', h('b', n[0]), h('small', n[1]))); return; }
    const list = chosen(key, 'control', COUNTS[size]);
    if (!list.length) { tiles.clear(); grid.replaceChildren(h('div.w-ha-none', h('b', 'No devices yet'), h('small', 'Right-click › Choose Devices…'))); return; }
    const on = list.filter(isOn).length;
    pad.querySelector('.w-ha-sub').textContent = `${on} on`;
    const els = list.map((e) => {
      let t = tiles.get(e.entity_id);
      if (!t) {
        t = { el: h('button.w-ha-tile'), ic: h('span.w-ha-ic'), name: h('span.w-ha-name'), st: h('small.w-ha-st') };
        t.el.append(t.ic, t.name, t.st);
        t.el.addEventListener('click', (ev) => { ev.stopPropagation(); const cur = haEntity(t.id); t.el.classList.add('busy'); haTap(cur).catch(() => {}).finally(() => setTimeout(() => t.el.classList.remove('busy'), 400)); });
        // a light: scroll on it to dim it
        t.el.addEventListener('wheel', (ev) => {
          const cur = haEntity(t.id), b = brightness(cur);
          if (b == null) return;
          ev.preventDefault();
          clearTimeout(t.wt); t.want = Math.max(0, Math.min(100, (t.want ?? b) + (ev.deltaY < 0 ? 10 : -10)));
          t.st.textContent = t.want ? t.want + '%' : 'Off';
          t.wt = setTimeout(() => { setBrightness(cur, t.want).catch(() => {}); t.want = null; }, 250);
        }, { passive: false });
        tiles.set(e.entity_id, t);
      }
      t.id = e.entity_id;
      t.ic.innerHTML = iconOf(e);
      t.name.textContent = nameOf(e);
      if (t.want == null) t.st.textContent = fmtState(e);
      t.el.title = `${nameOf(e)} — ${fmtState(e)}`;
      t.el.classList.toggle('on', isOn(e));
      t.el.classList.toggle('dim', unavailable(e));
      t.el.dataset.domain = domainOf(e.entity_id);
      return t.el;
    });
    grid.replaceChildren(...els);
  };
  liveDraw(el, draw);
}
function gaugesWidget(el, size, key) {
  const pad = h('div.w-pad.w-tp.w-hag.' + size);
  const body = h('div.w-tp-body');
  pad.append(h('div.w-tp-head', h('span.w-tp-ic.w-ha-logo', { html: HA_ICON }), h('span.w-label', size === 's' ? 'Sensor' : 'Sensors'), h('div.spacer')), body);
  el.append(pad);
  const cells = new Map();
  const cell = (e, px) => {
    let c = cells.get(e.entity_id);
    if (!c) { c = { el: h('div.w-tp-cell'), g: h('div.w-tp-gauge'), v: h('b'), n: h('small') }; c.g.append(h('div.w-tp-svg'), c.v); c.el.append(c.g, c.n); cells.set(e.entity_id, c); }
    c.g.style.width = c.g.style.height = px + 'px';
    const bin = domainOf(e.entity_id) === 'binary_sensor';
    c.g.firstChild.innerHTML = bin ? haGauge({ ...e, entity_id: 'sensor.x', state: isOn(e) ? '100' : '0', attributes: { unit_of_measurement: '%' } }, px, isOn(e) ? '#30d158' : '#8e8e93') : haGauge(e, px, gaugeColor(e));
    c.v.textContent = bin ? (isOn(e) ? 'On' : 'Off') : fmtState(e);
    c.v.style.fontSize = px > 80 ? '' : (c.v.textContent.length > 6 ? '11px' : '13px');
    c.n.textContent = nameOf(e);
    c.el.title = `${nameOf(e)} — ${fmtState(e)}`;
    return c.el;
  };
  const draw = () => {
    const n = notice();
    if (n) { body.replaceChildren(h('div.w-tp-none', n[0])); return; }
    const list = chosen(key, 'gauge', size === 's' ? 1 : 4);
    if (!list.length) { body.replaceChildren(h('div.w-tp-none', 'Right-click › Choose Sensors…')); return; }
    if (size === 's') { const c = cell(list[0], 94); c.classList.add('big'); body.replaceChildren(c); }
    else body.replaceChildren(h('div.w-tp-row', ...list.map((e) => cell(e, 64))));
  };
  liveDraw(el, draw);
}
const ctlMenu = (size) => (key) => [{ label: 'Choose Devices…', disabled: !key, action: () => choose(key, 'control', COUNTS[size], 'Devices in This Widget') },
  conf(key).ids ? { label: 'Show My Lights', action: () => setConf(key, { ids: null }) } : null].filter(Boolean);
const gaugeMenu = (size) => (key) => [{ label: size === 's' ? 'Choose Sensor…' : 'Choose Sensors…', disabled: !key, action: () => choose(key, 'gauge', size === 's' ? 1 : 4, size === 's' ? 'Sensor to Show' : 'Sensors to Show') }];
/* ------------------------------------------------------------------ Home Device: one device's own controls */
// A fan's speed, oscillation, direction and modes; a light's brightness, white and colour; a thermostat's
// temperature and modes; a cover's position; a media player's playback and volume — whatever the chosen device
// says it supports (homeassistant.js deviceControls). Rebuilt only when what it offers changes; otherwise its
// values are updated in place (and never under your finger while you drag a slider).
const DEVICE_ROWS = { m: 2, l: 7 };
function defaultDevice() {
  const all = haAll().filter((e) => !unavailable(e));
  for (const d of ['fan', 'climate', 'light', 'media_player', 'cover', 'humidifier']) { const e = all.find((x) => domainOf(x.entity_id) === d); if (e) return e; }
  return null;
}
const deviceOf = (key) => haEntity(conf(key).ids?.[0]) || (conf(key).ids?.length ? null : defaultDevice());
function deviceWidget(el, size, key) {
  const pad = h('div.w-pad.w-had.' + size);
  const ic = h('button.w-had-ic', { title: 'Turn on or off' }), name = h('div.w-had-name'), sum = h('div.w-had-sum');
  const power = h('button.w-had-power', h('i'));
  const head = h('div.w-had-head', ic, h('div.w-had-title', name, sum), power);
  const body = h('div.w-had-body');
  pad.append(head, body);
  el.append(pad);
  let shape = '', rows = [], pw = null;
  const busy = (row) => row.touched && Date.now() - row.touched < 2500;
  ic.addEventListener('click', (ev) => { ev.stopPropagation(); pw?.set(); });
  power.addEventListener('click', (ev) => { ev.stopPropagation(); pw?.set(); });
  const row = (c) => {
    const r = { c, el: null, update: null, touched: 0 };
    if (c.type === 'slider') {
      const val = h('span.w-had-val'), input = h('input.w-had-range', { type: 'range', min: c.min, max: c.max, step: c.step });
      if (c.kelvin) input.classList.add('kelvin');
      const show = (v) => { val.textContent = c.unit === 'K' ? `${Math.round(v)}K` : `${Math.round(v)}${c.unit || ''}`; input.style.setProperty('--p', `${((v - c.min) / (c.max - c.min || 1)) * 100}%`); };
      input.addEventListener('input', () => { r.touched = Date.now(); show(+input.value); });
      input.addEventListener('change', () => { r.touched = Date.now(); r.c.set(+input.value)?.catch?.(() => {}); });
      input.addEventListener('mousedown', (ev) => ev.stopPropagation());
      r.el = h('div.w-had-row.had-slider', h('div.w-had-lbl', h('span', c.label), val), input);
      r.update = (c2) => { r.c = c2; if (busy(r)) return; input.value = c2.value; show(c2.value); };
    } else if (c.type === 'buttons') {
      // (the large widget shows each one's name beside its icon)
      const btns = c.items.map((it, i) => { const b = h('button.w-had-btn', { title: it.label }); b.addEventListener('click', (ev) => { ev.stopPropagation(); r.c.items[i]?.run()?.catch?.(() => {}); }); return b; });
      r.el = h('div.w-had-row.had-buttons', ...btns);
      r.update = (c2) => { r.c = c2; c2.items.forEach((it, i) => { if (!btns[i]) return; btns[i].innerHTML = it.icon; btns[i].append(h('span', it.label)); btns[i].title = it.label; btns[i].classList.toggle('on', !!it.on); }); };
    } else if (c.type === 'choice') {
      // a few options: a segmented row; more: a button with a menu
      const few = c.options.length <= 4;
      const lbl = h('div.w-had-lbl', h('span', c.label));
      let seg = null, pick = null;
      if (few) {
        seg = h('div.w-had-seg', ...c.options.map(([v, l]) => { const b = h('button', l); b.dataset.v = v; b.addEventListener('click', (ev) => { ev.stopPropagation(); r.touched = Date.now(); seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); r.c.set(v)?.catch?.(() => {}); }); return b; }));
      } else {
        pick = h('button.w-had-pick');
        pick.addEventListener('click', (ev) => { ev.stopPropagation(); const rc = pick.getBoundingClientRect();
          showMenu(r.c.options.map(([v, l]) => ({ label: l, checked: String(v) === String(r.c.value), action: () => { r.touched = Date.now(); pick.textContent = l; r.c.set(v)?.catch?.(() => {}); } })), rc.left, rc.bottom + 4); });
        lbl.append(pick);
      }
      r.el = h('div.w-had-row.had-choice', lbl, seg);
      r.update = (c2) => { r.c = c2; if (busy(r)) return; if (seg) seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(c2.value))); if (pick) pick.textContent = (c2.options.find(([v]) => String(v) === String(c2.value)) || [, '—'])[1] + ' ▾'; };
    } else if (c.type === 'stepper') {
      const val = h('b.w-had-big');
      let want = null, t = 0;
      const step = (dir) => (ev) => { ev.stopPropagation(); r.touched = Date.now(); want = Math.min(r.c.max, Math.max(r.c.min, Math.round(((want ?? r.c.value) + dir * r.c.step) * 10) / 10)); val.textContent = `${want}${r.c.unit}`;
        clearTimeout(t); t = setTimeout(() => { r.c.set(want)?.catch?.(() => {}); want = null; }, 700); };
      r.el = h('div.w-had-row.had-stepper', h('button.w-had-btn', { html: CTRL_MINUS, onclick: step(-1) }), h('div.w-had-mid', val, h('small', c.label)), h('button.w-had-btn', { html: CTRL_PLUS, onclick: step(1) }));
      r.update = (c2) => { r.c = c2; r.el.querySelector('small').textContent = c2.label; if (busy(r) || want != null) return; val.textContent = `${c2.value}${c2.unit}`; };
    } else if (c.type === 'colors') {
      r.el = h('div.w-had-row.had-colors', ...c.items.map((it, i) => { const b = h('button.w-had-dot', { style: { background: it.css } }); b.addEventListener('click', (ev) => { ev.stopPropagation(); r.c.items[i]?.run()?.catch?.(() => {}); }); return b; }));
      r.update = (c2) => { r.c = c2; };
    } else return null;
    r.update(c);
    return r;
  };
  const draw = () => {
    const n = notice();
    const e = n ? null : deviceOf(key);
    pad.classList.toggle('empty', !e);
    if (!e) {
      shape = ''; rows = []; pw = null;
      ic.innerHTML = HA_ICON; name.textContent = n ? n[0] : 'No device chosen'; sum.textContent = n ? n[1] : 'Right-click › Choose Device…';
      power.hidden = true; body.replaceChildren(); return;
    }
    const ctrls = deviceControls(e);
    pw = ctrls.find((c) => c.type === 'power') || null;
    const rest = ctrls.filter((c) => c.type !== 'power').slice(0, DEVICE_ROWS[size]);
    ic.innerHTML = iconOf(e);
    name.textContent = nameOf(e);
    sum.textContent = deviceSummary(e);
    const on = isOn(e) || (pw && pw.on);
    pad.classList.toggle('on', !!on); pad.dataset.domain = domainOf(e.entity_id);
    pad.classList.toggle('dim', unavailable(e));
    power.hidden = !pw || pw.press; power.classList.toggle('on', !!pw?.on);
    ic.classList.toggle('press', !!pw?.press);
    const sh = JSON.stringify([e.entity_id, rest.map((c) => [c.type, c.label, c.options?.length, c.items?.length, c.min, c.max])]);
    if (sh !== shape) { shape = sh; rows = rest.map(row).filter(Boolean); body.replaceChildren(...rows.map((r) => r.el)); }
    else rest.forEach((c, i) => rows[i]?.update(c));
  };
  liveDraw(el, draw);
}
const CTRL_MINUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 12h12"/></svg>';
const CTRL_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 12h12M12 6v12"/></svg>';
const deviceMenu = (key) => [{ label: 'Choose Device…', disabled: !key, action: () => choose(key, 'control', 1, 'Device for This Widget') }];

/** The desktop / Notification Center widgets (merged into widgets.js WIDGETS). */
export const HA_WIDGETS = {
  hacontrols: { name: 'Home Controls', cat: 'home', size: 's', menu: ctlMenu('s'), build: (el, key) => controlsWidget(el, 's', key) },
  hacontrolsm: { name: 'Home Controls', cat: 'home', size: 'm', menu: ctlMenu('m'), build: (el, key) => controlsWidget(el, 'm', key) },
  hacontrolsl: { name: 'Home Controls', cat: 'home', size: 'l', menu: ctlMenu('l'), build: (el, key) => controlsWidget(el, 'l', key) },
  hagauges: { name: 'Home Sensors', cat: 'home', size: 's', menu: gaugeMenu('s'), build: (el, key) => gaugesWidget(el, 's', key) },
  hagaugesm: { name: 'Home Sensors', cat: 'home', size: 'm', menu: gaugeMenu('m'), build: (el, key) => gaugesWidget(el, 'm', key) },
  hadevice: { name: 'Home Device', cat: 'home', size: 'm', menu: deviceMenu, build: (el, key) => deviceWidget(el, 'm', key) },
  hadevicel: { name: 'Home Device', cat: 'home', size: 'l', menu: deviceMenu, build: (el, key) => deviceWidget(el, 'l', key) },
};
export const HA_SIZE_GROUPS = [{ s: 'hacontrols', m: 'hacontrolsm', l: 'hacontrolsl' }, { s: 'hagauges', m: 'hagaugesm' }, { m: 'hadevice', l: 'hadevicel' }];

/* ------------------------------------------------------------------ Control Center */
// keep a control's look in step with its device without redrawing Control Center
function ccLive(el, update) {
  let built = false;
  const go = () => { if (built && !el.isConnected) { off(); return; } built = true; update(); };
  const off = haWatch(go);
  haStart().then(go);
}
function ccDevice(c, iid) {
  const e0 = haEntity(conf(iid).ids?.[0]);
  const wide = (store.get('ccConfig') || {})[iid]?.size === 'w';
  if (!conf(iid).ids?.length) {
    return c.sq(HA_ICON, 'Choose Device', false, async () => { await choose(iid, 'control', 1, 'Device for This Control'); c.render(); });
  }
  const ic = h('span.cc-ic'), lbl = h('span.cc-lbl'), st = h('small.cc-ha-st');
  const el = h('div.cc-mod.cc-ha' + (wide ? '.span2' : '.cc-sq'), ic, h('span.cc-ha-text', lbl, st));
  let slider = null;
  if (wide && brightness(e0) != null) {
    slider = h('input.cc-ha-range', { type: 'range', min: 0, max: 100, step: 1 });
    slider.addEventListener('click', (ev) => ev.stopPropagation());
    slider.addEventListener('change', () => setBrightness(haEntity(conf(iid).ids[0]), +slider.value).catch(() => {}));
    el.append(slider);
  }
  el.addEventListener('click', () => haTap(haEntity(conf(iid).ids[0])).catch(() => {}));
  ccLive(el, () => {
    const e = haEntity(conf(iid).ids?.[0]);
    ic.innerHTML = iconOf(e || { entity_id: conf(iid).ids[0] });
    lbl.textContent = e ? nameOf(e) : (haConnected() ? 'Not found' : 'Home Assistant');
    st.textContent = e ? fmtState(e) : (notice()?.[0] || '');
    el.title = e ? `${nameOf(e)} — ${fmtState(e)}` : '';
    el.classList.toggle('on', isOn(e)); el.classList.toggle('cc-dim', !e || unavailable(e));
    el.dataset.domain = e ? domainOf(e.entity_id) : '';
    if (slider && e && document.activeElement !== slider) slider.value = brightness(e) ?? 0;
  });
  return el;
}
function ccSensor(c, iid) {
  if (!conf(iid).ids?.length) return c.sq(HA_ICONS.sensor, 'Choose Sensor', false, async () => { await choose(iid, 'gauge', 1, 'Sensor for This Control'); c.render(); });
  const g = h('div.cc-ha-gauge'), v = h('b'), n = h('span.cc-lbl');
  const el = h('div.cc-mod.cc-sq.cc-ha-sensor', h('div.cc-ha-g', g, v), n);
  ccLive(el, () => {
    const e = haEntity(conf(iid).ids?.[0]);
    const bin = e && domainOf(e.entity_id) === 'binary_sensor';
    g.innerHTML = e ? (bin ? haGauge({ ...e, entity_id: 'sensor.x', state: isOn(e) ? '100' : '0', attributes: { unit_of_measurement: '%' } }, 40, isOn(e) ? '#30d158' : '#8e8e93') : haGauge(e, 40, gaugeColor(e))) : haGauge(null, 40);
    v.textContent = e ? (bin ? (isOn(e) ? 'On' : 'Off') : fmtState(e)) : '—';
    v.style.fontSize = v.textContent.length > 5 ? '8.5px' : '';
    n.textContent = e ? nameOf(e) : 'Home Sensor';
    el.title = e ? `${nameOf(e)} — ${fmtState(e)}` : '';
  });
  return el;
}
/** The Control Center controls (added to ccwidgets.js EXTRA_CONTROLS). */
export const HA_CONTROLS = [
  { id: 'ha-device', name: 'Home Device', size: 's', sizes: ['s', 'w'], multi: true, build: (c, iid = 'ha-device') => ccDevice(c, iid),
    menu: (c, iid = 'ha-device') => [{ label: 'Choose Device…', action: async () => { await choose(iid, 'control', 1, 'Device for This Control'); c.render(); } }] },
  { id: 'ha-sensor', name: 'Home Sensor', size: 's', multi: true, build: (c, iid = 'ha-sensor') => ccSensor(c, iid),
    menu: (c, iid = 'ha-sensor') => [{ label: 'Choose Sensor…', action: async () => { await choose(iid, 'gauge', 1, 'Sensor for This Control'); c.render(); } }] },
];

/* ------------------------------------------------------------------ menu bar */
// Home Assistant: a house; its menu switches your chosen devices and shows your chosen sensors
function mbHome(c, id) {
  const el = h('div.mb-item.mb-ha', { title: 'Home Assistant', html: HA_ICON });
  let closeOpen = null;
  const items = () => {
    const n = notice();
    if (n) return [{ header: 'Home Assistant' }, { label: n[0], disabled: true }, n[1] ? { label: n[1], disabled: true } : null].filter(Boolean);
    const own = conf(id).ids?.length;
    const list = own ? conf(id).ids.map(haEntity).filter(Boolean) : chosen(id, 'control', 12);
    const ctl = list.filter(controllable), gauges = list.filter((e) => !controllable(e));
    const row = (e) => ({ label: nameOf(e), checked: ['scene', 'script', 'button', 'input_button'].includes(domainOf(e.entity_id)) ? undefined : isOn(e), shortcut: fmtState(e),
      disabled: unavailable(e), keepOpen: true, action: () => haTap(e).catch(() => {}) });
    return [{ header: 'Home' }, ...(ctl.length ? ctl.map(row) : [{ label: 'No devices chosen', disabled: true }]),
      ...(gauges.length ? ['-', { header: 'Sensors' }, ...gauges.map((e) => ({ label: nameOf(e), shortcut: fmtState(e), action: () => {} }))] : [])];
  };
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (closeOpen) { closeOpen(); return; }
    const r = el.getBoundingClientRect();
    closeOpen = showMenu([...items(), '-', { label: 'Choose What’s Shown…', action: () => choose(id, 'any', 20, 'Shown in the Menu Bar') },
      { label: 'Home Assistant Settings…', action: () => c.shell.openSettings('homeassistant') }], r.left, r.bottom + 4,
    { anchor: el, onClose: () => { closeOpen = null; el.classList.remove('open'); } });
    el.classList.add('open');
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); showMenu([{ label: 'Choose What’s Shown…', action: () => choose(id, 'any', 20, 'Shown in the Menu Bar') },
    { label: 'Home Assistant Settings…', action: () => c.shell.openSettings('homeassistant') }], e.clientX, e.clientY + 4); });
  liveDraw(el, () => el.classList.toggle('mb-dim', !haConnected()));
  return el;
}
// Home Sensor: one sensor's reading in the menu bar ("21.5°")
function mbSensor(c, id) {
  const el = h('div.mb-item.mb-meter.mb-ha-sensor');
  const pickIt = () => choose(id, 'gauge', 1, 'Sensor for the Menu Bar');
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    const s = haEntity(conf(id).ids?.[0]) || chosen(id, 'gauge', 1)[0];
    const r = el.getBoundingClientRect();
    showMenu([{ header: s ? nameOf(s) : 'Home Sensor' }, ...(s ? [{ label: fmtState(s), disabled: true }] : []), '-', { label: 'Choose Sensor…', action: pickIt },
      { label: 'Home Assistant Settings…', action: () => c.shell.openSettings('homeassistant') }], r.left, r.bottom + 4, { anchor: el });
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); showMenu([{ label: 'Choose Sensor…', action: pickIt }], e.clientX, e.clientY + 4); });
  liveDraw(el, () => {
    const s = haEntity(conf(id).ids?.[0]) || chosen(id, 'gauge', 1)[0];
    el.replaceChildren(h('span', { html: s ? iconOf(s) : HA_ICONS.sensor }), h('small', s ? fmtState(s) : '—'));
    el.title = s ? `${nameOf(s)} — ${fmtState(s)}` : (notice()?.[0] || 'Home Sensor');
    el.classList.toggle('mb-dim', !s || unavailable(s));
  });
  return el;
}
/** The menu bar items (added to menubaritems.js ITEMS). */
export const HA_ITEMS = {
  homeassistant: { name: 'Home Assistant', icon: HA_ICON, about: 'Switch your Home Assistant lights and devices', build: (c, id = 'homeassistant') => mbHome(c, id) },
  hasensor: { name: 'Home Sensor', icon: HA_ICONS.sensor, multi: true, max: 6, about: 'A Home Assistant sensor’s reading; add several',
    detail: (id) => { const s = haEntity(conf(id).ids?.[0]); return s ? 'Shows ' + nameOf(s) : 'Choose a sensor with right-click'; },
    build: (c, id = 'hasensor') => mbSensor(c, id) },
};
