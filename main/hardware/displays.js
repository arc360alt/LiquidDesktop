// Display configuration: lists every connected monitor with its modes, and changes resolution,
// refresh rate, scale, rotation, position, primary and on/off per monitor.
//   • LiquidDesktop session → its compositor (compositor/output.c): the whole layout in one atomic change, each
//     monitor at its own scale (settings are saved and put back at the next login)
//   • Testing window → monitors are only listed (preview); the host desktop's displays are never changed
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const compositor = require('../session/compositor');

const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 6000 }, (err, out, errOut) => res({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') })));
const has = (bin) => (process.env.PATH || '').split(':').some((d) => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });
const SAVED = () => path.join(app.getPath('userData'), 'displays.json');

function backend() {
  if (compositor.inSession()) return 'wayland';   // our own session: the compositor owns the monitors
  return 'preview';   // running in a window on another desktop: show the monitors, change nothing
}

function groupModes(list) {
  // [{w,h,r}] → [{width,height,rates:[…]}] biggest first
  const map = new Map();
  for (const m of list) {
    const k = `${m.w}x${m.h}`;
    if (!map.has(k)) map.set(k, { width: m.w, height: m.h, rates: [] });
    const r = Math.round(m.r * 100) / 100;
    if (!map.get(k).rates.includes(r)) map.get(k).rates.push(r);
  }
  const out = [...map.values()];
  out.forEach((m) => m.rates.sort((a, b) => b - a));
  return out.sort((a, b) => b.width * b.height - a.width * a.height || b.width - a.width);
}

async function listHyprland() {
  const r = await run('hyprctl', ['monitors', 'all', '-j']);
  const mons = JSON.parse(r.out || '[]');
  return mons.map((m) => ({
    name: m.name, label: [m.make, m.model].filter(Boolean).join(' ') || m.description || m.name, enabled: !m.disabled, primary: !!m.focused,
    x: m.x, y: m.y, width: m.width, height: m.height, refresh: Math.round(m.refreshRate * 100) / 100, scale: m.scale, rotation: [0, 90, 180, 270][m.transform % 4] || 0,
    modes: groupModes((m.availableModes || []).map((s) => { const x = s.match(/(\d+)x(\d+)@([\d.]+)/); return x ? { w: +x[1], h: +x[2], r: +x[3] } : null; }).filter(Boolean)),
  }));
}

// the host desktop's monitors under X11, read-only (testing window)
async function listX11() {
  const r = await run('xrandr', ['--query']);
  const out = [];
  let cur = null;
  for (const line of r.out.split('\n')) {
    const head = line.match(/^(\S+) (connected|disconnected)( primary)?\s*(?:(\d+)x(\d+)\+(\d+)\+(\d+))?\s*(normal|left|inverted|right)?/);
    if (head) {
      cur = head[2] === 'connected' ? {
        name: head[1], label: head[1], enabled: !!head[4], primary: !!head[3], x: +head[6] || 0, y: +head[7] || 0, width: +head[4] || 0, height: +head[5] || 0,
        refresh: 0, scale: 1, rotation: { normal: 0, left: 90, inverted: 180, right: 270 }[head[8] || 'normal'], raw: [],
      } : null;
      if (cur) out.push(cur);
      continue;
    }
    const mode = cur && line.match(/^\s+(\d+)x(\d+)i?\s+(.*)$/);
    if (mode) {
      for (const tok of mode[3].trim().split(/\s+/)) {
        const rate = parseFloat(tok);
        if (!rate) continue;
        cur.raw.push({ w: +mode[1], h: +mode[2], r: rate });
        if (tok.includes('*')) cur.refresh = Math.round(rate * 100) / 100;
      }
    }
  }
  for (const d of out) { d.modes = groupModes(d.raw); delete d.raw; }
  return out;
}

// The compositor's outputs: modes in pixels, the position in logical points (a 3840-wide monitor at 200 % is
// 1920 wide), like macOS arranges them.
async function listWayland() {
  const C = compositor.get();
  if (!C) return [];
  const r = await C.request('outputs');
  return (r?.outputs || []).map((o) => ({
    name: o.name, label: o.label || o.name, enabled: !!o.enabled, primary: !!o.primary, x: o.x, y: o.y, width: o.width, height: o.height,
    refresh: Math.round((o.refresh || 0) * 100) / 100, scale: o.scale || 1, rotation: o.rotation || 0, physW: o.physW || 0, physH: o.physH || 0,
    modes: groupModes((o.modes || []).map((m) => ({ w: m[0], h: m[1], r: m[2] }))),
  }));
}

async function list() {
  const b = backend();
  let displays = [];
  try {
    if (b === 'wayland') displays = await listWayland();
    else if (process.env.HYPRLAND_INSTANCE_SIGNATURE && has('hyprctl')) displays = await listHyprland();   // read-only
    else if (process.env.DISPLAY && has('xrandr')) displays = await listX11();                             // read-only
  } catch { displays = []; }
  return { backend: b, displays };
}

const KEYS = ['width', 'height', 'refresh', 'rotation', 'x', 'y', 'enabled', 'primary', 'scale'];
const slim = (cfg) => Object.fromEntries(KEYS.map((k) => [k, cfg[k]]));
const save = (list) => {
  const saved = readSaved();
  for (const c of list) saved[c.name] = slim(c);
  fs.mkdirSync(path.dirname(SAVED()), { recursive: true });
  fs.writeFileSync(SAVED(), JSON.stringify(saved, null, 2));
};

/**
 * Every monitor at once, in ONE change: the compositor tests the whole layout with the graphics driver first and
 * applies it only if all of it works (a mode a monitor can't do leaves everything as it was).
 * list: [{ name, width, height, refresh, rotation, x, y, enabled, primary, scale }]
 */
async function applyAll(list) {
  if (backend() !== 'wayland') return { ok: false, err: 'Display changes are made in the LiquidDesktop session. In a testing window your own desktop keeps control of its monitors.' };
  const C = compositor.get();
  if (!C) return { ok: false, err: 'The compositor isn’t answering.' };
  const on = list.filter((c) => c.enabled !== false);
  if (!on.length) return { ok: false, err: 'At least one display has to stay on.' };
  // the layout starts at 0,0 and exactly one display is the main one
  const minX = Math.min(...on.map((c) => c.x)), minY = Math.min(...on.map((c) => c.y));
  if (!on.some((c) => c.primary)) on[0].primary = true;
  let seen = false;
  const fixed = list.map((c) => {
    const o = { ...c };
    if (o.enabled !== false) { o.x = Math.round(o.x - minX); o.y = Math.round(o.y - minY); o.primary = !!o.primary && !seen; if (o.primary) seen = true; } else o.primary = false;
    return o;
  });
  if (busy) return { ok: false, err: 'Still applying the previous display change. Try again in a few seconds.' };
  busy = true;
  try {
    // NAME EN W H HZ X Y SCALE ROT PRIMARY, one monitor after another (compositor/output.c, output_configure)
    const spec = fixed.map((c) => [c.name, c.enabled === false ? 0 : 1, c.width | 0, c.height | 0, (+c.refresh || 0).toFixed(3), c.x | 0, c.y | 0,
      (+c.scale || 1).toFixed(3), c.rotation | 0, c.primary ? 1 : 0].join(' ')).join(';');
    const r = await C.request('output-set', spec);
    const ok = !!r?.ok;
    if (ok) save(fixed);
    return { ok, err: ok ? '' : (r?.err || 'The compositor didn’t answer.'), relogin: false, scale: 1 };
  } finally { busy = false; }
}
let busy = false;

/** One monitor (older callers): the rest of the layout is kept as it is. */
async function apply(name, cfg) {
  const { displays } = await list();
  return applyAll(displays.map((d) => (d.name === name ? { ...d, ...cfg } : d)));
}
const readSaved = () => { try { return JSON.parse(fs.readFileSync(SAVED(), 'utf8')); } catch { return {}; } };

/** Session start: put back what the user chose last time — in one go, and only if it differs. */
async function restoreSaved() {
  if (backend() !== 'wayland') return;
  const saved = readSaved();
  const { displays } = await list();
  known = new Set(displays.map((d) => d.name));   // (hotplug: what's new from here on)
  if (!displays.some((d) => saved[d.name])) return;
  const want = displays.map((d) => ({ ...d, ...(saved[d.name] ? slim(saved[d.name]) : {}) }));
  const same = (a, b) => a.enabled === b.enabled && (!a.enabled || (a.width === b.width && a.height === b.height && a.x === b.x && a.y === b.y
    && a.rotation === b.rotation && !!a.primary === !!b.primary && (!a.refresh || !b.refresh || Math.abs(a.refresh - b.refresh) < 0.05) && (a.scale || 1) === (b.scale || 1)));
  if (want.every((w, i) => same(w, displays[i]))) return;   // already like that: no mode set (no blank screens at login)
  await applyAll(want);
}

/* ------------------------------------------------------------------ plugging monitors in and out */
/** Every monitor the compositor has (connected ones: an unplugged monitor is gone from it). */
async function outputs() {
  const C = compositor.get();
  const r = C ? await C.request('outputs') : null;
  return (r?.outputs || []).map((o) => ({ name: o.name, connected: true, primary: !!o.primary, enabled: !!o.enabled, w: o.lw, h: o.lh, x: o.x, y: o.y, hasModes: (o.modes || []).length > 0 }));
}
const OPTS_KEY = '__options';
const options = () => ({ connect: 'extend', ...(readSaved()[OPTS_KEY] || {}) });
function setOptions(o) {
  const saved = readSaved();
  saved[OPTS_KEY] = { ...options(), ...o };
  fs.mkdirSync(path.dirname(SAVED()), { recursive: true });
  fs.writeFileSync(SAVED(), JSON.stringify(saved, null, 2));
  return saved[OPTS_KEY];
}

/**
 * A monitor was plugged in (main/session/session.js, when the compositor reports a change). The compositor has
 * already turned it on, extended to the right, like a Mac; here it gets the layout you chose for it before
 * (Settings › Displays), or is turned off if that's what Settings › Displays › When a display is connected says.
 * (Mirroring isn't offered by the compositor: a monitor set to mirror extends instead.) One you turned off
 * yourself stays off. Returns what was done (for the log), or null when nothing needed doing.
 */
let hotplugBusy = false, known = null;
async function hotplug() {
  if (backend() !== 'wayland' || hotplugBusy || busy) return null;
  hotplugBusy = true;
  try {
    const { displays } = await list();
    const before = known || new Set(displays.map((d) => d.name));
    known = new Set(displays.map((d) => d.name));
    const fresh = displays.filter((d) => !before.has(d.name));
    if (!fresh.length) return null;
    const saved = readSaved(), opt = options(), did = [];
    const want = displays.map((d) => {
      if (!fresh.includes(d)) return d;
      const sv = saved[d.name];
      if (sv && sv.width && sv.height) { did.push(`${d.name} plugged in: its saved layout`); return { ...d, ...slim(sv) }; }
      if (opt.connect === 'off') { did.push(`${d.name} plugged in: kept off`); return { ...d, enabled: false, primary: false }; }
      did.push(`${d.name} plugged in: extended to the right`);
      return d;
    });
    if (!did.some((x) => !/extended/.test(x))) return { ok: true, did };
    const r = await applyAll(want);
    return { ok: r.ok, did, err: r.ok ? null : r.err };
  } finally { hotplugBusy = false; }
}

module.exports = { list, apply, applyAll, restoreSaved, backend, hotplug, outputs, options, setOptions };
