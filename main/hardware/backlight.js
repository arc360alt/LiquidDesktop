// The screen's backlight (brightness keys, Control Center, Settings › Displays) on laptops and other built-in panels.
// It's read straight from the kernel (/sys/class/backlight: anyone may read it) and set, in order of preference:
//   - with brightnessctl, when it's installed (it knows each driver's quirks);
//   - through logind's SetBrightness, which systemd-logind and elogind (Gentoo, Artix, Void with OpenRC, runit…)
//     both have: no password, for the session at the computer;
//   - by writing the kernel's file, where udev made it writable (the video group, on some distros).
// With no backlight at all (a desktop monitor, a VM) everything answers null and the shell dims itself instead
// (renderer/js/shell/controlcenter.js).
const fs = require('fs');
const path = require('path');
const { which, run } = require('../core/common');

let dbus = null;
try { dbus = require('dbus-next'); } catch { dbus = null; }

const DIR = process.env.LIQUID_BACKLIGHT_DIR || '/sys/class/backlight';   // (another folder: a pretend one for testing)
// the kernel's own advice on which to use when there are several: firmware (ACPI), then the panel's (platform), then
// the graphics driver's (raw)
const RANK = { firmware: 0, platform: 1, raw: 2 };
const readInt = (f) => { try { const n = parseInt(fs.readFileSync(f, 'utf8'), 10); return Number.isFinite(n) ? n : null; } catch { return null; } };

/** The backlight to use: { name, dir, max } or null. */
function device() {
  let list = [];
  try { list = fs.readdirSync(DIR); } catch { return null; }
  const all = list.map((name) => {
    const dir = path.join(DIR, name);
    let type = 'raw';
    try { type = fs.readFileSync(path.join(dir, 'type'), 'utf8').trim(); } catch { /* old kernels */ }
    return { name, dir, type, max: readInt(path.join(dir, 'max_brightness')) };
  }).filter((d) => d.max > 0);
  all.sort((a, b) => (RANK[a.type] ?? 3) - (RANK[b.type] ?? 3) || b.max - a.max);
  return all[0] || null;
}

/** The brightness in percent, or null with no backlight. */
function get() {
  const d = device();
  if (!d) return null;
  const cur = readInt(path.join(d.dir, 'brightness'));
  return cur == null ? null : Math.round((cur / d.max) * 100);
}

// logind's Session.SetBrightness, on the session we're in ("auto": the caller's own)
async function viaLogind(d, value) {
  if (!dbus) return false;
  let bus;
  try { bus = dbus.systemBus(); bus.on('error', () => {}); } catch { return false; }
  try {
    await bus.call(new dbus.Message({ destination: 'org.freedesktop.login1', path: '/org/freedesktop/login1/session/auto', interface: 'org.freedesktop.login1.Session',
      member: 'SetBrightness', signature: 'ssu', body: ['backlight', d.name, value] }));
    return true;
  } catch { return false; } finally { try { bus.disconnect(); } catch { /* gone */ } }
}

let logindWorks = true;   // (stops asking after it said no once: an old elogind, or no logind)
/** Set the brightness in percent (1–100; never 0, which turns some panels off). */
async function set(pct) {
  const p = Math.max(1, Math.min(100, Math.round(Number(pct) || 0)));
  if (which('brightnessctl')) {
    const r = await run('brightnessctl', ['-c', 'backlight', 'set', `${p}%`]);
    if (r.ok) return true;
  }
  const d = device();
  if (!d) return false;
  const value = Math.max(1, Math.round((d.max * p) / 100));
  if (logindWorks) {
    if (await viaLogind(d, value)) return true;
    logindWorks = false;
  }
  try { fs.writeFileSync(path.join(d.dir, 'brightness'), String(value)); return true; } catch { return false; }
}

module.exports = { get, set, device };
