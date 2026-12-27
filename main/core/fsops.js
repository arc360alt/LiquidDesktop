// File operations shared by the desktop (main/core/system.js) and the administrator helper (main/helpers/adminfs-helper.js, run
// as root by pkexec for Files › Open as Admin). Node's built-ins only: the helper runs without Electron.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

// account and group names (from /etc/passwd and /etc/group; numbers when they aren't there, e.g. on LDAP)
let names = null;
function idNames() {
  if (names && Date.now() - names.t < 60000) return names;
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const users = new Map(), groups = new Map();
  for (const l of read('/etc/passwd').split('\n')) { const p = l.split(':'); if (p.length > 3) users.set(Number(p[2]), p[0]); }
  for (const l of read('/etc/group').split('\n')) { const p = l.split(':'); if (p.length > 2) groups.set(Number(p[2]), p[0]); }
  names = { users, groups, t: Date.now() };
  return names;
}

async function listDir(dir) {
  const names = await fsp.readdir(dir);
  const out = [];
  await Promise.all(names.map(async (name) => {
    const p = path.join(dir, name);
    try {
      const st = await fsp.stat(p);
      out.push({ name, path: p, isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs,
        ext: st.isDirectory() ? '' : path.extname(name).slice(1).toLowerCase(), hidden: name.startsWith('.') });
    } catch {
      out.push({ name, path: p, isDir: false, size: 0, mtime: 0, ext: '', hidden: name.startsWith('.'), broken: true });
    }
  }));
  return out;
}

const mimeOf = (p) => new Promise((resolve) => execFile('file', ['-b', '--mime-type', '-L', '--', p], { timeout: 3000 }, (err, out) => resolve(err ? '' : String(out).trim())));

/** Everything Get Info shows. uid: whose view (the caller's; root's in the helper) — for "can I…". */
async function info(p) {
  const ls = await fsp.lstat(p);
  let st = ls, target = null, broken = false;
  if (ls.isSymbolicLink()) {
    target = await fsp.readlink(p).catch(() => null);
    st = await fsp.stat(p).catch(() => { broken = true; return ls; });
  }
  const can = (m) => fsp.access(p, m).then(() => true, () => false);
  const { users, groups } = idNames();
  const type = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : st.isSocket() ? 'socket' : st.isFIFO() ? 'fifo' : st.isBlockDevice() ? 'block' : st.isCharacterDevice() ? 'char' : ls.isSymbolicLink() ? 'link' : 'other';
  const items = type === 'dir' ? await fsp.readdir(p).then((x) => x.length, () => null) : null;
  return {
    path: p, name: path.basename(p) || '/', type, isDir: type === 'dir', isSymlink: ls.isSymbolicLink(), target, broken,
    size: st.size, items, mime: type === 'file' ? await mimeOf(p) : '',
    mode: st.mode & 0o7777, uid: st.uid, gid: st.gid, owner: users.get(st.uid) ?? String(st.uid), group: groups.get(st.gid) ?? String(st.gid),
    mtime: st.mtimeMs, atime: st.atimeMs, ctime: st.ctimeMs, birthtime: st.birthtimeMs || 0,
    ino: st.ino, nlink: st.nlink, dev: st.dev, blocks: st.blocks,
    canRead: await can(fs.constants.R_OK), canWrite: await can(fs.constants.W_OK), canExec: await can(fs.constants.X_OK),
    mine: typeof process.getuid === 'function' && (st.uid === process.getuid() || process.getuid() === 0),
  };
}

/** A folder's total size: every file under it, not following links (stops after 15 s or 2 million entries). */
async function dirSize(root) {
  const t0 = Date.now();
  let size = 0, files = 0, dirs = 0, partial = false;
  const queue = [root];
  while (queue.length) {
    if (Date.now() - t0 > 15000 || files + dirs > 2e6) { partial = true; break; }
    const dir = queue.pop();
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { partial = true; continue; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { dirs++; queue.push(p); continue; }
      try { const st = await fsp.lstat(p); size += st.size; files++; } catch { partial = true; }
    }
  }
  return { size, files, dirs, partial };
}

async function chmod(p, mode) {
  mode = Number(mode);
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new Error('Not a valid permission');
  await fsp.chmod(p, mode);
  return info(p);
}

async function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) { p = path.join(dir, `${base} ${i}${ext}`); if (!fs.existsSync(p)) return p; }
}

module.exports = { listDir, info, dirSize, chmod, uniquePath, idNames };
