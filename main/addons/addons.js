// Addons: small programs written in JavaScript that add to LiquidDesktop (a menu bar item, a desktop widget,
// notifications, reacting to the system…), from the Addons store (ext-server/) or a file. See docs/ADDONS.md.
//
// How they're kept from doing harm
//  • An addon never runs in LiquidDesktop's own pages. Each runs in a Web Worker inside one hidden window
//    (renderer/addonhost.html): sandboxed, no Node.js, its own session, a Content-Security-Policy with no network,
//    and every request from that session blocked here too. A worker has no access to the desktop's pages or files.
//  • All it can do is call the `ld` API. Each call comes here, is checked against the permissions the user agreed
//    to when installing, and is rate-limited. Network access is only to the addresses its manifest lists — enforced
//    here, whatever the code says. There is no shell, no writing files, no access to other addons.
//  • An addon that stops responding (an endless loop) is stopped by the host's watchdog; one that keeps hanging or
//    crashing is turned off. Settings an addon changed are put back when it's removed.
//  • Before installing, the code is scanned (main/addons/addonscan.js) and the user is shown what it reaches and anything
//    suspicious (renderer/js/apps/addons.js).
// Installed addons: <userData>/addons/<id>/addon.json (the addon, as checked) + data.json (its own storage).
const { app, ipcMain, BrowserWindow, session, webContents, net, clipboard, shell } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { parseAddon, scanAddon, PERMISSIONS } = require('./addonscan');

const DIR = () => path.join(app.getPath('userData'), 'addons');
const CONFIG = () => path.join(app.getPath('userData'), 'addons.json');
// The Addons store (ext-server). Anyone can pick another one in Addons › Settings.
const DEFAULT_SERVER = 'https://addons.neokit.org';
const HOST_PAGE = path.join(__dirname, '..', '..', 'renderer', 'addonhost.html');
const PARTITION = 'addons-host';          // in-memory: nothing an addon does is kept by Chromium

const addons = new Map();   // id → { addon (manifest + code), meta: { enabled, installed, source, hash }, status, log: [], ui: {} }
let cfg = { server: DEFAULT_SERVER, token: '', user: '', role: '' };
let host = null, hostReady = false, hostCrashes = 0;
const pending = new Map();  // inspected, not yet installed: ticket → { addon, source }
const deReplies = new Map();  // requests to the desktop's own page (settings): id → resolve

