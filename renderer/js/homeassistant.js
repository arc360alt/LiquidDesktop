// Home Assistant in the web UI: the entities (kept up to date from main/homeassistant.js), what each kind of
// device does when it's tapped, gauges for sensors, and the picker the widgets use to choose their devices.
// Used by the desktop widgets (widgets.js), Control Center controls (ccwidgets.js) and menu bar items
// (menubaritems.js); the connection is set up in Settings › Home Assistant.
import { h, bus } from './util.js';
import { api } from './sys.js';
import { alertDialog } from './menus.js';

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
