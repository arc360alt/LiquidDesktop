// System backend for LiquidDesktop: files, apps, hardware controls, processes and terminals.
// Every handler is exposed to the renderer through ipcMain.handle('<name>').
const { ipcMain, shell, app, clipboard } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

const HOME = os.homedir();

function run(cmd, args = [], opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout || 4000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}

const which = (() => {
  const cache = {};
  return (bin) => {
    if (bin in cache) return cache[bin];
    const dirs = (process.env.PATH || '/usr/bin:/bin').split(':');
    cache[bin] = dirs.some((d) => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });
    return cache[bin];
  };
})();

/* ------------------------------------------------------------------ files */

async function listDir(dir) {
  dir = dir || HOME;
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

async function searchFiles(query, root = HOME, limit = 40) {
  query = String(query || '').toLowerCase();
  if (!query) return [];
  const results = [];
  const queue = [{ dir: root, depth: 0 }];
  const skip = new Set(['node_modules', '.git', '.cache', '.local', '.npm', '.cargo', '.rustup', '.var', 'snap', '.mozilla', '.config', '.nvm', '.proto']);
  let visited = 0;
  while (queue.length && results.length < limit && visited < 4000) {
    const { dir, depth } = queue.shift();
    visited++;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(query)) {
        results.push({ name: e.name, path: p, isDir: e.isDirectory(), ext: path.extname(e.name).slice(1).toLowerCase() });
        if (results.length >= limit) break;
      }
      if (e.isDirectory() && depth < 5) queue.push({ dir: p, depth: depth + 1 });
    }
  }
  return results;
}

async function trash(p) {
  if (which('gio')) {
    const r = await run('gio', ['trash', p]);
    if (r.ok) return true;
  }
  const tdir = path.join(HOME, '.local/share/Trash');
  await fsp.mkdir(path.join(tdir, 'files'), { recursive: true });
  await fsp.mkdir(path.join(tdir, 'info'), { recursive: true });
  let base = path.basename(p), dest = path.join(tdir, 'files', base), n = 1;
  while (fs.existsSync(dest)) dest = path.join(tdir, 'files', `${base}.${n++}`);
  await fsp.rename(p, dest);
  await fsp.writeFile(path.join(tdir, 'info', path.basename(dest) + '.trashinfo'),
    `[Trash Info]\nPath=${encodeURI(p)}\nDeletionDate=${new Date().toISOString().slice(0, 19)}\n`);
  return true;
}

async function uniquePath(dir, name) {
  let p = path.join(dir, name), n = 2;
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  while (fs.existsSync(p)) p = path.join(dir, `${stem} ${n++}${ext}`);
  return p;
}

/* ------------------------------------------------------------------ apps (.desktop files) */

const ICON_THEMES = ['Papirus', 'hicolor', 'Adwaita', 'breeze', 'elementary', 'AdwaitaLegacy', 'oxygen'];
const ICON_SIZES = ['scalable', '512x512', '256x256', '128x128', '96x96', '64x64', '48x48', '256', '128', '64', '48'];
const ICON_ROOTS = [path.join(HOME, '.local/share/icons'), '/usr/share/icons', '/var/lib/flatpak/exports/share/icons',
  path.join(HOME, '.local/share/flatpak/exports/share/icons')];
const iconCache = new Map();

function resolveIcon(name, extraRoots = []) {
  if (!name) return null;
  if (iconCache.has(name)) return iconCache.get(name);
  let found = null;
  if (name.startsWith('/')) found = fs.existsSync(name) ? name : null;
  else {
    outer: for (const root of [...extraRoots, ...ICON_ROOTS]) {
      for (const theme of ICON_THEMES) {
        for (const size of ICON_SIZES) {
          for (const sub of ['apps', '']) {
            for (const ext of ['svg', 'png']) {
              const variants = [path.join(root, theme, size, sub, `${name}.${ext}`), path.join(root, theme, sub, size, `${name}.${ext}`)];
              for (const p of variants) if (fs.existsSync(p)) { found = p; break outer; }
            }
          }
        }
      }
    }
    if (!found) for (const ext of ['svg', 'png', 'xpm']) {
      const p = `/usr/share/pixmaps/${name}.${ext}`;
      if (fs.existsSync(p)) { found = p; break; }
    }
  }
  iconCache.set(name, found);
  return found;
}

function parseDesktopFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const entry = {};
  let inMain = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) { inMain = line === '[Desktop Entry]'; continue; }
    if (!inMain || !line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
    if (!(k in entry)) entry[k] = v;
  }
  return entry;
}

let appsCache = null;
// your own apps (XDG_DATA_HOME: Waydroid puts Android's apps there too), then the system's
const DATA_HOME = process.env.XDG_DATA_HOME || path.join(HOME, '.local/share');
const APP_DIRS = [...new Set([path.join(DATA_HOME, 'applications'), path.join(HOME, '.local/share/applications'), '/usr/share/applications', '/usr/local/share/applications',
  '/var/lib/flatpak/exports/share/applications', path.join(DATA_HOME, 'flatpak/exports/share/applications')])];

// Flatpak apps keep what they create inside their sandbox (~/.var/app/<id>/…). Flathub's Steam puts its game
// shortcuts ("Exec=steam steam://rungameid/N") and their icons there, where no desktop looks. Those are listed
// too, launched through the Flatpak (which hands the steam:// link to the running Steam).
const SANDBOX_ROOT = path.join(HOME, '.var/app');
// Every folder of shortcuts inside a sandbox: its applications folder, and its Desktop (Steam's "Add desktop
// shortcut" writes to ~/Desktop, which for the Flatpak is ~/.var/app/com.valvesoftware.Steam/Desktop).
function sandboxDataDirs() {
  let ids = [];
  try { ids = fs.readdirSync(SANDBOX_ROOT); } catch { return []; }
  const out = [];
  for (const id of ids) {
    const icons = ['.local/share', 'data'].map((sub) => path.join(SANDBOX_ROOT, id, sub, 'icons'));
    for (const sub of ['.local/share', 'data']) {
      const apps = path.join(SANDBOX_ROOT, id, sub, 'applications');
      if (fs.existsSync(apps)) out.push({ id, apps, icons });
    }
    const desk = path.join(SANDBOX_ROOT, id, 'Desktop');
    if (fs.existsSync(desk)) out.push({ id, apps: desk, icons });
  }
  return out;
}

