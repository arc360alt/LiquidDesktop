// Where each built-in app's code lives. The desktop, the shell and the testing window load every app (the Dock,
// Spotlight and Launchpad need them all). An app's own window, in a session, loads only its app: the others are
// known there only by their details (name, size…), which the shell hands the main process (appManifest below), so
// a Calculator window doesn't carry Settings, Weather, Music and the rest in its memory.
// A new app: add its file here, in the order it should be listed.
import { registry, registerApp } from '../wm/wm.js';

export const APP_MODULES = {
  files: './files.js', filepicker: './filepicker.js', appchooser: './appchooser.js', screenpicker: './screenpicker.js', shortcuts: './shortcuts.js', widgetcreator: './widgetcreator.js',
  terminal: './terminal.js', addons: './addons.js', browser: './browser.js', notes: './notes.js', texteditor: './texteditor.js',
  calculator: './calculator.js', preview: './preview.js', calendar: './calendar.js', weather: './weather.js', monitor: './monitor.js',
  settings: './settings/index.js', appsettings: './settings/index.js', about: './about.js', appstore: './appstore.js', lighting: './lighting.js',
  messages: './messages.js', contacts: './contacts.js', phone: './phonehub.js', reminders: './reminders.js', mirroring: './mirroring.js',
  games: './games.js', journal: './journal.js', archive: './archive.js', fileinfo: './fileinfo.js', clock: './clock.js',
  console: './console.js', photos: './photos.js', music: './music.js', timemachine: './timemachine.js',
};
const ORDER = Object.keys(APP_MODULES);

/** Every app (the order of the registry is the order above, whatever order the files finish loading in). */
export async function loadAllApps() {
  const files = [...new Set(Object.values(APP_MODULES))];
  const results = await Promise.allSettled(files.map((f) => import(f)));
  results.forEach((r, i) => { if (r.status === 'rejected') console.error('[LiquidDesktop] app', files[i], r.reason); });
  const entries = [...registry.entries()].sort(([a], [b]) => rank(a) - rank(b));
  registry.clear();
  for (const [k, v] of entries) registry.set(k, v);
  for (const id of registry.keys()) if (!(id in APP_MODULES)) console.warn(`[LiquidDesktop] app "${id}" isn't listed in apps/index.js: its own window will load every app`);
}
const rank = (id) => { const i = ORDER.indexOf(id); return i < 0 ? ORDER.length : i; };

/** One app's code (and its window's). Unknown: every app, as before. */
export async function loadApp(id) {
  if (registry.get(id) && !registry.get(id).stub) return;
  const f = APP_MODULES[id];
  if (f) await import(f); else await loadAllApps();
}

/** The details of every app that other code needs without the app's code: JSON-safe, no functions. */
export function appManifest() {
  const plain = (v) => v == null || ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x)));
  return [...registry.values()].filter((d) => !d.stub).map((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => plain(v))));
}

/** The other apps, by their details only (in an app's own window). Opening one goes through the window manager. */
export function registerStubs(list) {
  for (const meta of list || []) {
    if (!meta?.id || registry.has(meta.id)) continue;
    registerApp({ ...meta, stub: true, open() { console.warn(`[LiquidDesktop] ${meta.id} isn't loaded in this window`); } });
  }
}
