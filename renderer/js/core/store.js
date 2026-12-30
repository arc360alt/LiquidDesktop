// Persistent settings with change events.
import { Emitter } from './util.js';

const KEY = 'liquid.settings.v1';
export const defaults = {
  theme: 'auto',            // light | dark | auto (follows time of day)
  accent: '#0a84ff',
  glass: 'clear',           // clear | tinted
  refraction: true,         // SVG lens refraction on glass edges
  reduceTransparency: false,
  glassTransparency: 50,    // 0 (solid) … 50 (the default) … 100 (clearest): Control Center, Dock, menus, widgets
  windowTransparency: 50,   // the same for windows (their body, content area and sidebar)
  iconStyle: 'default',     // default | dark | clear | tinted
  uniformIcons: true,       // put Linux app icons on a squircle like the rest
  wallpaper: 'peaks',
  customWallpaper: '',
  dynamicWallpaper: true,   // wallpaper shifts between day and night palettes
  dockSize: 54,
  dockMagnify: true,
  dockMagSize: 84,
  dockAutohide: false,
  shotSave: true, shotCopy: true, shotDir: '', shotMode: 'area',
  dockHideMode: null,       // never | always | smart (hide only while a window is in the way); null = from dockAutohide
  dockPinned: ['files', 'browser', 'terminal', 'notes', 'calendar', 'weather', 'appstore', 'monitor', 'calculator', 'settings'],
  showRecents: true,
  showDesktopIcons: true,
  widgets: [
    { id: 'w1', type: 'clock', x: 40, y: 50 },
    { id: 'w2', type: 'calendar', x: 216, y: 50 },
    { id: 'w3', type: 'weather', x: 40, y: 226 },
    { id: 'w4', type: 'system', x: 216, y: 226 },
  ],
  nightShift: false,
  // Night Shift's schedule (off | sunset | custom, from–to) and warmth (0–100): renderer/js/shell/nightshift.js
  nightShiftSchedule: 'off', nightShiftFrom: '22:00', nightShiftTo: '07:00', nightShiftWarmth: 50,
  // Focus modes (renderer/js/data/focus.js): the list (null: the ones it starts with), the one that's on, what turned it on, until when
  focusModes: null, focusActive: null, focusBy: null, focusUntil: 0,
  // trackpad gestures with three or four fingers (main/session/wm.js onGesture)
  gestureSpaces: true, gestureMission: true, gestureLaunchpad: true, gestureDesktop: true, gestureFingers: 3,
  // Game Mode (main/session/gamemode.js)
  gameMode: true, gameModeVrr: true, gameModeTearing: false, gameModeFocus: true, gameModePerformance: true,
  // Shortcuts (renderer/js/data/shortcuts.js): your shortcuts, and a run asked for by another window
  shortcuts: [], shortcutRun: null,
  lumenRecoveredBoot: null,   // the start-up whose Lumen recovery notice was shown (shell/lumenbanner.js)
  softBrightness: null,   // (percent: the shell dims itself when there's no backlight to set: controlcenter.js)
  // Spotlight's currency conversions: the day's exchange rates, kept for half a day
  spotlightRates: null,
  // live window previews over a running app's Dock icon (session)
  dockPreviews: true,
  dnd: false,
  clock24: false,
  showSeconds: false,
  showBatteryPct: true,
  showBattery: true,
  // AirPods (renderer/js/devices/airpods.js): pause the music when one comes out (and play again when it's back), lower the
  // volume while you talk (Conversation Awareness), the card when they connect, low-battery alerts
  podsPauseOnRemove: true, podsResume: true, podsDuck: true, podsHud: true, podsLowBattery: true,
  podsMenubarPct: true,     // the battery next to the AirPods in the menu bar
  podsCcAdded: false,       // …and the Control Center module
  podsAdded: false,         // the AirPods menu bar item and Control Center module were added to a customised layout
  hotCorners: { tl: 'none', tr: 'none', bl: 'none', br: 'desktop' },
  requirePassword: true,
  spaces: 2,
  terminalTheme: 'glass',   // glass | dark | light
  terminalFontSize: 13,
  terminalShell: '',        // '' = your login shell ($SHELL)
  terminalLogin: false,     // start it as a login shell
  terminalFont: '',         // '' = best available monospace font
  terminalCursor: 'bar',    // bar | block | underline
  terminalBlink: true,
  terminalScrollback: 5000,
  terminalCwd: '',          // '' = home folder
  filesShowHidden: false,
  filesSort: 'name',
  filesFoldersFirst: true,
  storeFlatpakScope: 'auto',  // auto | user | system
  storeShowArch: true,
  weatherUnits: 'auto',       // auto | c | f
  textWrap: false,
  textFontSize: 13,
  textTabSize: 4,
  terminalMiddlePaste: false, // paste the selection with the middle mouse button
  weatherCity: null,
  // Weather app (StormView-style)
  svMode: 'weather', svShowPanel: true, svPanelSide: 'left', svOverlay: 'radar', svBaseMap: 'muted', svSatellite: false,
  svScheme: 7, svOpacity: 0.75, svSmooth: true, svSnow: true, svSpeed: 1, svAdvisories: false, svCards: null, svRecent: [],        // { name, lat, lon }
  browserHome: 'start',
  browserSearch: 'duckduckgo',
  browserShowFavs: true,
  browserZoom: 0,
  browserOfferPasswords: true,
  browserAutofill: true,
  windowTiling: true,
  cursorTheme: 'macOS-Tahoe',
  cursorBundledTahoe: false,   // (one-time move to the bundled macOS Tahoe cursors: core/theme.js)
  cursorSize: 32,
  minimizeEffect: 'genie',
  tileMargins: true,        // a small gap around tiled windows  // minimizing into the Dock: genie | scale
  zoomAction: 'fill',       // green button: fill | fill-nodock | fullscreen
};

