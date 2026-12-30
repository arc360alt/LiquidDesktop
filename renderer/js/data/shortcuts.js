// Shortcuts: your own automations, each a list of actions run one after another, like the Mac's Shortcuts app.
//
// A shortcut is { id, name, icon, color, actions: [{ type, ...settings }], hotkey }. Each action gets the result of
// the one before it (text) and gives its own; in any text setting, {{input}} is that result. They run from the
// Shortcuts app, from Spotlight, and from their keyboard shortcut (in the session the compositor catches the keys:
// main/session/wm.js setUserBinds). Running happens in one place, the page that runs the desktop (the main screen's
// shell, or the testing window): an app window asks it to through the store ('shortcutRun').
import { store } from '../core/store.js';
import { api } from '../core/sys.js';
import { bus } from '../core/util.js';
import { layer, isSession, session as S } from '../core/layer.js';
import { focusModes, setFocus } from './focus.js';

const svg = (d) => `<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const SHORTCUT_ICONS = {
  bolt: svg('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'),
  play: svg('<path d="M7 4.5v15L19.5 12z"/>'),
  moon: svg('<path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'),
  terminal: svg('<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="m7 9.5 3 2.5-3 2.5M12.5 15h4.5"/>'),
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  music: svg('<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  house: svg('<path d="M3.5 11 12 4l8.5 7M5.5 9.5V20h13V9.5"/>'),
  briefcase: svg('<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7"/>'),
  camera: svg('<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  gamepad: svg('<path d="M7 8h10a4 4 0 0 1 4 4v1.5a3 3 0 0 1-5.4 1.8L14.5 14h-5l-1.1 1.3A3 3 0 0 1 3 13.5V12a4 4 0 0 1 4-4z"/><path d="M8 10.5v3M6.5 12h3"/>'),
  star: svg('<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/>'),
};
export const SHORTCUT_COLORS = ['#ff375f', '#ff9f0a', '#ffd60a', '#30d158', '#64d2ff', '#0a84ff', '#5e5ce6', '#bf5af2', '#8e8e93'];

const onOff = [['on', 'Turn On'], ['off', 'Turn Off'], ['toggle', 'Toggle']];
const flip = (how, cur) => (how === 'toggle' ? !cur : how === 'on');
const shell = () => import('../shell/shell.js').then((m) => m.shell);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * What a shortcut can do. Each: name, category, icon, its settings (fields: text, textarea, number, select, app,
 * focus), a one-line summary for the editor, and run(settings, input) → its result.
 */
export const ACTIONS = {
  openApp: { name: 'Open App', cat: 'Apps', icon: 'bolt', fields: [{ key: 'app', label: 'App', type: 'app' }],
    summary: (a, appName) => `Open ${appName(a.app) || 'an app'}`,
    async run(a) { const { catalog } = await import('../core/catalog.js'); if (!catalog.native.length) await catalog.load(); const app = catalog.find(a.app); if (!app) throw new Error('That app isn’t installed any more.'); catalog.launch(app); } },
  openUrl: { name: 'Open URL', cat: 'Apps', icon: 'globe', fields: [{ key: 'url', label: 'URL', type: 'text', placeholder: 'https://' }],
    summary: (a) => `Open ${a.url || 'a link'}`,
    async run(a, input) { const url = fill(a.url, input) || input; if (!url) return; const { wm } = await import('../wm/wm.js'); wm.open('browser', { url: /^\w+:/.test(url) ? url : 'https://' + url }); } },
  openFile: { name: 'Open File or Folder', cat: 'Apps', icon: 'bolt', fields: [{ key: 'path', label: 'Path', type: 'text', placeholder: '~/Documents' }],
    summary: (a) => `Open ${a.path || 'a file'}`,
    async run(a, input) { const s = await shell(); let p = fill(a.path, input) || input; if (p.startsWith('~')) p = s.home + p.slice(1); const st = await api.fs.stat?.(p).catch(() => null); s.openPath(p, !!st?.isDir); } },
  searchWeb: { name: 'Search the Web', cat: 'Apps', icon: 'globe', fields: [{ key: 'q', label: 'Search for', type: 'text', placeholder: '{{input}}' }],
    summary: (a) => `Search the web for “${a.q || 'the input'}”`,
    async run(a, input) { const q = fill(a.q, input) || input; const { wm } = await import('../wm/wm.js'); wm.open('browser', { url: 'https://duckduckgo.com/?q=' + encodeURIComponent(q) }); } },

  wifi: { name: 'Set Wi-Fi', cat: 'Controls', icon: 'bolt', fields: [{ key: 'how', label: '', type: 'select', options: onOff }],
    summary: (a) => `${label(onOff, a.how)} Wi-Fi`,
    async run(a) { const { status } = await import('../core/status.js'); await api.sys.wifiPower(flip(a.how, status.s.wifi?.enabled !== false)); status.refresh?.(); } },
  bluetooth: { name: 'Set Bluetooth', cat: 'Controls', icon: 'bolt', fields: [{ key: 'how', label: '', type: 'select', options: onOff }],
    summary: (a) => `${label(onOff, a.how)} Bluetooth`,
    async run(a) { const { status } = await import('../core/status.js'); await api.sys.bluetoothPower(flip(a.how, !!status.s.bluetooth?.powered)); status.refresh?.(); } },
  volume: { name: 'Set Volume', cat: 'Controls', icon: 'music', fields: [{ key: 'level', label: 'Volume', type: 'number', min: 0, max: 100, suffix: '%' }],
    summary: (a) => `Set the volume to ${a.level ?? 50}%`,
    async run(a) { await api.sys.setVolume(Math.max(0, Math.min(100, +a.level || 0))); } },
  brightness: { name: 'Set Brightness', cat: 'Controls', icon: 'sun', fields: [{ key: 'level', label: 'Brightness', type: 'number', min: 1, max: 100, suffix: '%' }],
    summary: (a) => `Set the brightness to ${a.level ?? 70}%`,
    async run(a) { await api.sys.setBrightness(Math.max(1, Math.min(100, +a.level || 1))); } },
  darkMode: { name: 'Set Appearance', cat: 'Controls', icon: 'moon', fields: [{ key: 'how', label: '', type: 'select', options: [['dark', 'Dark'], ['light', 'Light'], ['toggle', 'Toggle']] }],
    summary: (a) => (a.how === 'toggle' ? 'Switch between light and dark' : `Turn on ${a.how === 'light' ? 'Light' : 'Dark'} Mode`),
    run(a) { const dark = document.documentElement.dataset.theme === 'dark'; store.set('theme', a.how === 'toggle' ? (dark ? 'light' : 'dark') : a.how === 'light' ? 'light' : 'dark'); } },
  nightShift: { name: 'Set Night Shift', cat: 'Controls', icon: 'moon', fields: [{ key: 'how', label: '', type: 'select', options: onOff }],
    summary: (a) => `${label(onOff, a.how)} Night Shift`,
    run(a) { store.set('nightShift', flip(a.how, !!store.get('nightShift'))); } },
  focus: { name: 'Set Focus', cat: 'Controls', icon: 'moon', fields: [{ key: 'mode', label: 'Focus', type: 'focus' }],
    summary: (a) => (a.mode && a.mode !== 'off' ? `Turn on ${focusModes().find((m) => m.id === a.mode)?.name || 'a Focus'}` : 'Turn Focus off'),
    run(a) { setFocus(a.mode && a.mode !== 'off' ? a.mode : null); } },
  media: { name: 'Control Playback', cat: 'Controls', icon: 'play', fields: [{ key: 'cmd', label: '', type: 'select', options: [['play-pause', 'Play/Pause'], ['next', 'Next Track'], ['previous', 'Previous Track']] }],
    summary: (a) => label([['play-pause', 'Play or pause'], ['next', 'Skip to the next track'], ['previous', 'Go back a track']], a.cmd || 'play-pause'),
    async run(a) { await api.sys.mediaCmd(a.cmd || 'play-pause'); } },
  screenshot: { name: 'Take Screenshot', cat: 'Controls', icon: 'camera', fields: [], summary: () => 'Take a screenshot', async run() { (await shell()).screenshot(); } },
  lock: { name: 'Lock Screen', cat: 'Controls', icon: 'bolt', fields: [], summary: () => 'Lock the screen', async run() { (await shell()).lock(); } },

  text: { name: 'Text', cat: 'Scripting', icon: 'bolt', fields: [{ key: 'text', label: '', type: 'textarea', placeholder: 'Text, or {{input}}' }],
    summary: (a) => `“${String(a.text || '').slice(0, 40)}”`, run(a, input) { return fill(a.text, input); } },
  ask: { name: 'Ask for Input', cat: 'Scripting', icon: 'bolt', fields: [{ key: 'question', label: 'Question', type: 'text', placeholder: 'What’s it about?' }],
    summary: (a) => `Ask “${a.question || 'for text'}”`,
    async run(a, input) { const { prompt } = await import('../shell/menus.js'); const v = await prompt(fill(a.question, input) || 'Input', ''); if (v == null) throw new Stop(); return v; } },
  wait: { name: 'Wait', cat: 'Scripting', icon: 'bolt', fields: [{ key: 'seconds', label: 'Seconds', type: 'number', min: 0, max: 3600 }],
    summary: (a) => `Wait ${a.seconds ?? 1} second${+a.seconds === 1 ? '' : 's'}`, async run(a, input) { await sleep(Math.max(0, +a.seconds || 0) * 1000); return input; } },
  shell: { name: 'Run Shell Script', cat: 'Scripting', icon: 'terminal', fields: [{ key: 'script', label: '', type: 'textarea', mono: true, placeholder: 'echo "$1"' },
    { key: 'shell', label: 'Shell', type: 'select', options: [['sh', 'sh'], ['bash', 'bash'], ['zsh', 'zsh'], ['python3', 'Python 3']] }],
    summary: (a) => `Run ${a.shell || 'sh'}: ${String(a.script || '').split('\n')[0].slice(0, 40)}`,
    async run(a, input) { const r = await api.shortcuts.shell(String(a.script || ''), input, a.shell || 'sh'); if (!r.ok) throw new Error(r.err || `The script ended with error ${r.code}.`); return r.out; } },
  getUrl: { name: 'Get Contents of URL', cat: 'Scripting', icon: 'globe', fields: [{ key: 'url', label: 'URL', type: 'text', placeholder: 'https://' }],
    summary: (a) => `Get ${a.url || 'a web page'}`, async run(a, input) { return String(await api.net.fetch(fill(a.url, input) || input)); } },
  copy: { name: 'Copy to Clipboard', cat: 'Scripting', icon: 'bolt', fields: [{ key: 'text', label: '', type: 'text', placeholder: '{{input}}' }],
    summary: (a) => `Copy ${a.text ? '“' + a.text.slice(0, 30) + '”' : 'the input'}`, async run(a, input) { const t = fill(a.text, input) || input; await api.clip.write(t); return t; } },
  paste: { name: 'Get Clipboard', cat: 'Scripting', icon: 'bolt', fields: [], summary: () => 'Get what’s on the clipboard', async run() { return String(await api.clip.read()); } },
  notify: { name: 'Show Notification', cat: 'Scripting', icon: 'bolt', fields: [{ key: 'title', label: 'Title', type: 'text' }, { key: 'body', label: 'Text', type: 'text', placeholder: '{{input}}' }],
    summary: (a) => `Show “${a.title || a.body || 'a notification'}”`,
    async run(a, input) { (await shell()).notify({ app: 'shortcuts', title: fill(a.title, input) || 'Shortcuts', body: fill(a.body, input) || input }); return input; } },
  result: { name: 'Show Result', cat: 'Scripting', icon: 'bolt', fields: [], summary: () => 'Show the result in a window',
    async run(_a, input) { const { alertDialog } = await import('../shell/menus.js'); await alertDialog({ title: 'Result', message: input || '(nothing)' }); return input; } },
};

// a shortcut that stops on purpose (you cancelled a question): no error is shown
class Stop extends Error {}
const fill = (t, input) => String(t ?? '').replace(/\{\{\s*input\s*\}\}/g, input ?? '');
const label = (opts, v) => (opts.find(([k]) => k === v) || opts[0])[1];

export const shortcutsList = () => (Array.isArray(store.get('shortcuts')) ? store.get('shortcuts') : []);
export const saveShortcuts = (list) => { store.set('shortcuts', list); bus.emit('shortcuts'); };

/** Runs a shortcut here (in the page that runs the desktop): its actions in order, each given the last one's result. */
export async function runShortcut(sc, { quiet = false } = {}) {
  let input = '';
  try {
    for (const a of sc.actions || []) {
      const def = ACTIONS[a.type];
      if (!def) continue;
      const out = await def.run(a, input);
      if (out !== undefined && out !== null) input = String(out);
    }
    return input;
  } catch (e) {
    if (e instanceof Stop) return null;
    if (!quiet) (await shell()).notify({ app: 'shortcuts', title: `“${sc.name}” stopped`, body: e.message || String(e) });
    return null;
  }
}

/** Run a shortcut from anywhere: the page that runs the desktop picks it up if this isn't it. */
export function requestRun(id) {
  const here = layer === 'full' || (layer === 'shell' && !new URLSearchParams(location.search).get('secondary'));
  const sc = shortcutsList().find((s) => s.id === id);
  if (!sc) return;
  if (here) return runShortcut(sc);
  store.set('shortcutRun', { id, t: Date.now() });
}

// keyboard shortcuts: "Ctrl+Alt+1" → the compositor's modifier bits and keysym
const MODS = { shift: 1, ctrl: 4, alt: 8, super: 64 };
function keysym(key) {
  const k = String(key || '');
  if (/^[a-z0-9]$/i.test(k)) return k.toLowerCase().charCodeAt(0);
  const f = /^f([1-9]|1[0-2])$/i.exec(k);
  if (f) return 0xffbe + Number(f[1]) - 1;
  return { space: 0x20, enter: 0xff0d, return: 0xff0d }[k.toLowerCase()] || 0;
}
export function parseHotkey(hk) {
  if (!hk) return null;
  const parts = String(hk).split('+').map((p) => p.trim()).filter(Boolean);
  let mods = 0, sym = 0;
  for (const p of parts) { const m = MODS[p.toLowerCase()]; if (m) mods |= m; else sym = keysym(p); }
  return sym && mods ? { mods, sym } : null;
}

let started = false;
/** In the page that runs the desktop: runs shortcuts asked for elsewhere, and keeps the keyboard shortcuts up to date. */
export function startShortcuts() {
  if (started) return;
  started = true;
  store.on('change:shortcutRun', () => { const r = store.get('shortcutRun'); const sc = r && shortcutsList().find((s) => s.id === r.id); if (sc && Date.now() - r.t < 10000) runShortcut(sc); });
  const binds = () => {
    const list = shortcutsList().map((s) => ({ id: s.id, ...parseHotkey(s.hotkey) })).filter((b) => b.sym);
    if (isSession && S) S.send('wm:setUserBinds', list);
  };
  binds();
  store.on('change:shortcuts', binds);
  // the testing window: the page sees the keys itself
  if (!isSession) addEventListener('keydown', (e) => {
    const mods = (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 4 : 0) | (e.altKey ? 8 : 0) | (e.metaKey ? 64 : 0);
    if (!mods) return;
    // (by the key's place, not what it types: Shift+1 types “!”)
    const code = e.code.replace(/^Key|^Digit/, '');
    const sym = keysym(/^F\d+$/.test(code) ? code.toLowerCase() : code);
    const sc = shortcutsList().find((s) => { const p = parseHotkey(s.hotkey); return p && p.mods === mods && p.sym === sym; });
    if (sc) { e.preventDefault(); runShortcut(sc); }
  }, true);
}
