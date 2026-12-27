// AirPods and Beats in the desktop (main/connectivity/airpods.js does the talking): their state, pictures, and the things
// the desktop does for them — pausing music when you take one out, lowering the volume while you talk
// (Conversation Awareness), the card that shows their batteries when they connect, and low-battery alerts.
import { h, bus } from '../core/util.js';
import { api } from '../core/sys.js';
import { store } from '../core/store.js';
import { status } from '../core/status.js';

let state = [];
let hooked = false;
function hook() {
  if (hooked || !api.pods) return;
  hooked = true;
  const set = (l) => { state = Array.isArray(l) ? l : []; bus.emit('pods', state); };
  api.pods.onChanged?.(set);
  api.pods.state?.().then(set).catch(() => {});
}
/** Every AirPods (and Beats) this computer knows, connected or not. */
export function podsList() { hook(); return state; }
/** The ones to show: the first connected. */
export const mainPods = () => podsList().find((p) => p.connected) || null;
/** Calls fn(list) whenever they change, as long as `el` is on the page (once it has been). */
export function onPods(el, fn) {
  hook();
  // (an element that's not on the page yet is waited for; once it's gone, it stops)
  let seen = false;
  const off = bus.on('pods', (s) => {
    if (el && !el.isConnected) { if (seen) off(); return; }
    seen = true;
    fn(s);
  });
  if (el) setTimeout(() => { if (!el.isConnected && !seen) off(); }, 10_000);
  return off;
}

/* ------------------------------------------------------------------ pictures */
const S = (d, fill) => `<svg class="sym" viewBox="0 0 24 24" ${fill ? 'fill="currentColor" stroke="none"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"'}>${d}</svg>`;
// one AirPod Pro: a round head, the ear tip, a short stem
const BUD_L = '<path d="M7.2 3.6c2.4 0 4.2 1.8 4.2 4.1 0 1.3-.5 2.3-1.4 3v7.4a1.4 1.4 0 0 1-2.8 0v-6.4c-2.3-.1-4-1.9-4-4.1 0-2.2 1.8-4 4-4z"/>';
const BUD_R = '<path d="M16.8 3.6c-2.4 0-4.2 1.8-4.2 4.1 0 1.3.5 2.3 1.4 3v7.4a1.4 1.4 0 0 0 2.8 0v-6.4c2.3-.1 4-1.9 4-4.1 0-2.2-1.8-4-4-4z"/>';
// the classic AirPods: longer stems
const LONG_L = '<path d="M7.4 3.4c2.3 0 4 1.7 4 3.9 0 1-.3 1.8-.9 2.5v10a1.3 1.3 0 0 1-2.6 0V11c-2.1-.2-3.7-1.8-3.7-3.8 0-2 1.6-3.8 3.2-3.8z"/>';
const LONG_R = '<path d="M16.6 3.4c-2.3 0-4 1.7-4 3.9 0 1 .3 1.8.9 2.5v10a1.3 1.3 0 0 0 2.6 0V11c2.1-.2 3.7-1.8 3.7-3.8 0-2-1.6-3.8-3.2-3.8z"/>';
export const POD_ICONS = {
  pro: S(BUD_L + BUD_R, true),
  buds: S(LONG_L + LONG_R, true),
  left: S('<g transform="translate(4.8 0)">' + BUD_L + '</g>', true),
  right: S('<g transform="translate(-4.8 0)">' + BUD_R + '</g>', true),
  leftLong: S('<g transform="translate(4.6 0)">' + LONG_L + '</g>', true),
  rightLong: S('<g transform="translate(-4.6 0)">' + LONG_R + '</g>', true),
  case: S('<rect x="3" y="6.5" width="18" height="12.5" rx="4.2"/><path d="M3.2 10.6h17.6" stroke="var(--pod-case-line, rgba(0,0,0,.35))" stroke-width="0.9"/><circle cx="12" cy="13.4" r="0.85" fill="var(--pod-case-line, rgba(0,0,0,.35))"/>', true),
  max: S('<path d="M5 13V11a7 7 0 0 1 14 0v2"/><rect x="3.2" y="12" width="5" height="8" rx="2"/><rect x="15.8" y="12" width="5" height="8" rx="2"/><path d="M8 5.6a7 7 0 0 1 8 0" stroke-width="2.6"/>'),
  beats: S('<circle cx="7" cy="9" r="4.2"/><circle cx="17" cy="9" r="4.2"/><path d="M7 13.2c0 3 1.4 5.5 3.8 6.8M17 13.2c0 3-1.4 5.5-3.8 6.8"/>'),
  beatshead: S('<path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2"/><circle cx="6" cy="16" r="3.2"/><circle cx="18" cy="16" r="3.2"/>'),
};
/** The picture for a pair (or one part of it: left, right, case). */
export function podIcon(p, part) {
  const look = p?.look || 'pro';
  if (part === 'case') return POD_ICONS.case;
  if (part === 'left') return look === 'buds' ? POD_ICONS.leftLong : look === 'beats' ? POD_ICONS.beats : POD_ICONS.left;
  if (part === 'right') return look === 'buds' ? POD_ICONS.rightLong : look === 'beats' ? POD_ICONS.beats : POD_ICONS.right;
  return POD_ICONS[look] || POD_ICONS.pro;
}