// The defaults a user starts from: the built-in ones above, with the system's on top where there are any
// (/etc/xdg/liquid-desktop/defaults.json, read by main/preload/preload.js — a distribution's or an administrator's). The
// user's own saved settings go over these, so whatever they've set keeps winning; "Reset all settings" comes back
// here. Only settings LiquidDesktop knows, of the same kind as the built-in default (a typo or an old key, or a
// number where a font name goes, is left out). No file — or no window.sys: the login screen, the browser preview —
// is exactly the built-in defaults.
const systemDefaults = (() => {
  let sys = null;
  try { sys = typeof window !== 'undefined' ? window.sys?.systemDefaults : null; } catch { sys = null; }
  const out = {};
  if (!sys || typeof sys !== 'object' || Array.isArray(sys)) return out;
  for (const [k, v] of Object.entries(sys)) {
    if (!Object.prototype.hasOwnProperty.call(defaults, k) || v === undefined) continue;
    const d = defaults[k];
    if (d !== null && v !== null && (typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d))) continue;
    out[k] = v;
  }
  return out;
})();
const base = () => ({ ...defaults, ...systemDefaults });

// Chromium keeps localStorage changes in memory for a while before writing them, and writes the rest only when it
// shuts down normally. A desktop that ends abruptly — a crash, or a nested test session whose window is closed (its
// X server is gone and Electron with it) — lost every setting changed in its last moments, often all of them.
// So, a moment after anything is saved, the main process is asked to write it out (main/main.js).
let flushTimer = 0;
export function saveSoon() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { try { window.sys?.flushStorage?.(); } catch { /* no main process (browser preview) */ } }, 300);
}

class Store extends Emitter {
  constructor() {
    super();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* corrupt settings: start fresh */ }
    this.s = { ...base(), ...saved };
  }
  get(k) { return this.s[k]; }
  set(k, v) {
    this.s[k] = v;
    // Write only this key on top of what's stored now: in a session several windows (desktop, shell,
    // apps) share these settings, and saving our whole copy could undo another window's newer change
    // (a widget that was just moved jumped back, for example).
    try {
      let cur = {};
      try { cur = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* corrupt: rewrite */ }
      cur[k] = v;
      localStorage.setItem(KEY, JSON.stringify(cur));
      saveSoon();
    } catch { /* storage full or blocked */ }
    this.emit('change', k, v);
    this.emit('change:' + k, v);
  }
  reset() { localStorage.removeItem(KEY); location.reload(); }
  // other windows of the same desktop (session layers, app windows) change settings too
  listen() {
    addEventListener('storage', (e) => {
      if (e.key !== KEY || !e.newValue) return;
      let next; try { next = { ...base(), ...JSON.parse(e.newValue) }; } catch { return; }
      for (const k of Object.keys(next)) {
        if (JSON.stringify(next[k]) === JSON.stringify(this.s[k])) continue;
        this.s[k] = next[k];
        this.emit('change', k, next[k]);
        this.emit('change:' + k, next[k]);
      }
    });
  }
}
export const store = new Store();
/** How the Dock hides: 'never', 'always' (auto-hide) or 'smart' (only while a window overlaps it). */
export function dockHideMode() { return store.get('dockHideMode') || (store.get('dockAutohide') ? 'always' : 'never'); }
/** Screen space kept free for the Dock at the bottom (none when it hides). */
export function dockReserve() { return dockHideMode() === 'never' ? store.get('dockSize') + 22 : 0; }
store.listen();
if (!store.get('appstorePinned')) {
  const p = store.get('dockPinned');
  if (!p.includes('appstore')) { const i = p.indexOf('settings'); p.splice(i < 0 ? p.length : i, 0, 'appstore'); store.set('dockPinned', [...p]); }
  store.set('appstorePinned', true);
}

// Simple per-app JSON storage (notes, calendar events, …)
export const appData = {
  get(app, fallback) { try { const v = localStorage.getItem('liquid.app.' + app); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(app, v) { try { localStorage.setItem('liquid.app.' + app, JSON.stringify(v)); saveSoon(); } catch { /* ignore */ } },
};
