// Home Assistant: your lights, switches, sensors… in the menu bar, Control Center and desktop widgets.
// One WebSocket connection to Home Assistant's API, kept here in the main process (so the access token never
// reaches a web page): the states of every entity, kept up to date by its state_changed events, and service
// calls (turn on, set brightness…). Settings › Home Assistant sets it up.
//   config (userData/homeassistant.json, only readable by you): { url, token (encrypted when the system keyring
//   allows), on }
//   IPC: ha:status → { configured, url, state: 'off'|'connecting'|'connected'|'error', error, version, count }
//        ha:configure({ url, token?, on }) · ha:test({ url, token }) · ha:states → [entity] · ha:call(domain, service, data)
//   events to every page: ha:status (status), ha:update ([changed entities]), ha:states (everything, after a reconnect)
const { app, ipcMain, webContents, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const FILE = () => path.join(app.getPath('userData'), 'homeassistant.json');
let cfg = { url: '', token: '', on: false };
let ws = null, state = 'off', error = '', version = '', msgId = 0, retry = 0, retryTimer = null, closing = false;
const states = new Map();          // entity_id → { entity_id, state, attributes, last_changed }
const pending = new Map();         // message id → { resolve, reject, timer }

const broadcast = (ch, ...a) => { for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send(ch, ...a); };
const slim = (e) => ({ entity_id: e.entity_id, state: e.state, attributes: e.attributes || {}, last_changed: e.last_changed });
function status() {
  return { configured: !!(cfg.url && cfg.token), on: !!cfg.on, url: cfg.url, state, error, version, count: states.size };
}
const setState = (s, err = '') => { state = s; error = err; broadcast('ha:status', status()); };

/* ------------------------------------------------------------------ settings file */
function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    let token = raw.token || '';
    if (raw.enc && token) { try { token = safeStorage.decryptString(Buffer.from(token, 'base64')); } catch { token = ''; } }
    cfg = { url: raw.url || '', token, on: raw.on !== false && !!raw.url };
  } catch { cfg = { url: '', token: '', on: false }; }
}
function save() {
  let token = cfg.token, enc = false;
  try { if (token && safeStorage.isEncryptionAvailable()) { token = safeStorage.encryptString(token).toString('base64'); enc = true; } } catch { /* kept as it is */ }
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify({ url: cfg.url, token, enc, on: cfg.on }), { mode: 0o600 });
}

/** "homeassistant.local:8123" → "http://homeassistant.local:8123"; the WebSocket address from it. */
function normal(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  return u;
}
const wsUrl = (base) => base.replace(/^http/i, 'ws') + '/api/websocket';

/* ------------------------------------------------------------------ the connection */
// One attempt: connect, log in with the token; resolves with the open socket (or rejects with why not).
function open(base, token) {
  return new Promise((resolve, reject) => {
    let sock;
    try { sock = new WebSocket(wsUrl(base)); } catch (e) { reject(new Error('That address doesn’t work: ' + e.message)); return; }
    const t = setTimeout(() => { try { sock.close(); } catch { /* closed */ } reject(new Error('Home Assistant didn’t answer (is the address right?)')); }, 10000);
    sock.onerror = () => { clearTimeout(t); reject(new Error('Couldn’t connect to Home Assistant at that address')); };
    sock.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'auth_required') sock.send(JSON.stringify({ type: 'auth', access_token: token }));
      else if (m.type === 'auth_ok') { clearTimeout(t); sock.onerror = null; resolve({ sock, version: m.ha_version || '' }); }
      else if (m.type === 'auth_invalid') { clearTimeout(t); try { sock.close(); } catch { /* closed */ } reject(new Error('Home Assistant didn’t accept that access token')); }
    };
  });
}
function send(msg, timeout = 15000) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) { reject(new Error('Not connected to Home Assistant')); return; }
    const id = ++msgId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Home Assistant didn’t answer')); }, timeout);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, ...msg }));
  });
}
function onMessage(ev) {
  let m; try { m = JSON.parse(ev.data); } catch { return; }
  if (m.type === 'result') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id); clearTimeout(p.timer);
    if (m.success) p.resolve(m.result); else p.reject(new Error(m.error?.message || 'Home Assistant refused that'));
  } else if (m.type === 'event' && m.event?.event_type === 'state_changed') {
    const d = m.event.data;
    if (!d?.entity_id) return;
    if (d.new_state) states.set(d.entity_id, slim(d.new_state)); else states.delete(d.entity_id);
    queueUpdate(d.entity_id);
  }
}
// state changes come in bursts (a scene turning on ten lights): sent to the pages a few at a time
let queued = new Set(), queueTimer = null;
function queueUpdate(id) {
  queued.add(id);
  if (queueTimer) return;
  queueTimer = setTimeout(() => {
    queueTimer = null;
    const ids = [...queued]; queued = new Set();
    broadcast('ha:update', ids.map((i) => states.get(i) || { entity_id: i, removed: true }));
  }, 120);
}

