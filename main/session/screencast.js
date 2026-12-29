// Screen sharing: the window that asks what to share, when a browser, a video call or OBS wants the screen.
//
// Apps ask the desktop portal; in this session xdg-desktop-portal-wlr does the sharing (it reads the screen through
// the compositor's capture protocols, main/session/portal.js picks it). What it doesn't do well is ask: its own
// picker is a list of names, or nothing at all. So it's told to run our chooser instead
// (~/.config/xdg-desktop-portal-wlr/config: chooser_type=simple, chooser_cmd=session/liquid-desktop-screen-picker).
// That script connects to the socket here and waits; LiquidDesktop shows the built-in "screenpicker" app — a sheet
// with live pictures of each display and each window — and the answer goes back the same way, in the words
// xdg-desktop-portal-wlr understands: "Monitor: NAME", "Window: IDENTIFIER" (the window's ext-foreign-toplevel-list
// identifier, which the compositor reports: compositor/view.c update_handle), or nothing (cancelled).
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { ipcMain, nativeImage } = require('electron');

const PICKER = path.join(__dirname, '..', '..', 'session', 'liquid-desktop-screen-picker');
const CONF = path.join(os.homedir(), '.config', 'xdg-desktop-portal-wlr', 'config');
const MARK = '# written by LiquidDesktop';
const TIMEOUT = 5 * 60 * 1000;   // nobody answered: it's cancelled (the app stops waiting long before that anyway)

let wm = null, openApp = null, appWindows = null;
const pending = new Map();   // request id → { resolve, sources }
let seq = 0;

const socketPath = () => path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'liquid-desktop-screen-picker.sock');

// xdg-desktop-portal-wlr's settings: ours, unless you've written your own (then they're left alone)
function writeConfig() {
  let cur = null;
  try { cur = fs.readFileSync(CONF, 'utf8'); } catch { /* none yet */ }
  if (cur != null && !cur.startsWith(MARK)) return;
  const text = [`${MARK} at login (delete this line to keep your own edits)`, '[screencast]', 'chooser_type=simple', `chooser_cmd=${PICKER}`, 'max_fps=60', ''].join('\n');
  if (cur === text) return;
  try { fs.mkdirSync(path.dirname(CONF), { recursive: true }); fs.writeFileSync(CONF, text); } catch (e) { console.error('[screencast] config:', e.message); }
}

// a picture as a small data URL (at most 360 × 220): for the picker's tiles
function small(img) {
  if (!img || img.isEmpty()) return null;
  const sz = img.getSize(), f = Math.min(1, 360 / sz.width, 220 / sz.height);
  if (f < 1) img = img.resize({ width: Math.max(1, Math.round(sz.width * f)), quality: 'good' });
  return img.toDataURL();
}
async function pictureOf(w) {
  try {
    const bw = w.kind === 'app' ? appWindows.get(w.id) : null;
    if (bw && !bw.isDestroyed()) return small(await bw.webContents.capturePage());
    const pic = await wm.capture(w);
    return pic ? small(nativeImage.createFromBitmap(pic.data, { width: pic.w, height: pic.h })) : null;
  } catch { return null; }
}
async function pictureOfMonitor(name) {
  try {
    const pic = await wm.C.capture('output', name);
    return pic ? small(nativeImage.createFromBitmap(pic.data, { width: pic.w, height: pic.h })) : null;
  } catch { return null; }
}

/** What there is to share, with pictures: { monitors: [{ key, name, label, thumb }], windows: [{ key, id, title, appId, wmClass, thumb }] }. */
async function sources() {
  const monitors = await Promise.all(wm.mons.map(async (m, i) => ({
    key: 'Monitor: ' + m.name, name: m.name, label: m.label || `Display ${i + 1}`, primary: !!m.primary, w: m.w, h: m.h, thumb: await pictureOfMonitor(m.name),
  })));
  const windows = [];
  for (const w of wm.windows.values()) {
    const handle = wm.views.get(w.cid)?.handle;
    if (!handle || w.minimized) continue;   // (a window without a handle can't be shared on its own)
    windows.push({ key: 'Window: ' + handle, id: w.id, title: w.title || '', kind: w.kind, appId: w.appId || null, wmClass: w.wmClass || null });
  }
  await Promise.all(windows.map(async (x) => { x.thumb = await pictureOf(wm.windows.get(x.id)); }));
  return { monitors, windows };
}

/** Show the picker and wait for the choice ("Monitor: …", "Window: …", or '' when cancelled). */
async function pick(conn) {
  const id = ++seq;
  // the portal gave up waiting (the app cancelled, or it was closed): so does the picker
  conn?.once('close', () => finish(id, ''));
  const src = await sources();
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(id, ''), TIMEOUT);
    pending.set(id, { resolve, src, timer });
    openApp('screenpicker', { req: id }, { size: [760, 520], minSize: [560, 380], name: 'Share Screen' });
  });
}
function finish(id, choice) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  clearTimeout(p.timer);
  // (only one of the things offered: nothing else can be asked for through here)
  const ok = [...p.src.monitors, ...p.src.windows].some((s) => s.key === choice);
  p.resolve(ok ? choice : '');
  return true;
}

function listen() {
  const sock = socketPath();
  try { fs.rmSync(sock, { force: true }); } catch { /* not there */ }
  const server = net.createServer((c) => {
    let buf = '';
    c.setEncoding('utf8');
    c.on('error', () => {});
    c.on('data', async (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const line = buf.split('\n')[0].trim();
      buf = '';
      if (line !== 'pick') { c.end('\n'); return; }
      const choice = await pick(c).catch((e) => { console.error('[screencast]', e); return ''; });
      if (!c.destroyed) c.end(choice + '\n');
    });
  });
  server.on('error', (e) => console.error('[screencast] socket:', e.message));
  server.listen(sock, () => { try { fs.chmodSync(sock, 0o600); } catch { /* fine */ } });
}

function register(opts) {
  wm = opts.wm; openApp = opts.openApp; appWindows = opts.appWindows;
  ipcMain.handle('screenpicker:sources', (_e, req) => pending.get(req)?.src || null);
  ipcMain.handle('screenpicker:refresh', async (_e, req) => {
    // the pictures again, for the same choices (the picker shows them live)
    const p = pending.get(req);
    if (!p) return null;
    const fresh = await sources();
    const keys = new Set([...p.src.monitors, ...p.src.windows].map((s) => s.key));
    p.src = { monitors: fresh.monitors.filter((s) => keys.has(s.key)), windows: fresh.windows.filter((s) => keys.has(s.key)) };
    return p.src;
  });
  ipcMain.handle('screenpicker:done', (_e, req, choice) => finish(req, String(choice || '')));
  writeConfig();
  listen();
}

module.exports = { register };