// More folders of .desktop files the launcher reads (Settings › Apps › Launcher Folders), kept in
// ~/.config/LiquidDesktop/app-folders.json
const appFoldersFile = () => path.join(process.env.LIQUID_PROFILE || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'LiquidDesktop'), 'app-folders.json');
function userAppFolders() {
  try { const v = JSON.parse(fs.readFileSync(appFoldersFile(), 'utf8')); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function setUserAppFolders(list) {
  const clean = [...new Set((Array.isArray(list) ? list : []).map((x) => String(x).trim().replace(/^~(?=\/|$)/, HOME)).filter((x) => x.startsWith('/')))];
  fs.mkdirSync(path.dirname(appFoldersFile()), { recursive: true });
  fs.writeFileSync(appFoldersFile(), JSON.stringify(clean, null, 2));
  appsCache = null;
  return clean;
}
// the extra folders, with how their entries are launched: inside a Flatpak only its steam:// links (run through
// the Flatpak); a folder you added runs its shortcuts as they are, or through the Flatpak it's inside of
function extraAppDirs() {
  const out = sandboxDataDirs().map((d) => ({ ...d, onlySteam: true }));
  for (const dir of userAppFolders()) {
    const m = dir.startsWith(SANDBOX_ROOT + '/') ? dir.slice(SANDBOX_ROOT.length + 1).split('/')[0] : null;
    out.push({ id: m, apps: dir, icons: m ? ['.local/share', 'data'].map((sub) => path.join(SANDBOX_ROOT, m, sub, 'icons')) : [], onlySteam: false });
  }
  return out;
}

// Installing or removing an app (App Store, pacman, flatpak in a terminal…) changes one of these folders:
// tell every LiquidDesktop window so the launcher, Spotlight and Dock pick it up.
function watchApps() {
  const sig = () => [...APP_DIRS, ...extraAppDirs().map((x) => x.apps)].map((d) => { try { const st = fs.statSync(d); return st.mtimeMs + ':' + fs.readdirSync(d).length; } catch { return '-'; } }).join('|');
  let last = sig();
  setInterval(() => {
    const now = sig();
    if (now === last) return;
    last = now;
    appsCache = null;
    iconCache.clear();
    const { webContents } = require('electron');
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send('apps:changed');
  }, 2500);
}

// liquid-desktop-update (or an "Update All" in the App Store) leaves a marker when it succeeds:
// tell the desktop, which offers to log out so the new version starts.
function watchUpdates() {
  const marker = path.join(app.getPath('userData'), 'update-done');
  setInterval(() => {
    if (!fs.existsSync(marker)) return;
    try { fs.unlinkSync(marker); } catch { return; }
    const { webContents } = require('electron');
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send('sys:updated');
  }, 3000);
}

async function listApps(force) {
  if (appsCache && !force) return appsCache;
  const dirs = APP_DIRS;
  const seen = new Map();
  const desktopEnv = (process.env.XDG_CURRENT_DESKTOP || '').split(':');
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch { continue; }
    for (const f of files) {
      if (seen.has(f)) continue;
      try {
        const e = parseDesktopFile(path.join(dir, f));
        if (e.Type !== 'Application' || e.NoDisplay === 'true' || e.Hidden === 'true' || !e.Exec) { seen.set(f, null); continue; }
        if (e.OnlyShowIn && !e.OnlyShowIn.split(';').some((d) => desktopEnv.includes(d))) { seen.set(f, null); continue; }
        // Android turned off (Settings › Android): its apps leave the launcher
        if (/^waydroid\b/.test(e.Exec) && require('../apps/android').isOff()) { seen.set(f, null); continue; }
        seen.set(f, {
          id: 'desktop:' + f, file: path.join(dir, f), name: e.Name || f, comment: e.Comment || e.GenericName || '',
          exec: e.Exec, terminal: e.Terminal === 'true', icon: resolveIcon(e.Icon), iconName: e.Icon || '',
          categories: (e.Categories || '').split(';').filter(Boolean), wmClass: e.StartupWMClass || '', keywords: (e.Keywords || '').split(';').filter(Boolean),
          mimes: (e.MimeType || '').split(';').filter(Boolean),
        });
      } catch { /* unreadable entry */ }
    }
  }
  // the same game can have a shortcut in two places (Steam's menu entry and its Desktop): listed once, by name
  const names = new Set([...seen.values()].filter(Boolean).map((a) => a.name.toLowerCase()));
  for (const sb of extraAppDirs()) {
    let files = [];
    try { files = fs.readdirSync(sb.apps).filter((f) => f.endsWith('.desktop')); } catch { continue; }
    for (const f of files) {
      if (seen.has(f)) continue;
      try {
        const e = parseDesktopFile(path.join(sb.apps, f));
        if (e.Type !== 'Application' || e.NoDisplay === 'true' || e.Hidden === 'true' || !e.Exec) continue;
        const url = e.Exec.match(/\bsteam:\/\/[^\s"']+/);
        if (sb.onlySteam && !url) continue;
        if (names.has((e.Name || f).toLowerCase())) continue;
        names.add((e.Name || f).toLowerCase());
        seen.set(f, {
          id: 'desktop:' + f, file: path.join(sb.apps, f), name: e.Name || f, comment: e.Comment || '',
          exec: url && sb.id ? `flatpak run ${sb.id} ${url[0]}` : e.Exec, terminal: e.Terminal === 'true',
          icon: resolveIcon(e.Icon, sb.icons), iconName: e.Icon || '',
          categories: (e.Categories || (url ? 'Game' : '')).split(';').filter(Boolean), wmClass: e.StartupWMClass || '', keywords: (e.Keywords || '').split(';').filter(Boolean), mimes: [],
        });
      } catch { /* unreadable entry */ }
    }
  }
  appsCache = [...seen.values()].filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  return appsCache;
}

function launchExec(exec, terminal) {
  // Android apps (and Waydroid itself) open in LiquidDesktop's Android window (main/apps/android.js)
  const wd = exec.match(/^\s*waydroid\s+(?:app\s+launch\s+(\S+)|first-launch|show-full-ui|session\s+start)/);
  if (wd) { require('../apps/android').launchApp(wd[1] || null).catch((e) => { for (const wc of require('electron').webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.send('android:error', e.message); }); return true; }
  let cmd = exec.replace(/%[fFuUdDnNickvm]/g, '').replace(/%%/g, '%').trim();
  if (terminal) {
    for (const t of ['kitty', 'alacritty', 'foot', 'xfce4-terminal', 'gnome-terminal', 'konsole', 'xterm']) {
      if (which(t)) { cmd = `${t} -e ${cmd}`; break; }
    }
  }
  const child = spawn('/bin/sh', ['-c', cmd], { detached: true, stdio: 'ignore', cwd: HOME, env: launchEnv() });
  child.unref();
  return true;
}

// Native apps launched from the shell should not inherit Electron's internals.
function launchEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('ELECTRON_') || k === 'CHROME_DESKTOP') delete env[k];
  return env;
}

/* ------------------------------------------------------------------ hardware status */

function readFile(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return null; } }

function battery() {
  const base = '/sys/class/power_supply';
  let list = [];
  try { list = fs.readdirSync(base); } catch { return null; }
  for (const d of list) {
    if (readFile(path.join(base, d, 'type')) !== 'Battery') continue;
    // a wireless mouse, keyboard, controller or headset ("Device" scope, or a HID battery): not the computer's
    if (readFile(path.join(base, d, 'scope')) === 'Device' || /^hid-|^hidpp_battery|^wacom_battery|^ps-controller-battery|^sony_controller_battery/.test(d)) continue;
    const cap = Number(readFile(path.join(base, d, 'capacity')));
    const status = readFile(path.join(base, d, 'status')) || '';
    return { percent: isNaN(cap) ? null : cap, charging: /charging|full/i.test(status) && !/discharging/i.test(status), status };
  }
  return null;
}

// every battery: the computer's and its devices' (wireless mice and keyboards, controllers, Bluetooth headsets…).
// UPower knows all of them (Bluetooth ones too); without it, the kernel's list (USB / 2.4 GHz devices).
// Then phones and tablets connected through KDE Connect (main/connectivity/kdeconnect.js).
async function batteries() {
  const list = await localBatteries();
  let phones = [];
  try { phones = require('../connectivity/kdeconnect').batteries(); } catch { /* no KDE Connect */ }
  // AirPods: each AirPod and the case (main/connectivity/airpods.js) instead of the one number UPower has for them
  let pods = [];
  try { pods = require('../connectivity/airpods').batteries(); } catch { /* none */ }
  const podNames = new Set(pods.length ? [...require('../connectivity/airpods').names()] : []);
  return [...list.filter((b) => !podNames.has(b.name)), ...pods, ...phones];
}
// UPower's device kinds (UpDeviceKind), by number, named as `upower -i` names them
const UPOWER_KINDS = ['unknown', 'line-power', 'battery', 'ups', 'monitor', 'mouse', 'keyboard', 'pda', 'phone', 'media-player', 'tablet', 'computer',
  'gaming-input', 'pen', 'touchpad', 'modem', 'network', 'headset', 'speakers', 'headphones', 'video', 'other-audio', 'remote-control', 'printer',
  'scanner', 'camera', 'wearable', 'toy', 'bluetooth-generic'];
async function upowerBatteries() {
  const bus = require('./sysbus');
  if (!bus.available()) return [];
  const UP = 'org.freedesktop.UPower';
  const [paths] = await bus.call(UP, '/org/freedesktop/UPower', UP, 'EnumerateDevices');
  const out = [];
  for (const p of paths || []) {
    const d = await bus.props(UP, p, `${UP}.Device`).catch(() => null);
    if (!d || d.Type === 1 || !d.IsPresent || !Number.isFinite(d.Percentage)) continue;
    const kind = UPOWER_KINDS[d.Type] || 'device';
    const computer = d.PowerSupply && kind === 'battery';
    // State: 1 charging, 4 fully charged
    out.push({ name: computer ? 'This Computer' : d.Model || kind, kind: computer ? 'computer' : kind, percent: Math.round(d.Percentage), charging: d.State === 1 || d.State === 4 });
  }
  return out;
}
async function localBatteries() {
  const out = [];
  if (which('upower')) {
    const paths = (await run('upower', ['-e'])).out.split('\n').map((l) => l.trim()).filter((l) => l && !/DisplayDevice|line_power/.test(l));
    for (const p of paths) {
      const t = (await run('upower', ['-i', p])).out;
      const get = (k) => (t.match(new RegExp('^\\s*' + k + ':\\s*(.+)$', 'm')) || [])[1]?.trim();
      const pct = parseFloat(get('percentage'));
      if (!Number.isFinite(pct) || get('present') === 'no') continue;
      const kind = (t.match(/^ {2}([a-z-]+)\s*$/m) || [])[1] || 'device';
      const computer = get('power supply') === 'yes' && kind === 'battery';
      out.push({ name: computer ? 'This Computer' : get('model') || kind, kind: computer ? 'computer' : kind, percent: Math.round(pct), charging: /^(charging|fully-charged)$/.test(get('state') || '') });
    }
    if (out.length) return out.sort((a, b) => (b.kind === 'computer') - (a.kind === 'computer'));
  } else {
    // no upower command (FreeTNU has UPower only as a D-Bus service): ask the service itself, the same way
    const viaBus = await upowerBatteries().catch(() => []);
    if (viaBus.length) return viaBus.sort((a, b) => (b.kind === 'computer') - (a.kind === 'computer'));
  }
  const base = '/sys/class/power_supply';
  let list = [];
  try { list = fs.readdirSync(base); } catch { return out; }
  for (const d of list) {
    if (readFile(path.join(base, d, 'type')) !== 'Battery') continue;
    const cap = Number(readFile(path.join(base, d, 'capacity')));
    if (!Number.isFinite(cap)) continue;
    const device = readFile(path.join(base, d, 'scope')) === 'Device';
    const st = readFile(path.join(base, d, 'status')) || '';
    out.push({ name: device ? readFile(path.join(base, d, 'model_name')) || d : 'This Computer', kind: device ? 'device' : 'computer', percent: cap, charging: /^(charging|full)$/i.test(st) });
  }
  return out.sort((a, b) => (b.kind === 'computer') - (a.kind === 'computer'));
}

async function volume() {
  if (which('wpctl')) {
    const r = await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']);
    const m = r.out.match(/Volume:\s*([\d.]+)/);
    if (m) return { level: Math.round(parseFloat(m[1]) * 100), muted: /MUTED/.test(r.out) };
  }
  if (which('pactl')) {
    const r = await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
    const m = r.out.match(/(\d+)%/);
    const mu = await run('pactl', ['get-sink-mute', '@DEFAULT_SINK@']);
    if (m) return { level: Number(m[1]), muted: /yes/.test(mu.out) };
  }
  return null;
}

async function brightness() {
  if (!which('brightnessctl')) return null;
  // only real backlights count (brightnessctl also lists LEDs such as keyboard or network lights)
  const r = await run('brightnessctl', ['-l', '-m', '-c', 'backlight']);
  const line = r.out.split('\n').find((l) => l.split(',')[1] === 'backlight');
  const pct = line && line.split(',')[3];
  return pct ? Number(pct.replace('%', '')) : null;
}

// A cable plugged in and up, read from the kernel: works without NetworkManager too (dhcpcd, systemd-networkd, connman…).
// Physical interfaces only (they have a device link: not lo, docker0, bridges, VPN tunnels), and not Wi-Fi cards.
function wiredUp() {
  try {
    return fs.readdirSync('/sys/class/net').some((n) => {
      const d = `/sys/class/net/${n}`;
      if (!fs.existsSync(`${d}/device`) || fs.existsSync(`${d}/wireless`) || fs.existsSync(`${d}/phy80211`)) return false;
      const read = (f) => { try { return fs.readFileSync(`${d}/${f}`, 'utf8').trim(); } catch { return ''; } };
      return read('type') === '1' && read('carrier') === '1' && read('operstate') === 'up';
    });
  } catch { return false; }
}

async function wifi() {
  const wired = wiredUp();
  if (!which('nmcli')) return wired ? { enabled: false, ssid: null, wired } : null;
  const radio = await run('nmcli', ['-t', 'radio', 'wifi']);
  const enabled = radio.out.trim() === 'enabled';
  const con = await run('nmcli', ['-t', '-f', 'TYPE,STATE,CONNECTION', 'device']);
  let ssid = null, nmWired = false;
  for (const line of con.out.split('\n')) {
    const [type, state, ...name] = line.split(':');
    // "connected (externally)" too: an interface NetworkManager sees but something else set up
    if (state?.startsWith('connected') && type === 'wifi') ssid = name.join(':');
    if (state?.startsWith('connected') && type === 'ethernet') nmWired = true;
  }
  return { enabled, ssid, wired: wired || nmWired };
}

async function wifiList() {
  if (!which('nmcli')) return [];
  const r = await run('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list'], { timeout: 8000 });
  const nets = new Map();
  for (const line of r.out.split('\n')) {
    if (!line) continue;
    const parts = line.split(/(?<!\\):/);
    const [inuse, ssid, signal, security] = parts.map((s) => (s || '').replace(/\\:/g, ':'));
    if (!ssid) continue;
    const prev = nets.get(ssid);
    if (!prev || Number(signal) > prev.signal) nets.set(ssid, { ssid, signal: Number(signal), secure: !!security && security !== '--', active: inuse === '*' || (prev && prev.active) });
  }
  return [...nets.values()].sort((a, b) => b.active - a.active || b.signal - a.signal);
}

