// What LiquidDesktop does with Lumen OS's own tools, when it runs on Lumen (ID=lumen in /etc/os-release):
//   - Software Update: every update the computer gets (Lumen's packages, LiquidDesktop, Flatpak apps, firmware) from
//     `lumen-update check --json`, installed with `lumen-update apply --json-progress` (Lumen's docs/updates.md);
//   - starting up from a system snapshot, and Lumen's automatic recovery after an update that wouldn't start: the
//     banner and the notice the shell shows (`lumen-snapshots status --json`, /run/lumen/…; Lumen's docs/snapshots.md).
// Time Machine's list of system snapshots is in main/apps/backups.js. Both of Lumen's commands ask for the password
// themselves through polkit (the session's agent, main/session/polkit.js), so nothing here uses sudo.
// On other systems every call answers "not available" and the usual Software Update (main/core/system.js) is used.
const { ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { which, run, broadcast, handler } = require('./common');

// (LIQUID_FAKE_LUMEN=1: test anywhere with tools/fake-bin's stand-ins; LIQUID_LUMEN_RUN: their /run/lumen)
const RUN_DIR = process.env.LIQUID_LUMEN_RUN || '/run/lumen';
let lumenCache = null;
function isLumen() {
  if (lumenCache == null) {
    let id = '';
    try { id = (fs.readFileSync('/etc/os-release', 'utf8').match(/^ID="?([^"\n]+)"?/m) || [])[1] || ''; } catch { /* none */ }
    lumenCache = id.toLowerCase() === 'lumen' || process.env.LIQUID_FAKE_LUMEN === '1';
  }
  return lumenCache;
}

// the last line of output that's a JSON object (anything else a tool prints before it is ignored)
function lastJson(text) {
  const lines = String(text || '').trim().split('\n').reverse();
  for (const l of lines) { try { const v = JSON.parse(l); if (v && typeof v === 'object') return v; } catch { /* not JSON */ } }
  return null;
}
const lastWords = (r) => (r.err || r.out || '').trim().split('\n').slice(-3).join('\n');

/* ------------------------------------------------ Software Update */
const updatesAvailable = () => isLumen() && !!which('lumen-update');

async function updateCheck(refresh) {
  if (!updatesAvailable()) return { available: false };
  const r = await run('lumen-update', ['check', '--json', ...(refresh ? ['--refresh'] : [])], { timeout: refresh ? 120000 : 60000 });
  const j = lastJson(r.out);
  if (!j || !Array.isArray(j.updates)) throw new Error(lastWords(r) || 'Lumen’s updater didn’t answer.');
  return { available: true, ...j, running: job ? jobState() : null };
}

// the update being installed, if any: kept here so that Settings shows it again when it's opened in the middle
let job = null;
const jobState = () => job && { ids: job.ids, started: job.started, phase: job.phase, percent: job.percent, message: job.message, errors: job.errors, done: job.done };

function updateApply(ids) {
  if (!updatesAvailable()) throw new Error('Lumen’s updater isn’t installed.');
  if (job && !job.done) return jobState();
  const list = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && /^[\w.:\/+@-]+$/.test(x)) : null;
  const args = ['apply', ...(list?.length ? ['--ids', list.join(',')] : []), '--json-progress'];
  job = { ids: list, started: Date.now(), phase: 'starting', percent: 0, message: 'Starting…', errors: [], done: null };
  const me = job;
  const send = () => broadcast('lumen:updateProgress', jobState());
  const c = spawn('lumen-update', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '', err = '';
  c.stdout.setEncoding('utf8');
  c.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (!m || typeof m !== 'object') continue;
      if (m.phase === 'done') { me.done = { ok: !!m.ok, snapshot: Number.isInteger(m.snapshot) ? m.snapshot : null, reboot_required: !!m.reboot_required }; me.phase = 'done'; if (m.ok) me.percent = 100; }
      else {
        if (m.phase === 'error' && m.message) me.errors.push(String(m.message));
        else me.phase = m.phase || me.phase;
        // (the whole update's percent, which never goes down: one bar from start to finish)
        if (Number.isFinite(m.percent)) me.percent = Math.max(me.percent, Math.min(100, m.percent));
        if (m.message) me.message = String(m.message);
      }
      send();
    }
  });
  c.stderr.setEncoding('utf8');
  c.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  const finish = (why) => {
    if (me.done) return;
    // it stopped without its last line: say what we know
    me.done = { ok: false, snapshot: null, reboot_required: false };
    me.phase = 'done';
    me.errors.push(why || err.trim().split('\n').slice(-2).join(' ') || 'The update stopped before it was finished.');
    send();
  };
  c.on('error', (e) => finish(e.message));
  c.on('close', () => finish());
  send();
  return jobState();
}