async function connect() {
  clearTimeout(retryTimer);
  disconnect();
  if (!cfg.on || !cfg.url || !cfg.token) { setState('off'); return; }
  closing = false;
  setState('connecting');
  try {
    const r = await open(cfg.url, cfg.token);
    if (closing) { try { r.sock.close(); } catch { /* closed */ } return; }
    ws = r.sock; version = r.version; retry = 0;
    ws.onmessage = onMessage;
    ws.onclose = () => {
      ws = null;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('The connection to Home Assistant closed')); }
      pending.clear();
      if (!closing) { setState('connecting', 'Connection lost: reconnecting…'); scheduleRetry(); }
    };
    await send({ type: 'subscribe_events', event_type: 'state_changed' });
    const all = await send({ type: 'get_states' });
    states.clear();
    for (const e of all || []) states.set(e.entity_id, slim(e));
    setState('connected');
    broadcast('ha:states', [...states.values()]);
  } catch (e) {
    setState('error', e.message);
    // a wrong token won't fix itself; anything else (Home Assistant restarting, Wi-Fi not up yet) is retried
    if (!/token/.test(e.message)) scheduleRetry();
  }
}
function scheduleRetry() {
  clearTimeout(retryTimer);
  const wait = Math.min(60000, 2000 * 2 ** Math.min(retry++, 5));
  retryTimer = setTimeout(connect, wait);
}
function disconnect() {
  closing = true;
  clearTimeout(retryTimer);
  if (ws) { try { ws.onclose = null; ws.close(); } catch { /* closed */ } ws = null; }
}

/* ------------------------------------------------------------------ IPC */
function register() {
  load();
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { __error: e.message }; } });
  h('ha:status', () => status());
  h('ha:states', () => [...states.values()]);
  h('ha:test', async ({ url, token }) => {
    const base = normal(url);
    const r = await open(base, token || cfg.token);
    try { r.sock.close(); } catch { /* closed */ }
    return { ok: true, version: r.version };
  });
  h('ha:configure', async ({ url, token, on }) => {
    if (url !== undefined) cfg.url = normal(url);
    if (token) cfg.token = String(token).trim();
    if (on !== undefined) cfg.on = !!on;
    if (url === '' ) { cfg.token = ''; cfg.on = false; states.clear(); broadcast('ha:states', []); }
    save();
    connect();
    return status();
  });
  h('ha:call', async (domain, service, data = {}) => {
    if (!/^[a-z_]+$/.test(domain) || !/^[a-z_]+$/.test(service)) throw new Error('Not a Home Assistant service');
    const { entity_id, ...rest } = data || {};
    await send({ type: 'call_service', domain, service, service_data: rest, ...(entity_id ? { target: { entity_id } } : {}) });
    return true;
  });
  app.on('will-quit', disconnect);
  if (cfg.on) app.whenReady().then(() => setTimeout(connect, 1500));
}

module.exports = { register };
