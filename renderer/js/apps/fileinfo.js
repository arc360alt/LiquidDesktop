// Get Info (from Files): one file's or folder's details in a window of its own — what it is, its size (a folder's
// total on request), where it is, its dates, who owns it, and its permissions, which you can change: read / write /
// run for its owner, group and everyone, or just "allow running it as a program". From an administrator Files window
// (Open as Admin) it works as root, and can change the owner too.
import { h, basename, dirname, fmtSize } from '../core/util.js';
import { registerApp, wm } from '../wm/wm.js';
import { api } from '../core/sys.js';
import { folderIcon, docIcon } from '../core/icons.js';

const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'long', timeStyle: 'medium' }) : '—');
const bytes = (n) => (n < 1000 ? `${n} byte${n === 1 ? '' : 's'}` : `${fmtSize(n)} (${Number(n).toLocaleString()} bytes)`);
const rwx = (m) => ['r', 'w', 'x'].map((c, i) => (m & (4 >> i) ? c : '-')).join('');
const modeText = (mode) => {
  let s = rwx(mode >> 6) + rwx(mode >> 3) + rwx(mode);
  if (mode & 0o4000) s = s.slice(0, 2) + (mode & 0o100 ? 's' : 'S') + s.slice(3);
  if (mode & 0o2000) s = s.slice(0, 5) + (mode & 0o010 ? 's' : 'S') + s.slice(6);
  if (mode & 0o1000) s = s.slice(0, 8) + (mode & 0o001 ? 't' : 'T');
  return s;
};

function kindOf(f) {
  if (f.isSymlink && f.broken) return 'Link (its target is missing)';
  const special = { socket: 'Socket', fifo: 'Named pipe', block: 'Block device', char: 'Character device' }[f.type];
  if (special) return special;
  if (f.isDir) return f.isSymlink ? 'Link to a folder' : 'Folder';
  const ext = (f.name.includes('.') ? f.name.split('.').pop() : '').toUpperCase();
  const m = f.mime || '';
  const kind = m.startsWith('image/') ? 'Image' : m.startsWith('video/') ? 'Movie' : m.startsWith('audio/') ? 'Audio'
    : m === 'application/pdf' ? 'PDF document' : /x-(pie-)?executable|x-sharedlib|x-mach-binary/.test(m) ? 'Program'
      : /x-shellscript/.test(m) ? 'Script' : /zip|x-tar|gzip|x-xz|x-bzip|x-7z|x-rar|zstd/.test(m) ? 'Archive'
        : m.startsWith('text/') ? 'Text' : m === 'inode/x-empty' ? 'Empty file' : 'Document';
  return (f.isSymlink ? 'Link to ' : '') + (ext && kind !== 'Program' ? `${ext} ${kind.toLowerCase()}` : kind);
}