async function bluetooth() {
  // BlueZ over D-Bus (main/connectivity/bluetooth.js); bluetoothctl only if that isn't reachable
  const st = await require('../connectivity/bluetooth').state().catch(() => null);
  if (st?.available) return { powered: st.powered, connected: st.devices.filter((d) => d.connected).map((d) => d.name) };
  if (!which('bluetoothctl')) return null;
  const r = await run('bluetoothctl', ['show'], { timeout: 2500 });
  if (!r.out.trim()) return null;
  return { powered: /Powered:\s*yes/.test(r.out) };
}

async function media() {
  // straight over D-Bus (no playerctl needed); playerctl only if the bus isn't reachable
  const mpris = require('../apps/media');
  if (mpris.available()) return mpris.current();
  if (!which('playerctl')) return null;
  const r = await run('playerctl', ['metadata', '--format', '{{status}}\t{{title}}\t{{artist}}\t{{mpris:artUrl}}\t{{playerName}}']);
  if (!r.ok || !r.out.trim()) return null;
  const [status, title, artist, art, player] = r.out.trim().split('\t');
  return { status, title, artist, art, player };
}

let lastCpu = null;
function cpuUsage() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  let pct = 0;
  if (lastCpu) {
    const di = idle - lastCpu.idle, dt = total - lastCpu.total;
    pct = dt > 0 ? Math.max(0, Math.min(100, 100 * (1 - di / dt))) : 0;
  }
  lastCpu = { idle, total };
  return pct;
}

function osName() {
  const t = readFile('/etc/os-release') || '';
  const m = t.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
  return m ? m[1] : 'Linux';
}

/**
 * Is this the live system on an installer disc/USB (Lumen's ISO, or any archiso-based one) rather than an installed
 * system? Then things meant for a fresh install — the Setup Assistant — stay away: the live system is only there to
 * install the OS. Any one of these is enough; the reasons are kept so it's clear why.
 * Lumen's installer removes every Lumen-specific marker below from the installed copy (backend/lumen-install), so
 * none of them can linger after installing. LIQUID_LIVE=1 / LIQUID_LIVE=0 overrides it all (other distributions,
 * testing).
 */
let liveCache = null;
function liveSession() {
  if (process.env.LIQUID_LIVE === '1') return { live: true, reasons: ['LIQUID_LIVE=1'] };
  if (process.env.LIQUID_LIVE === '0') return { live: false, reasons: [] };
  if (liveCache) return liveCache;
  const reasons = [];
  const cmdline = readFile('/proc/cmdline') || '';
  // archiso (Lumen's ISO, Arch's own, EndeavourOS, CachyOS…): its boot mount, and its kernel options
  if (fs.existsSync('/run/archiso')) reasons.push('/run/archiso');
  const m = cmdline.match(/\b(archisobasedir|archisolabel|archisodevice|archisosearchuuid|boot=live|rd\.live\.image|boot=casper)\b/);
  if (m) reasons.push('kernel option ' + m[1]);
  // the root filesystem is the image's copy-on-write overlay (archiso's "airootfs", other live systems' overlays)
  const mounts = readFile('/proc/mounts') || '';
  const root = mounts.split('\n').find((l) => l.split(' ')[1] === '/');
  if (root && /^(airootfs|overlay|aufs|LiveOS_rootfs)\s/.test(root) && /(airootfs|cowspace|\/run\/archiso|LiveOS|casper)/.test(mounts)) reasons.push('live root filesystem');
  // Lumen's live-only pieces (removed by its installer)
  for (const f of ['/usr/local/bin/lumen-live-session', '/usr/local/bin/lumen-live-setup', '/etc/systemd/system/lumen-live-setup.service']) if (fs.existsSync(f)) reasons.push(f);
  // the live user Lumen's ISO logs in ("lumen", "Lumen Live"; deleted by the installer)
  try {
    const me = os.userInfo().username;
    const pw = (readFile('/etc/passwd') || '').split('\n').find((l) => l.startsWith(me + ':'));
    if (pw && /^Lumen Live\b/.test(pw.split(':')[4] || '')) reasons.push('the live user');
  } catch { /* no passwd */ }
  liveCache = { live: reasons.length > 0, reasons };
  if (liveCache.live) console.log('[LiquidDesktop] live session (installer image):', reasons.join(', '));
  return liveCache;
}

// How the screen is drawn, for the software-rendering notice: no GPU (main/main.js), which distribution, and
// whether this is a live session from the installer image rather than an installed system
function rendering() {
  const osRel = readFile('/etc/os-release') || '';
  const id = (osRel.match(/^ID="?([^"\n]+)"?/m) || [])[1] || '';
  // nested: a test session in a window (tools/nested.sh), software because it was asked for there, not because
  // drivers are missing
  return { software: process.env.LIQUID_SOFTWARE_RENDERING === '1', nested: process.env.LIQUID_NESTED_SOFTWARE === '1', osId: id.toLowerCase(), live: liveSession().live };
}

// Settings › Developer › Rendering: Automatic / Hardware / Software, saved per user in
// ~/.config/LiquidDesktop/rendering and applied at the next login by session/liquid-desktop-session.
const RENDER_CHOICES = ['auto', 'hardware', 'software'];
const renderingFile = () => path.join(process.env.LIQUID_PROFILE || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'LiquidDesktop'), 'rendering');
async function renderingInfo() {
  let choice = 'auto';
  try { const c = fs.readFileSync(renderingFile(), 'utf8').trim(); if (RENDER_CHOICES.includes(c)) choice = c; } catch { /* not chosen */ }
  // what draws the screen now (this login): glxinfo with this session's settings ("llvmpipe" = software)
  const glx = (await run('sh', ['-c', 'glxinfo -B 2>/dev/null | grep -i "renderer string"'])).out;
  const renderer = (glx.match(/renderer string:\s*(.+)/i) || [])[1]?.replace(/\s*\((?:LLVM [^)]*|0x[^)]*)\)/g, '').trim() || null;
  const env = readFile('/etc/environment') || '';
  return {
    choice,
    software: process.env.LIQUID_SOFTWARE_RENDERING === '1',
    renderer, rendererSoftware: renderer ? /llvmpipe|softpipe|swrast|software/i.test(renderer) : null,
    systemSoftware: /^\s*(export\s+)?(LIQUID_SOFTWARE_RENDERING|LIBGL_ALWAYS_SOFTWARE)\s*=\s*"?1"?/m.test(env),
    lumenGraphics: fs.existsSync('/usr/bin/lumen-graphics'),
    // for Settings › Developer › Performance: the screens' refresh rates and how the compositor was started
    refresh: (() => {
      const c = require('../session/compositor').get();
      if (c) return c.outputs.filter((o) => o.enabled).map((o) => Math.round(o.refresh || 0));
      try { return require('electron').screen.getAllDisplays().map((d) => Math.round(d.displayFrequency || 0)); } catch { return []; }
    })(),
    picomArgs: process.env.LIQUID_COMPOSITOR_ARGS || '',
  };
}
function setRendering(choice) {
  if (!RENDER_CHOICES.includes(choice)) throw new Error('Unknown rendering choice');
  fs.mkdirSync(path.dirname(renderingFile()), { recursive: true });
  if (choice === 'auto') fs.rmSync(renderingFile(), { force: true }); else fs.writeFileSync(renderingFile(), choice + '\n');
  return true;
}

