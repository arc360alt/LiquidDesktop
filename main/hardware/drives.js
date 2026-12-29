// External drives for Files (USB sticks, SD cards, external disks, and other disks' partitions mounted
// under /run/media, /media or /mnt): listed with lsblk, mounted / ejected with udisksctl (no password
// needed for removable drives in your own session). Without udisksctl (FreeTNU has UDisks2 only as a D-Bus
// service) the same requests go to UDisks2 over D-Bus.
const { ipcMain } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const run = (cmd, args, timeout = 20000) => new Promise((res, rej) => execFile(cmd, args, { timeout }, (err, out, errOut) => {
  // the program itself is missing: say what to install, not "spawn … ENOENT"
  if (err?.code === 'ENOENT') return rej(new Error(cmd === 'udisksctl'
    ? 'Opening drives needs udisks2. Install it (sudo pacman -S udisks2), or update LiquidDesktop, then try again.'
    : `${cmd} isn’t installed.`));
  res({ ok: !err, out: String(out || ''), err: String(errOut || err?.message || '') });
}));
const USER_MOUNT = /^\/(run\/media|media|mnt)\//;
const onPath = (b) => (process.env.PATH || '/usr/bin:/bin').split(':').some((d) => { try { fs.accessSync(path.join(d, b), fs.constants.X_OK); return true; } catch { return false; } });

// udisksctl mount|unmount|power-off -b DEVICE, through UDisks2's D-Bus interface: answers like udisksctl's
// (out: "Mounted /dev/sdb1 at /run/media/…", err: the error's name and text), so callers treat both the same
const UDISKS = 'org.freedesktop.UDisks2';
async function udisksBus(action, device) {
  const bus = require('../core/sysbus');
  if (!bus.available() || !(await bus.has(UDISKS))) {
    throw new Error('Opening drives needs udisks2. Install it with your package manager, or update LiquidDesktop, then try again.');
  }
  const block = `/org/freedesktop/UDisks2/block_devices/${path.basename(fs.realpathSync(device)).replace(/[^A-Za-z0-9_]/g, (c) => '_' + c.charCodeAt(0).toString(16).padStart(2, '0'))}`;
  const opts = bus.options({ 'auth.no_user_interaction': true });
  try {
    if (action === 'mount') {
      const [where] = await bus.call(UDISKS, block, `${UDISKS}.Filesystem`, 'Mount', 'a{sv}', [opts]);
      return { ok: true, out: `Mounted ${device} at ${where}`, err: '' };
    }
    if (action === 'unmount') { await bus.call(UDISKS, block, `${UDISKS}.Filesystem`, 'Unmount', 'a{sv}', [opts]); return { ok: true, out: '', err: '' }; }
    if (action === 'power-off') {
      const drive = (await bus.props(UDISKS, block, `${UDISKS}.Block`)).Drive;
      if (drive && drive !== '/') await bus.call(UDISKS, drive, `${UDISKS}.Drive`, 'PowerOff', 'a{sv}', [opts]);
      return { ok: true, out: '', err: '' };
    }
  } catch (e) {
    return { ok: false, out: '', err: `Error ${action}ing ${device}: GDBus.Error:${e.type || 'Error'}: ${e.text || e.message}` };   // (udisksctl's wording)
  }
  throw new Error('Unknown drive action');
}
/** `udisksctl ACTION -b DEVICE --no-user-interaction`, or the same through D-Bus when udisksctl isn't installed. */
function udisks(action, device, timeout) {
  return onPath('udisksctl') ? run('udisksctl', [action, '-b', device, '--no-user-interaction'], timeout) : udisksBus(action, device);
}

async function list() {
  const r = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,LABEL,PARTLABEL,SIZE,FSTYPE,MOUNTPOINTS,RM,HOTPLUG,TYPE,TRAN,MODEL,VENDOR']);
  if (!r.ok) return [];
  let tree;
  try { tree = JSON.parse(r.out).blockdevices || []; } catch { return []; }
  const out = [];
  const walk = (dev, disk) => {
    const removable = !!(disk.rm || disk.hotplug || disk.tran === 'usb' || dev.rm || dev.hotplug);
    const mounts = (dev.mountpoints || []).filter(Boolean);
    const userMounted = mounts.some((m) => USER_MOUNT.test(m));
    // a filesystem on an external drive, or one someone mounted under /run/media, /media or /mnt
    if (dev.fstype && !/swap|crypto_LUKS|LVM2_member|linux_raid_member/.test(dev.fstype) && (removable || userMounted) && dev.type !== 'loop' && !/^zram/.test(dev.name)) {
      const model = [disk.vendor, disk.model].map((s) => (s || '').trim()).filter(Boolean).join(' ');
      out.push({
        device: dev.path, disk: disk.path,
        name: dev.label || dev.partlabel || (model ? model : 'Untitled'),
        size: Number(dev.size) || 0, fstype: dev.fstype,
        mounted: mounts[0] || null, removable, usb: disk.tran === 'usb',
        kind: disk.tran === 'usb' ? 'usb' : /mmc/.test(disk.name || '') ? 'sd' : removable ? 'usb' : 'disk',
      });
    }
    for (const c of dev.children || []) walk(c, disk);
  };
  for (const d of tree) walk(d, d);
  return out;
}

async function mount(device) {
  const r = await udisks('mount', device);
  if (!r.ok && !/AlreadyMounted/.test(r.err)) throw new Error(clean(r.err) || 'The drive couldn’t be opened.');
  const m = r.out.match(/ at (.+?)\.?\s*$/m);
  if (m) return m[1];
  return (await list()).find((d) => d.device === device)?.mounted || null;
}
// unmount every filesystem on the drive, then switch the drive off so it can be pulled out
async function eject(device) {
  const drives = await list();
  const me = drives.find((d) => d.device === device);
  if (!me) throw new Error('That drive isn’t connected any more.');
  for (const d of drives.filter((x) => x.disk === me.disk && x.mounted)) {
    const r = await udisks('unmount', d.device);
    if (!r.ok && !/NotMounted/.test(r.err)) throw new Error(/busy/i.test(r.err) ? `“${d.name}” is in use. Close the files and apps using it, then try again.` : clean(r.err) || 'The drive couldn’t be ejected.');
  }
  if (me.removable) await udisks('power-off', me.disk).catch(() => {});   // fine if it can't (SD readers)
  return true;
}
const clean = (s) => s.replace(/^Error [^:]*:\s*/m, '').replace(/GDBus\.Error:[\w.]+:\s*/g, '').trim().split('\n')[0];

function register() {
  const h = (n, fn) => ipcMain.handle(n, async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { __error: e.message }; } });
  h('drives:list', () => list());
  h('drives:mount', (d) => mount(String(d)));
  h('drives:eject', (d) => eject(String(d)));
}

module.exports = { register, list, udisks };
