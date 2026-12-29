// Accessibility: the screen reader (Orca), the keyboard's AccessX controls (Sticky, Slow and Bounce Keys — set by
// the window manager, main/session/wm.js), and what the Zoom lens needs (where the pointer is, which screen to magnify).
// Reduce motion, Increase contrast and the pointer size are applied by the web side and the cursor code.
const { ipcMain, app, screen, desktopCapturer } = require('electron');
const { spawn } = require('child_process');
const { which, run, installPackages, handler, pkgManager } = require('../core/common');

let orca = null;
let wmRef = null;
let lastKeys = null;

async function orcaRunning() { const r = await run('pgrep', ['-x', 'orca'], { timeout: 3000 }); return r.ok; }
async function status() {
  return { orca: !!which('orca'), orcaRunning: await orcaRunning(), keys: !!wmRef, pm: pkgManager()?.name || null, session: !!wmRef };
}
// The accessibility bus has to say a screen reader is on, or apps (GTK, Qt, Chromium) don't expose their contents
async function a11yBus(on) {
  if (!which('gdbus')) return;
  for (const prop of ['IsEnabled', 'ScreenReaderEnabled']) {
    await run('gdbus', ['call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus', '--method', 'org.freedesktop.DBus.Properties.Set', 'org.a11y.Status', prop, `<${on ? 'true' : 'false'}>`], { timeout: 3000 });
  }
}
async function screenReader(on) {
  if (on) {
    if (!which('orca')) throw new Error('not installed');
    app.setAccessibilitySupportEnabled(true);   // LiquidDesktop's own windows describe themselves to Orca
    await a11yBus(true);
    if (!(await orcaRunning())) {
      orca = spawn('orca', ['--replace'], { detached: true, stdio: 'ignore', env: { ...process.env, GTK_MODULES: [process.env.GTK_MODULES, 'gail:atk-bridge'].filter(Boolean).join(':') } });
      orca.unref();
    }
  } else {
    if (which('orca')) await run('orca', ['--quit'], { timeout: 4000 });
    if (await orcaRunning()) await run('pkill', ['-x', 'orca'], { timeout: 3000 });
    orca = null;
    await a11yBus(false);
    app.setAccessibilitySupportEnabled(false);
  }
  return status();
}
async function installOrca() {
  await installPackages({ pacman: ['orca'], apt: ['orca'], dnf: ['orca'], tpkg: ['orca'] }, 'The screen reader');
  return status();
}
/** Sticky / Slow / Bounce Keys: only in a LiquidDesktop session (its compositor does them). */
async function keys(o) {
  lastKeys = o;
  if (!wmRef?.setAccessX) return false;
  return wmRef.setAccessX(o);
}

/** Zoom: where the pointer is, and the display it's on (DIP coordinates, like the shell's). */
async function cursor() {
  // in a session the compositor knows (Electron's screen can't see the pointer under Wayland)
  if (wmRef?.pointer) {
    const p = await wmRef.pointer();
    const m = p && wmRef.monAt(p.x, p.y);
    if (p && m) return { x: Math.round(p.x), y: Math.round(p.y), display: { id: m.id, x: m.x, y: m.y, w: m.w, h: m.h, scale: m.scale || 1 } };
  }
  const p = screen.getCursorScreenPoint();
  const d = screen.getDisplayNearestPoint(p);
  return { x: p.x, y: p.y, display: { id: d.id, x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height, scale: d.scaleFactor } };
}
/** Zoom: the capture source of every screen (the shell plays it as a video and shows a magnified part of it). */
async function sources() {
  const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  // (in a session, the compositor's monitors: under Wayland Electron doesn't know where monitors are)
  if (wmRef?.mons?.length) return s.map((x, i) => { const m = wmRef.mons[i] || wmRef.prim(); return { id: x.id, displayId: m.id, x: m.x, y: m.y, w: m.w, h: m.h, scale: m.scale || 1 }; });
  const displays = screen.getAllDisplays();
  return s.map((x, i) => {
    const d = displays.find((dd) => String(dd.id) === String(x.display_id)) || displays[i] || screen.getPrimaryDisplay();
    return { id: x.id, displayId: d.id, x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height, scale: d.scaleFactor };
  });
}

function register({ wm } = {}) {
  wmRef = wm || null;
  const h = handler(ipcMain);
  h('a11y:status', status);
  h('a11y:screenReader', screenReader);
  h('a11y:installOrca', installOrca);
  h('a11y:keys', keys);
  h('a11y:cursor', cursor);
  h('a11y:sources', sources);
  // the compositor forgets them when the session restarts; the shell sends the settings again at start-up (a11y:keys)
  void lastKeys;
}
module.exports = { register };