// Settings › Displays › Interface size: how big LiquidDesktop (and app text) is drawn, in percent. Saved in
// ~/.config/LiquidDesktop/ui-scale and applied at the next login: main/main.js scales LiquidDesktop with it,
// session/liquid-desktop-session sets the X DPI from it for other apps.
const uiScaleFile = () => path.join(process.env.LIQUID_PROFILE || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'LiquidDesktop'), 'ui-scale');
function uiScale() {
  let saved = 100;
  try { const v = parseInt(fs.readFileSync(uiScaleFile(), 'utf8'), 10); if (v >= 75 && v <= 300) saved = v; } catch { /* not set */ }
  const { screen } = require('electron');
  return { saved, current: Math.round((screen.getPrimaryDisplay().scaleFactor || 1) * 100) };
}
function setUiScale(pct) {
  const v = Math.round(Number(pct));
  if (!(v >= 75 && v <= 300)) throw new Error('Interface size must be between 75% and 300%');
  fs.mkdirSync(path.dirname(uiScaleFile()), { recursive: true });
  if (v === 100) fs.rmSync(uiScaleFile(), { force: true }); else fs.writeFileSync(uiScaleFile(), v + '\n');
  return uiScale();
}

/* ------------------------------------------------------------------ terminals */

const ptys = new Map();
let ptySeq = 1;

function createPty(sender, { cols = 80, rows = 24, cwd, shell, login, env: extraEnv } = {}) {
  const id = ptySeq++;
  const script = path.join(__dirname, '..', 'helpers', 'ptybridge.py');
  const env = { ...launchEnv(), ...(extraEnv || {}) };
  if (shell && fs.existsSync(shell)) env.SHELL = shell;
  if (login) env.LIQUID_LOGIN_SHELL = '1';
  const child = spawn('python3', ['-I', script, String(cols), String(rows), cwd && fs.existsSync(cwd) ? cwd : HOME], {
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env,
  });
  child.on('error', (err) => { if (!sender.isDestroyed()) sender.send('pty:data', id, `\r\nCould not start the terminal: ${err.message}\r\n(python3 is required)\r\n`); });
  ptys.set(id, child);
  const send = (ch, ...a) => { if (!sender.isDestroyed()) sender.send(ch, ...a); };
  child.stdout.on('data', (d) => send('pty:data', id, d.toString('utf8')));
  child.stderr.on('data', (d) => send('pty:data', id, d.toString('utf8')));
  child.on('exit', () => { ptys.delete(id); send('pty:exit', id); });
  return id;
}

/* ------------------------------------------------------------------ Users & Accounts */
// Your account: picture and full name through AccountsService (what login screens such as SDDM read; a
// user may change their own without a password), plus ~/.face for older greeters; password via passwd(1).
const ACC = () => `/org/freedesktop/Accounts/User${os.userInfo().uid}`;
async function accountInfo() {
  const me = os.userInfo();
  const pw = (await run('getent', ['passwd', me.username])).out.split(':');
  const groups = (await run('id', ['-Gn'])).out.trim().split(/\s+/).filter(Boolean);
  let realName = '', icon = '';
  if (which('busctl')) {
    const r = await run('busctl', ['get-property', 'org.freedesktop.Accounts', ACC(), 'org.freedesktop.Accounts.User', 'RealName', 'IconFile']);
    const v = [...r.out.matchAll(/^s "(.*)"$/gm)].map((m) => m[1]);
    realName = v[0] || ''; icon = v[1] || '';
  }
  realName = realName || pw[4]?.split(',')[0] || '';
  let avatar = null;
  for (const f of [icon, path.join(HOME, '.face.icon'), path.join(HOME, '.face')].filter(Boolean)) {
    try { const b = fs.readFileSync(f); if (b.length) { avatar = 'data:image/png;base64,' + b.toString('base64'); break; } } catch { /* not readable */ }
  }
  return { user: me.username, uid: me.uid, fullName: realName || me.username, home: me.homedir, shell: me.shell || pw[6]?.trim(), groups,
    admin: groups.some((g) => ['wheel', 'sudo', 'admin'].includes(g)), avatar, accountsService: which('busctl') ? true : false };
}
async function setRealName(name) {
  name = String(name || '').trim().slice(0, 120);
  if (!which('busctl')) throw new Error('AccountsService isn’t available');
  const r = await run('busctl', ['call', 'org.freedesktop.Accounts', ACC(), 'org.freedesktop.Accounts.User', 'SetRealName', 's', name]);
  if (!r.ok) throw new Error(r.err.trim() || 'Couldn’t change the name');
  return true;
}
async function setAvatar(dataUrl) {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(String(dataUrl));
  if (!m) throw new Error('Not an image');
  const buf = Buffer.from(m[2], 'base64');
  const face = path.join(HOME, '.face');
  fs.writeFileSync(face, buf); fs.writeFileSync(face + '.icon', buf);
  if (which('busctl')) await run('busctl', ['call', 'org.freedesktop.Accounts', ACC(), 'org.freedesktop.Accounts.User', 'SetIconFile', 's', face]);
  return true;
}
function changePassword(current, next) {
  // passwd only talks to a terminal: run it in one (script) and answer its three prompts
  return new Promise((resolve) => {
    if (!which('passwd') || !which('script')) return resolve({ ok: false, error: 'passwd isn’t available' });
    const c = spawn('script', ['-qfec', 'passwd', '/dev/null'], { env: { ...process.env, LC_ALL: 'C' } });
    let out = '', step = 0;
    const answer = () => {
      const t = out.toLowerCase();
      const want = (t.match(/(current|old|new|retype|again)[^:]*password[^:]*:\s*$|password:\s*$/) || [])[0];
      if (!want) return;
      out = '';
      c.stdin.write((step === 0 ? current : next) + '\n');
      step++;
    };
    c.stdout.on('data', (d) => { out += d.toString(); answer(); });
    const timer = setTimeout(() => c.kill(), 20000);
    c.on('exit', (code) => {
      clearTimeout(timer);
      const msg = out.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter((l) => l && !/password:?$/i.test(l)).pop() || '';
      resolve(code === 0 ? { ok: true } : { ok: false, error: step <= 1 || /authentication token manipulation|authentication failure/i.test(msg) ? 'The current password is incorrect.' : msg.replace(/^passwd:\s*/, '') || 'The password wasn’t changed.' });
    });
  });
}

