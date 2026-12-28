// Mouse & trackpad settings for every pointing device: tracking speed, acceleration, scrolling,
// button swap, middle-click emulation, tap to click, disable while typing.
//   • LiquidDesktop session → its compositor sets them on libinput (compositor/input.c), saved and put back at
//     login; devices plugged in later get them as they appear
//   • Testing window → settings are only saved; the host desktop's own mouse settings are never touched
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const compositor = require('../session/compositor');

const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 6000, env: { ...process.env, LC_ALL: 'C' } }, (err, out, errOut) => res({ ok: !err, out: String(out || ''), err: String(errOut || '') })));
const has = (bin) => (process.env.PATH || '').split(':').some((d) => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });
const SAVED = () => path.join(app.getPath('userData'), 'input.json');

const DEFAULTS = { speed: 0, accel: true, natural: false, scroll: 1, leftHanded: false, middleEmu: false, tap: true, dwt: true, touchNatural: false };

function backend() {
  if (compositor.inSession()) return 'wayland';
  return 'saved';   // running in a window on another desktop: remember, apply at the next LiquidDesktop login
}
void run; void has;

/* ------------------------------------------------------------------ the compositor (libinput) */
async function waylandDevices() {
  const C = compositor.get();
  const r = C ? await C.request('devices') : null;
  return (r?.devices || []).map((d) => ({ id: d.name, key: d.name, name: d.name, type: d.type }));
}
// one device's settings ('*': every device without settings of its own)
function send(device, s) {
  const C = compositor.get();
  if (!C) return;
  C.send('input-config', compositor.hex(device), Math.max(-1, Math.min(1, +s.speed || 0)).toFixed(2), s.accel ? 1 : 0, s.natural ? 1 : 0,
    (+s.scroll || 1).toFixed(2), s.leftHanded ? 1 : 0, s.middleEmu ? 1 : 0, s.tap ? 1 : 0, s.dwt ? 1 : 0, s.touchNatural ? 1 : 0);
}
// (the settings for all devices first: they replace every device's own, which then follow)
function sendAll(cfg) {
  send('*', { ...DEFAULTS, ...(cfg.all || {}) });
  for (const [name, own] of Object.entries(cfg.devices || {})) send(name, { ...DEFAULTS, ...(cfg.all || {}), ...own });
}

/* ------------------------------------------------------------------ public */
const readSaved = () => { try { return JSON.parse(fs.readFileSync(SAVED(), 'utf8')); } catch { return { all: { ...DEFAULTS }, devices: {} }; } };

async function devices() {
  const b = backend();
  const list = b === 'wayland' ? await waylandDevices() : [];
  return { backend: b, devices: list, config: readSaved(), defaults: DEFAULTS };
}

async function applyConfig(cfg) {
  fs.mkdirSync(path.dirname(SAVED()), { recursive: true });
  fs.writeFileSync(SAVED(), JSON.stringify(cfg, null, 2));
  if (backend() === 'wayland') sendAll(cfg);
}

/** Session: apply the saved settings (the compositor keeps them for devices plugged in later). */
async function watchDevices() {
  if (backend() === 'wayland') sendAll(readSaved());
}

module.exports = { devices, applyConfig, watchDevices, backend };
