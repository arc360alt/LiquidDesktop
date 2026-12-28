// The keyboard layout (Settings › Keyboard › Input Source): which layouts there are, which is in use, and changing it.
//   • LiquidDesktop session → the compositor switches every keyboard at once (compositor/ipc.c, "keymap"); the
//     choice is saved in the profile as "LAYOUT VARIANT OPTIONS" ("-" for none), which
//     session/liquid-desktop-session reads at the next login (XKB_DEFAULT_LAYOUT…)
//   • Testing window → only saved: the host desktop's own keyboard is never touched
// Tools change it too (session/liquid-desktop-keymap, Lumen's installer): the compositor tells the window manager,
// and the new layout is saved and shown in Settings the same way.
const fs = require('fs');
const path = require('path');
const { app, ipcMain, webContents } = require('electron');
const compositor = require('../session/compositor');
const { handler } = require('../core/common');

const SAVED = () => path.join(app.getPath('userData'), 'keyboard-layout');
const NAME = /^[A-Za-z0-9_\-+,:.()]{0,200}$/;   // what the compositor accepts (and what layout names look like)
const clean = (v) => (v == null || v === '-' ? '' : String(v).trim());

function readSaved() {
  try {
    const [layout, variant, options] = fs.readFileSync(SAVED(), 'utf8').trim().split(/\s+/).map(clean);
    return layout ? { layout, variant: variant || '', options: options || '' } : null;
  } catch { return null; }
}
function save(k) {
  fs.mkdirSync(path.dirname(SAVED()), { recursive: true });
  fs.writeFileSync(SAVED(), `${k.layout} ${k.variant || '-'} ${k.options || '-'}\n`);
  // apps started from now on (and anything that reads XKB_DEFAULT_*: a nested compositor, cage) get it too
  process.env.XKB_DEFAULT_LAYOUT = k.layout; process.env.XKB_DEFAULT_VARIANT = k.variant || ''; process.env.XKB_DEFAULT_OPTIONS = k.options || '';
  for (const wc of webContents.getAllWebContents()) { try { if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send('kbd:changed', k); } catch { /* gone */ } }
}

// the system's layout, as `localectl set-x11-keymap` saves it
function systemLayout() {
  try {
    const conf = fs.readFileSync('/etc/X11/xorg.conf.d/00-keyboard.conf', 'utf8');
    const opt = (n) => (conf.match(new RegExp(`^\\s*Option\\s+"Xkb${n}"\\s+"([^"]*)"`, 'm')) || [])[1] || '';
    return opt('Layout') ? { layout: opt('Layout'), variant: opt('Variant'), options: opt('Options') } : null;
  } catch { return null; }
}

/** The layout in use: your choice, else what the session started with (the environment), else the system's. */
function current() {
  const saved = readSaved();
  if (saved) return { ...saved, chosen: true };
  const env = process.env;
  if (env.XKB_DEFAULT_LAYOUT) return { layout: env.XKB_DEFAULT_LAYOUT, variant: env.XKB_DEFAULT_VARIANT || '', options: env.XKB_DEFAULT_OPTIONS || '', chosen: false };
  return { ...(systemLayout() || { layout: 'us', variant: '', options: '' }), chosen: false };
}

// The layouts and variants xkeyboard-config knows (its evdev.lst), by name: [{ id, name, variants: [{ id, name }] }]
let catalog = null;
function layouts() {
  if (catalog) return catalog;
  let text = '';
  for (const f of ['/usr/share/X11/xkb/rules/evdev.lst', '/usr/share/X11/xkb/rules/base.lst', '/usr/share/xkeyboard-config-2/rules/evdev.lst']) {
    try { text = fs.readFileSync(f, 'utf8'); break; } catch { /* not there */ }
  }
  const out = new Map();
  let section = '';
  for (const line of text.split('\n')) {
    const head = line.match(/^!\s*(\w+)/);
    if (head) { section = head[1]; continue; }
    if (section === 'layout') {
      const m = line.match(/^\s+(\S+)\s+(.+)$/);
      if (m) out.set(m[1], { id: m[1], name: m[2].trim(), variants: [] });
    } else if (section === 'variant') {
      const m = line.match(/^\s+(\S+)\s+(\S+):\s*(.+)$/);
      if (m && out.has(m[2])) out.get(m[2]).variants.push({ id: m[1], name: m[3].trim() });
    }
  }
  catalog = [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (!catalog.length) catalog = [{ id: 'us', name: 'English (US)', variants: [] }];   // (no xkeyboard-config list)
  return catalog;
}

/** Use another layout: at once in a session (an error if the compositor can't make it), saved for the next login. */
async function set(k) {
  const next = { layout: clean(k?.layout), variant: clean(k?.variant), options: clean(k?.options) };
  if (!next.layout) throw new Error('No layout given');
  for (const v of Object.values(next)) if (!NAME.test(v)) throw new Error(`“${v}” isn’t a layout name`);
  const C = compositor.get();
  if (C) {
    const r = await C.request('keymap', next.layout, next.variant || '-', next.options || '-');
    if (!r) throw new Error('The compositor didn’t answer');
    if (!r.ok) throw new Error(`Can’t use this layout: ${r.error || 'refused'}`);
  }
  save(next);
  return { ...next, scope: C ? 'now' : 'next-login' };
}

/** In a session: a layout changed by someone else (liquid-desktop-keymap) is kept and shown like your own choice. */
function attach(wm) {
  wm.on('keymap', (m) => {
    const k = { layout: clean(m.layout), variant: clean(m.variant), options: clean(m.options) };
    const was = readSaved();
    if (k.layout && !(was && was.layout === k.layout && was.variant === k.variant && was.options === k.options)) save(k);
  });
}

function register() {
  const h = handler(ipcMain);
  h('kbd:layouts', () => layouts());
  h('kbd:get', () => current());
  h('kbd:set', (k) => set(k));
}

module.exports = { register, attach, current, set, layouts };