const broadcast = (ch, ...a) => { for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview' && wc !== host?.webContents) wc.send(ch, ...a); };
const changed = () => broadcast('addons:changed');
const log = (id, level, text) => {
  const x = addons.get(id); if (!x) return;
  x.log.push({ t: Date.now(), level, text: String(text).slice(0, 500) });
  if (x.log.length > 200) x.log.splice(0, x.log.length - 200);
};

/* ------------------------------------------------------------------ installed addons */
async function loadAll() {
  try { cfg = { ...cfg, ...JSON.parse(await fsp.readFile(CONFIG(), 'utf8')) }; } catch { /* first time */ }
  if (!cfg.server) cfg.server = DEFAULT_SERVER;
  let ids = [];
  try { ids = await fsp.readdir(DIR()); } catch { return; }
  for (const id of ids) {
    try {
      const saved = JSON.parse(await fsp.readFile(path.join(DIR(), id, 'addon.json'), 'utf8'));
      const addon = parseAddon(JSON.stringify(saved.addon));   // checked again, as if new
      addons.set(addon.id, { addon, meta: saved.meta || { enabled: true }, status: 'stopped', log: [], ui: {}, strikes: 0 });
    } catch { /* a damaged addon: left out */ }
  }
}
const saveCfg = () => fsp.writeFile(CONFIG(), JSON.stringify(cfg), { mode: 0o600 }).catch(() => {});
async function saveAddon(x) {
  const d = path.join(DIR(), x.addon.id);
  await fsp.mkdir(d, { recursive: true });
  await fsp.writeFile(path.join(d, 'addon.json'), JSON.stringify({ addon: x.addon, meta: x.meta }));
}
const publicInfo = (x) => {
  const { code, ...m } = x.addon;
  return { ...m, enabled: !!x.meta.enabled, status: x.status, statusText: x.statusText || '', source: x.meta.source || 'file', installed: x.meta.installed, hash: x.meta.hash, ui: x.ui };
};

/** Check an addon before installing: returns what to show the user, and a ticket to install exactly this code. */
function inspect(raw, source = 'file') {
  const addon = parseAddon(raw);
  const scan = scanAddon(addon);
  const hash = crypto.createHash('sha256').update(addon.code).digest('hex');
  const ticket = crypto.randomBytes(16).toString('hex');
  pending.set(ticket, { addon, source, hash });
  setTimeout(() => pending.delete(ticket), 30 * 60_000);
  const existing = addons.get(addon.id);
  return { ticket, addon, scan, hash, update: existing ? existing.addon.version : null, permissions: addon.permissions.map((p) => [p, PERMISSIONS[p]]) };
}
async function install(ticket) {
  const p = pending.get(ticket);
  if (!p) throw new Error('That addon must be checked again before installing');
  pending.delete(ticket);
  const old = addons.get(p.addon.id);
  if (old) stopAddon(p.addon.id);
  const x = { addon: p.addon, meta: { enabled: true, installed: Date.now(), source: p.source, hash: p.hash }, status: 'stopped', log: old?.log || [], ui: {}, strikes: 0 };
  addons.set(p.addon.id, x);
  await saveAddon(x);
  startAddon(p.addon.id);
  changed();
  return publicInfo(x);
}
async function remove(id) {
  const x = addons.get(id);
  if (!x) return false;
  stopAddon(id);
  addons.delete(id);
  await fsp.rm(path.join(DIR(), id), { recursive: true, force: true });
  // settings it changed go back to how they were (the desktop's page keeps that record)
  await askDesktop('restoreSettings', { id }).catch(() => {});
  broadcast('addons:ui', id, null);
  changed();
  return true;
}
async function setEnabled(id, on) {
  const x = addons.get(id); if (!x) return false;
  x.meta.enabled = !!on; x.strikes = 0;
  await saveAddon(x);
  if (on) startAddon(id); else { stopAddon(id); broadcast('addons:ui', id, null); }
  changed();
  return true;
}

/* ------------------------------------------------------------------ the host: where addons run */
function ensureHost() {
  if (host && !host.isDestroyed()) return;
  hostReady = false;
  const ses = session.fromPartition(PARTITION);
  // nothing leaves this session: only the host page and its own scripts load (addons' network goes through ld.net)
  const allowed = new Set([HOST_PAGE, path.join(__dirname, '..', '..', 'renderer', 'js', 'addons', 'addonhost.js')].map((p) => 'file://' + p));
  ses.webRequest.onBeforeRequest((d, cb) => {
    const u = d.url.split('?')[0];
    cb({ cancel: !(allowed.has(decodeURI(u)) || u.startsWith('blob:') || u.startsWith('data:')) });
  });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  host = new BrowserWindow({ show: false, width: 200, height: 200, skipTaskbar: true, focusable: false,
    webPreferences: { partition: PARTITION, preload: path.join(__dirname, '..', 'preload', 'addon-host-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, backgroundThrottling: false, spellcheck: false, devTools: !app.isPackaged } });
  host.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  host.webContents.on('will-navigate', (e) => e.preventDefault());
  host.webContents.on('render-process-gone', () => {
    // a crash (an addon using all the memory, say): every addon stopped; started again, unless it keeps happening
    for (const x of addons.values()) if (x.status === 'running') { x.status = 'crashed'; x.strikes++; log(x.addon.id, 'error', 'The addon host crashed'); if (x.strikes >= 3) { x.meta.enabled = false; x.statusText = 'Turned off: it crashed repeatedly'; saveAddon(x); } }
    host = null; hostReady = false; changed();
    if (++hostCrashes <= 5) setTimeout(startAll, 2000 * hostCrashes);
  });
  host.loadFile(HOST_PAGE);
}
const toHost = (ch, ...a) => { if (host && !host.isDestroyed() && hostReady) host.webContents.send(ch, ...a); };
function startAddon(id) {
  const x = addons.get(id);
  if (!x || !x.meta.enabled) return;
  if (!host || host.isDestroyed()) { ensureHost(); return; }   // (it starts every enabled addon when ready)
  if (!hostReady) return;
  x.status = 'starting'; x.statusText = '';
  toHost('addonhost:start', { id, code: x.addon.code, permissions: x.addon.permissions });
}
function stopAddon(id) {
  const x = addons.get(id);
  if (x) { x.status = 'stopped'; x.ui = {}; }
  toHost('addonhost:stop', id);
  closeSockets(id);
}
function startAll() {
  if (![...addons.values()].some((x) => x.meta.enabled)) return;
  ensureHost();
}

/* ------------------------------------------------------------------ the ld API */
// rate limit: per addon, at most 120 calls in 10 seconds (a runaway loop can't flood the system)
const calls = new Map();
function limited(id) {
  const now = Date.now(), list = (calls.get(id) || []).filter((t) => now - t < 10_000);
  list.push(now); calls.set(id, list);
  return list.length > 120;
}
const need = (x, perm) => { if (!x.addon.permissions.includes(perm)) throw new Error(`This addon doesn’t have the "${perm}" permission`); };
// network: only addresses its manifest lists (same scheme and host, path under the listed one)
function allowedUrl(x, url) {
  let u; try { u = new URL(url); } catch { return false; }
  return x.addon.network.some((p) => {
    let a; try { a = new URL(p); } catch { return false; }
    if (a.protocol !== u.protocol || a.host !== u.host) return false;
    const base = a.pathname.endsWith('/') ? a.pathname : a.pathname + '/';
    return a.pathname === '/' || u.pathname === a.pathname || u.pathname.startsWith(base);
  });
}
// files: only inside your home folder, nothing hidden (no .ssh, .config, .mozilla…), no following links out of it
async function safePath(p) {
  const home = await fsp.realpath(os.homedir());
  const want = path.resolve(home, String(p || '').replace(/^~(?=\/|$)/, home));
  const real = await fsp.realpath(want);
  if (real !== home && !real.startsWith(home + path.sep)) throw new Error('Addons can only read inside your home folder');
  if (path.relative(home, real).split(path.sep).some((s) => s.startsWith('.'))) throw new Error('Addons can’t read hidden files or folders');
  return real;
}
const getJson = async (url) => { const r = await net.fetch(url); if (!r.ok) throw new Error(`Request failed (${r.status})`); return r.json(); };
const sockets = new Map();  // `${id}:${n}` → WebSocket
let sockSeq = 0;
function closeSockets(id) { for (const [k, ws] of sockets) if (k.startsWith(id + ':')) { try { ws.close(); } catch { /* closed */ } sockets.delete(k); } }
const lastOpen = new Map();

const API = {
  // always available
  'storage.get': async (x) => { try { return JSON.parse(await fsp.readFile(path.join(DIR(), x.addon.id, 'data.json'), 'utf8')); } catch { return {}; } },
  'storage.set': async (x, [data]) => {
    const s = JSON.stringify(data ?? {});
    if (s.length > 1024 * 1024) throw new Error('An addon can store at most 1 MB');
    await fsp.writeFile(path.join(DIR(), x.addon.id, 'data.json'), s);
    return true;
  },
  'log': (x, [level, text]) => { log(x.addon.id, ['info', 'warn', 'error'].includes(level) ? level : 'info', text); return true; },
  'open': async (x, [url]) => {
    let u; try { u = new URL(url); } catch { throw new Error('Not a web address'); }
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('Only web addresses can be opened');
    if (Date.now() - (lastOpen.get(x.addon.id) || 0) < 5000) throw new Error('Opening pages too often');
    lastOpen.set(x.addon.id, Date.now());
    await shell.openExternal(u.href); return true;
  },
  // system
  'system.info': (x) => { need(x, 'system'); return { os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model || '', cores: os.cpus().length, memory: os.totalmem(), uptime: os.uptime() }; },
  'system.stats': (x) => {
    need(x, 'system');
    const l = os.loadavg();
    return { load: l, cpuPercent: Math.min(100, Math.round((l[0] / os.cpus().length) * 100)), memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem() };
  },
  'system.battery': (x) => { need(x, 'system'); try { return require('../hardware/battery').status(); } catch { return null; } },
  'system.sensors': async (x) => { need(x, 'system'); const r = await require('../hardware/sensors').readSensors(); return r && { cpu: r.cpu?.temp ?? null, gpu: r.gpu?.temp ?? null, devices: r.devices.map((d) => ({ kind: d.kind, name: d.name, temp: d.temp })), fans: r.fans }; },
  // weather (Open-Meteo, fetched here: the addon gets the data, not the network)
  'weather.forecast': async (x, [lat, lon]) => {
    need(x, 'weather');
    if (!Number.isFinite(+lat) || !Number.isFinite(+lon)) throw new Error('Give a latitude and longitude');
    return getJson(`https://api.open-meteo.com/v1/forecast?latitude=${+lat}&longitude=${+lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&hourly=temperature_2m,weather_code&forecast_days=7&timezone=auto`);
  },
  'weather.find': async (x, [name]) => { need(x, 'weather'); const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=5&name=${encodeURIComponent(String(name).slice(0, 80))}`); return (j.results || []).map((r) => ({ name: r.name, region: [r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude })); },
  // notifications, clipboard
  'notify': (x, [n]) => { need(x, 'notifications'); broadcast('addons:notify', { app: x.addon.name, title: String(n?.title || x.addon.name).slice(0, 120), body: String(n?.body || '').slice(0, 400) }); return true; },
  'clipboard.read': (x) => { need(x, 'clipboard'); return clipboard.readText().slice(0, 100_000); },
  // files: read only, home folder, nothing hidden
  'files.list': async (x, [dir]) => {
    need(x, 'files');
    const d = await safePath(dir || '~');
    const list = await fsp.readdir(d, { withFileTypes: true });
    return list.filter((e) => !e.name.startsWith('.')).slice(0, 2000).map((e) => ({ name: e.name, dir: e.isDirectory() }));
  },
  'files.read': async (x, [file]) => {
    need(x, 'files');
    const f = await safePath(file);
    const st = await fsp.stat(f);
    if (!st.isFile()) throw new Error('Not a file');
    if (st.size > 1024 * 1024) throw new Error('Addons can read files of at most 1 MB');
    return fsp.readFile(f, 'utf8');
  },
  // settings of the desktop (kept in its page): only ones LiquidDesktop knows, and put back when the addon goes
  'settings.get': (x, [key]) => { need(x, 'settings'); return askDesktop('settings.get', { key }); },
  'settings.set': (x, [key, value]) => { need(x, 'settings'); return askDesktop('settings.set', { id: x.addon.id, key, value }); },
  // the network: only the listed addresses
  'net.fetch': async (x, [url, opts = {}]) => {
    need(x, 'network');
    if (!allowedUrl(x, url) || !/^https?:/.test(url)) throw new Error(`This addon may not connect to ${String(url).slice(0, 120)}`);
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(String(opts.method || 'GET').toUpperCase()) ? String(opts.method || 'GET').toUpperCase() : 'GET';
      const headers = {}; for (const [k, v] of Object.entries(opts.headers || {})) if (!/^(cookie|host|origin|referer)$/i.test(k)) headers[k] = String(v);
      const r = await net.fetch(url, { method, headers, body: opts.body != null && method !== 'GET' && method !== 'HEAD' ? String(opts.body).slice(0, 1024 * 1024) : undefined, signal: ctl.signal, credentials: 'omit' });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 5 * 1024 * 1024) throw new Error('The answer was larger than 5 MB');
      return { ok: r.ok, status: r.status, headers: Object.fromEntries(r.headers), text: buf.toString('utf8') };
    } finally { clearTimeout(t); }
  },
  'net.socket.open': async (x, [url]) => {
    need(x, 'network');
    if (!allowedUrl(x, url) || !/^wss?:/.test(url)) throw new Error(`This addon may not connect to ${String(url).slice(0, 120)}`);
    if ([...sockets.keys()].filter((k) => k.startsWith(x.addon.id + ':')).length >= 4) throw new Error('At most 4 connections at a time');
    const key = `${x.addon.id}:${++sockSeq}`, ws = new WebSocket(url);
    sockets.set(key, ws);
    const ev = (type, data) => toHost('addonhost:event', { id: x.addon.id, type: 'socket', data: { socket: key, type, data } });
    ws.onopen = () => ev('open'); ws.onclose = () => { sockets.delete(key); ev('close'); }; ws.onerror = () => ev('error');
    ws.onmessage = (m) => ev('message', typeof m.data === 'string' ? m.data.slice(0, 1024 * 1024) : '[binary]');
    return key;
  },
  'net.socket.send': (x, [key, data]) => { const ws = sockets.get(key); if (!ws || !key.startsWith(x.addon.id + ':')) throw new Error('No such connection'); ws.send(String(data).slice(0, 1024 * 1024)); return true; },
  'net.socket.close': (x, [key]) => { const ws = sockets.get(key); if (ws && key.startsWith(x.addon.id + ':')) ws.close(); return true; },
};

// the desktop's own page answers for settings (it keeps them): the first one that said hello
let deskWc = null;
function askDesktop(op, data) {
  return new Promise((resolve, reject) => {
    if (!deskWc || deskWc.isDestroyed()) { reject(new Error('LiquidDesktop isn’t ready')); return; }
    const id = crypto.randomBytes(8).toString('hex');
    const t = setTimeout(() => { deReplies.delete(id); reject(new Error('No answer')); }, 5000);
    deReplies.set(id, (r) => { clearTimeout(t); if (r?.error) reject(new Error(r.error)); else resolve(r?.value); });
    deskWc.send('addons:req', { id, op, ...data });
  });
}

// what an addon shows (menu bar item, widget): plain text and numbers only — never markup in the desktop's pages
const clip = (s, n) => (s == null ? '' : String(s).slice(0, n));
function cleanUi(kind, v) {
  if (v == null) return null;
  if (kind === 'menubar') {
    const items = Array.isArray(v.menu) ? v.menu.slice(0, 40).map((m) => (m === '-' ? '-' : { id: clip(m?.id, 60), label: clip(m?.label, 80), checked: typeof m?.checked === 'boolean' ? m.checked : undefined, disabled: !!m?.disabled })) : [];
    return { text: clip(v.text, 40), tooltip: clip(v.tooltip, 200), icon: ['builtin', 'none'].includes(v.icon) ? v.icon : 'builtin', menu: items };
  }
  if (kind === 'widget') {
    const rows = Array.isArray(v.rows) ? v.rows.slice(0, 8).map((r) => [clip(r?.[0], 40), clip(r?.[1], 40)]) : [];
    const g = v.gauge && Number.isFinite(+v.gauge.value) ? { value: +v.gauge.value, max: Number.isFinite(+v.gauge.max) && +v.gauge.max > 0 ? +v.gauge.max : 100, label: clip(v.gauge.label, 20) } : null;
    const buttons = Array.isArray(v.buttons) ? v.buttons.slice(0, 4).map((b) => ({ id: clip(b?.id, 60), label: clip(b?.label, 24) })) : [];
    return { title: clip(v.title, 40), big: clip(v.big, 24), text: clip(v.text, 300), rows, gauge: g, buttons, size: v.size === 'm' ? 'm' : 's' };
  }
  return null;
}

/* ------------------------------------------------------------------ the Addons store (ext-server) */
async function server(pathname, opts = {}) {
  if (!cfg.server) throw new Error('No Addons store is set up yet (Addons › Settings)');
  const url = cfg.server.replace(/\/+$/, '') + pathname;
  const headers = { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(cfg.token && opts.auth ? { Authorization: 'Bearer ' + cfg.token } : {}) };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  let r;
  try { r = await net.fetch(url, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers, body: opts.body, signal: ctl.signal }); }
  catch (e) { throw new Error('Couldn’t reach the Addons store' + (e.name === 'AbortError' ? ' (it took too long)' : '')); }
  finally { clearTimeout(t); }
  const text = await r.text();
  if (opts.raw) { if (!r.ok) throw new Error(`The store answered ${r.status}`); return { text, sha: r.headers.get('x-addon-sha256') }; }
  let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  if (!r.ok) throw new Error(j?.error || `The store answered ${r.status}`);
  return j;
}

/* ------------------------------------------------------------------ wiring */
function register() {
  const h = (name, fn) => ipcMain.handle(name, async (e, ...a) => { if (e.sender === host?.webContents) return { __error: 'blocked' }; try { return await fn(...a); } catch (err) { return { __error: err.message }; } });
  const fromHost = (e) => host && !host.isDestroyed() && e.sender === host.webContents;

  // the desktop's pages
  h('addons:list', () => [...addons.values()].map(publicInfo));
  h('addons:inspect', (raw) => inspect(raw, 'file'));
  h('addons:install', (ticket) => install(ticket));
  h('addons:remove', (id) => remove(id));
  h('addons:setEnabled', (id, on) => setEnabled(id, on));
  h('addons:logs', (id) => addons.get(id)?.log || []);
  h('addons:ui', () => Object.fromEntries([...addons.values()].filter((x) => x.status === 'running').map((x) => [x.addon.id, { name: x.addon.name, ...x.ui }])));
  h('addons:event', (id, type, data) => { const x = addons.get(id); if (x?.status === 'running') toHost('addonhost:event', { id, type: String(type).slice(0, 40), data: JSON.parse(JSON.stringify(data ?? null)) }); return true; });
  ipcMain.on('addons:hello', (e) => { if (!fromHost(e)) deskWc = e.sender; });
  ipcMain.on('addons:reply', (e, id, r) => { if (fromHost(e)) return; const f = deReplies.get(id); deReplies.delete(id); f?.(r); });
  // the store
  h('addons:config', () => ({ server: cfg.server, user: cfg.user, role: cfg.role || 'user', signedIn: !!cfg.token }));
  h('addons:setServer', async (url) => {
    const u = String(url || '').trim().replace(/\/+$/, '');
    if (u) { const p = new URL(u); if (!['https:', 'http:'].includes(p.protocol)) throw new Error('The store’s address must start with https://'); }
    cfg.server = u; cfg.token = ''; cfg.user = ''; cfg.role = ''; await saveCfg(); return true;
  });
  h('addons:storeList', (q = '', page = 0) => server(`/api/addons?q=${encodeURIComponent(String(q).slice(0, 100))}&page=${Math.max(0, +page || 0)}`));
  h('addons:storeGet', (id) => server(`/api/addons/${encodeURIComponent(id)}`));
  h('addons:storeInspect', async (id) => {
    const r = await server(`/api/addons/${encodeURIComponent(id)}/download`, { raw: true });
    const out = inspect(r.text, 'store');
    if (r.sha && r.sha !== out.hash) { pending.delete(out.ticket); throw new Error('The download didn’t match what the store says it is: not installed'); }
    return out;
  });
  h('addons:account', async (op, user, pass) => {
    if (op === 'logout') { cfg.token = ''; cfg.user = ''; cfg.role = ''; await saveCfg(); return { signedIn: false }; }
    const r = await server(op === 'register' ? '/api/register' : '/api/login', { body: JSON.stringify({ username: String(user || ''), password: String(pass || '') }) });
    cfg.token = r.token; cfg.user = r.username; cfg.role = r.role || 'user'; await saveCfg();
    return { signedIn: true, user: cfg.user, role: cfg.role };
  });
  // who's signed in, as the store sees it now (an admin added or removed since, a blocked account: signed out)
  h('addons:me', async () => {
    if (!cfg.token) return { signedIn: false };
    try { const r = await server('/api/me', { auth: true }); cfg.role = r.role || 'user'; cfg.user = r.username || cfg.user; }
    catch (e) { if (/Sign in first|401/.test(e.message)) { cfg.token = ''; cfg.user = ''; cfg.role = ''; } else throw e; }
    await saveCfg();
    return { signedIn: !!cfg.token, user: cfg.user, role: cfg.role || 'user' };
  });
  h('addons:upload', async (raw, title, readme) => {
    const a = parseAddon(raw);   // (the store checks it again)
    return server('/api/addons', { body: JSON.stringify({ title: String(title || '').slice(0, 80), readme: String(readme || '').slice(0, 20000), addon: a }), auth: true });
  });
  h('addons:report', (id, reason) => server(`/api/addons/${encodeURIComponent(id)}/report`, { body: JSON.stringify({ reason: String(reason || '').slice(0, 1000) }), auth: true }));
  // the Admin screen: only /api/admin/… paths, each part a plain name (the store checks the account's rights itself)
  h('addons:admin', (method, parts, body) => {
    if (!['GET', 'POST'].includes(method) || !Array.isArray(parts) || !parts.length || parts.length > 3) throw new Error('Bad request');
    const segs = parts.map((x) => String(x));
    if (segs.some((x) => !/^[A-Za-z0-9_.-]{1,64}$/.test(x))) throw new Error('Bad request');
    const qs = body && method === 'GET' ? '?' + new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v).slice(0, 100)])) : '';
    return server('/api/admin/' + segs.map(encodeURIComponent).join('/') + qs, { method, auth: true, ...(method === 'POST' ? { body: JSON.stringify(body || {}) } : {}) });
  });
  // links in an addon's description: web pages only, in the user's browser
  h('addons:openLink', async (url) => {
    let u; try { u = new URL(String(url)); } catch { throw new Error('Not a web address'); }
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('Only web addresses can be opened');
    await shell.openExternal(u.href); return true;
  });
  h('addons:mine', () => server('/api/me/addons', { auth: true }));

  // the host
  ipcMain.on('addonhost:ready', (e) => {
    if (!fromHost(e)) return;
    hostReady = true;
    for (const x of addons.values()) if (x.meta.enabled) startAddon(x.addon.id);
  });
  ipcMain.on('addonhost:status', (e, id, status, text) => {
    if (!fromHost(e)) return;
    const x = addons.get(id); if (!x) return;
    x.status = ['running', 'stopped', 'hung', 'error'].includes(status) ? status : 'stopped';
    x.statusText = String(text || '').slice(0, 300);
    if (status === 'hung' || status === 'error') {
      log(id, 'error', x.statusText || status);
      x.ui = {}; broadcast('addons:ui', id, null);
      if (++x.strikes >= 3) { x.meta.enabled = false; x.statusText = 'Turned off: it stopped responding or failed repeatedly'; saveAddon(x); }
      else if (status === 'hung') setTimeout(() => startAddon(id), 5000);
    }
    changed();
  });
  ipcMain.handle('addonhost:call', async (e, id, method, args) => {
    if (!fromHost(e)) return { __error: 'blocked' };
    const x = addons.get(id);
    if (!x || x.status !== 'running') return { __error: 'This addon isn’t running' };
    if (limited(id)) return { __error: 'Too many calls: slow down' };
    const fn = API[method];
    if (!fn) return { __error: `There's no ld.${method}` };
    try { return { value: await fn(x, Array.isArray(args) ? args : []) }; } catch (err) { return { __error: err.message }; }
  });
  ipcMain.on('addonhost:ui', (e, id, kind, value) => {
    if (!fromHost(e)) return;
    const x = addons.get(id); if (!x || x.status !== 'running' || !x.addon.permissions.includes('ui')) return;
    if (kind !== 'menubar' && kind !== 'widget') return;
    x.ui = { ...x.ui, [kind]: cleanUi(kind, value) };
    broadcast('addons:ui', id, { name: x.addon.name, ...x.ui });
  });
  ipcMain.on('addonhost:log', (e, id, level, text) => { if (fromHost(e)) log(id, level, text); });

  app.whenReady().then(async () => { await loadAll(); setTimeout(startAll, 4000); });
  app.on('before-quit', () => { for (const id of addons.keys()) closeSockets(id); });
}

module.exports = { register };
