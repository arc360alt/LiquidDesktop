// The addon host (renderer/addonhost.html, a hidden sandboxed window): runs each addon in its own Web Worker and
// passes its `ld` calls to main/addons/addons.js (window.hostBridge), which checks them. The worker gets no network (the
// page's CSP blocks it, and fetch / WebSocket / XMLHttpRequest / importScripts are removed before its code runs).
// A watchdog stops any addon that stops answering for 6 seconds (an endless loop), or that floods messages.
'use strict';
const bridge = window.hostBridge;
const running = new Map();   // id → { worker, url, lastPong, count, countAt }

// Runs inside each worker before the addon's code: the ld API, and the dangerous globals gone.
const PRELUDE = `'use strict';
(() => {
  for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'SharedWorker', 'WebTransport', 'indexedDB', 'caches', 'BroadcastChannel']) {
    try { Object.defineProperty(self, k, { value: undefined, writable: false, configurable: false }); } catch {}
  }
})();
const ld = (() => {
  const post = self.postMessage.bind(self);
  let n = 0; const waiting = new Map(); const handlers = new Map();
  const call = (method, ...args) => new Promise((resolve, reject) => { const id = ++n; waiting.set(id, { resolve, reject }); post({ t: 'call', n: id, method, args }); });
  self.onmessage = (e) => {
    const m = e.data || {};
    if (m.t === 'ping') return post({ t: 'pong' });
    if (m.t === 'ret') { const w = waiting.get(m.n); if (!w) return; waiting.delete(m.n); m.error ? w.reject(new Error(m.error)) : w.resolve(m.value); return; }
    if (m.t === 'event') { for (const fn of handlers.get(m.type) || []) { try { fn(m.data); } catch (err) { post({ t: 'log', level: 'error', text: String(err && err.stack || err) }); } } }
  };
  const log = (level) => (...a) => post({ t: 'log', level, text: a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ') });
  self.console = { log: log('info'), info: log('info'), warn: log('warn'), error: log('error'), debug: log('info') };
  const sockets = new Map();
  const api = {
    version: 1,
    on(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
    log: { info: log('info'), warn: log('warn'), error: log('error') },
    storage: { get: () => call('storage.get'), set: (data) => call('storage.set', data) },
    system: { info: () => call('system.info'), stats: () => call('system.stats'), battery: () => call('system.battery'), sensors: () => call('system.sensors') },
    weather: { forecast: (lat, lon) => call('weather.forecast', lat, lon), find: (name) => call('weather.find', name) },
    notify: (title, body) => call('notify', typeof title === 'object' ? title : { title, body }),
    clipboard: { read: () => call('clipboard.read') },
    files: { list: (dir) => call('files.list', dir), read: (file) => call('files.read', file) },
    settings: { get: (key) => call('settings.get', key), set: (key, value) => call('settings.set', key, value) },
    open: (url) => call('open', url),
    net: {
      async fetch(url, opts) { const r = await call('net.fetch', String(url), opts || {}); return { ...r, json: () => JSON.parse(r.text) }; },
      async connect(url) {
        const key = await call('net.socket.open', String(url));
        const s = { onopen: null, onmessage: null, onclose: null, onerror: null, send: (d) => call('net.socket.send', key, String(d)), close: () => call('net.socket.close', key) };
        sockets.set(key, s); return s;
      },
    },
    menubar: { set: (v) => post({ t: 'ui', kind: 'menubar', value: v }), clear: () => post({ t: 'ui', kind: 'menubar', value: null }) },
    widget: { set: (v) => post({ t: 'ui', kind: 'widget', value: v }), clear: () => post({ t: 'ui', kind: 'widget', value: null }) },
  };
  api.on('socket', (d) => { const s = sockets.get(d.socket); if (!s) return; const f = s['on' + d.type]; if (d.type === 'close') sockets.delete(d.socket); if (typeof f === 'function') f(d.type === 'message' ? { data: d.data } : {}); });
  return Object.freeze(api);
})();
self.ld = ld;
self.onerror = (msg, src, line, col, err) => { self.postMessage({ t: 'log', level: 'error', text: String(err && err.stack || msg) }); };
self.onunhandledrejection = (e) => { self.postMessage({ t: 'log', level: 'error', text: 'Unhandled: ' + String(e.reason && e.reason.stack || e.reason) }); };
`;

function stop(id, status, text) {
  const r = running.get(id);
  if (!r) return;
  running.delete(id);
  try { r.worker.terminate(); } catch { /* gone */ }
  URL.revokeObjectURL(r.url);
  if (status) bridge.status(id, status, text);
}

function start({ id, code }) {
  stop(id);
  // the addon's code after the prelude; a line marks where it starts, so its errors point at its own lines
  const url = URL.createObjectURL(new Blob([PRELUDE, '\n//# addon code\n', code, `\n//# sourceURL=addon:${id}`], { type: 'text/javascript' }));
  let worker;
  try { worker = new Worker(url, { name: id }); } catch (e) { URL.revokeObjectURL(url); bridge.status(id, 'error', 'Couldn’t start: ' + e.message); return; }
  const r = { worker, url, lastPong: Date.now(), count: 0, countAt: Date.now() };
  running.set(id, r);
  worker.onmessage = async (e) => {
    const m = e.data || {};
    // a flood of messages (hundreds a second) is a runaway addon
    const now = Date.now();
    if (now - r.countAt > 1000) { r.count = 0; r.countAt = now; }
    if (++r.count > 400) { stop(id, 'error', 'Stopped: it sent too many requests at once'); return; }
    if (m.t === 'pong') { r.lastPong = now; return; }
    if (m.t === 'log') { bridge.log(id, m.level, m.text); return; }
    if (m.t === 'ui') { bridge.ui(id, m.kind, m.value); return; }
    if (m.t === 'call') {
      let reply;
      try { const res = await bridge.call(id, m.method, Array.isArray(m.args) ? m.args : []); reply = res && res.__error ? { error: res.__error } : { value: res?.value }; } catch (err) { reply = { error: String(err.message || err) }; }
      if (running.get(id) === r) worker.postMessage({ t: 'ret', n: m.n, ...reply });
    }
  };
  worker.onerror = (e) => { bridge.log(id, 'error', e.message || 'Error'); };
  bridge.status(id, 'running');
}

// the watchdog: every 2 s a ping; no answer for 6 s (a loop that never lets go) → stopped
setInterval(() => {
  const now = Date.now();
  for (const [id, r] of running) {
    if (now - r.lastPong > 6000) { stop(id, 'hung', 'Stopped: it stopped responding (an endless loop?)'); continue; }
    try { r.worker.postMessage({ t: 'ping' }); } catch { /* gone */ }
  }
}, 2000);

bridge.on('addonhost:start', start);
bridge.on('addonhost:stop', (id) => stop(id));
bridge.on('addonhost:event', ({ id, type, data }) => { const r = running.get(id); if (r) r.worker.postMessage({ t: 'event', type, data }); });
bridge.ready();