/* ------------------------------------------------ snapshots: status, starting from one, recovery */
const snapshotsAvailable = () => isLumen() && !!which('lumen-snapshots');
async function snapshotStatus() {
  if (!snapshotsAvailable()) return { available: false };
  const r = await run('lumen-snapshots', ['status', '--json'], { timeout: 15000 });
  const j = lastJson(r.out);
  return j ? { ...j, available: j.available !== false } : { available: false };
}
const readNum = (f) => { try { const n = parseInt(fs.readFileSync(path.join(RUN_DIR, f), 'utf8').trim(), 10); return Number.isInteger(n) ? n : null; } catch { return null; } };
const exists = (f) => fs.existsSync(path.join(RUN_DIR, f));

/** For the shell's banner: { snapshot: N|null, date, description, recovered } — the files Lumen writes at start-up. */
async function bootState() {
  if (!isLumen()) return { snapshot: null, recovered: false };
  const snapshot = exists('snapshot-boot') ? readNum('snapshot-boot') : null;
  const recovered = exists('recovered-from-update');
  let date = null, description = null;
  if (snapshot != null && which('lumen-snapshots')) {
    const j = lastJson((await run('lumen-snapshots', ['list', '--json'], { timeout: 15000 })).out);
    const s = (j?.snapshots || []).find((x) => x.number === snapshot);
    if (s) { date = Date.parse(String(s.date).replace(' ', 'T')) || null; description = s.description || null; }
  }
  let bootId = null;
  try { bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { /* not Linux */ }
  return { snapshot, date, description, recovered, bootId };
}

async function rollback(n) {
  if (!/^\d+$/.test(String(n))) throw new Error('bad snapshot');
  if (!which('lumen-snapshots')) throw new Error('Lumen’s snapshots aren’t installed.');
  const r = await run('lumen-snapshots', ['rollback', String(n)], { timeout: 15 * 60e3 });
  if (!r.ok) throw new Error(/dismissed|not authorized|authentication/i.test(r.err) ? 'Your password wasn’t accepted.' : lastWords(r) || 'The snapshot couldn’t be restored.');
  return { ok: true, out: r.out.trim() };
}

/** Restart. After an automatic recovery, first tell Lumen to start the normal system (or it would recover again). */
async function restart({ normal } = {}) {
  if (normal && exists('recovered-from-update') && which('lumen-snapshots')) {
    const r = await run('lumen-snapshots', ['boot-normal'], { timeout: 120000 });
    if (!r.ok) throw new Error(lastWords(r) || 'The computer couldn’t be set to start normally.');
  }
  // (a test with the stand-ins mustn't restart the computer it runs on)
  if (process.env.LIQUID_FAKE_LUMEN === '1') { console.log('[lumen] would restart now'); return true; }
  const r = await run('systemctl', ['reboot'], { timeout: 15000 });
  if (!r.ok) throw new Error(lastWords(r) || 'The computer couldn’t restart.');
  return true;
}

function register() {
  const h = handler(ipcMain);
  h('lumen:updateCheck', (refresh) => updateCheck(!!refresh));
  h('lumen:updateApply', (ids) => updateApply(ids));
  h('lumen:updateState', () => jobState());
  h('lumen:snapshotStatus', snapshotStatus);
  h('lumen:bootState', bootState);
  h('lumen:rollback', rollback);
  h('lumen:restart', (o) => restart(o || {}));
}

module.exports = { register, isLumen, lastJson, rollbackNow: rollback };
