// AirPods and Beats: battery (each AirPod and the case), whether they're in your ears, the listening mode (Noise
// Cancellation, Transparency, Adaptive, Off) and their other settings, like on a Mac.
//
// How: Apple's headphones speak Apple's accessory protocol (AAP) over a Bluetooth L2CAP channel (PSM 0x1001) once
// they're connected. main/helpers/aap-bridge.py opens that channel (Node can't) and passes packets back and forth; this file
// knows what they mean. The protocol was worked out by the community (written independently from public notes:
// LibrePods' AAP definitions and control-command list, and LinuxPods' / pods-control's model tables). Every packet
// starts 04 00 04 00, then a 16-bit little-endian opcode:
//   04 battery    — count, then per part: [part] 01 [level] [status] 01 (part 02 right, 04 left, 08 case;
//                   status 01 charging, 02 not charging, 04 not there)
//   06 ears       — [primary] [secondary]: 00 in an ear, 01 out, 02 in the case
//   09 control    — [setting] [v1] [v2] 00 00, both ways (they send each setting once at the start, and echo changes)
//   1D about      — null-separated strings: name, model number, maker, serial number, firmware…
//   4B speaking   — 02 00 01 [level]: Conversation Awareness (01/02 you started talking … 08/09 back to normal)
// Without a working channel (an older Python, another app holding it) there's still BlueZ's single battery level.
//
// LIQUID_FAKE_AIRPODS=1: a pretend pair of AirPods Pro 3, to try everything without any.
const { ipcMain, webContents } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const bt = require('./bluetooth');