/* ------------------------------------------------------------------ batteries */
/** Each battery to show: [{ key, label, level, charging }] (left, right, case — or one, for over-ear ones). */
export function podParts(p) {
  if (!p) return [];
  const b = p.battery || {}, out = [];
  if (b.single) out.push({ key: 'single', label: p.name, level: b.single.level, charging: b.single.charging });
  if (b.left) out.push({ key: 'left', label: 'L', level: b.left.level, charging: b.left.charging });
  if (b.right) out.push({ key: 'right', label: 'R', level: b.right.level, charging: b.right.charging });
  if (b.case) out.push({ key: 'case', label: 'Case', level: b.case.level, charging: b.case.charging });
  if (!out.length && p.bluezBattery != null && p.connected) out.push({ key: 'single', label: p.name, level: p.bluezBattery, charging: false });
  return out;
}
/** The battery to put on a small badge: the emptier AirPod (the case doesn't count). */
export function podLevel(p) {
  const buds = podParts(p).filter((x) => x.key !== 'case');
  return buds.length ? Math.min(...buds.map((x) => x.level)) : null;
}
/** "L 80% · R 75% · Case 45%" */
export const podSummary = (p) => podParts(p).map((x) => (x.key === 'single' ? `${x.level}%` : `${x.label} ${x.level}%`)).join(' · ');
/** A small battery, like the ones the Mac draws next to AirPods. */
export function batteryGlyph(level, charging) {
  const w = Math.max(1.5, Math.round((Math.max(0, Math.min(100, level)) / 100) * 15 * 10) / 10);
  const col = charging ? '#30d158' : level <= 20 ? '#ff453a' : 'currentColor';
  return `<svg class="pod-batt" viewBox="0 0 24 12"><rect x="0.75" y="0.75" width="19.5" height="10.5" rx="3" fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="1.3"/><rect x="2.6" y="2.6" width="${w}" height="6.8" rx="1.6" fill="${col}"/><path d="M21.7 4.2v3.6" stroke="currentColor" stroke-opacity=".45" stroke-width="1.4" stroke-linecap="round"/>${charging ? '<path d="M11.6 1.6 8.4 6.3h2.6l-.6 4 3.3-4.8h-2.6z" fill="#fff" stroke="rgba(0,0,0,.35)" stroke-width=".5"/>' : ''}</svg>`;
}
/** A ring around a part's picture, filled to its battery level (widgets, the card when they connect). */
export function podRing(p, part, size = 52) {
  const r = 15, C = 2 * Math.PI * r, col = part.charging ? '#30d158' : part.level <= 20 ? '#ff453a' : '#30d158';
  return h('div.pod-ring', { style: { width: size + 'px', height: size + 'px' }, html: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="${r}" fill="none" stroke="rgba(128,128,128,.25)" stroke-width="3.2"/><circle cx="18" cy="18" r="${r}" fill="none" stroke="${col}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - part.level / 100)).toFixed(2)}" transform="rotate(-90 18 18)"/></svg>` },
    h('span', { html: podIcon(p, part.key === 'single' ? null : part.key) }));
}

/* ------------------------------------------------------------------ listening modes & settings */
const MI = (d, fill) => S(d, fill);
export const MODES = [
  { v: 2, name: 'Noise Cancellation', short: 'Noise Cancellation', icon: MI('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="9.6" r="2.3" fill="currentColor" stroke="none"/><path d="M8.3 16.4c.7-1.9 2.1-2.9 3.7-2.9s3 1 3.7 2.9" fill="currentColor" stroke="none"/>') },
  { v: 4, name: 'Adaptive', short: 'Adaptive', icon: MI('<circle cx="10.5" cy="9.8" r="2.6" fill="currentColor" stroke="none"/><path d="M5.6 19c.8-2.9 2.7-4.4 4.9-4.4s4.1 1.5 4.9 4.4z" fill="currentColor" stroke="none"/><path d="M17.8 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" fill="currentColor" stroke="none"/>') },
  { v: 3, name: 'Transparency', short: 'Transparency', icon: MI('<circle cx="12" cy="12" r="8" stroke-dasharray="0.1 2.6" stroke-width="2"/><circle cx="12" cy="9.8" r="2.2" fill="currentColor" stroke="none"/><path d="M8.6 16.2c.7-1.7 1.9-2.6 3.4-2.6s2.7.9 3.4 2.6" fill="currentColor" stroke="none"/>') },
  { v: 1, name: 'Off', short: 'Off', icon: MI('<circle cx="12" cy="12" r="8"/>') },
];
/** The listening modes these have (Off only when it's allowed, as on the Mac). */
export function podModes(p) {
  if (!p?.caps?.anc) return [];
  return MODES.filter((m) => (m.v === 4 ? p.caps.adaptive : true));
}
export const setting = (p, key) => p?.settings?.[key]?.[0];
/** Change one of their settings (see main/connectivity/airpods.js CTL), shown straight away. */
export async function setPod(p, key, value) {
  if (!p) return;
  // drawn as changed at once; main/connectivity/airpods.js sends the real state after
  const v = Array.isArray(value) ? value : [value, 0];
  if (key === 'name') p.name = value; else { p.settings = { ...(p.settings || {}), [key]: v }; if (key === 'mode') p.mode = v[0]; }
  bus.emit('pods', state);
  try { await api.pods.set(p.address, key, value); } catch (e) { import('../shell/notifications.js').then(({ notify }) => notify({ app: 'settings', title: p.name, body: e.message })); }
}
export const setMode = (p, v) => setPod(p, 'mode', v);
/** On / off settings are 1 (on) and 2 (off) on AirPods. */
export const isOn = (p, key) => setting(p, key) === 1;

/* ------------------------------------------------------------------ what the desktop does for them */
// (only once: the main screen's shell, or the whole desktop in a window)
export function initPodsActions(notify) {
  hook();
  const prev = new Map();   // address → { connected, inEars, low: Set }
  let paused = null;        // { address, ears } — we paused the music when one came out
  let ducked = null;        // { volume, set } — the volume before Conversation Awareness lowered it

  bus.on('pods', (list) => {
    for (const p of list) {
      const was = prev.get(p.address) || { connected: false, inEars: null, low: new Set(), shown: false };
      const now = { ...was };
      now.connected = p.connected;
      // just connected: the card with their batteries (once they've said what they are)
      if (p.connected && !was.connected) { now.low = new Set(); now.shown = false; now.since = Date.now(); }
      if (p.connected && !now.shown && store.get('podsHud') !== false && (podParts(p).length || Date.now() - (now.since || 0) > 4000)) {
        now.shown = true;
        if (Date.now() - (now.since || 0) < 15000) showPodsCard(p);
      }
      if (!p.connected) { if (ducked) restoreVolume(); prev.set(p.address, now); continue; }
      // ears: one taken out → pause; all back in → play again (only if it was us that paused it)
      const inEars = p.ears ? p.ears.filter((e) => e === 'in').length : null;
      if (inEars != null && was.inEars != null && setting(p, 'earDetection') !== 2) {
        if (inEars < was.inEars && store.get('podsPauseOnRemove') !== false) {
          api.sys.media?.().then((m) => {
            if (m?.status !== 'Playing') return;
            paused = { address: p.address, ears: was.inEars, at: Date.now() };
            api.sys.mediaCmd('pause');
          }).catch(() => {});
        } else if (paused?.address === p.address && inEars >= paused.ears) {
          // (back within a few minutes: longer than that, you've moved on)
          if (store.get('podsResume') !== false && Date.now() - paused.at < 5 * 60_000) api.sys.mediaCmd('play');
          paused = null;
        }
      }
      now.inEars = inEars;
      // low battery: once at 20%, once at 10% (each connection)
      if (store.get('podsLowBattery') !== false) {
        for (const part of podParts(p).filter((x) => x.key !== 'case' && !x.charging)) {
          for (const th of [10, 20]) {
            const k = part.key + th;
            if (part.level <= th && !now.low.has(k)) {
              now.low.add(k); now.low.add(part.key + 20);
              const what = part.key === 'left' ? 'Left AirPod' : part.key === 'right' ? 'Right AirPod' : p.name;
              notify({ app: 'settings', title: `${p.name}: Low Battery`, body: `${what} has ${part.level}% left.`, icon: null });
              break;
            }
          }
        }
      }
      prev.set(p.address, now);
    }
  });

  // Conversation Awareness: they say how far into a conversation you are; the music goes down while you talk
  // and comes back up as you stop (on Apple's devices the phone or Mac does this part)
  const restoreVolume = () => {
    const d = ducked; ducked = null;
    if (!d) return;
    // put back — unless you changed the volume yourself meanwhile
    const cur = status.s.volume?.level;
    if (cur == null || Math.abs(cur - d.set) <= 2) { api.sys.setVolume(d.volume); status.patch({ volume: { ...(status.s.volume || {}), level: d.volume } }); }
  };
  api.pods?.onSpeaking?.((address, level) => {
    const p = state.find((x) => x.address === address);
    if (!p || store.get('podsDuck') === false || setting(p, 'conversation') === 2) return;
    if (level >= 8 || level === 0) return restoreVolume();
    const base = ducked?.volume ?? status.s.volume?.level;
    if (base == null) return;
    // 1–2 talking: down to a quarter; 3 stopped; 4–7 on the way back up
    const f = level <= 2 ? 0.25 : level === 3 ? 0.4 : 0.4 + (level - 3) * 0.12;
    const v = Math.round(base * Math.min(1, f));
    if (!ducked) ducked = { volume: base, set: v };
    ducked.set = v;
    api.sys.setVolume(v);
    status.patch({ volume: { ...(status.s.volume || {}), level: v } });
  });
}

// The card that comes down from the top of the screen when they connect, with each part's battery (like the
// one an iPhone shows)
function showPodsCard(p) {
  document.querySelector('.pods-card')?.remove();
  const parts = podParts(p);
  const card = h('div.pods-card.glass',
    h('div.pods-card-art', { html: podIcon(p) }),
    h('div.pods-card-t', h('b', p.name), h('small', parts.length ? 'Connected' : 'Connected · reading the batteries…')),
    h('div.pods-card-parts', ...parts.map((x) => h('div.pods-card-part', podRing(p, x, 46), h('small', `${x.level}%`)))));
  document.body.append(card);
  setTimeout(() => { card.classList.add('closing'); setTimeout(() => card.remove(), 320); }, 5200);
}
