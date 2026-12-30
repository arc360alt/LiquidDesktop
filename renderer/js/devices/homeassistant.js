// Home Assistant in the web UI: the entities (kept up to date from main/connectivity/homeassistant.js), what each kind of
// device does when it's tapped, gauges for sensors, and the picker the widgets use to choose their devices.
// Used by the desktop widgets (widgets.js), Control Center controls (ccwidgets.js) and menu bar items
// (menubaritems.js); the connection is set up in Settings › Home Assistant.
import { h, bus } from '../core/util.js';
import { api } from '../core/sys.js';
import { alertDialog } from '../shell/menus.js';

const entities = new Map();
let status = { configured: false, state: 'off' }, started = null;

/** Starts listening (once per page); resolves when the first states are in. */
export function haStart() {
  if (started) return started;
  if (!api.ha) return (started = Promise.resolve());
  const changed = () => bus.emit('ha');
  api.ha.onStatus((st) => { status = st; changed(); });
  api.ha.onStates((list) => { entities.clear(); for (const e of list) entities.set(e.entity_id, e); changed(); });
  api.ha.onUpdate((list) => { for (const e of list) { if (e.removed) entities.delete(e.entity_id); else entities.set(e.entity_id, e); } changed(); });
  started = Promise.all([api.ha.status().then((st) => { status = st; }), api.ha.states().then((list) => { for (const e of list) entities.set(e.entity_id, e); })])
    .catch(() => {}).then(changed);
  return started;
}
/** fn() on every change (states, connection); returns a function that stops it. */
export function haWatch(fn) { haStart(); return bus.on('ha', fn); }
export const haStatus = () => status;
export const haConnected = () => status.state === 'connected';
export const haEntity = (id) => entities.get(id) || null;
export const haAll = () => [...entities.values()];