/* ------------------------------------------------------------------ models */
// caps: anc — Noise Cancellation & Transparency; adaptive — Adaptive Audio, Conversation Awareness, Personalized
// Volume; case — a charging case (else over-ear, one battery); ear — knows when it's being worn; oneBud — noise
// cancellation with one AirPod in; swipe — swipe the stem for volume; look — the picture drawn for it
const M = (name, look, caps) => ({ name, look, ...caps });
const BUDS = { case: true, ear: true };
const MODELS = {
  0x2002: M('AirPods', 'buds', BUDS),
  0x200F: M('AirPods (2nd generation)', 'buds', BUDS),
  0x2013: M('AirPods (3rd generation)', 'buds', BUDS),
  0x2019: M('AirPods 4', 'buds', BUDS),
  0x201B: M('AirPods 4 with Active Noise Cancellation', 'buds', { ...BUDS, anc: true, adaptive: true }),
  0x200E: M('AirPods Pro', 'pro', { ...BUDS, anc: true, oneBud: true }),
  0x2014: M('AirPods Pro (2nd generation)', 'pro', { ...BUDS, anc: true, adaptive: true, oneBud: true, swipe: true }),
  0x2024: M('AirPods Pro (2nd generation, USB-C)', 'pro', { ...BUDS, anc: true, adaptive: true, oneBud: true, swipe: true }),
  0x2027: M('AirPods Pro 3', 'pro', { ...BUDS, anc: true, adaptive: true, oneBud: true, swipe: true }),
  0x200A: M('AirPods Max', 'max', { ear: true, anc: true }),
  0x201F: M('AirPods Max (USB-C)', 'max', { ear: true, anc: true }),
  0x202D: M('AirPods Max 2', 'max', { ear: true, anc: true, adaptive: true }),
  0x2003: M('Powerbeats3', 'beats', {}),
  0x2005: M('BeatsX', 'beats', {}),
  0x2006: M('Beats Solo3', 'beatshead', {}),
  0x2009: M('Beats Studio3', 'beatshead', { anc: true }),
  0x200B: M('Powerbeats Pro', 'beats', BUDS),
  0x200C: M('Beats Solo Pro', 'beatshead', { anc: true }),
  0x2010: M('Beats Flex', 'beats', {}),
  0x2011: M('Beats Studio Buds', 'beats', { case: true, anc: true }),
  0x2012: M('Beats Fit Pro', 'beats', { ...BUDS, anc: true }),
  0x2016: M('Beats Studio Buds +', 'beats', { case: true, anc: true }),
  0x2017: M('Beats Studio Pro', 'beatshead', { anc: true }),
  0x201D: M('Powerbeats Pro 2', 'beats', { ...BUDS, anc: true }),
  0x202F: M('Powerbeats Fit', 'beats', { case: true, anc: true }),
};
const AAP_UUID = '74ec2172-0bad-4d01-8f77-997b2be0722a';
// a model we don't know yet (a newer one): what its name suggests
function guessModel(name) {
  if (/airpods\s*max/i.test(name)) return M('AirPods Max', 'max', { ear: true, anc: true, adaptive: true });
  if (/airpods\s*pro/i.test(name)) return M('AirPods Pro', 'pro', { ...BUDS, anc: true, adaptive: true, oneBud: true, swipe: true });
  if (/airpods/i.test(name)) return M('AirPods', 'buds', BUDS);
  return M('Beats', 'beats', { case: true, anc: true });
}
/** An Apple (or Beats) headphone from BlueZ's device: its model, or null when it isn't one. */
function identify(d) {
  const m = /v004Cp([0-9A-Fa-f]{4})/.exec(d.modalias || '');
  const product = m ? parseInt(m[1], 16) : null;
  if (product != null && MODELS[product]) return { product, ...MODELS[product] };
  const apple = !!m || (d.uuids || []).some((u) => u.toLowerCase() === AAP_UUID);
  if (apple && (/airpods|beats|powerbeats/i.test(d.name) || (d.uuids || []).some((u) => u.toLowerCase() === AAP_UUID))) return { product, ...guessModel(d.name) };
  if (!m && /^(.*'s )?airpods/i.test(d.name || '')) return { product: null, ...guessModel(d.name) };
  return null;
}

/* ------------------------------------------------------------------ packets */
const HEX = (s) => s.replace(/\s+/g, '');
const HANDSHAKE = HEX('00 00 04 00 01 00 02 00 00 00 00 00 00 00 00 00');
const FEATURES = HEX('04 00 04 00 4d 00 ff 00 00 00 00 00 00 00');   // Conversation Awareness while playing, Adaptive
const NOTIFY = HEX('04 00 04 00 0f 00 ff ff ff ff');
const b2 = (n) => n.toString(16).padStart(2, '0');
const control = (id, v1, v2 = 0) => `0400040009 00${b2(id)}${b2(v1 & 255)}${b2(v2 & 255)}0000`.replace(/\s/g, '');
const renamePacket = (name) => { const b = Buffer.from(String(name).slice(0, 32), 'utf8'); return `040004001a0001${b2(b.length)}00${b.toString('hex')}`; };

// the settings this file knows by name (control-command ids)
const CTL = {
  mic: 0x01, earDetection: 0x0A, mode: 0x0D, pressSpeed: 0x17, holdDuration: 0x18, cycle: 0x1A, oneBud: 0x1B,
  autoConnect: 0x20, swipeInterval: 0x23, swipe: 0x25, personalVolume: 0x26, conversation: 0x28, adaptiveLevel: 0x2E,
  caseTone: 0x31, allowOff: 0x34,
};
const CTL_NAMES = Object.fromEntries(Object.entries(CTL).map(([k, v]) => [v, k]));
const PART = { 0x02: 'right', 0x04: 'left', 0x08: 'case', 0x01: 'single' };
const EAR = { 0: 'in', 1: 'out', 2: 'case' };

/* ------------------------------------------------------------------ state */
const pods = new Map();   // address → device (below)
let fake = null;

function blank(d, model) {
  return {
    address: d.address, path: d.path, name: d.name, connected: !!d.connected, model: model.name, product: model.product, look: model.look,
    caps: { anc: !!model.anc, adaptive: !!model.adaptive, case: !!model.case, ear: !!model.ear, oneBud: !!model.oneBud, swipe: !!model.swipe },
    link: 'off',              // the AAP channel: off | connecting | open | unavailable
    battery: {},              // left / right / case / single: { level, charging }
    bluezBattery: d.battery,  // BlueZ's own number (fallback)
    ears: null,               // [primary, secondary]: in | out | case
    settings: {},             // by name (CTL): [v1, v2]
    info: {},                 // modelNumber, serial, firmware
    speaking: null,           // Conversation Awareness level, while it's happening
  };
}
// what the pages get: the device as it is, with its listening mode spelled out
function view(p) {
  const { bridge, retry, retryTimer, buf, ...rest } = p;
  return { ...rest, mode: p.settings.mode?.[0] ?? null };
}
const list = () => [...pods.values()].map(view);
let sendTimer = null;
function changed() {
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => {
    const st = list();
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send('pods:changed', st);
  }, 60);
}
// Conversation Awareness happens in the moment: passed on straight away, not with the rest
function speakingNow(p, level) {
  p.speaking = level;
  for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send('pods:speaking', p.address, level);
}

function parse(p, hex) {
  const b = Buffer.from(hex, 'hex');
  if (b.length < 6 || b[0] !== 4 || b[2] !== 4) return;
  const op = b[4] | (b[5] << 8);
  if (op === 0x04 && b.length >= 7) {
    const n = b[6], out = {};
    for (let i = 0; i < n && 7 + i * 5 + 4 <= b.length; i++) {
      const o = 7 + i * 5, part = PART[b[o]], level = b[o + 2], st = b[o + 3];
      if (!part || st === 4 || level > 100) continue;   // not there (in the case with the lid shut, or out of range)
      out[part] = { level, charging: st === 1 };
    }
    p.battery = out;
  } else if (op === 0x06 && b.length >= 8) {
    p.ears = [EAR[b[6]] || 'out', EAR[b[7]] || 'out'];
  } else if (op === 0x09 && b.length >= 9) {
    const name = CTL_NAMES[b[6]] || 'x' + b2(b[6]);
    p.settings[name] = [b[7], b[8] ?? 0];
  } else if (op === 0x1D) {
    // strings between zero bytes; the model number looks like A3064, the serial number follows the maker
    const strs = b.subarray(6).toString('latin1').split('\0').map((s) => s.replace(/[^\x20-\x7e]/g, '').trim()).filter((s) => s.length > 1);
    const mk = strs.findIndex((s) => /^Apple/i.test(s));
    p.info = {
      modelNumber: strs.find((s) => /^A\d{4}$/.test(s)) || p.info.modelNumber,
      serial: mk >= 0 ? strs[mk + 1] : p.info.serial,
      firmware: mk >= 0 ? strs.slice(mk + 2).find((s) => /^\d+[A-Z]\d+|^\d+\.\d+/.test(s)) : p.info.firmware,
    };
  } else if (op === 0x4B && b.length >= 10) {
    speakingNow(p, b[9]);
    return;
  } else return;
  changed();
}

/* ------------------------------------------------------------------ the channel */
const BRIDGE = path.join(__dirname, '..', 'helpers', 'aap-bridge.py');
function open(p) {
  if (p.bridge || fake) return;
  p.link = 'connecting'; changed();
  let child;
  try { child = spawn('python3', ['-I', BRIDGE, p.address], { stdio: ['pipe', 'pipe', 'ignore'] }); } catch { p.link = 'unavailable'; changed(); return; }
  p.bridge = child; p.buf = '';
  child.on('error', () => { p.bridge = null; p.link = 'unavailable'; changed(); });
  child.stdout.on('data', (chunk) => {
    p.buf += chunk.toString();
    let i;
    while ((i = p.buf.indexOf('\n')) >= 0) {
      const line = p.buf.slice(0, i).trim(); p.buf = p.buf.slice(i + 1);
      if (line === 'open') {
        p.link = 'open'; p.retry = 0;
        send(p, HANDSHAKE);
        // (after the handshake has had a moment)
        setTimeout(() => { if (p.caps.adaptive) send(p, FEATURES); send(p, NOTIFY); }, 150);
        changed();
      } else if (line.startsWith('rx ')) parse(p, line.slice(3));
    }
  });
  child.on('exit', () => {
    if (p.bridge !== child) return;
    p.bridge = null;
    if (!pods.has(p.address) || !p.connected) return;
    // dropped while still connected: try again a few times, waiting longer each time (they may be busy switching
    // to another device, or BlueZ is still setting the connection up)
    p.retry = (p.retry || 0) + 1;
    if (p.retry > 6) { p.link = 'unavailable'; changed(); return; }
    p.link = 'connecting'; changed();
    clearTimeout(p.retryTimer);
    p.retryTimer = setTimeout(() => { if (pods.get(p.address) === p && p.connected) open(p); }, Math.min(30_000, 2000 * 2 ** (p.retry - 1)));
  });
}
function close(p) {
  clearTimeout(p.retryTimer);
  const c = p.bridge; p.bridge = null;
  try { c?.stdin.end(); c?.kill(); } catch { /* already gone */ }
  p.link = 'off';
}
function send(p, hex) {
  if (fake) return fakeSend(p, hex);
  if (!p.bridge || p.link !== 'open') return false;
  try { p.bridge.stdin.write(hex + '\n'); return true; } catch { return false; }
}

/* ------------------------------------------------------------------ following BlueZ */
let busy = false, again = false;
async function reconcile() {
  if (fake) return;
  if (busy) { again = true; return; }
  busy = true;
  try {
    const st = await bt.state().catch(() => null);
    const seen = new Set();
    for (const d of st?.devices || []) {
      if (!d.paired) continue;
      const model = identify(d);
      if (!model) continue;
      seen.add(d.address);
      let p = pods.get(d.address);
      if (!p) { p = blank(d, model); pods.set(d.address, p); }
      p.name = d.name; p.path = d.path; p.bluezBattery = d.battery;
      if (d.connected && !p.connected) { p.connected = true; p.retry = 0; open(p); }
      else if (!d.connected && p.connected) { p.connected = false; close(p); p.battery = {}; p.ears = null; p.speaking = null; }
      else if (d.connected && !p.bridge && p.link === 'off') open(p);
    }
    for (const [a, p] of pods) if (!seen.has(a)) { close(p); pods.delete(a); }
    changed();
  } finally {
    busy = false;
    if (again) { again = false; reconcile(); }
  }
}

/* ------------------------------------------------------------------ changing settings */
async function set(address, key, value) {
  const p = pods.get(address);
  if (!p) throw new Error('Those AirPods aren’t connected.');
  if (key === 'name') {
    const name = String(value || '').trim().slice(0, 32);
    if (!name) return false;
    send(p, renamePacket(name));
    if (!fake) await bt.rename(p.path, name).catch(() => {});
    p.name = name; changed();
    return true;
  }
  const id = CTL[key];
  if (id == null) throw new Error('Unknown setting: ' + key);
  const [v1, v2] = Array.isArray(value) ? value : [value, 0];
  if (!send(p, control(id, v1, v2)) && !fake) throw new Error('The AirPods aren’t answering right now.');
  p.settings[key] = [v1, v2 ?? 0];   // they echo it back; shown straight away meanwhile
  changed();
  return true;
}

/** Their batteries for the Batteries widget (main/core/system.js). */
function batteries() {
  const out = [];
  for (const p of pods.values()) {
    if (!p.connected) continue;
    const b = p.battery, short = p.look === 'max' || p.look === 'beatshead' ? p.name : null;
    const add = (part, label) => { if (b[part]) out.push({ name: label, kind: 'airpods-' + part, look: p.look, percent: b[part].level, charging: b[part].charging }); };
    if (short || b.single) { const x = b.single || b.left || b.right; if (x) out.push({ name: p.name, kind: 'airpods-single', look: p.look, percent: x.level, charging: x.charging }); else if (p.bluezBattery != null) out.push({ name: p.name, kind: 'airpods-single', look: p.look, percent: p.bluezBattery, charging: false }); continue; }
    if (!b.left && !b.right && !b.case) { if (p.bluezBattery != null) out.push({ name: p.name, kind: 'airpods-pair', look: p.look, percent: p.bluezBattery, charging: false }); continue; }
    const beats = p.look === 'beats';
    add('left', beats ? 'Left' : 'Left AirPod'); add('right', beats ? 'Right' : 'Right AirPod'); add('case', 'Case');
  }
  return out;
}

/* ------------------------------------------------------------------ pretend AirPods */
function startFake() {
  fake = true;
  const d = { address: 'FA:KE:00:AA:PP:03', path: '/fake/airpods', name: 'AirPods Pro', connected: true, battery: 80 };
  const p = blank(d, { product: 0x2027, ...MODELS[0x2027] });
  p.link = 'open';
  p.battery = { left: { level: 85, charging: false }, right: { level: 80, charging: false }, case: { level: 45, charging: true } };
  p.ears = ['in', 'in'];
  p.settings = { mode: [4, 0], conversation: [1, 0], personalVolume: [1, 0], oneBud: [1, 0], earDetection: [1, 0], adaptiveLevel: [50, 0], cycle: [0x0E, 0], allowOff: [2, 0], mic: [0, 0], pressSpeed: [0, 0], holdDuration: [0, 0], swipe: [1, 0], swipeInterval: [0, 0], caseTone: [1, 0], autoConnect: [1, 0] };
  p.info = { modelNumber: 'A3064', serial: 'FAKE1234XYZ', firmware: '8A356' };
  pods.set(d.address, p);
  // a slow drain, so it looks alive
  setInterval(() => { for (const k of ['left', 'right']) if (p.battery[k].level > 5) p.battery[k].level -= 1; changed(); }, 120_000);
}
function fakeSend() { return true; }

function register() {
  ipcMain.handle('pods:state', () => list());
  ipcMain.handle('pods:set', async (_e, address, key, value) => { try { return await set(String(address), String(key), value); } catch (e) { return { __error: e.message }; } });
  ipcMain.handle('pods:connect', async (_e, address, on) => {
    const p = pods.get(String(address));
    if (!p || fake) return { ok: !!p };
    return bt.connect(p.path, !!on);
  });
  if (process.env.LIQUID_FAKE_AIRPODS === '1') { startFake(); return; }
  bt.onChange(() => reconcile());
  reconcile();
  // (a channel that couldn't be opened is tried again now and then, in case whatever held it let go)
  setInterval(() => { for (const p of pods.values()) if (p.connected && p.link === 'unavailable') { p.retry = 0; open(p); } reconcile(); }, 60_000);
}

/** Names of the connected ones (UPower lists them too, as one battery: that entry is left out). */
const names = () => [...pods.values()].filter((p) => p.connected).map((p) => p.name);

module.exports = { register, batteries, names, identify, MODELS, _test: { parse, blank, control, renamePacket } };
