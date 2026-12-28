// The connection to LiquidDesktop's Wayland compositor (compositor/, the liquid-compositor program).
//
// In a session the compositor draws the screen, owns the keyboard, pointer and monitors, and runs Xwayland; the
// window manager's decisions (main/session/wm.js) stay here in JavaScript and are sent to it over a socket
// ($LIQUID_WM_SOCKET). Commands go out as one line each, words separated by spaces (text that may hold spaces as
// hex); the compositor answers with JSON lines: events ({ ev: … }) and replies to requests ({ re: seq, … }).
// compositor/ipc.c lists every command.
//
// Other modules (displays, input devices, idle, the clipboard…) use the same connection through get().
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const hex = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('hex') || '00';

class Compositor extends EventEmitter {
  constructor(socketPath) {
    super();
    this.path = socketPath;
    this.seq = 0;
    this.waiting = new Map();   // seq → { resolve, timer }
    this.buf = '';
    this.sock = null;
    this.setMaxListeners(50);
    this.outputs = [];          // the monitors, as last reported (compositor/output.c, outputs_json)
    this.on('outputs', (m) => { this.outputs = m.outputs || []; });
  }

  /** The monitors that are on, in layout coordinates: [{ name, x, y, w, h, scale, primary }]. */
  monitors() {
    return this.outputs.filter((o) => o.enabled).map((o) => ({ name: o.name, x: o.x, y: o.y, w: o.lw, h: o.lh, scale: o.scale, primary: o.primary }));
  }

  /** Connects (trying for a few seconds: the compositor starts LiquidDesktop as soon as its socket is up). */
  connect(timeoutMs = 8000) {
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const attempt = () => {
        const s = net.createConnection(this.path);
        s.once('connect', () => {
          this.sock = s;
          s.setEncoding('utf8');
          s.on('data', (d) => this.onData(d));
          s.on('close', () => { this.sock = null; this.emit('disconnected'); for (const w of this.waiting.values()) { clearTimeout(w.timer); w.resolve(null); } this.waiting.clear(); });
          s.on('error', () => {});
          resolve(this);
        });
        s.once('error', (e) => {
          s.destroy();
          if (Date.now() - t0 > timeoutMs) reject(new Error(`no compositor at ${this.path}: ${e.message}`));
          else setTimeout(attempt, 150);
        });
      };
      attempt();
    });
  }

  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { if (process.env.LIQUID_WM_DEBUG) console.warn('[compositor] bad line', line.slice(0, 200)); continue; }
      if (m.re != null) {
        const w = this.waiting.get(m.re);
        if (w) { this.waiting.delete(m.re); clearTimeout(w.timer); w.resolve(m); }
        continue;
      }
      if (process.env.LIQUID_WM_DEBUG && m.ev !== 'motion') console.log('[compositor] ←', line.slice(0, 300));
      try { this.emit(m.ev, m); this.emit('event', m); } catch (e) { console.error('[compositor] event', m.ev, e); }
    }
  }

  get connected() { return !!this.sock; }

  /** A command without an answer. Numbers and words as they are; text through hex(). */
  send(...words) {
    if (!this.sock) return false;
    const line = words.map((w) => (typeof w === 'number' ? String(Math.round(w)) : String(w))).join(' ');
    if (process.env.LIQUID_WM_DEBUG && !/^(move|pointer|blur|input) /.test(line)) console.log('[compositor] →', line.slice(0, 300));
    this.sock.write(line + '\n');
    return true;
  }

  /** A command that answers: its sequence number goes first. Resolves with the reply, or null (no compositor, timeout). */
  request(cmd, ...args) {
    if (!this.sock) return Promise.resolve(null);
    const seq = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(seq); resolve(null); }, 5000);
      this.waiting.set(seq, { resolve, timer });
      this.send(cmd, seq, ...args);
    });
  }

  /**
   * A picture of a window (frame and app together) or of a whole monitor (`output`: a name, or '*' for the main
   * one), as BGRA pixels: { w, h, data }. The compositor writes them to a file in the runtime directory.
   */
  async capture(what, id) {
    const dir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
    const file = path.join(dir, `liquid-capture-${process.pid}-${++this.seq}.raw`);
    const r = what === 'output' ? await this.request('capture-output', id || '*', file) : await this.request('capture', id, file);
    try {
      if (!r || !r.ok || !r.w || !r.h) return null;
      const data = fs.readFileSync(file);
      if (data.length < r.w * r.h * 4) return null;
      return { w: r.w, h: r.h, data };
    } catch { return null; } finally { fs.rm(file, { force: true }, () => {}); }
  }
}

let shared = null;
/** The session's connection (made by main/session/wm.js), or null outside a Wayland session. */
function get() { return shared && shared.connected ? shared : null; }
function set(c) { shared = c; }
/** Is LiquidDesktop running inside its own compositor? (Set by the session script, before anything connects.) */
const inSession = () => !!process.env.LIQUID_WM_SOCKET;

module.exports = { Compositor, get, set, hex, inSession };