registerApp({
  id: 'fileinfo', name: 'Get Info', hidden: true, size: [400, 640], minSize: [340, 400], className: 'gi-win',
  open(win, args) {
    const p = args.path;
    const tok = args.admin;
    const admin = !!tok;
    const c = (op) => (...a) => api.adminfs.call(tok, op, ...a);
    const F = admin ? { info: c('info'), dirSize: c('dirSize'), chmod: c('chmod'), chown: c('chown'), accounts: c('accounts') }
      : { info: api.fs.info, dirSize: api.fs.dirSize, chmod: api.fs.chmod };
    const root = h('div.gi');
    win.body.append(root);
    win.setTitle(`${basename(p) || '/'} Info`);
    let total = null;   // a folder's computed size
    let moreDates = false, lastKey = '';

    // (force false: only rebuild when something changed — a rebuild under the pointer swallows the click being made)
    async function draw(force = true) {
      let f;
      try { f = await F.info(p); } catch (e) { lastKey = ''; root.replaceChildren(h('div.gi-empty', h('h3', 'Can’t get its details'), h('p.muted', e.message))); return; }
      // (not its last-opened time: looking at a folder, Get Info included, can change that)
      const key = JSON.stringify([{ ...f, atime: 0 }, total, moreDates]);
      if (!force && key === lastKey) return;
      lastKey = key;
      const icon = f.isDir ? folderIcon(f.name) : docIcon((f.name.split('.').pop() || '').toLowerCase());
      const canChange = f.mine || admin;
      const msg = h('small.gi-msg');
      const set = async (mode) => {
        try { await F.chmod(p, mode); msg.textContent = ''; draw(); }
        catch (e) { msg.textContent = e.message; draw(); }
      };

      // read / write / run, for owner, group and everyone
      const who = [['Owner', 6, f.owner + (f.mine && !admin ? ' (you)' : '')], ['Group', 3, f.group], ['Everyone', 0, 'all other accounts']];
      const what = [['Read', 4], ['Write', 2], [f.isDir ? 'Open' : 'Run', 1]];
      const grid = h('div.gi-perms',
        h('span'), ...what.map(([l]) => h('b', l)),
        ...who.flatMap(([label, shift, sub]) => [
          h('div.gi-who', h('span', label), h('small.muted', sub)),
          ...what.map(([, bit]) => {
            const b = bit << shift;
            return h('label.gi-cb', h('input', { type: 'checkbox', checked: !!(f.mode & b), disabled: !canChange, onchange: (e) => set(e.target.checked ? f.mode | b : f.mode & ~b) }));
          }),
        ]));
      const execOn = (f.mode & 0o111) !== 0;
      const runBox = !f.isDir && f.type === 'file' ? h('label.gi-run',
        h('input', { type: 'checkbox', checked: execOn, disabled: !canChange,
          // on: everyone who can read it may run it (at least its owner); off: nobody
          onchange: (e) => set(e.target.checked ? (f.mode | ((f.mode & 0o444) >> 2) | 0o100) : (f.mode & ~0o111)) }),
        h('span', h('b', 'Allow running it as a program'), h('small.muted', 'Lets a script or program be started (its “execute” permission).'))) : null;

      // owner and group: as the administrator only
      let ownerRow = null;
      if (admin && F.accounts) {
        const acc = await F.accounts().catch(() => null);
        if (acc) {
          const sel = (list, cur, key) => h('select.field.square', { onchange: async (e) => { try { await F.chown(p, key === 'owner' ? e.target.value : '', key === 'group' ? e.target.value : ''); msg.textContent = ''; } catch (err) { msg.textContent = err.message; } draw(); } },
            ...list.map((n) => h('option', { value: n, selected: n === cur }, n)));
          ownerRow = h('div.gi-owner', h('label', 'Owner', sel(acc.users, f.owner, 'owner')), h('label', 'Group', sel(acc.groups, f.group, 'group')));
        }
      }

      const sizeRow = f.isDir
        ? h('span', `${f.items ?? '?'} item${f.items === 1 ? '' : 's'}`, total
          ? ` · ${bytes(total.size)} in ${total.files.toLocaleString()} files${total.partial ? ' (at least: some couldn’t be read)' : ''}`
          : h('button.btn.gi-calc', { onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Calculating…'; try { total = await F.dirSize(p); } catch (err) { msg.textContent = err.message; } draw(); } }, 'Calculate Size'))
        : bytes(f.size);
      const row = (k, v) => (v === null || v === undefined || v === '' ? null : h('div.gi-row', h('span.gi-k', k), h('span.gi-v', v)));
      const where = dirname(p);

      root.replaceChildren(...[
        h('div.gi-head', h('div.gi-icon', { html: icon }), h('div.gi-title', h('h2', { title: f.name }, f.name), h('small.muted', `${kindOf(f)}${f.isDir ? '' : ' · ' + fmtSize(f.size)}`), h('small.muted', `Modified ${when(f.mtime)}`))),
        ...(admin ? [h('div.gi-admin', 'Administrator: changes here are made as root.')] : []),
        h('section', h('h3', 'General'),
          row('Kind', kindOf(f)),
          row('Size', sizeRow),
          row('Where', h('a.gi-link', { onclick: () => wm.open('files', { path: where, select: p, admin: admin || undefined }) }, where)),
          row('Full path', h('code', p)),
          row('Modified', when(f.mtime)),
          // the other dates, on request
          ...(moreDates ? [row('Created', f.birthtime ? when(f.birthtime) : null), row('Last opened', when(f.atime)), row('Details changed', when(f.ctime))] : []),
          h('button.gi-more', { onclick: () => { moreDates = !moreDates; draw(); } }, moreDates ? 'Show Less' : 'Show More Dates')),
        f.isSymlink ? h('section', h('h3', 'Link'), row('Points to', h('code', f.target || '?')), f.broken ? h('p.gi-warn', 'Its target doesn’t exist.') : null) : null,
        h('section', h('h3', 'You can'),
          h('div.gi-can', ...[['Read it', f.canRead], [f.isDir ? 'Add and remove items' : 'Change it', f.canWrite], [f.isDir ? 'Open it' : 'Run it', f.canExec]].map(([l, ok]) => h('span' + (ok ? '.yes' : '.no'), (ok ? '✓ ' : '✕ ') + l)))),
        h('section', h('h3', 'Sharing & Permissions'),
          grid,
          h('div.gi-mode', h('code', modeText(f.mode)), h('code', (f.mode & 0o7777).toString(8).padStart(3, '0')),
            f.mode & 0o7000 ? h('small.gi-warn', [f.mode & 0o4000 ? 'runs as its owner (setuid)' : '', f.mode & 0o2000 ? 'runs as its group (setgid)' : '', f.mode & 0o1000 ? 'sticky' : ''].filter(Boolean).join(', ')) : null),
          runBox, ownerRow,
          canChange ? null : h('p.muted.gi-note', `Only its owner (${f.owner}) or the administrator can change these. To change them anyway: right-click its folder in Files › Open as Admin.`),
          msg),
        h('section', h('h3', 'More'),
          row('Type', f.mime || null),
          row('Owner', `${f.owner} (${f.uid})`), row('Group', `${f.group} (${f.gid})`),
          row('Inode', String(f.ino)), row('Hard links', String(f.nlink)), row('Device', String(f.dev)),
          row('On disk', f.blocks != null && !f.isDir ? fmtSize(f.blocks * 512) : null)),
      ].filter(Boolean));
    }
    draw();
    win.on('focus', () => draw(false));
  },
});