/* ------------------------------------------------------------------ Activity Monitor */
// Live numbers from /proc, sampled between calls: per-process CPU % (of the whole CPU, like btop), memory,
// threads, disk I/O, plus system CPU/memory/swap and disk and network throughput.
const PAGE = 4096, HZ = 100;
let prevSample = null;
const uidNames = (() => { let m = null; return () => { if (m) return m; m = new Map(); for (const l of (readFile('/etc/passwd') || '').split('\n')) { const f = l.split(':'); if (f.length > 2) m.set(Number(f[2]), f[0]); } return m; }; })();
function cpuTimes() {
  const f = (readFile('/proc/stat') || '').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
  return { user: user + nice, system: system + irq + softirq, idle: idle + iowait, total: user + nice + system + idle + iowait + irq + softirq + steal };
}
function diskBytes() {
  let r = 0, w = 0;
  for (const l of (readFile('/proc/diskstats') || '').split('\n')) {
    const f = l.trim().split(/\s+/);
    if (f.length < 10 || !/^(sd[a-z]+|nvme\d+n\d+|vd[a-z]+|xvd[a-z]+|mmcblk\d+|hd[a-z]+)$/.test(f[2])) continue;
    r += Number(f[5]) * 512; w += Number(f[9]) * 512;
  }
  return { r, w };
}
function netBytes() {
  const ifs = {};
  for (const l of (readFile('/proc/net/dev') || '').split('\n').slice(2)) {
    const [name, rest] = l.split(':'); if (!rest) continue;
    const n = name.trim(); if (n === 'lo') continue;
    const f = rest.trim().split(/\s+/).map(Number);
    ifs[n] = { rx: f[0], tx: f[8], rxp: f[1], txp: f[9] };
  }
  return ifs;
}
// Several things ask at once (Activity Monitor, the CPU widgets, custom widgets). They all share one sample:
// measuring again a few milliseconds after someone else did would divide by an almost-empty interval and turn a
// single clock tick into a big percentage. So: at most one fresh sample per ~second, everyone gets that one.
let lastStats = null;
function procStats() {
  if (lastStats && prevSample && Date.now() - prevSample.t < 900) return lastStats;
  return (lastStats = sampleStats());
}
function sampleStats() {
  const now = Date.now(), cpu = cpuTimes(), cores = os.cpus().length || 1;
  const prev = prevSample, dt = prev ? Math.max(0.2, (now - prev.t) / 1000) : 1;
  const dTotal = prev ? Math.max(1, cpu.total - prev.cpu.total) : 1;
  const names = uidNames(), me = os.userInfo().uid;
  const procs = [], seen = new Map();
  let threads = 0;
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    const pid = Number(d);
    try {
      const raw = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const close = raw.lastIndexOf(')');
      let name = raw.slice(raw.indexOf('(') + 1, close);
      const f = raw.slice(close + 2).split(' ');
      const ticks = Number(f[11]) + Number(f[12]), nth = Number(f[17]), rss = Number(f[21]) * PAGE;
      if (name.length >= 15) { try { const c = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0')[0]; if (c) name = c.split('/').pop(); } catch { /* gone */ } }
      let uid = -1; try { uid = fs.statSync(`/proc/${d}`).uid; } catch { /* gone */ }
      let io = null;
      if (uid === me) { try { const t = fs.readFileSync(`/proc/${d}/io`, 'utf8'); io = { r: Number(t.match(/read_bytes:\s*(\d+)/)?.[1] || 0), w: Number(t.match(/write_bytes:\s*(\d+)/)?.[1] || 0) }; } catch { /* not allowed */ } }
      const p0 = prev?.procs.get(pid);
      // share of the whole CPU (like btop), so the processes add up to the overall CPU figure
      const cpuPct = p0 ? Math.min(100, Math.max(0, ((ticks - p0.ticks) / dTotal) * 100)) : 0;
      seen.set(pid, { ticks, io });
      threads += nth;
      procs.push({ pid, name, user: names.get(uid) || String(uid), mine: uid === me, cpu: Math.round(cpuPct * 10) / 10, cpuTime: ticks / HZ, threads: nth, rss, ppid: Number(f[1]), state: f[0],
        ioR: io && p0?.io ? Math.max(0, (io.r - p0.io.r) / dt) : 0, ioW: io && p0?.io ? Math.max(0, (io.w - p0.io.w) / dt) : 0, ioTotalR: io?.r || 0, ioTotalW: io?.w || 0 });
    } catch { /* process exited while we looked */ }
  }
  const mi = readFile('/proc/meminfo') || '', kb = (k) => Number(mi.match(new RegExp('^' + k + ':\\s+(\\d+)', 'm'))?.[1] || 0) * 1024;
  const disk = diskBytes(), net = netBytes();
  const rate = (a, b) => (prev ? Math.max(0, (a - b) / dt) : 0);
  const netTot = Object.values(net).reduce((t, x) => ({ rx: t.rx + x.rx, tx: t.tx + x.tx }), { rx: 0, tx: 0 });
  const prevNetTot = prev ? Object.values(prev.net).reduce((t, x) => ({ rx: t.rx + x.rx, tx: t.tx + x.tx }), { rx: 0, tx: 0 }) : netTot;
  const out = {
    cores, procs, threads, uptime: os.uptime(), load: os.loadavg(), battery: battery(),
    cpu: prev ? 100 * (1 - (cpu.idle - prev.cpu.idle) / dTotal) : cpuUsage(),
    cpuUser: prev ? (100 * (cpu.user - prev.cpu.user)) / dTotal : 0, cpuSystem: prev ? (100 * (cpu.system - prev.cpu.system)) / dTotal : 0,
    memTotal: kb('MemTotal') || os.totalmem(), memFree: kb('MemAvailable') || os.freemem(), memCached: kb('Cached') + kb('Buffers'), swapTotal: kb('SwapTotal'), swapUsed: kb('SwapTotal') - kb('SwapFree'),
    diskR: rate(disk.r, prev?.disk.r ?? disk.r), diskW: rate(disk.w, prev?.disk.w ?? disk.w), diskTotalR: disk.r, diskTotalW: disk.w,
    netRx: rate(netTot.rx, prevNetTot.rx), netTx: rate(netTot.tx, prevNetTot.tx), netTotalRx: netTot.rx, netTotalTx: netTot.tx,
    ifaces: Object.entries(net).map(([name, x]) => ({ name, rx: x.rx, tx: x.tx, rxRate: rate(x.rx, prev?.net[name]?.rx ?? x.rx), txRate: rate(x.tx, prev?.net[name]?.tx ?? x.tx) })),
  };
  prevSample = { t: now, cpu, procs: seen, disk, net };
  return out;
}

/* ------------------------------------------------------------------ graphics card */
// The GPU that actually draws the desktop: on laptops with two GPUs (or a dock / capture card) the first
// lspci entry is often the wrong one. Tries, in order: the OpenGL renderer (glxinfo), the device Chromium
// says is active, the card the firmware booted on (boot_vga), then the first display controller.
let gpuCache = null;
function prettyPci(line) {
  // "Advanced Micro Devices, Inc. [AMD/ATI] Navi 33 [Radeon RX 7600/7600 XT/…]" → "AMD Radeon RX 7600"
  const desc = line.replace(/^.*?(VGA compatible controller|3D controller|Display controller)[^:]*:\s*/i, '').replace(/\s*\[[0-9a-f]{4}:[0-9a-f]{4}\].*$/i, '').replace(/\s*\(rev .*\)$/, '');
  const vendor = /nvidia/i.test(desc) ? 'NVIDIA' : /advanced micro|amd|ati\b/i.test(desc) ? 'AMD' : /intel/i.test(desc) ? 'Intel' : desc.split(/[\s,]/)[0];
  const br = [...desc.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]).filter((b) => !/^(AMD\/ATI|AMD|NVIDIA|Intel)$/i.test(b)).pop();
  const model = br ? br.split('/')[0].trim() : desc.replace(/^.*?(Corporation|Inc\.|Ltd\.?)\s*/i, '').replace(/\[[^\]]*\]\s*/g, '').trim();
  return (model.toLowerCase().startsWith(vendor.toLowerCase()) ? model : `${vendor} ${model}`).trim();
}
async function gpuName() {
  if (gpuCache) return gpuCache;
  const glx = (await run('sh', ['-c', 'glxinfo -B 2>/dev/null | grep -i "renderer string"'])).out;
  const m = glx.match(/renderer string:\s*(.+)/i);
  if (m && !/llvmpipe|softpipe|swrast/i.test(m[1])) return (gpuCache = m[1].replace(/\s*\(.*$/, '').trim());
  const pci = (await run('sh', ['-c', "lspci -nn 2>/dev/null | grep -iE 'vga|3d controller|display controller'"])).out.split('\n').filter(Boolean);
  if (!pci.length) return '';
  const byId = (v, d) => pci.find((l) => l.toLowerCase().includes(`[${v}:${d}]`));
  const hex = (n) => Number(n).toString(16).padStart(4, '0');
  try {
    const info = await app.getGPUInfo('basic');
    const act = (info.gpuDevice || []).find((g) => g.active) || null;
    const l = act && byId(hex(act.vendorId), hex(act.deviceId));
    if (l) return (gpuCache = prettyPci(l));
  } catch { /* GPU info unavailable */ }
  for (const c of (() => { try { return fs.readdirSync('/sys/class/drm').filter((x) => /^card\d+$/.test(x)); } catch { return []; } })()) {
    try {
      if (fs.readFileSync(`/sys/class/drm/${c}/device/boot_vga`, 'utf8').trim() !== '1') continue;
      const v = fs.readFileSync(`/sys/class/drm/${c}/device/vendor`, 'utf8').trim().replace(/^0x/, '');
      const d = fs.readFileSync(`/sys/class/drm/${c}/device/device`, 'utf8').trim().replace(/^0x/, '');
      const l = byId(v, d);
      if (l) return (gpuCache = prettyPci(l));
    } catch { /* no boot_vga */ }
  }
  return (gpuCache = prettyPci(pci[0]));
}

/* ------------------------------------------------------------------ registration */

/* ------------------------------------------------------------------ the lock screen's password check */
// Linux-PAM's unix_chkpwd checks the password of the user running it: it's setuid root so it can read /etc/shadow.
// Looked for by hand, not only on PATH: it's in /usr/sbin or /sbin on most systems, and a session's PATH often has
// neither (the check was then skipped, as if there were no password to check). A copy that isn't setuid root can't
// read the passwords and answers "wrong password" to every one, so the setuid copy wins wherever it is.
function chkpwdHelper() {
  let plain = null;
  for (const d of [...(process.env.PATH || '').split(':'), '/usr/sbin', '/sbin', '/usr/bin', '/bin', '/usr/libexec']) {
    if (!d) continue;
    const p = path.join(d, 'unix_chkpwd');
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      if (st.uid === 0 && (st.mode & 0o4000)) return { path: p, setuid: true };
      plain ||= p;
    } catch { /* not there */ }
  }
  return plain ? { path: plain, setuid: false } : null;
}
const PAM_AUTH_ERR = 7, PAM_AUTHINFO_UNAVAIL = 9;   // unix_chkpwd's answers: a wrong password, no access to the passwords
/**
 * { ok: true } for the right password; { ok: false } for a wrong one; { ok: false, error } when it couldn't be
 * checked at all (the lock screen says why instead of "Incorrect password"). No helper on the system: no check
 * ({ ok: true, unsupported: true }), as before.
 */
function checkPassword(password) {
  const helper = chkpwdHelper();
  if (!helper) return Promise.resolve({ ok: true, unsupported: true });
  let user = '';
  try { user = os.userInfo().username; } catch (err) {
    console.error('[lock] os.userInfo() failed (getpwuid for uid', process.getuid(), '):', err.message);
    user = process.env.USER || process.env.LOGNAME || '';
  }
  if (!user) return Promise.resolve({ ok: false, error: `can’t find the name of user ${process.getuid()} (getpwuid failed)` });
  const fail = (error) => { console.error('[lock] password check:', error); return { ok: false, error }; };
  return new Promise((resolve) => {
    let c;
    try {
      // (directly, not through cleanspawn's bash: it exits at once, so there are no descriptors to tidy up, and its
      // answer must not depend on a shell)
      c = require('./cleanspawn').direct(() => spawn(helper.path, [user, 'nullok'], { stdio: ['pipe', 'ignore', 'ignore'] }));
    } catch (err) { resolve(fail(`${helper.path} couldn’t be started: ${err.message}`)); return; }
    c.on('error', (err) => resolve(err.code === 'ENOENT' ? { ok: true, unsupported: true } : fail(`${helper.path} couldn’t be started: ${err.message}`)));
    c.on('exit', (code, signal) => {
      if (code === 0) return resolve({ ok: true });
      if (code === PAM_AUTH_ERR) {
        if (!helper.setuid && process.getuid() !== 0) return resolve(fail(`${helper.path} isn’t setuid root, so it can’t read the password database`));
        return resolve({ ok: false });
      }
      // 9 (PAM_AUTHINFO_UNAVAIL): it couldn't read the passwords — a copy that isn't setuid root does that
      if (code === PAM_AUTHINFO_UNAVAIL) return resolve(fail(`${helper.path} can’t read the password database${helper.setuid ? '' : ' (it isn’t setuid root)'}`));
      resolve(fail(signal ? `${helper.path} was stopped (${signal})` : `${helper.path} answered ${code}`));
    });
    c.stdin.on('error', () => { /* it ended before reading: its exit code says why */ });
    c.stdin.end(Buffer.concat([Buffer.from(String(password)), Buffer.from([0])]));
  });
}

