// The addon host's only way out (renderer/addonhost.html, sandboxed): messages to main/addons/addons.js, which checks
// every one against the addon's permissions. Nothing else from Electron or Node is reachable from the host page.
const { contextBridge, ipcRenderer } = require('electron');

const IN = new Set(['addonhost:start', 'addonhost:stop', 'addonhost:event']);
contextBridge.exposeInMainWorld('hostBridge', {
  ready: () => ipcRenderer.send('addonhost:ready'),
  status: (id, status, text) => ipcRenderer.send('addonhost:status', String(id), String(status), String(text || '')),
  log: (id, level, text) => ipcRenderer.send('addonhost:log', String(id), String(level), String(text).slice(0, 2000)),
  ui: (id, kind, value) => ipcRenderer.send('addonhost:ui', String(id), String(kind), value),
  call: (id, method, args) => ipcRenderer.invoke('addonhost:call', String(id), String(method), args),
  on: (ch, fn) => { if (IN.has(ch)) ipcRenderer.on(ch, (_e, msg) => fn(msg)); },
});