/* ------------------------------------------------------------------ what an entity is */
export const domainOf = (id) => String(id).split('.')[0];
export const nameOf = (e) => (e && (e.attributes?.friendly_name || e.entity_id)) || 'Unknown';
const TOGGLES = ['light', 'switch', 'fan', 'input_boolean', 'automation', 'media_player', 'climate', 'humidifier', 'siren'];
const PRESSES = ['scene', 'script', 'button', 'input_button'];
/** Can be switched or run from a control. */
export const controllable = (e) => !!e && [...TOGGLES, ...PRESSES, 'cover', 'lock', 'vacuum', 'valve'].includes(domainOf(e.entity_id));
/** Has a number to show on a gauge. */
export const numeric = (e) => !!e && ['sensor', 'number', 'input_number'].includes(domainOf(e.entity_id)) && Number.isFinite(parseFloat(e.state));
export const unavailable = (e) => !e || e.state === 'unavailable' || e.state === 'unknown';
export function isOn(e) {
  if (!e) return false;
  return ['on', 'open', 'opening', 'unlocked', 'playing', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only', 'cleaning', 'home'].includes(e.state);
}

/** Tap: what the device does (lights and switches toggle, covers open/close, locks lock/unlock, scenes run…). */
export async function haTap(e) {
  if (!e || unavailable(e)) return;
  const d = domainOf(e.entity_id), id = e.entity_id;
  const call = (domain, service, data = {}) => api.ha.call(domain, service, { entity_id: id, ...data });
  if (TOGGLES.includes(d)) return call(d, 'toggle');
  if (d === 'input_button') return call(d, 'press');
  if (d === 'button') return call(d, 'press');
  if (PRESSES.includes(d)) return call(d, 'turn_on');
  if (d === 'cover') return call(d, isOn(e) ? 'close_cover' : 'open_cover');
  if (d === 'valve') return call(d, isOn(e) ? 'close_valve' : 'open_valve');
  if (d === 'lock') return call(d, e.state === 'locked' ? 'unlock' : 'lock');
  if (d === 'vacuum') return call(d, e.state === 'cleaning' ? 'return_to_base' : 'start');
}
/** A light's brightness, 0–100 (null: it can't be dimmed). */
export function brightness(e) {
  if (!e || domainOf(e.entity_id) !== 'light') return null;
  const modes = e.attributes?.supported_color_modes || [];
  if (modes.length && modes.every((m) => m === 'onoff')) return null;
  return e.state === 'on' ? Math.round(((e.attributes?.brightness ?? 255) / 255) * 100) : 0;
}
export const setBrightness = (e, pct) => (pct <= 0 ? api.ha.call('light', 'turn_off', { entity_id: e.entity_id })
  : api.ha.call('light', 'turn_on', { entity_id: e.entity_id, brightness_pct: Math.round(Math.min(100, pct)) }));

/** "21.5 °C", "On", "Unavailable". */
export function fmtState(e) {
  if (!e) return '—';
  if (unavailable(e)) return e.state === 'unknown' ? '—' : 'Unavailable';
  if (numeric(e)) {
    const v = parseFloat(e.state), unit = e.attributes?.unit_of_measurement || '';
    const s = Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (Math.round(v * 10) / 10).toLocaleString();
    return unit ? `${s}${unit === '%' || unit.startsWith('°') ? '' : ' '}${unit}` : s;
  }
  // scenes and buttons keep the time they were last used as their state: say what they are instead
  const d = domainOf(e.entity_id);
  if (d === 'scene') return 'Scene';
  if (d === 'button' || d === 'input_button') return 'Button';
  if (d === 'script') return e.state === 'on' ? 'Running' : 'Script';
  const b = brightness(e);
  if (b && e.state === 'on' && b < 100) return `${b}%`;
  return String(e.state).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/* ------------------------------------------------------------------ gauges */
// the range of a sensor's gauge: its own min/max if it has them, else by what it measures
const seenMax = new Map();
export function rangeOf(e) {
  const a = e.attributes || {}, unit = a.unit_of_measurement || '', dc = a.device_class || '';
  if (Number.isFinite(a.min) && Number.isFinite(a.max) && a.max > a.min) return [a.min, a.max];
  if (unit === '%' || ['battery', 'humidity', 'moisture'].includes(dc)) return [0, 100];
  if (dc === 'temperature' || unit === '°C' || unit === '°F') return unit === '°F' ? [32, 100] : [0, 40];
  if (dc === 'carbon_dioxide' || unit === 'ppm') return [400, 2000];
  if (dc === 'illuminance' || unit === 'lx') return [0, 1000];
  // otherwise: from zero to the most it has shown since this page started (or a bit above what it is now)
  const v = Math.abs(parseFloat(e.state)) || 0, m = Math.max(seenMax.get(e.entity_id) || 0, v * 1.25, 1);
  seenMax.set(e.entity_id, m);
  return [0, m];
}
/** A ring gauge (the Temperature widget's look), as SVG markup. */
export function haGauge(e, size, color = '#0a84ff') {
  const r = 40, c = 2 * Math.PI * r, len = c * 0.75;
  let f = 0;
  if (numeric(e)) { const [lo, hi] = rangeOf(e); f = Math.max(0.03, Math.min(1, (parseFloat(e.state) - lo) / (hi - lo || 1))); }
  return `<svg viewBox="0 0 100 100" width="${size}" height="${size}"><circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(128,128,128,.25)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${c.toFixed(1)}" transform="rotate(135 50 50)"/>` +
    `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(len * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(135 50 50)" style="transition:stroke-dasharray .6s ease"/></svg>`;
}
/** A gauge's colour by what it measures. */
export function gaugeColor(e) {
  const a = e?.attributes || {}, dc = a.device_class || '';
  if (dc === 'temperature') { const [lo, hi] = rangeOf(e), f = (parseFloat(e.state) - lo) / (hi - lo || 1); return f > 0.75 ? '#ff453a' : f > 0.5 ? '#ff9f0a' : '#32ade6'; }
  if (dc === 'humidity' || dc === 'moisture') return '#64d2ff';
  if (dc === 'battery') { const v = parseFloat(e.state); return v < 20 ? '#ff453a' : v < 40 ? '#ff9f0a' : '#30d158'; }
  if (dc === 'power' || dc === 'energy' || dc === 'current' || dc === 'voltage') return '#ffd60a';
  if (dc === 'carbon_dioxide' || dc === 'pm25' || dc === 'volatile_organic_compounds') return '#bf5af2';
  return '#0a84ff';
}

/* ------------------------------------------------------------------ icons */
const P = (d, fill = false) => `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const HA_ICONS = {
  ha: P('<path d="M12 3 3 10.5V20a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-9.5z"/><circle cx="12" cy="13" r="2"/><path d="M12 15v6M12 13l-3-2.5M12 13l3-2.5"/>'),
  light: P('<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>'),
  switch: P('<rect x="3" y="7" width="18" height="10" rx="5"/><circle cx="16" cy="12" r="3"/>'),
  fan: P('<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4C12 6 15 3 17 4.5s0 5-5 5.9M13.6 12c4.4 0 7.4 3 5.9 5s-5 0-5.9-5M12 13.6C12 18 9 21 7 19.5s0-5 5-5.9M10.4 12C6 12 3 9 4.5 7s5 0 5.9 5"/>'),
  cover: P('<path d="M4 4h16M5 4v16M19 4v16M5 9h14M5 14h14"/>'),
  lock: P('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  scene: P('<path d="M12 3l2.4 5 5.6.8-4 3.9.9 5.5L12 15.6 7.1 18.2l.9-5.5-4-3.9 5.6-.8z"/>'),
  script: P('<path d="M7 4h10l3 4-8 12L4 8z"/>'),
  button: P('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>'),
  climate: P('<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/>'),
  media_player: P('<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8"/>'),
  vacuum: P('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/>'),
  sensor: P('<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-5"/>'),
  binary_sensor: P('<circle cx="12" cy="12" r="8"/><path d="M8.5 12.5l2.3 2.3 4.7-5"/>'),
  automation: P('<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>'),
};
export function iconOf(e) {
  const d = e ? domainOf(e.entity_id) : 'ha';
  if (d === 'input_boolean') return HA_ICONS.switch;
  if (d === 'input_button') return HA_ICONS.button;
  if (d === 'number' || d === 'input_number') return HA_ICONS.sensor;
  return HA_ICONS[d] || HA_ICONS.ha;
}

/* ------------------------------------------------------------------ choosing devices */
/**
 * A list of your entities to tick. kind: 'control' (switchable), 'gauge' (numbers), 'any'.
 * Resolves with the chosen ids (in the order ticked), or null when cancelled.
 */
export async function pickEntities({ title = 'Choose Devices', kind = 'any', selected = [], max = 12 } = {}) {
  await haStart();
  if (!haAll().length) {
    await alertDialog({ title: 'Home Assistant isn’t connected', message: status.configured ? (status.error || 'It’s connecting…') : 'Connect it in Settings › Home Assistant first.' });
    return null;
  }
  const ok = kind === 'control' ? controllable : kind === 'gauge' ? (e) => numeric(e) || domainOf(e.entity_id) === 'binary_sensor' : (e) => controllable(e) || numeric(e) || domainOf(e.entity_id) === 'binary_sensor';
  const all = haAll().filter(ok).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  let chosen = selected.filter((id) => entities.has(id));
  const search = h('input.field.ha-pick-search', { placeholder: `Search ${all.length} devices`, spellcheck: false });
  const list = h('div.ha-pick-list');
  const count = h('small.muted.ha-pick-count');
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...all.filter((e) => !q || nameOf(e).toLowerCase().includes(q) || e.entity_id.includes(q)).slice(0, 300).map((e) => {
      const on = chosen.includes(e.entity_id);
      return h('label.ha-pick-row' + (on ? '.on' : ''),
        h('input', { type: max === 1 ? 'radio' : 'checkbox', name: 'ha-pick', checked: on, onchange: (ev) => {
          if (max === 1) chosen = [e.entity_id];
          else if (ev.target.checked) { if (chosen.length >= max) { ev.target.checked = false; return; } chosen = [...chosen, e.entity_id]; }
          else chosen = chosen.filter((x) => x !== e.entity_id);
          draw();
        } }),
        h('span.ha-pick-ic', { html: iconOf(e) }),
        h('span.ha-pick-name', nameOf(e), h('small', e.entity_id)),
        h('span.ha-pick-val', fmtState(e)));
    }));
    count.textContent = max === 1 ? '' : `${chosen.length} of up to ${max} chosen`;
  };
  search.addEventListener('input', draw);
  draw();
  const r = await alertDialog({ title, content: h('div.ha-pick', search, list, count),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Done', value: 'ok', primary: true }] });
  return r.button === 'ok' ? chosen : null;
}

/* ------------------------------------------------------------------ one device's own controls */
// What a device can do, from what Home Assistant says it supports (supported_features, its modes and ranges):
// a list of controls for the Home Device widget to draw. Each: { type, label, … , set(value) }
//   'power'  { on }                       'slider' { value, min, max, step, unit }
//   'choice' { value, options: [[v, label]] }   'buttons' { items: [{ icon, label, on?, run() }] }
//   'stepper' { value, min, max, step, unit }   'colors' { items: [{ css, run() }] }
const FEAT = (e, bit) => ((e.attributes?.supported_features || 0) & bit) !== 0;
const nice = (s) => String(s ?? '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const svc = (e, domain, service, data = {}) => api.ha.call(domain, service, { entity_id: e.entity_id, ...data });
export const CTRL_ICONS = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 6v12l8.5-6zM13 6v12l8.5-6z"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 6v12l-8.5-6zM11 6v12l-8.5-6z"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>',
  osc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 16 0"/><path d="M4 12l-1.5-2.5M4 12l2.6-1.2M20 12l1.5-2.5M20 12l-2.6-1.2"/><circle cx="12" cy="13" r="1.6"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/></svg>',
  rev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/></svg>',
  mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
};
// colour temperature (kelvin) → a CSS colour, for the light's warm-to-cool presets
const kelvinCss = (k) => { const t = Math.max(0, Math.min(1, (k - 2000) / 4500)); return `rgb(255, ${Math.round(170 + t * 75)}, ${Math.round(90 + t * 165)})`; };

export function deviceControls(e) {
  if (!e) return [];
  const d = domainOf(e.entity_id), a = e.attributes || {}, out = [];
  const off = !isOn(e);
  if (d === 'fan') {
    out.push({ type: 'power', on: isOn(e), set: () => svc(e, 'fan', isOn(e) ? 'turn_off' : 'turn_on') });
    if (FEAT(e, 1)) {
      const step = a.percentage_step || 1;
      out.push({ type: 'slider', label: 'Speed', value: off ? 0 : (a.percentage ?? 0), min: 0, max: 100, step, unit: '%', set: (v) => svc(e, 'fan', 'set_percentage', { percentage: Math.round(v) }) });
    }
    const btns = [];
    if (FEAT(e, 2)) btns.push({ icon: CTRL_ICONS.osc, label: 'Oscillate', on: !!a.oscillating, run: () => svc(e, 'fan', 'oscillate', { oscillating: !a.oscillating }) });
    if (FEAT(e, 4)) {
      btns.push({ icon: CTRL_ICONS.fwd, label: 'Forward', on: a.direction === 'forward', run: () => svc(e, 'fan', 'set_direction', { direction: 'forward' }) });
      btns.push({ icon: CTRL_ICONS.rev, label: 'Reverse', on: a.direction === 'reverse', run: () => svc(e, 'fan', 'set_direction', { direction: 'reverse' }) });
    }
    if (btns.length) out.push({ type: 'buttons', items: btns });
    if (FEAT(e, 8) && a.preset_modes?.length) out.push({ type: 'choice', label: 'Mode', value: a.preset_mode || '', options: [['', '—'], ...a.preset_modes.map((m) => [m, nice(m)])], set: (v) => v && svc(e, 'fan', 'set_preset_mode', { preset_mode: v }) });
  } else if (d === 'light') {
    out.push({ type: 'power', on: isOn(e), set: () => svc(e, 'light', 'toggle') });
    const modes = a.supported_color_modes || [];
    if (brightness(e) != null) out.push({ type: 'slider', label: 'Brightness', value: brightness(e), min: 0, max: 100, step: 1, unit: '%', set: (v) => setBrightness(e, v) });
    if (modes.includes('color_temp')) {
      const lo = a.min_color_temp_kelvin || 2000, hi = a.max_color_temp_kelvin || 6500;
      out.push({ type: 'slider', label: 'White', value: a.color_temp_kelvin ?? Math.round((lo + hi) / 2), min: lo, max: hi, step: 50, unit: 'K', kelvin: true, set: (v) => svc(e, 'light', 'turn_on', { color_temp_kelvin: Math.round(v) }) });
    }
    if (modes.some((m) => ['hs', 'rgb', 'rgbw', 'rgbww', 'xy'].includes(m))) {
      const COLORS = [[0, '#ff453a'], [30, '#ff9f0a'], [55, '#ffd60a'], [120, '#30d158'], [190, '#64d2ff'], [225, '#0a84ff'], [275, '#bf5af2'], [320, '#ff2d55']];
      out.push({ type: 'colors', label: 'Colour', items: COLORS.map(([hue, css]) => ({ css, run: () => svc(e, 'light', 'turn_on', { hs_color: [hue, 90] }) })) });
    }
  } else if (d === 'climate') {
    if (FEAT(e, 128) || FEAT(e, 256) || a.hvac_modes?.includes('off')) out.push({ type: 'power', on: e.state !== 'off', set: () => svc(e, 'climate', e.state === 'off' ? 'turn_on' : 'turn_off') });
    if (FEAT(e, 1) && a.temperature != null) {
      const unit = a.temperature_unit || (a.max_temp > 50 ? '°F' : '°C');
      out.push({ type: 'stepper', label: a.current_temperature != null ? `Now ${a.current_temperature}${unit}` : 'Target', value: a.temperature, min: a.min_temp ?? 7, max: a.max_temp ?? 35, step: a.target_temp_step || 0.5, unit, set: (v) => svc(e, 'climate', 'set_temperature', { temperature: v }) });
    }
    if (a.hvac_modes?.length > 1) out.push({ type: 'choice', label: 'Mode', value: e.state, options: a.hvac_modes.map((m) => [m, nice(m)]), set: (v) => svc(e, 'climate', 'set_hvac_mode', { hvac_mode: v }) });
    if (FEAT(e, 8) && a.fan_modes?.length) out.push({ type: 'choice', label: 'Fan', value: a.fan_mode || '', options: a.fan_modes.map((m) => [m, nice(m)]), set: (v) => svc(e, 'climate', 'set_fan_mode', { fan_mode: v }) });
    if (FEAT(e, 16) && a.preset_modes?.length) out.push({ type: 'choice', label: 'Preset', value: a.preset_mode || '', options: a.preset_modes.map((m) => [m, nice(m)]), set: (v) => svc(e, 'climate', 'set_preset_mode', { preset_mode: v }) });
    if (FEAT(e, 32) && a.swing_modes?.length) out.push({ type: 'choice', label: 'Swing', value: a.swing_mode || '', options: a.swing_modes.map((m) => [m, nice(m)]), set: (v) => svc(e, 'climate', 'set_swing_mode', { swing_mode: v }) });
  } else if (d === 'cover') {
    const btns = [];
    if (FEAT(e, 1)) btns.push({ icon: CTRL_ICONS.up, label: 'Open', run: () => svc(e, 'cover', 'open_cover') });
    if (FEAT(e, 8)) btns.push({ icon: CTRL_ICONS.stop, label: 'Stop', run: () => svc(e, 'cover', 'stop_cover') });
    if (FEAT(e, 2)) btns.push({ icon: CTRL_ICONS.down, label: 'Close', run: () => svc(e, 'cover', 'close_cover') });
    if (btns.length) out.push({ type: 'buttons', items: btns });
    if (FEAT(e, 4)) out.push({ type: 'slider', label: 'Position', value: a.current_position ?? (isOn(e) ? 100 : 0), min: 0, max: 100, step: 1, unit: '%', set: (v) => svc(e, 'cover', 'set_cover_position', { position: Math.round(v) }) });
    if (FEAT(e, 128)) out.push({ type: 'slider', label: 'Tilt', value: a.current_tilt_position ?? 0, min: 0, max: 100, step: 1, unit: '%', set: (v) => svc(e, 'cover', 'set_cover_tilt_position', { tilt_position: Math.round(v) }) });
  } else if (d === 'media_player') {
    if (FEAT(e, 128) || FEAT(e, 256)) out.push({ type: 'power', on: e.state !== 'off' && e.state !== 'standby', set: () => svc(e, 'media_player', e.state === 'off' || e.state === 'standby' ? 'turn_on' : 'turn_off') });
    const btns = [];
    if (FEAT(e, 16)) btns.push({ icon: CTRL_ICONS.prev, label: 'Previous', run: () => svc(e, 'media_player', 'media_previous_track') });
    if (FEAT(e, 1) || FEAT(e, 16384)) btns.push({ icon: e.state === 'playing' ? CTRL_ICONS.pause : CTRL_ICONS.play, label: e.state === 'playing' ? 'Pause' : 'Play', run: () => svc(e, 'media_player', 'media_play_pause') });
    if (FEAT(e, 32)) btns.push({ icon: CTRL_ICONS.next, label: 'Next', run: () => svc(e, 'media_player', 'media_next_track') });
    if (FEAT(e, 8)) btns.push({ icon: CTRL_ICONS.mute, label: 'Mute', on: !!a.is_volume_muted, run: () => svc(e, 'media_player', 'volume_mute', { is_volume_muted: !a.is_volume_muted }) });
    if (btns.length) out.push({ type: 'buttons', items: btns });
    if (FEAT(e, 4)) out.push({ type: 'slider', label: 'Volume', value: Math.round((a.volume_level ?? 0) * 100), min: 0, max: 100, step: 1, unit: '%', set: (v) => svc(e, 'media_player', 'volume_set', { volume_level: v / 100 }) });
    if (FEAT(e, 2048) && a.source_list?.length) out.push({ type: 'choice', label: 'Source', value: a.source || '', options: a.source_list.map((s) => [s, s]), set: (v) => svc(e, 'media_player', 'select_source', { source: v }) });
  } else if (d === 'humidifier') {
    out.push({ type: 'power', on: isOn(e), set: () => svc(e, 'humidifier', 'toggle') });
    if (a.humidity != null) out.push({ type: 'slider', label: a.current_humidity != null ? `Target (now ${a.current_humidity}%)` : 'Target', value: a.humidity, min: a.min_humidity ?? 0, max: a.max_humidity ?? 100, step: 1, unit: '%', set: (v) => svc(e, 'humidifier', 'set_humidity', { humidity: Math.round(v) }) });
    if (a.available_modes?.length) out.push({ type: 'choice', label: 'Mode', value: a.mode || '', options: a.available_modes.map((m) => [m, nice(m)]), set: (v) => svc(e, 'humidifier', 'set_mode', { mode: v }) });
  } else if (controllable(e)) {
    out.push({ type: 'power', on: isOn(e), set: () => haTap(e), press: PRESSES.includes(d) });
  }
  return out;
}
/** A line under the device's name: what it's doing now ("62% · Oscillating", "Heating to 21°C"…). */
export function deviceSummary(e) {
  if (!e) return '';
  if (unavailable(e)) return fmtState(e);
  const d = domainOf(e.entity_id), a = e.attributes || {};
  if (d === 'fan') return isOn(e) ? [a.percentage != null ? `${a.percentage}%` : 'On', a.oscillating ? 'Oscillating' : '', a.direction === 'reverse' ? 'Reverse' : '', a.preset_mode ? nice(a.preset_mode) : ''].filter(Boolean).join(' · ') : 'Off';
  if (d === 'climate') return [nice(a.hvac_action || e.state), a.temperature != null ? `to ${a.temperature}°` : ''].filter(Boolean).join(' ');
  if (d === 'media_player') return a.media_title ? [a.media_title, a.media_artist].filter(Boolean).join(' — ') : nice(e.state);
  if (d === 'cover') return a.current_position != null ? `${nice(e.state)} · ${a.current_position}%` : nice(e.state);
  return fmtState(e);
}
