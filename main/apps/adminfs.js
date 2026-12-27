// Files › Open as Admin: a Files window that works as root. Each one starts its own helper (main/helpers/adminfs-helper.js)
// through pkexec — which asks for the password (LiquidDesktop's own password sheet in the session: main/session/polkit.js) —
// and talks to it over a pipe. The window gets a token; only calls with it reach the helper, and the helper ends
// when that window (or the session) closes. Get Info windows opened from it get the same token.
const { ipcMain, webContents } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');

const HELPER = path.join(__dirname, '..', 'helpers', 'adminfs-helper.js');
const sessions = new Map();   // token → { proc, owner (webContents id), waiting: Map, seq, buf }

function end(token) {
  const s = sessions.get(token);
  if (!s) return;
  sessions.delete(token);
  for (const r of s.waiting.values()) r.reject(new Error('The administrator session ended'));
  try { s.proc.stdin.end(); } catch { /* gone */ }   // (it's root's: it can't be killed from here, it exits on its own)
}

function start(owner) {
  return new Promise((resolve, reject) => {
    // pkexec keeps nothing of our environment, so env sets the one variable the helper needs: Electron as plain Node
    const proc = spawn('pkexec', ['env', 'ELECTRON_RUN_AS_NODE=1', process.execPath, HELPER], { stdio: ['pipe', 'pipe', 'pipe'] });
    const s = { proc, owner, waiting: new Map(), seq: 0, buf: '', ready: false };
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    proc.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'pkexec (polkit) isn’t installed, so administrator rights can’t be asked for' : e.message)));
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.buf += chunk;
      let i;
      while ((i = s.buf.indexOf('\n')) >= 0) {
        const line = s.buf.slice(0, i); s.buf = s.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.ready) {
          if (m.uid !== 0) { proc.stdin.end(); reject(new Error('The helper didn’t get administrator rights')); return; }
          s.ready = true;
          const token = crypto.randomBytes(24).toString('hex');
          sessions.set(token, s);
          s.token = token;
          resolve(token);
          continue;
        }
        const w = s.waiting.get(m.id);
        if (!w) continue;
        s.waiting.delete(m.id);
        m.ok ? w.resolve(m.value) : w.reject(new Error(m.error || 'Failed'));
      }
    });
    proc.on('exit', (code) => {
      if (!s.ready) {
        // 126: the password sheet was cancelled; 127: not authorized / wrong password
        reject(new Error(code === 126 || code === 127 ? 'Administrator rights weren’t given' : (err.trim().split('\n').pop() || `The helper stopped (${code})`)));
      }
      if (s.token) end(s.token);
    });
  });
}

function call(token, op, args) {
  const s = sessions.get(token);
  if (!s) return Promise.reject(new Error('This administrator window has ended: open it again'));
  return new Promise((resolve, reject) => {
    const id = ++s.seq;
    s.waiting.set(id, { resolve, reject });
    s.proc.stdin.write(JSON.stringify({ id, op: String(op), args: Array.isArray(args) ? args : [] }) + '\n');
  });
}

function register() {
  const wrap = (fn) => async (e, ...a) => { try { return await fn(e, ...a); } catch (err) { return { __error: err.message }; } };
  ipcMain.handle('adminfs:start', wrap(async (e) => {
    const token = await start(e.sender.id);
    // the window that asked closes (or reloads): its administrator session ends with it
    const wc = e.sender;
    const done = () => end(token);
    wc.once('destroyed', done);
    wc.once('did-start-navigation', (_ev, _url, inPlace, isMain) => { if (isMain && !inPlace) done(); });
    return token;
  }));
  ipcMain.handle('adminfs:call', wrap((e, token, op, ...args) => call(String(token), op, args)));
  ipcMain.handle('adminfs:end', wrap((e, token) => { const s = sessions.get(String(token)); if (s && s.owner === e.sender.id) end(String(token)); return true; }));
  require('electron').app.on('before-quit', () => { for (const t of [...sessions.keys()]) end(t); });
}

module.exports = { register };
