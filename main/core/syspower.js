// Shut down, restart and sleep the computer, on any init system. The first choice is logind's D-Bus interface:
// systemd-logind and elogind (what Gentoo, Artix and Void use with OpenRC, runit…) both have it, and it needs no
// password for the person at the computer (polkit allows the active session). Then the commands: `systemctl` where
// systemd is running, elogind's `loginctl` elsewhere. Used by the desktop (main/core/system.js), the login screen
// (main/login/greeter.js) and Lumen's restarts (main/core/lumen.js).
const fs = require('fs');
const { which, run } = require('./common');

let dbus = null;
try { dbus = require('dbus-next'); } catch { dbus = null; }

const METHOD = { shutdown: 'PowerOff', restart: 'Reboot', suspend: 'Suspend' };
const VERB = { shutdown: 'poweroff', restart: 'reboot', suspend: 'suspend' };
const lastLine = (r) => (r.err || r.out || '').trim().split('\n').pop();

async function viaLogind(action) {
  if (!dbus) return null;
  let bus;
  try { bus = dbus.systemBus(); bus.on('error', () => {}); } catch { return null; }
  try {
    // (interactive: polkit may ask for the password, e.g. when another user is logged in too)
    await bus.call(new dbus.Message({ destination: 'org.freedesktop.login1', path: '/org/freedesktop/login1', interface: 'org.freedesktop.login1.Manager',
      member: METHOD[action], signature: 'b', body: [true] }));
    return { ok: true };
  } catch (e) {
    return { ok: false, err: e?.text || e?.message || String(e) };
  } finally { setTimeout(() => { try { bus.disconnect(); } catch { /* gone */ } }, 1000); }
}

/** Shut down, restart or sleep. Resolves once it has been asked for; throws a readable error if nothing could do it. */
async function systemPower(action) {
  if (!METHOD[action]) throw new Error('bad action');
  const tried = [];
  const d = await viaLogind(action);
  if (d?.ok) return true;
  if (d) tried.push(d.err);
  if (fs.existsSync('/run/systemd/system') && which('systemctl')) {
    const r = await run('systemctl', [VERB[action]], { timeout: 15000 });
    if (r.ok) return true;
    tried.push(lastLine(r));
  }
  if (which('loginctl')) {
    const r = await run('loginctl', [VERB[action]], { timeout: 15000 });
    if (r.ok) return true;
    tried.push(lastLine(r));
  }
  const why = tried.filter(Boolean).pop();
  throw new Error(why ? `The computer said: ${why}` : 'This system has no logind (systemd-logind or elogind) to do it. Install elogind, or use the poweroff command as root.');
}

module.exports = { systemPower };