function register({ getWindow, mode }) {
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...args) => {
    try { return await fn(...args); } catch (err) { return { __error: String(err && err.message || err) }; }
  });

  h('sys:info', async () => ({
    mode, version: require('../../package.json').version, user: os.userInfo().username, fullName: (await run('getent', ['passwd', os.userInfo().username])).out.split(':')[4]?.split(',')[0] || os.userInfo().username,
    host: os.hostname(), home: HOME, os: osName(), kernel: os.release(), arch: os.arch(),
    cpu: os.cpus()[0]?.model || 'CPU', cores: os.cpus().length, memory: os.totalmem(), uptime: os.uptime(),
    electron: process.versions.electron, chrome: process.versions.chrome, rendering: rendering(), live: liveSession(),
    gpu: await gpuName(),
  }));
  h('sys:status', async () => {
    const [vol, br, wf, bt] = await Promise.all([volume(), brightness(), wifi(), bluetooth()]);
    return { battery: battery(), volume: vol, brightness: br, wifi: wf, bluetooth: bt };
  });
  h('sys:media', media);
  h('sys:rendering', () => renderingInfo());
  h('sys:setRendering', (c) => setRendering(String(c)));
  h('sys:uiScale', () => uiScale());
  h('sys:batteries', () => batteries());
  h('sys:setUiScale', (v) => setUiScale(v));
  h('sys:mediaCmd', (cmd) => (require('../apps/media').available() ? require('../apps/media').command(cmd) : which('playerctl') && run('playerctl', [cmd])));
  h('sys:setVolume', async (v) => {
    v = Math.max(0, Math.min(100, Math.round(v)));
    if (which('wpctl')) return run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', `${v}%`]);
    if (which('pactl')) return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${v}%`]);
  });
  h('sys:setMute', (m) => which('wpctl') ? run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', m ? '1' : '0'])
    : which('pactl') && run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', m ? '1' : '0']));
  h('sys:setBrightness', (v) => which('brightnessctl') && run('brightnessctl', ['-c', 'backlight', 'set', `${Math.max(1, Math.min(100, Math.round(v)))}%`]));
  h('sys:wifiPower', (on) => which('nmcli') && run('nmcli', ['radio', 'wifi', on ? 'on' : 'off']));
  h('sys:wifiList', wifiList);
  h('sys:wifiConnect', (ssid, password) => which('nmcli') &&
    run('nmcli', password ? ['device', 'wifi', 'connect', ssid, 'password', password] : ['device', 'wifi', 'connect', ssid], { timeout: 30000 }));
  h('sys:airplane', (on) => which('nmcli') && run('nmcli', ['radio', 'all', on ? 'off' : 'on']));
  h('sys:bluetoothPower', async (on) => (await require('../connectivity/bluetooth').power(on).catch(() => false)) || (which('bluetoothctl') && run('bluetoothctl', ['power', on ? 'on' : 'off'])));
  h('sys:stats', async () => procStats());
  h('sys:account', accountInfo);
  h('sys:setRealName', setRealName);
  h('sys:setAvatar', setAvatar);
  h('sys:changePassword', changePassword);
  h('sys:kill', (pid, force) => { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); return true; });
  h('sys:checkPassword', (password) => checkPassword(password));
  h('sys:power', async (action) => {
    if (mode !== 'session') {
      // Windowed (testing) mode never touches the real machine's power state.
      if (action === 'restart') { app.relaunch(); app.exit(0); }
      if (action === 'shutdown' || action === 'logout') app.quit();
      return { simulated: true };
    }
    if (action === 'logout') return app.quit();
    const map = { shutdown: 'poweroff', restart: 'reboot', suspend: 'suspend' };
    if (map[action]) return run('systemctl', [map[action]]);
  });
  // the whole screen as an image (session: every monitor's pixels; testing window: just this window)
  // Every monitor, put together as they're arranged (one picture of the whole screen), at the sharpest monitor's
  // scale (`scale`: picture pixels per layout point). Also says where each monitor is in it, so the screenshot tool
  // can show/crop the part of the monitor it's on.
  const captureLayout = async () => {
    if (mode !== 'session') {
      const img = await getWindow().webContents.capturePage(), s = img.getSize();
      return { img, monitors: [{ x: 0, y: 0, w: s.width, h: s.height, primary: true }] };
    }
    const C = require('../session/compositor').get();
    if (C) return captureOutputs(C);
    const { desktopCapturer, screen, nativeImage } = require('electron');
    const pd = screen.getPrimaryDisplay();
    const mons = screen.getAllDisplays().map((d) => {
      const k = d.scaleFactor || 1;
      return { id: String(d.id), primary: d.id === pd.id, x: Math.round(d.bounds.x * k), y: Math.round(d.bounds.y * k), w: Math.round(d.bounds.width * k), h: Math.round(d.bounds.height * k) };
    });
    const big = Math.max(...mons.map((m) => Math.max(m.w, m.h)));
    const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: big, height: big } });
    // one source per monitor (matched by display id); one for the whole screen on some X servers
    const parts = [];
    for (const m of mons) {
      const s = srcs.find((x) => String(x.display_id) === m.id) || (mons.length === 1 ? srcs[0] : null);
      if (s && !s.thumbnail.isEmpty()) parts.push({ m, img: s.thumbnail });
    }
    if (!parts.length) {
      // one picture of the whole X screen (no per-monitor sources — e.g. the nested test session's monitors)
      const RW = Math.max(...mons.map((m) => m.x + m.w)), RH = Math.max(...mons.map((m) => m.y + m.h));
      const [s] = srcs.length === 1 ? await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: RW, height: RH } }) : srcs;
      if (!s) throw new Error('Nothing to capture');
      const sz = s.thumbnail.getSize();
      if (sz.width === RW && sz.height === RH) return { img: s.thumbnail, monitors: mons };
      return { img: s.thumbnail, monitors: [{ x: 0, y: 0, w: sz.width, h: sz.height, primary: true }] };
    }
    const W = Math.max(...parts.map((p) => p.m.x + p.m.w)), H = Math.max(...parts.map((p) => p.m.y + p.m.h));
    if (parts.length === 1 && parts[0].m.x === 0 && parts[0].m.y === 0) {
      const sz = parts[0].img.getSize();
      if (sz.width === W && sz.height === H) return { img: parts[0].img, monitors: mons };
    }
    // copy each monitor's pixels into place (BGRA rows; anything between monitors stays transparent)
    const out = Buffer.alloc(W * H * 4);
    for (const { m, img } of parts) {
      const im = img.getSize().width === m.w && img.getSize().height === m.h ? img : img.resize({ width: m.w, height: m.h, quality: 'best' });
      const bmp = im.toBitmap(), row = m.w * 4;
      for (let y = 0; y < m.h; y++) bmp.copy(out, ((m.y + y) * W + m.x) * 4, y * row, y * row + row);
    }
    return { img: nativeImage.createFromBitmap(out, { width: W, height: H }), monitors: mons };
  };
  // the compositor's pictures of its monitors (compositor/output.c: drawn as they are on screen)
  const captureOutputs = async (C) => {
    const { nativeImage } = require('electron');
    const mons = C.monitors();
    if (!mons.length) throw new Error('Nothing to capture');
    const S = Math.max(1, ...mons.map((m) => m.scale || 1));
    const pics = await Promise.all(mons.map((m) => C.capture('output', m.name)));
    const W = Math.round(Math.max(...mons.map((m) => m.x + m.w)) * S), H = Math.round(Math.max(...mons.map((m) => m.y + m.h)) * S);
    const placed = mons.map((m) => ({ id: m.name, primary: !!m.primary, x: Math.round(m.x * S), y: Math.round(m.y * S), w: Math.round(m.w * S), h: Math.round(m.h * S) }));
    if (mons.length === 1 && pics[0] && pics[0].w === W && pics[0].h === H) return { img: nativeImage.createFromBitmap(pics[0].data, { width: W, height: H }), monitors: placed, scale: S };
    // copy each monitor's pixels into place (BGRA rows; anything between monitors stays transparent)
    const out = Buffer.alloc(W * H * 4);
    pics.forEach((pic, i) => {
      if (!pic) return;
      const m = placed[i];
      let bmp = pic.data;
      if (pic.w !== m.w || pic.h !== m.h) bmp = nativeImage.createFromBitmap(pic.data, { width: pic.w, height: pic.h }).resize({ width: m.w, height: m.h, quality: 'best' }).toBitmap();
      const row = m.w * 4;
      for (let y = 0; y < m.h && m.y + y < H; y++) bmp.copy(out, ((m.y + y) * W + m.x) * 4, y * row, y * row + Math.min(row, (W - m.x) * 4));
    });
    return { img: nativeImage.createFromBitmap(out, { width: W, height: H }), monitors: placed, scale: S };
  };
  const captureScreen = async () => (await captureLayout()).img;
  // How bright the screen is in a rect (screen pixels), 0–1: what's behind a glass panel that's about to open, so
  // its text can be dark over a white window and light over a dark one. A small picture of that monitor: fast.
  h('sys:backdropLuma', async (rect) => {
    if (mode !== 'session' || !rect) return null;
    // in a session: the compositor's picture of that monitor, looked at every few pixels
    const C = require('../session/compositor').get();
    if (C) {
      const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      const mons = C.monitors();
      const m = mons.find((o) => cx >= o.x && cx < o.x + o.w && cy >= o.y && cy < o.y + o.h) || mons.find((o) => o.primary) || mons[0];
      const pic = m && await C.capture('output', m.name);
      if (!pic) return null;
      const sx = pic.w / m.w, sy = pic.h / m.h;
      const x0 = Math.max(0, Math.floor((rect.x - m.x) * sx)), y0 = Math.max(0, Math.floor((rect.y - m.y) * sy));
      const x1 = Math.min(pic.w, Math.ceil((rect.x + rect.w - m.x) * sx)), y1 = Math.min(pic.h, Math.ceil((rect.y + rect.h - m.y) * sy));
      const step = Math.max(1, Math.round(Math.min(x1 - x0, y1 - y0) / 120));
      let sum = 0, n = 0;
      for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
        const i = (y * pic.w + x) * 4;   // BGRA
        sum += (0.0722 * pic.data[i] + 0.7152 * pic.data[i + 1] + 0.2126 * pic.data[i + 2]) / 255; n++;
      }
      return n ? sum / n : null;
    }
    const { desktopCapturer, screen } = require('electron');
    const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    const d = screen.getAllDisplays().find((x) => { const k = x.scaleFactor || 1, b = x.bounds; return cx >= b.x * k && cx < (b.x + b.width) * k && cy >= b.y * k && cy < (b.y + b.height) * k; }) || screen.getPrimaryDisplay();
    const k = d.scaleFactor || 1, mw = d.bounds.width * k, mh = d.bounds.height * k, scale = 320 / mw;
    const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: Math.round(mh * scale) } });
    const src = srcs.find((s) => String(s.display_id) === String(d.id)) || (srcs.length === 1 ? srcs[0] : null);
    if (!src) return null;
    const img = src.thumbnail, sz = img.getSize(), bmp = img.toBitmap();
    const sx = sz.width / mw, sy = sz.height / mh;
    const x0 = Math.max(0, Math.floor((rect.x - d.bounds.x * k) * sx)), y0 = Math.max(0, Math.floor((rect.y - d.bounds.y * k) * sy));
    const x1 = Math.min(sz.width, Math.ceil((rect.x + rect.w - d.bounds.x * k) * sx)), y1 = Math.min(sz.height, Math.ceil((rect.y + rect.h - d.bounds.y * k) * sy));
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * sz.width + x) * 4;   // BGRA
      sum += (0.0722 * bmp[i] + 0.7152 * bmp[i + 1] + 0.2126 * bmp[i + 2]) / 255; n++;
    }
    return n ? sum / n : null;
  });
  // save and/or copy a screenshot, as set in Settings › General › Screenshots
  const saveShot = async (img, opts = {}) => {
    const { nativeImage } = require('electron');
    if (typeof img === 'string') img = nativeImage.createFromDataURL(img);
    let file = null;
    if (opts.copy !== false) clipboard.writeImage(img);
    if (opts.save !== false) {
      const dir = (opts.dir || '').replace(/^~(?=\/|$)/, HOME) || path.join(HOME, 'Pictures', 'Screenshots');
      await fsp.mkdir(dir, { recursive: true });
      const d = new Date(), pad = (n) => String(n).padStart(2, '0');
      file = path.join(dir, `Screenshot ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} at ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.png`);
      await fsp.writeFile(file, img.toPNG());
    }
    return { file, copied: opts.copy !== false };
  };
  h('sys:screenshot', async (opts) => (await saveShot(await captureScreen(), opts)).file);
  // (opts.layout: also where each monitor is in the picture)
  h('sys:capture', async (opts) => {
    const { img, monitors, scale } = await captureLayout();
    return opts?.layout ? { url: img.toDataURL(), monitors, scale: scale || 1 } : img.toDataURL();
  });
  h('sys:saveScreenshot', (dataUrl, opts) => saveShot(dataUrl, opts));

  h('fs:home', () => HOME);
  h('fs:list', listDir);
  h('fs:stat', async (p) => { const st = await fsp.stat(p); return { size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, isDir: st.isDirectory(), mode: st.mode }; });
  // Get Info: everything about a file, a folder's total size, and its permissions (main/core/fsops.js)
  h('fs:info', (p) => require('./fsops').info(String(p)));
  h('fs:dirSize', (p) => require('./fsops').dirSize(String(p)));
  h('fs:chmod', (p, mode) => require('./fsops').chmod(String(p), mode));
  h('fs:read', async (p) => { const st = await fsp.stat(p); if (st.size > 5 * 1024 * 1024) throw new Error('File too large'); return fsp.readFile(p, 'utf8'); });
  h('fs:write', (p, data) => fsp.writeFile(p, data, 'utf8').then(() => true));
  h('fs:mkdir', async (dir, name) => { const p = await uniquePath(dir, name || 'untitled folder'); await fsp.mkdir(p); return p; });
  h('fs:newFile', async (dir, name) => { const p = await uniquePath(dir, name || 'untitled.txt'); await fsp.writeFile(p, ''); return p; });
  // (tags in Files go along with a renamed or moved file: main/apps/finder.js)
  h('fs:rename', async (p, name) => { const dest = path.join(path.dirname(p), name); if (fs.existsSync(dest)) throw new Error('Name already in use'); await fsp.rename(p, dest); require('../apps/finder').moved(p, dest); return dest; });
  h('fs:move', async (p, dir) => { const dest = await uniquePath(dir, path.basename(p)); await fsp.rename(p, dest); require('../apps/finder').moved(p, dest); return dest; });
  h('fs:copy', async (p, dir) => { const dest = await uniquePath(dir, path.basename(p)); await fsp.cp(p, dest, { recursive: true }); return dest; });
  h('fs:trash', trash);
  h('fs:remove', async (p) => { if (!p || p === '/' || p === HOME) throw new Error('Refusing to delete ' + p); await fsp.rm(p, { recursive: true, force: true }); return true; });
  h('fs:emptyTrash', async () => {
    const t = path.join(HOME, '.local/share/Trash');
    for (const sub of ['files', 'info']) {
      const d = path.join(t, sub);
      for (const n of await fsp.readdir(d).catch(() => [])) await fsp.rm(path.join(d, n), { recursive: true, force: true });
    }
    return true;
  });
  h('fs:open', (p) => shell.openPath(p));
  h('fs:reveal', (p) => shell.showItemInFolder(p));
  h('fs:search', searchFiles);
  h('fs:exists', (p) => fs.existsSync(p));
  h('fs:places', () => {
    const xdg = {};
    const t = readFile(path.join(HOME, '.config/user-dirs.dirs')) || '';
    for (const m of t.matchAll(/XDG_(\w+)_DIR="([^"]+)"/g)) xdg[m[1]] = m[2].replace('$HOME', HOME);
    const pick = (k, d) => xdg[k] || path.join(HOME, d);
    return { home: HOME, desktop: pick('DESKTOP', 'Desktop'), documents: pick('DOCUMENTS', 'Documents'), downloads: pick('DOWNLOAD', 'Downloads'),
      pictures: pick('PICTURES', 'Pictures'), music: pick('MUSIC', 'Music'), videos: pick('VIDEOS', 'Videos'), trash: path.join(HOME, '.local/share/Trash/files') };
  });

  // custom widgets' data sources: public web addresses only (no local network), small, quick
  h('net:fetch', async (url) => {
    const u = new URL(String(url));
    if (!/^https?:$/.test(u.protocol)) throw new Error('Only web addresses');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (/^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(host)) throw new Error('Local addresses aren’t allowed');
    const { net } = require('electron');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await net.fetch(u.toString(), { signal: ctrl.signal, headers: { 'User-Agent': 'LiquidDesktop-Widget' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024) throw new Error('Response too large');
      return buf.toString('utf8');
    } finally { clearTimeout(t); }
  });
  // Settings › Wallpaper: your own pictures, copied into a library so they're one click away
  const WALL_DIR = path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local/share'), 'LiquidDesktop', 'wallpapers');
  const WALL_EXT = /\.(png|jpe?g|webp|avif|gif|bmp)$/i;
  h('wall:list', async () => {
    let names = [];
    try { names = (await fsp.readdir(WALL_DIR)).filter((n) => WALL_EXT.test(n)); } catch { return []; }
    const out = await Promise.all(names.map(async (n) => { const p = path.join(WALL_DIR, n); const st = await fsp.stat(p).catch(() => null); return st && { path: p, name: n, added: st.mtimeMs }; }));
    return out.filter(Boolean).sort((a, b) => b.added - a.added);
  });
  h('wall:add', async (paths) => {
    await fsp.mkdir(WALL_DIR, { recursive: true });
    const added = [];
    for (const src of [].concat(paths).map(String)) {
      if (!WALL_EXT.test(src)) continue;
      // same name already there: keep both
      const ext = path.extname(src), base = path.basename(src, ext);
      let dest = path.join(WALL_DIR, base + ext);
      for (let i = 2; fs.existsSync(dest); i++) dest = path.join(WALL_DIR, `${base} ${i}${ext}`);
      await fsp.copyFile(src, dest);
      const now = new Date(); await fsp.utimes(dest, now, now).catch(() => {});   // newest first in the library
      added.push(dest);
    }
    return added;
  });
  h('wall:remove', async (p) => {
    p = path.resolve(String(p));
    if (path.dirname(p) !== WALL_DIR) throw new Error('Not in the wallpaper library');
    await fsp.unlink(p);
    return true;
  });

  // a small JPEG of a picture (widgets, previews): never decode multi-megapixel photos in the UI
  const thumbCache = new Map();
  h('fs:thumb', async (p, size = 360) => {
    const st = await fsp.stat(p);
    const key = `${p}|${st.mtimeMs}|${size}`;
    if (thumbCache.has(key)) return thumbCache.get(key);
    const { nativeImage } = require('electron');
    let img = null;
    if (typeof nativeImage.createThumbnailFromPath === 'function') img = await nativeImage.createThumbnailFromPath(p, { width: size, height: size }).catch(() => null);   // macOS/Windows only
    if (!img || img.isEmpty()) { img = nativeImage.createFromPath(p); if (img.isEmpty()) throw new Error('Not a picture'); const s = img.getSize(), k = size / Math.min(s.width, s.height); if (k < 1) img = img.resize({ width: Math.round(s.width * k), height: Math.round(s.height * k), quality: 'good' }); }
    const url = 'data:image/jpeg;base64,' + img.toJPEG(82).toString('base64');
    if (thumbCache.size > 60) thumbCache.delete(thumbCache.keys().next().value);
    thumbCache.set(key, url);
    return url;
  });
  // a picture as a data URL (to embed in a widget)
  h('fs:readDataUrl', async (p) => {
    const st = await fsp.stat(p);
    if (st.size > 8 * 1024 * 1024) throw new Error('That picture is too large (over 8 MB).');
    const ext = path.extname(p).slice(1).toLowerCase();
    const type = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', svg: 'svg+xml', avif: 'avif', bmp: 'bmp' }[ext];
    if (!type) throw new Error('Not a picture');
    return `data:image/${type};base64,${(await fsp.readFile(p)).toString('base64')}`;
  });
  h('apps:list', listApps);
  watchApps();
  watchUpdates();
  h('apps:iconFor', (name) => resolveIcon(name) || resolveIcon(String(name).toLowerCase()));
  // a launcher entry by its id, even a hidden one (Waydroid hides Android's built-in apps, e.g. Clock, but their
  // windows still need a name and an icon)
  h('apps:byId', (id) => {
    const file = APP_DIRS.map((d) => path.join(d, String(id).replace(/[/\\]/g, '') + '.desktop')).find((f) => fs.existsSync(f));
    if (!file) return null;
    const e = parseDesktopFile(file);
    return { id: 'desktop:' + path.basename(file), file, name: e.Name || id, exec: e.Exec, terminal: e.Terminal === 'true', icon: resolveIcon(e.Icon), categories: [], keywords: [] };
  });
  h('apps:info', async (file) => {
    // a Steam game from Flatpak's Steam: the launcher's entry (launched through the Flatpak)
    if (!APP_DIRS.includes(path.dirname(String(file)))) { const hit = (await listApps()).find((a) => a.file === file); if (hit) return hit; }
    const e = parseDesktopFile(file); return { id: 'desktop:' + path.basename(file), file, name: e.Name || path.basename(file), exec: e.Exec, terminal: e.Terminal === 'true', icon: resolveIcon(e.Icon), categories: [], keywords: [] }; });
  h('apps:launch', (exec, terminal) => launchExec(exec, terminal));
  // the sandbox folders that actually have Steam game shortcuts in them (the others are never listed)
  const hasSteamGames = (dir) => { try { return fs.readdirSync(dir).some((f) => f.endsWith('.desktop') && /steam:\/\//.test(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch { return false; } };
  h('apps:folders', () => ({ folders: userAppFolders(), found: sandboxDataDirs().map((d) => d.apps).filter(hasSteamGames) }));
  h('apps:setFolders', (list) => setUserAppFolders(list));
  h('apps:run', (cmd) => launchExec(cmd, false));

  h('clip:write', (t) => { clipboard.writeText(String(t)); return true; });
  h('clip:read', () => clipboard.readText());
  // Screen Time: seconds since the last key press or mouse move (it stops counting while you're away)
  // (in a session the compositor knows: it gets every key press and pointer movement)
  h('sys:idleTime', async () => {
    const c = require('../session/compositor').get();
    const r = c ? await c.request('idletime') : null;
    return r ? Math.floor(r.idle / 1000) : require('electron').powerMonitor.getSystemIdleTime();
  });

  // the terminal's output goes back to the window that asked for it (in a session every app is its own window)
  ipcMain.handle('pty:create', (e, opts) => { try { return createPty(e.sender, opts); } catch (err) { return { __error: String(err.message || err) }; } });
  // Settings › Mouse: pointing devices and cursor themes
  const input = require('../hardware/input');
  const xcursor = require('../session/xcursor');
  h('sys:inputDevices', () => input.devices());
  h('sys:inputApply', (cfg) => input.applyConfig(cfg));
  h('sys:cursorThemes', () => xcursor.listThemes());
  h('sys:cursorCss', (theme, size) => xcursor.themeCss(theme, size || 48));
  h('sys:cursorApply', async (theme, size) => {
    size = Math.max(16, Math.min(96, Number(size) || 48));
    // apps started from now on inherit it; the choice is remembered for the next session start
    process.env.XCURSOR_THEME = theme; process.env.XCURSOR_SIZE = String(size);
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(path.join(app.getPath('userData'), 'cursor-theme'), `${theme} ${size}\n`);
    if (mode !== 'session') return { scope: 'window' };
    // X11 apps (through Xwayland) read it from the X resources; GTK apps from XSETTINGS and gsettings
    if (which('xrdb') && process.env.DISPLAY) { const c = spawn('xrdb', ['-merge']); c.on('error', () => {}); c.stdin.end(`Xcursor.theme: ${theme}\nXcursor.size: ${size}\n`); }
    require('../session/appthemes').writeXsettings();   // cursor + GTK theme for GTK apps
    app.emit('liquid-cursor-changed', theme, size);
    return { scope: 'session' };
  });
  const displays = require('../hardware/displays');
  h('sys:displays', () => displays.list());
  h('sys:setDisplay', (name, cfg) => displays.apply(name, cfg));
  h('sys:setDisplays', (list) => displays.applyAll(list));
  h('sys:displayOptions', (o) => (o ? displays.setOptions(o) : displays.options()));
  // Software Update: which commit is installed, and is GitHub ahead of it?
  h('sys:updateCheck', async () => {
    const { net } = require('electron');
    const appDir = path.join(__dirname, '..', '..');
    const REPO = 'arc360alt/LiquidDesktop';
    let current = null, how = 'unknown';
    // FreeTNU's package: "liquid-desktop/universev2 0.4.0+git20261228.539f799-r1 x86_64 [app] [installed]"
    const tnu = which('tpkg') && !fs.existsSync(path.join(appDir, '.git'))
      ? (await run('tpkg', ['list', '--installed'], { timeout: 30000 })).out.replace(/\x1b\[[0-9;]*m/g, '').split('\n').find((l) => l.startsWith('liquid-desktop/'))
      : null;
    if (tnu) {
      how = 'package';
      const m = tnu.match(/^\S+ \S*git\d*\.([0-9a-f]{7,40})-r\d+/);
      current = m ? m[1] : null;
    } else if (appDir.startsWith('/usr/lib/liquid-desktop')) {
      how = 'package';
      const m = (await run('pacman', ['-Q', 'liquid-desktop-git'])).out.match(/\.([0-9a-f]{7,40})-\d+\s*$/m);
      current = m ? m[1] : null;
    } else if (fs.existsSync(path.join(appDir, '.liquid-version'))) {
      how = 'opt'; current = (readFile(path.join(appDir, '.liquid-version')) || '').trim() || null;
    } else if (fs.existsSync(path.join(appDir, '.git'))) {
      how = 'git'; current = (await run('git', ['-C', appDir, 'rev-parse', 'HEAD'])).out.trim() || null;
    }
    const headers = { 'User-Agent': 'LiquidDesktop-updater', Accept: 'application/vnd.github+json' };
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/commits/main`, { headers });
    if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
    const latest = await res.json();
    let behind = null, changes = [];
    if (current) {
      const c = await net.fetch(`https://api.github.com/repos/${REPO}/compare/${current}...main`, { headers });
      if (c.ok) { const cj = await c.json(); behind = cj.ahead_by; changes = (cj.commits || []).slice(-8).reverse().map((x) => x.commit.message.split('\n')[0]); }
    }
    const pkg = JSON.parse(readFile(path.join(appDir, 'package.json')) || '{}');
    return { how, version: pkg.version, current: current ? current.slice(0, 7) : null, latest: latest.sha.slice(0, 7), date: latest.commit?.committer?.date,
      message: (latest.commit?.message || '').split('\n')[0], behind, changes,
      upToDate: !!current && (latest.sha.startsWith(current) || behind === 0), command: how === 'git' ? `cd '${appDir}' && git pull && npm install` : 'liquid-desktop-update' };
  });
  h('sys:monoFonts', async () => {
    const r = await run('fc-list', [':spacing=mono', 'family']);
    return [...new Set(r.out.split('\n').map((l) => l.split(',')[0].trim()).filter(Boolean))].sort();
  });
  h('sys:shells', () => {
    const list = (readFile('/etc/shells') || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/') && fs.existsSync(l));
    return { shells: [...new Set(list)], default: process.env.SHELL || '/bin/bash' };
  });
  ipcMain.on('pty:write', (_e, id, data) => { const c = ptys.get(id); if (c) c.stdin.write(data); });
  ipcMain.on('pty:resize', (_e, id, cols, rows) => { const c = ptys.get(id); if (c && c.stdio[3]) c.stdio[3].write(`${cols} ${rows}\n`); });
  ipcMain.on('pty:kill', (_e, id) => { const c = ptys.get(id); if (c) { c.stdin.end(); c.kill(); } });

  // the session's layers already cover the screen; full screen is only for the testing window
  h('shell:toggleFullscreen', () => { if (mode === 'session') return false; const w = getWindow(); w.setFullScreen(!w.isFullScreen()); return w.isFullScreen(); });
  h('shell:devtools', () => getWindow().webContents.toggleDevTools());
  h('shell:quit', () => app.quit());

  app.on('before-quit', () => { for (const c of ptys.values()) c.kill(); });
}

module.exports = { register, resolveIcon, listApps, launchEnv, launchExec, parseDesktopFile };
