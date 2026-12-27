// Files › Open as Admin: this runs as root (started by main/apps/adminfs.js through pkexec, after the password) and does
// file operations for that one Files window. It listens only to its own stdin — a pipe that only LiquidDesktop's
// main process holds — one JSON request per line, and answers on stdout. It ends when that pipe closes.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const ops = require('../core/fsops');

// never these themselves, even as root (their contents are fine: that's what admin mode is for)
const PROTECTED = new Set(['/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/srv', '/sys', '/tmp', '/usr', '/var', '/mnt', '/media']);
const abs = (p) => {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('Not a full path');
  return path.resolve(p);
};
const guard = (p) => { if (PROTECTED.has(p)) throw new Error(`Refusing to change ${p} itself`); return p; };

const OPS = {
  list: (dir) => ops.listDir(abs(dir)),
  stat: async (p) => { const st = await fsp.stat(abs(p)); return { size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, isDir: st.isDirectory(), mode: st.mode }; },
  info: (p) => ops.info(abs(p)),
  dirSize: (p) => ops.dirSize(abs(p)),
  read: async (p) => { p = abs(p); const st = await fsp.stat(p); if (st.size > 5 * 1024 * 1024) throw new Error('File too large'); return fsp.readFile(p, 'utf8'); },
  write: async (p, data) => { await fsp.writeFile(guard(abs(p)), String(data), 'utf8'); return true; },
  mkdir: async (dir, name) => { const p = await ops.uniquePath(abs(dir), path.basename(String(name || 'untitled folder'))); await fsp.mkdir(p); return p; },
  newFile: async (dir, name) => { const p = await ops.uniquePath(abs(dir), path.basename(String(name || 'untitled.txt'))); await fsp.writeFile(p, ''); return p; },
  rename: async (p, name) => {
    p = guard(abs(p));
    name = String(name);
    if (!name || name.includes('/') || name === '.' || name === '..') throw new Error('Not a valid name');
    const dest = path.join(path.dirname(p), name);
    if (fs.existsSync(dest)) throw new Error('Name already in use');
    await fsp.rename(p, dest); return dest;
  },
  move: async (p, dir) => { p = guard(abs(p)); const dest = await ops.uniquePath(abs(dir), path.basename(p)); await fsp.rename(p, dest); return dest; },
  copy: async (p, dir) => { p = abs(p); const dest = await ops.uniquePath(abs(dir), path.basename(p)); await fsp.cp(p, dest, { recursive: true, preserveTimestamps: true }); return dest; },
  remove: async (p) => { await fsp.rm(guard(abs(p)), { recursive: true, force: true }); return true; },
  chmod: (p, mode) => ops.chmod(guard(abs(p)), mode),
  chown: async (p, owner, group) => {
    p = guard(abs(p));
    const { users, groups } = ops.idNames();
    const find = (map, v) => { if (v === undefined || v === null || v === '') return -1; if (/^\d+$/.test(String(v))) return Number(v); for (const [id, n] of map) if (n === v) return id; throw new Error(`No such account or group: ${v}`); };
    await fsp.lchown(p, find(users, owner), find(groups, group));
    return ops.info(p);
  },
  accounts: () => { const { users, groups } = ops.idNames(); return { users: [...users.values()].sort(), groups: [...groups.values()].sort() }; },
};

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  if (buf.length > 16 * 1024 * 1024) process.exit(1);   // (nobody sends this much)
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    const fn = Object.prototype.hasOwnProperty.call(OPS, req.op) ? OPS[req.op] : null;
    Promise.resolve()
      .then(() => { if (!fn) throw new Error('Unknown operation'); return fn(...(Array.isArray(req.args) ? req.args : [])); })
      .then((value) => send({ id: req.id, ok: true, value }), (err) => send({ id: req.id, ok: false, error: err.message || String(err) }));
  }
});
process.stdin.on('end', () => process.exit(0));
function send(o) { process.stdout.write(JSON.stringify(o) + '\n'); }
send({ ready: true, uid: process.getuid() });
