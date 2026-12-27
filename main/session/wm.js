// LiquidDesktop window manager — a small X11 WM in plain JavaScript (node `x11`, no native modules).
//
// The UI is the LiquidDesktop web app. This module only does the X11 plumbing so that web UI can be a
// real desktop: it stacks the web layers (desktop at the bottom, menu bar/Dock/popovers on top), and wraps
// every normal Linux app window in a frame window whose title bar is drawn by the web app, so native
// apps automatically get the macOS-style chrome. Moving, resizing, focus, tiling, Spaces, minimize and
// keyboard shortcuts are handled here and reported to the web UI.
const x11 = require('x11');
const { loadCursor } = require('./xcursor');
const { EventEmitter } = require('events');
const EM = x11.eventMask;

const ATOM_NAMES = ['WM_PROTOCOLS', 'WM_DELETE_WINDOW', 'WM_TAKE_FOCUS', 'WM_STATE', 'WM_CHANGE_STATE', 'WM_TRANSIENT_FOR', 'WM_CLASS', 'WM_NAME',
  'WM_NORMAL_HINTS', 'UTF8_STRING', '_NET_SUPPORTED', '_NET_SUPPORTING_WM_CHECK', '_NET_WM_NAME', '_NET_CLIENT_LIST', '_NET_CLIENT_LIST_STACKING',
  '_NET_ACTIVE_WINDOW', '_NET_WM_WINDOW_TYPE', '_NET_WM_WINDOW_TYPE_DOCK', '_NET_WM_WINDOW_TYPE_DESKTOP', '_NET_WM_WINDOW_TYPE_DIALOG',
  '_NET_WM_WINDOW_TYPE_UTILITY', '_NET_WM_WINDOW_TYPE_SPLASH', '_NET_WM_WINDOW_TYPE_NOTIFICATION', '_NET_WM_WINDOW_TYPE_TOOLBAR',
  '_NET_WM_WINDOW_TYPE_MENU', '_NET_WM_WINDOW_TYPE_DROPDOWN_MENU', '_NET_WM_WINDOW_TYPE_POPUP_MENU', '_NET_WM_WINDOW_TYPE_TOOLTIP',
  '_NET_WM_WINDOW_TYPE_COMBO', '_NET_WM_WINDOW_TYPE_DND', '_NET_WM_WINDOW_TYPE_NORMAL', '_NET_WM_STATE', '_NET_WM_STATE_FULLSCREEN',
  '_NET_WM_STATE_MAXIMIZED_VERT', '_NET_WM_STATE_MAXIMIZED_HORZ', '_NET_WM_STATE_HIDDEN', '_NET_WM_STATE_FOCUSED', '_NET_WM_MOVERESIZE',
  '_NET_CLOSE_WINDOW', '_NET_FRAME_EXTENTS', '_NET_REQUEST_FRAME_EXTENTS', '_NET_WORKAREA', '_NET_NUMBER_OF_DESKTOPS', '_NET_CURRENT_DESKTOP',
  '_NET_WM_DESKTOP', '_NET_DESKTOP_GEOMETRY', '_NET_WM_PID', '_MOTIF_WM_HINTS', 'ATOM', 'CARDINAL', 'WINDOW', 'STRING', '_NET_WM_CM_S0',
  '_NET_WM_WINDOW_OPACITY', '_LIQUID_GLASS', '_LIQUID_GLASS_RECTS'];

const ANY_MODIFIER = 0x8000, ANY_BUTTON = 0;
// Alt-dragging a window: where it tiles, from the pointer's place on the monitor (same as renderer/js/wm/tiling.js)
function zoneAt(x, y) {
  if (x < 1 / 3) return y < 0.25 ? 'tl' : y > 0.75 ? 'bl' : 'left';
  if (x > 2 / 3) return y < 0.25 ? 'tr' : y > 0.75 ? 'br' : 'right';
  return y < 1 / 3 ? 'top' : y > 2 / 3 ? 'bottom' : 'fill';
}
const SHIFT = 1, LOCK = 2, CTRL = 4, ALT = 8, NUMLOCK = 16, SUPER = 64;
const BUTTON1 = 0x100;
const TB = 36;          // title bar height of native frames
const EDGE = 0;         // no visible border around native frames (resizing uses invisible handles, see HANDLE)
const HANDLE = 6;
const DEBUG = !!process.env.LIQUID_WM_DEBUG;       // width of the invisible resize handles along a native window's sides and bottom

// keysyms used for global shortcuts
const KS = { space: 0x20, period: 0x2e, equal: 0x3d, minus: 0x2d, 8: 0x38, s: 0x73, v: 0x76, r: 0x72, Tab: 0xff09, F3: 0xffc0, F4: 0xffc1, F11: 0xffc8, q: 0x71, w: 0x77, m: 0x6d, f: 0x66, 3: 0x33, Print: 0xff61,
  Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54, F4alt: 0xffc1, Alt_L: 0xffe9, Alt_R: 0xffea, Super_L: 0xffeb, Super_R: 0xffec,
  VolUp: 0x1008ff13, VolDown: 0x1008ff11, Mute: 0x1008ff12, BrightUp: 0x1008ff02, BrightDown: 0x1008ff03, Play: 0x1008ff14, Next: 0x1008ff17, Prev: 0x1008ff16 };

const SHORTCUTS = [
  ['spotlight', ALT, 'space'], ['spotlight', SUPER, 'space'],
  // Accessibility › Zoom: Super+Alt+8 turns it on and off, Super+Alt+= / − zoom in and out (⌥⌘8, ⌥⌘= on a Mac)
  ['zoom-toggle', SUPER | ALT, '8'], ['zoom-in', SUPER | ALT, 'equal'], ['zoom-out', SUPER | ALT, 'minus'],
  // Emoji & Symbols: Ctrl+Cmd+Space like on a Mac (Cmd is Alt or Super here), or Super+. like on Windows
  ['emoji', CTRL | ALT, 'space'], ['emoji', CTRL | SUPER, 'space'], ['emoji', SUPER, 'period'],
  // Clipboard History: Super+V, like Windows (the Mac has none built in)
  ['clipboard', SUPER, 'v'],
  ['switcher-next', ALT, 'Tab'], ['switcher-prev', ALT | SHIFT, 'Tab'], ['switcher-next', SUPER, 'Tab'],
  ['mission', 0, 'F3'], ['mission', CTRL, 'Up'], ['launcher', 0, 'F4'], ['desktop', 0, 'F11'],
  ['lock', CTRL | ALT, 'q'], ['lock', CTRL | SUPER, 'q'], ['screenshot', 0, 'Print'], ['screenshot', ALT | SHIFT, '3'], ['screenshot-tool', SUPER | SHIFT, 's'], ['screen-record', SUPER | SHIFT, 'r'],
  ['close', ALT, 'w'], ['close', ALT, 'F4alt'], ['minimize', ALT, 'm'], ['quit', ALT, 'q'], ['fullscreen', CTRL | ALT, 'f'],
  ['tile-left', ALT | SHIFT, 'Left'], ['tile-right', ALT | SHIFT, 'Right'], ['tile-fill', ALT | SHIFT, 'Up'], ['tile-center', ALT | SHIFT, 'Down'],
  // like the Mac's Fn+Ctrl+arrows: Ctrl+Super+arrows tile to that half, Ctrl+Super+R returns to the previous size
  ['tile-left', CTRL | SUPER, 'Left'], ['tile-right', CTRL | SUPER, 'Right'], ['tile-top', CTRL | SUPER, 'Up'], ['tile-bottom', CTRL | SUPER, 'Down'], ['tile-restore', CTRL | SUPER, 'r'],
  ['space-left', CTRL | ALT, 'Left'], ['space-right', CTRL | ALT, 'Right'],
  ['volume-up', 0, 'VolUp'], ['volume-down', 0, 'VolDown'], ['mute', 0, 'Mute'], ['brightness-up', 0, 'BrightUp'], ['brightness-down', 0, 'BrightDown'],
  ['media-play', 0, 'Play'], ['media-next', 0, 'Next'], ['media-prev', 0, 'Prev'],
];

// WM_NORMAL_HINTS → client size limits. Layout: flags, x, y, w, h, min w/h (flag 16), max w/h (flag 32),
// resize steps w/h, min aspect num/den, max aspect num/den (flag 128), base w/h (flag 256), gravity.
// min == max means the window can't be resized (a fixed-size dialog).
function sizeHints(h) {
  const r = { minW: 0, minH: 0, maxW: 0, maxH: 0, fixed: false };
  if (!h || h.length < 9) return r;
  if (h[0] & 16) { r.minW = h[5]; r.minH = h[6]; } else if ((h[0] & 256) && h.length > 16) { r.minW = h[15]; r.minH = h[16]; }
  if (h[0] & 32) { r.maxW = h[7] > 0 && h[7] < 32768 ? h[7] : 0; r.maxH = h[8] > 0 && h[8] < 32768 ? h[8] : 0; }
  r.fixed = !!(r.maxW && r.maxH && r.minW === r.maxW && r.minH === r.maxH);
  // a fixed aspect ratio (flag 128, min aspect = max aspect): resizing keeps its shape (zoomed Android apps)
  if ((h[0] & 128) && h.length > 14 && h[12] && h[14] && h[11] * h[14] === h[13] * h[12]) r.aspect = h[11] / h[12];
  return r;
}
function clampToHints(w, cw, ch) {
  const s = w.hints || {};
  if (s.minW) cw = Math.max(cw, s.minW);
  if (s.minH) ch = Math.max(ch, s.minH);
  if (s.maxW) cw = Math.min(cw, s.maxW);
  if (s.maxH) ch = Math.min(ch, s.maxH);
  return [cw, ch];
}

class WindowManager extends EventEmitter {
  constructor() {
    super();
    this.windows = new Map();      // id → managed window
    this.byXid = new Map();        // client xid or frame xid → managed window
    this.ours = new Map();         // xid → { role, id?, appId? } for windows LiquidDesktop itself created
    this.stack = [];               // managed windows, bottom → top
    this.others = new Set();       // unmanaged mapped windows we must keep above (notifications, foreign docks)
    this.focused = null;
    this.space = 0;
    this.spaces = 2;
    this.workarea = { top: 30, bottom: 80 };
    this.seq = 0;
    this.locked = false;
    this.showingDesktop = false;
    // Monitors, in screen pixels (set from Electron's display list by main/session/session.js). The primary one holds the
    // Dock and the main menu bar; every monitor gets its own desktop (wallpaper) and menu bar window.
    this.mons = [];
    this.shells = new Map();       // shell window xid → { ox, oy, w, h, work: {top, bottom}, blurPool, primary }
    this.desktops = new Set();     // desktop (wallpaper) window xids, one per monitor
  }

  /* ================================================================ connection */
  start() {
    return new Promise((resolve, reject) => {
      x11.createClient({ display: process.env.DISPLAY }, (err, display) => {
        if (err) return reject(err);
        this.display = display;
        this.X = display.client;
        // node-x11 bug: ConfigureRequest's value-mask is read from the border-width field (always 0 here),
        // so every "please resize me" from an app looked like "change nothing". Read the real mask.
        const unpack = this.X.unpackEvent;
        this.X.unpackEvent = function (type, seq, extra, code, raw, headerBuf) {
          const ev = unpack.call(this, type, seq, extra, code, raw, headerBuf);
          if ((type & 0x7f) === 23) { try { ev.mask = raw.unpack('LLssSSSS')[7]; } catch { /* keep */ } }
          return ev;
        };
        // node-x11 bug: core requests wrap the request counter at 65535, but extension requests (Shape, XFixes,
        // Composite, RandR…) just do `seq_num++`. When one of those lands on the wrap, the counter climbs past
        // 65535 for good and no reply ever matches its request again, so everything that waits on X (moving,
        // closing, minimizing, leaving fullscreen) hangs while events keep coming. That takes a long session
        // (hours of video). X numbers requests in 16 bits, so keep the counter in 16 bits whoever bumps it.
        let seq = this.X.seq_num & 0xffff;
        Object.defineProperty(this.X, 'seq_num', { configurable: true, get: () => seq, set: (v) => { seq = v & 0xffff; } });
        this.root = display.screen[0].root;
        this.rw = this.sw = display.screen[0].pixel_width;
        this.rh = this.sh = display.screen[0].pixel_height;
        this.mons = [{ x: 0, y: 0, w: this.sw, h: this.sh, primary: true }];
        this.X.on('error', (e) => { if (process.env.LIQUID_WM_DEBUG) console.warn('[wm] X error', e.message || e); });
        this.X.on('event', (ev) => { try { this.onEvent(ev); } catch (e) { console.error('[wm] event handler', ev.name, e); } });
        this.internAtoms().then(() => this.becomeWM()).then(resolve, reject);
      });
    });
  }

  internAtoms() {
    this.A = {};
    return Promise.all(ATOM_NAMES.map((n) => new Promise((res) => this.X.InternAtom(false, n, (e, a) => { this.A[n] = a; res(); }))));
  }

  async becomeWM() {
    const X = this.X, A = this.A;
    await new Promise((resolve, reject) => {
      X.ChangeWindowAttributes(this.root, { eventMask: EM.SubstructureRedirect | EM.SubstructureNotify | EM.PropertyChange }, (err) => {
        if (err) reject(new Error('Another window manager is already running on this display.')); else resolve();
      });
      // ChangeWindowAttributes has no reply; a round-trip tells us whether it failed
      X.GetInputFocus(() => resolve());
    });
    // _NET_SUPPORTING_WM_CHECK window
    this.check = X.AllocID();
    X.CreateWindow(this.check, this.root, -10, -10, 1, 1, 0, 0, 0, 0, { overrideRedirect: 1 });
    const win32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
    X.ChangeProperty(0, this.root, A._NET_SUPPORTING_WM_CHECK, A.WINDOW, 32, win32(this.check));
    X.ChangeProperty(0, this.check, A._NET_SUPPORTING_WM_CHECK, A.WINDOW, 32, win32(this.check));
    X.ChangeProperty(0, this.check, A._NET_WM_NAME, A.UTF8_STRING, 8, Buffer.from('LiquidDesktop'));
    const supported = ['_NET_SUPPORTED', '_NET_SUPPORTING_WM_CHECK', '_NET_WM_NAME', '_NET_CLIENT_LIST', '_NET_CLIENT_LIST_STACKING', '_NET_ACTIVE_WINDOW',
      '_NET_WM_WINDOW_TYPE', '_NET_WM_STATE', '_NET_WM_STATE_FULLSCREEN', '_NET_WM_STATE_MAXIMIZED_VERT', '_NET_WM_STATE_MAXIMIZED_HORZ', '_NET_WM_STATE_HIDDEN',
      '_NET_WM_MOVERESIZE', '_NET_CLOSE_WINDOW', '_NET_FRAME_EXTENTS', '_NET_REQUEST_FRAME_EXTENTS', '_NET_WORKAREA', '_NET_NUMBER_OF_DESKTOPS', '_NET_CURRENT_DESKTOP', '_NET_WM_DESKTOP'];
    X.ChangeProperty(0, this.root, A._NET_SUPPORTED, A.ATOM, 32, Buffer.concat(supported.map((n) => win32(A[n]))));
    this.setCardinal(this.root, '_NET_NUMBER_OF_DESKTOPS', [this.spaces]);
    this.setCardinal(this.root, '_NET_CURRENT_DESKTOP', [0]);
    this.setCardinal(this.root, '_NET_DESKTOP_GEOMETRY', [this.sw, this.sh]);
    this.updateWorkarea();
    // an input-only "catcher" below the shell: while a popover is open, clicks outside it land here
    this.catcher = X.AllocID();
    X.CreateWindow(this.catcher, this.root, 0, 0, this.sw, this.sh, 0, 0, x11.InputOnly, 0, { overrideRedirect: 1, eventMask: EM.ButtonPress });
    // thin invisible strips along the bottom/top edge: resting the pointer there reveals a hidden Dock / menu bar
    this.edges = {};
    for (const side of ['bottom', 'top']) {
      const id = X.AllocID();
      const hgt = side === 'bottom' ? 2 : 1;
      X.CreateWindow(id, this.root, 0, side === 'bottom' ? this.sh - hgt : 0, this.sw, hgt, 0, 0, x11.InputOnly, 0, { overrideRedirect: 1, eventMask: EM.EnterWindow | EM.LeaveWindow });
      this.edges[side] = { id, armed: false, timer: null, hgt };
    }
    // Shape extension, for the shell's drawable/clickable regions
    await new Promise((res) => X.require('shape', (err, Shape) => { this.Shape = err ? null : Shape; res(); }));
    // RandR: hear about monitors being plugged in, unplugged and reconfigured straight from the X server (Electron's
    // screen events alone can come late, or not at all, mid mode set). 'randr' fires once the changes have stopped
    // for a moment; 'randr-start' at the first one, so work on the GPU can wait while the driver reconfigures.
    await new Promise((res) => X.require('randr', (err, R) => {
      if (err || !R) { res(); return; }
      this.RandR = R;
      const notifyType = R.firstEvent + 1;   // RRNotify (CRTC / output changes): the x11 module has no parser for it
      let quiet = null, busy = false;
      this.X.on('event', (ev) => {
        if (ev.name !== 'RRScreenChangeNotify' && ev.type !== notifyType) return;
        if (!busy) { busy = true; this.emit('randr-start'); }
        clearTimeout(quiet);
        quiet = setTimeout(() => { busy = false; this.emit('randr'); }, 900);
      });
      try { R.SelectInput(this.root, R.NotifyMask.ScreenChange | R.NotifyMask.CrtcChange | R.NotifyMask.OutputChange); } catch { /* old server */ }
      res();
    }));
    // a normal arrow on the desktop and window edges (the bare X server shows an "X")
    try { this.cursor = await loadCursor(X, this.root); X.ChangeWindowAttributes(this.root, { cursor: this.cursor }); } catch (e) { console.warn('[wm] cursor', e.message); }
    // 32-bit visual for the invisible "blur windows" placed behind each glass surface
    const d32 = this.display.screen[0].depths && this.display.screen[0].depths[32];
    const v32 = d32 && Object.values(d32).find((v) => v.class === 4);
    if (v32) { this.argbVisual = v32.vid; this.argbColormap = X.AllocID(); X.CreateColormap(this.argbColormap, this.root, v32.vid, 0); }
    await this.setupKeys();
    this.startClientGuard();
    this.edgeCursors = {};
    for (const [dir, name] of [['w', 'ew-resize'], ['e', 'ew-resize'], ['s', 'ns-resize'], ['sw', 'nesw-resize'], ['se', 'nwse-resize']]) {
      try { this.edgeCursors[dir] = await loadCursor(X, this.root, name); } catch { /* default arrow */ }
    }
    await this.adoptExisting();
  }

  /* ================================================================ helpers */
  setCardinal(wid, prop, values) {
    const b = Buffer.alloc(4 * values.length);
    values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4));
    this.X.ChangeProperty(0, wid, this.A[prop], this.A[prop.includes('WINDOW') && prop !== '_NET_WM_WINDOW_TYPE' ? 'WINDOW' : 'CARDINAL'], 32, b);
  }
  setWindows(wid, prop, xids) {
    const b = Buffer.alloc(4 * xids.length);
    xids.forEach((v, i) => b.writeUInt32LE(v, i * 4));
    this.X.ChangeProperty(0, wid, this.A[prop], this.A.WINDOW, 32, b);
  }
  getProp(wid, prop, type = 0, len = 1024) {
    return new Promise((res) => this.X.GetProperty(0, wid, typeof prop === 'number' ? prop : this.A[prop], type, 0, len, (e, p) => res(e || !p ? null : p)));
  }
  async getAtoms(wid, prop) {
    const p = await this.getProp(wid, prop, this.A.ATOM);
    if (!p || !p.data) return [];
    const out = [];
    for (let i = 0; i + 4 <= p.data.length; i += 4) out.push(p.data.readUInt32LE(i));
    return out;
  }
  async getCardinals(wid, prop, type) {
    const p = await this.getProp(wid, prop, type || 0);
    if (!p || !p.data) return [];
    const out = [];
    for (let i = 0; i + 4 <= p.data.length; i += 4) out.push(p.data.readUInt32LE(i));
    return out;
  }
  geometry(wid) { return new Promise((res) => this.X.GetGeometry(wid, (e, g) => res(e ? null : g))); }
  attrs(wid) { return new Promise((res) => this.X.GetWindowAttributes(wid, (e, a) => res(e ? null : a))); }
  pointer() { return new Promise((res) => this.X.QueryPointer(this.root, (e, p) => res(e ? null : p))); }

  async rawTitle(wid) {
    const n = await this.getProp(wid, '_NET_WM_NAME', this.A.UTF8_STRING);
    if (n && n.data && n.data.length) return n.data.toString('utf8');
    const o = await this.getProp(wid, 'WM_NAME');
    return o && o.data ? o.data.toString('latin1') : '';
  }
  // Android (Waydroid) runs inside cage, a small Wayland compositor whose window is just "wlroots - X11-1":
  // it's shown as Android, with Waydroid's icon (see main/apps/android.js)
  async getTitle(wid) {
    const t = await this.rawTitle(wid);
    return /^wlroots - X11-\d+$/.test(t) ? 'Android' : t;
  }
  async getClass(wid) {
    const p = await this.getProp(wid, 'WM_CLASS', this.A.STRING);
    const [inst = '', cls = ''] = p && p.data ? p.data.toString('latin1').split('\0') : [];
    if ((!cls || /wlroots/i.test(cls)) && /^wlroots - X11-\d+$/.test(await this.rawTitle(wid))) return ['waydroid', 'Waydroid'];
    return [inst, cls];
  }

  sendClientMessage(wid, type, data) {
    const b = Buffer.alloc(32);
    b.writeUInt8(33, 0); b.writeUInt8(32, 1); b.writeUInt16LE(0, 2);
    b.writeUInt32LE(wid, 4); b.writeUInt32LE(type, 8);
    data.forEach((v, i) => b.writeUInt32LE(v >>> 0, 12 + i * 4));
    this.X.SendEvent(wid, 0, 0, b);
  }
  // ICCCM: tell a client where it is after we move it without resizing it
  sendConfigureNotify(w) {
    const g = this.clientRect(w);
    const b = Buffer.alloc(32);
    b.writeUInt8(22, 0);
    b.writeUInt32LE(w.client, 4); b.writeUInt32LE(w.client, 8); b.writeUInt32LE(0, 12);
    b.writeInt16LE(g.x, 16); b.writeInt16LE(g.y, 18); b.writeUInt16LE(g.w, 20); b.writeUInt16LE(g.h, 22);
    b.writeUInt16LE(0, 24); b.writeUInt8(0, 26);
    this.X.SendEvent(w.client, 0, EM.StructureNotify, b);
  }

  /* ================================================================ our own windows */
  /** Register a window LiquidDesktop created, before it is shown. role: shell | desktop | frame | app */
  registerOwn(xid, info) { this.ours.set(xid, info); }

  /* ================================================================ events */
  onEvent(ev) {
    switch (ev.name) {
      case 'MapRequest': return this.onMapRequest(ev.wid);
      case 'ConfigureRequest': return this.onConfigureRequest(ev);
      // A top-level window without our frame (an app drawing its own title bar, like VS Code) is a child of the
      // root, so its unmap is reported twice: to the root (SubstructureNotify) and to itself (StructureNotify, which
      // every managed window has). Only the window's own copy counts — otherwise minimizing it (one unmap of ours,
      // one ignoreUnmaps) saw the second copy as the app closing its window: it vanished from the Dock and Mission
      // Control while still running. Switching Spaces hid such windows the same way.
      case 'UnmapNotify': if (ev.event != null && ev.event !== ev.wid && this.byXid.get(ev.wid)?.client === ev.wid) return; return this.onUnmap(ev.wid);
      case 'DestroyNotify': return this.onDestroy(ev.wid);
      case 'PropertyNotify': return this.onProperty(ev);
      case 'ClientMessage': return this.onClientMessage(ev);
      case 'ButtonPress': return this.onButtonPress(ev);
      case 'KeyPress': return this.onKey(ev, true);
      case 'KeyRelease': return this.onKey(ev, false);
      case 'MappingNotify': return this.setupKeys();
      case 'EnterNotify': return this.onEdge(ev.wid, true);
      case 'LeaveNotify': return this.onEdge(ev.wid, false);
    }
  }

  async onMapRequest(wid) {
    const own = this.ours.get(wid);
    if (own) {
      if (own.role === 'shell') { if (own.primary !== false) this.shell = wid; this.shellEntry(wid); this.X.MapWindow(wid); this.restack(); return; }
      if (own.role === 'desktop') { if (own.primary !== false) this.desktop = wid; this.desktops.add(wid); this.X.MapWindow(wid); this.restack(); return; }
      if (own.role === 'frame') { this.X.MapWindow(wid); return; }
      if (own.role === 'app') {
        let w = this.windows.get(own.id);
        if (!w) w = await this.manageApp(wid, own);
        this.showWindow(w);
        return;
      }
    }
    const existing = this.byXid.get(wid);
    if (DEBUG) console.log('[wm] map request', wid, existing ? 'existing ' + existing.id : 'new');
    if (existing) { this.restore(existing.id); return; }
    this.manageNative(wid);
  }

  onConfigureRequest(ev) {
    const w = this.byXid.get(ev.wid);
    const M = ev.mask;
    if (!w) {
      // unmanaged or one of our layer windows: do what it asks
      const opts = {};
      if (M & 1) opts.x = ev.x; if (M & 2) opts.y = ev.y; if (M & 4) opts.width = ev.width; if (M & 8) opts.height = ev.height;
      if (Object.keys(opts).length) this.X.ConfigureWindow(ev.wid, opts);
      return;
    }
    if (ev.wid === w.fb || ev.wid === w.frame) { this.applyGeometry(w); return; }   // the title bar asking for itself
    if (w.fullscreen || w.maximized) { if (w.kind === 'native') this.sendConfigureNotify(w); return; }
    const c = this.clientRect(w);
    // a framed app may resize itself, but where the window sits is up to the user (and the WM)
    const nx = M & 1 && !w.fb ? ev.x : c.x, ny = M & 2 && !w.fb ? ev.y : c.y;
    const [nw, nh] = clampToHints(w, M & 4 ? ev.width : c.w, M & 8 ? ev.height : c.h);
    this.setClientRect(w, nx, ny, nw, nh);
    // an app that grew itself (an Android app reopening at its zoomed size) slides back onto the screen
    if (w.kind === 'native' && (M & 12)) {
      const a = this.area(this.monOf(w)), bottom = a.y + a.h;
      if (w.y + w.h > bottom) w.y = Math.max(a.y, bottom - w.h);
      if (w.x + w.w > a.x + a.w) w.x = Math.max(a.x, a.x + a.w - w.w);
      this.applyGeometry(w);
    }
    this.emit('changed');
    if (w.kind === 'native' && !(M & 12)) this.sendConfigureNotify(w);
  }

  onUnmap(wid) {
    const w = this.byXid.get(wid);
    if (DEBUG && w) console.log('[wm] unmap', wid, 'of', w.id, 'client', w.client, 'ignore', w.ignoreUnmaps);
    if (!w || wid !== w.client) return;
    if (w.ignoreUnmaps > 0) { w.ignoreUnmaps--; return; }
    if (w.kind === 'app') return; // our own windows report closing through DestroyNotify
    this.unmanage(w, true);
  }
  onDestroy(wid) {
    if (DEBUG && this.byXid.has(wid)) console.log('[wm] destroy', wid, 'of', this.byXid.get(wid).id);
    if (this.managing?.has(wid)) this.vanished.add(wid);   // still being set up: manageNative cleans up
    this.ours.delete(wid);
    this.others.delete(wid);
    if (this.desktops.delete(wid) && this.desktop === wid) this.desktop = [...this.desktops][0] || null;
    const sh = this.shells.get(wid);
    if (sh) {
      for (const b of sh.blurPool) this.X.DestroyWindow(b.id);
      this.shells.delete(wid);
      if (this.shell === wid) this.shell = null;
    }
    const w = this.byXid.get(wid);
    if (w && wid === w.client) this.unmanage(w, false);
  }

  async onProperty(ev) {
    const w = this.byXid.get(ev.wid);
    if (!w || ev.wid !== w.client) return;
    if (ev.atom === this.A.WM_NORMAL_HINTS) {
      // the app changed its min/max size: keep the window inside it
      w.hints = sizeHints(await this.getCardinals(w.client, 'WM_NORMAL_HINTS'));
      if (w.hints.minW) w.minW = Math.max(80, w.hints.minW);
      if (w.hints.minH) w.minH = Math.max(40, w.hints.minH);
      w.resizable = !w.hints.fixed;
      if (!w.fullscreen && !w.maximized) {
        const c = this.clientRect(w), [cw, ch] = clampToHints(w, c.w, c.h);
        if (cw !== c.w || ch !== c.h) { this.setClientRect(w, c.x, c.y, cw, ch); this.changed(w); }
      }
      return;
    }
    // which app it is can be set after the window appears (the Android bridge does: main/apps/android.js)
    if (ev.atom === this.A.WM_CLASS) {
      const cls = await this.getClass(w.client);
      if (cls.join('\0') !== (w.wmClass || []).join('\0')) { w.wmClass = cls; this.changed(w); }
      return;
    }
    if (ev.atom === this.A._NET_WM_NAME || ev.atom === this.A.WM_NAME) {
      const t = await this.getTitle(w.client);
      if (t && t !== w.title) { w.title = t; this.changed(w); }
    }
  }

  onClientMessage(ev) {
    const A = this.A, d = ev.data || [];
    const w = this.byXid.get(ev.wid);
    if (ev.message_type === A._NET_ACTIVE_WINDOW && w) this.activate(w.id);
    else if (ev.message_type === A._NET_CLOSE_WINDOW && w) this.close(w.id);
    else if (ev.message_type === A.WM_CHANGE_STATE && w && d[0] === 3) this.minimize(w.id);
    else if (ev.message_type === A._NET_WM_STATE && w) {
      // data: action (0 remove, 1 add, 2 toggle), prop1, prop2
      const props = [d[1], d[2]];
      const set = (cur) => (d[0] === 2 ? !cur : d[0] === 1);
      if (props.includes(A._NET_WM_STATE_FULLSCREEN)) this.setFullscreen(w.id, set(w.fullscreen));
      if (props.includes(A._NET_WM_STATE_MAXIMIZED_VERT) || props.includes(A._NET_WM_STATE_MAXIMIZED_HORZ)) { if (set(w.maximized) !== !!w.maximized) this.toggleMaximize(w.id); }
      if (props.includes(A._NET_WM_STATE_HIDDEN) && set(w.minimized)) this.minimize(w.id);
    } else if (ev.message_type === A._NET_WM_MOVERESIZE && w) {
      const dir = d[2];
      if (dir === 8) this.beginMove(w.id);
      else if (dir >= 0 && dir <= 7) this.beginResize(w.id, ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'][dir]);
    } else if (ev.message_type === A._NET_REQUEST_FRAME_EXTENTS) {
      this.setCardinal(ev.wid, '_NET_FRAME_EXTENTS', w ? this.frameExtents(w) : [EDGE, EDGE, TB, EDGE]);
    }
  }

  onButtonPress(ev) {
    if (ev.wid === this.catcher) { this.emit('outside-click', { x: ev.rootx, y: ev.rooty }); this.X.AllowEvents(2, 0); return; }
    const w = this.byXid.get(ev.wid);
    if (w) {
      const mods = ev.buttons & (ALT | SUPER);
      if (mods && (ev.keycode === 1 || ev.keycode === 3)) {
        // Alt/Super + drag moves (left button) or resizes (right button) from anywhere in the window
        this.X.AllowEvents(1, 0); // AsyncPointer: swallow the click
        this.activate(w.id);
        if (ev.keycode === 1) this.beginMove(w.id); else this.beginResize(w.id, 'se');
        return;
      }
      // a press on one of the invisible edge handles of a native window: resize
      if (w.fb && !w.fullscreen && w.resizable && ev.keycode === 1) {
        const x = ev.rootx - w.x, y = ev.rooty - w.y, hs = HANDLE;
        if (y > TB) {
          const dir = (y >= w.h - hs ? 's' : '') + (x < hs ? 'w' : x >= w.w - hs ? 'e' : '');
          if (dir) { this.X.AllowEvents(1, 0); this.activate(w.id); this.beginResize(w.id, dir); return; }
        }
      }
      if (this.focused !== w) this.activate(w.id);
    }
    this.X.AllowEvents(2, 0); // ReplayPointer: let the app get its click
  }

  /* ================================================================ managing windows */
  newWindow(props) {
    const w = { id: ++this.seq, space: this.space, minimized: false, maximized: false, fullscreen: false, tile: null, ignoreUnmaps: 0, title: '', ...props };
    this.windows.set(w.id, w);
    this.byXid.set(w.client, w);
    if (w.frame && w.frame !== w.client) this.byXid.set(w.frame, w);
    return w;
  }

  async manageApp(xid, own) {
    const g = (await this.geometry(xid)) || { xPos: 100, yPos: 100, width: 800, height: 500 };
    const w = this.newWindow({ id: own.id, kind: 'app', client: xid, frame: xid, appId: own.appId, title: own.title || own.appId,
      x: g.xPos, y: g.yPos, w: g.width, h: g.height, minW: own.minW || 200, minH: own.minH || 120, protocols: new Set(), wc: own.webContents, resizable: own.resizable !== false });
    this.seq = Math.max(this.seq, own.id);
    this.X.ChangeWindowAttributes(xid, { eventMask: EM.PropertyChange | EM.StructureNotify });
    this.grabClicks(xid);
    if (this.windowGlass) this.setCardinal(xid, '_LIQUID_GLASS', [1]);
    this.placeIfNeeded(w);
    return w;
  }

  /**
   * Liquid Glass on our app windows: the compositor (LiquidDesktop's picom build) refracts the desktop through
   * the rounded edge of each one. session/picom.conf turns it on for windows with _LIQUID_GLASS = 1.
   */
  /** An app window's glass panels (x, y, w, h, radius each, in its pixels): their edges refract too. */
  setGlassRects(id, flat) {
    const w = this.windows.get(id);
    if (!w || w.kind !== 'app') return;
    if (flat.length) this.setCardinal(w.client, '_LIQUID_GLASS_RECTS', flat); else this.X.DeleteProperty(w.client, this.A._LIQUID_GLASS_RECTS);
  }

  setWindowGlass(on) {
    on = !!on;
    if (on === this.windowGlass) return;
    this.windowGlass = on;
    for (const w of this.windows.values()) {
      if (w.kind !== 'app') continue;
      if (on) this.setCardinal(w.client, '_LIQUID_GLASS', [1]); else this.X.DeleteProperty(w.client, this.A._LIQUID_GLASS);
    }
  }

  // GTK and others send several MapRequests while a window starts up; setting a window up takes a few
  // round trips, so without this each request created its own frame (left behind when the app quit).
  async manageNative(wid) {
    this.managing ||= new Set();
    this.vanished ||= new Set();
    if (this.managing.has(wid)) return;
    this.managing.add(wid);
    this.vanished.delete(wid);
    try { await this.manageNativeOnce(wid); } finally {
      this.managing.delete(wid);
      // it went away while it was being set up (a window that opens and closes at once): don't leave its
      // frame behind (an empty title bar that can't be closed)
      if (this.vanished.delete(wid)) { const w = this.byXid.get(wid); if (w && w.client === wid) this.unmanage(w, false); }
    }
  }
  async manageNativeOnce(wid) {
    const at = await this.attrs(wid);
    if (!at || at.overrideRedirect) { this.X.MapWindow(wid); return; }
    const types = await this.getAtoms(wid, '_NET_WM_WINDOW_TYPE');
    const A = this.A;
    const unmanagedTypes = [A._NET_WM_WINDOW_TYPE_DOCK, A._NET_WM_WINDOW_TYPE_DESKTOP, A._NET_WM_WINDOW_TYPE_NOTIFICATION, A._NET_WM_WINDOW_TYPE_SPLASH,
      A._NET_WM_WINDOW_TYPE_TOOLTIP, A._NET_WM_WINDOW_TYPE_MENU, A._NET_WM_WINDOW_TYPE_DROPDOWN_MENU, A._NET_WM_WINDOW_TYPE_POPUP_MENU,
      A._NET_WM_WINDOW_TYPE_COMBO, A._NET_WM_WINDOW_TYPE_DND];
    if (types.some((t) => unmanagedTypes.includes(t))) {
      this.X.MapWindow(wid);
      if (!types.includes(A._NET_WM_WINDOW_TYPE_DESKTOP)) this.others.add(wid);
      this.restack();
      return;
    }
    const [g, title, cls, hints, motif, transient, protocols, states] = await Promise.all([
      this.geometry(wid), this.getTitle(wid), this.getClass(wid), this.getCardinals(wid, 'WM_NORMAL_HINTS'),
      this.getCardinals(wid, '_MOTIF_WM_HINTS'), this.getCardinals(wid, 'WM_TRANSIENT_FOR'), this.getAtoms(wid, 'WM_PROTOCOLS'), this.getAtoms(wid, '_NET_WM_STATE')]);
    if (!g) return;
    // apps that draw their own title bar (GTK headerbars, Electron frameless…) are not framed — nor apps you
    // listed in Settings › Developer › App Title Bars (ones that have their own but don't say so: two title bars)
    const csd = (motif.length >= 3 && (motif[0] & 2) && motif[2] === 0) || this.unframed(cls);
    const sh = sizeHints(hints);
    // background helpers (e.g. Sober's "sober_services") map a 1×1 window that isn't meant to be seen:
    // let it be, without a frame, Dock icon or menu bar entry. A real window that starts at 1×1 says
    // how big it wants to be with a minimum size (handled below), so it's still managed.
    if (g.width <= 2 && g.height <= 2 && !sh.minW && !sh.minH) {
      this.X.MapWindow(wid);
      this.others.add(wid);
      this.restack();
      return;
    }
    const minW = sh.minW || 120, minH = sh.minH || 60;
    const hasPos = hints.length && (hints[0] & 5);
    const w = this.newWindow({
      kind: csd ? 'csd' : 'native', client: wid, frame: wid, title: title || cls[1] || 'Window', wmClass: cls,
      protocols: new Set(protocols), minW: Math.max(80, minW), minH: Math.max(40, minH), transientFor: transient[0] || 0,
      x: g.xPos, y: g.yPos, w: g.width, h: g.height, hints: sh, resizable: !sh.fixed, dialog: types.includes(A._NET_WM_WINDOW_TYPE_DIALOG) || !!transient[0],
    });
    this.X.ChangeWindowAttributes(wid, { eventMask: EM.PropertyChange | EM.StructureNotify, borderPixel: 0 });
    this.X.ConfigureWindow(wid, { borderWidth: 0 });
    this.X.ChangeSaveSet(true, wid);
    // Some windows get their title and app identity right after they appear (the Android bridge's do), possibly
    // before we started listening for changes: look again a moment later (otherwise a window can keep a
    // placeholder title like "liquid-wl-bridge:…")
    {
      for (const ms of [150, 600, 1500]) setTimeout(async () => {
        if (!this.windows.has(w.id)) return;
        const [c, t] = await Promise.all([this.getClass(wid), this.getTitle(wid)]);
        let diff = false;
        if (c.join('\0') !== (w.wmClass || []).join('\0')) { w.wmClass = c; diff = true; }
        if (t && t !== w.title) { w.title = t; diff = true; }
        if (diff) this.changed(w);
      }, ms);
    }
    if (!csd) {
      // ask the web UI for a frame (a window whose title bar it draws), then put the app inside it
      let frameXid;
      try { frameXid = await this.requestFrame(w); } catch (e) { console.error('[wm] frame', e); }
      // vanished while we waited: its frame (made meanwhile) goes too
      if (!this.windows.has(w.id)) { this.emit('frame-gone', w); return; }
      if (this.vanished?.has(wid) || !(await this.attrs(wid))) {
        // gone: manageNative unmanages it, which closes the title-bar window that was just made for it
        if (frameXid) w.fb = frameXid;
        this.vanished.add(wid);
        return;
      }
      if (frameXid) {
        // The frame is a plain container window of ours holding two children that never overlap: the title
        // bar (an Electron window, TB tall) at the top and the app below it. (Putting the app inside the Electron
        // window let Chromium's rendering cover the app's content now and then.)
        const C = this.X.AllocID();
        this.X.CreateWindow(C, this.root, -10000, -10000, Math.max(1, g.width), Math.max(1, g.height + TB), 0, 0, x11.InputOutput, 0,
          { borderPixel: 0, eventMask: EM.SubstructureRedirect | EM.PropertyChange });
        this.X.ChangeProperty(0, C, this.A.WM_NAME, this.A.STRING, 8, Buffer.from('LiquidDesktop Frame'));
        w.frame = C; w.fb = frameXid;
        this.byXid.set(C, w); this.byXid.set(frameXid, w);
        this.X.ReparentWindow(frameXid, C, 0, 0);
        if (at.mapState) w.ignoreUnmaps++;   // reparenting a window that's already showing unmaps it (only then)
        this.X.ReparentWindow(wid, C, 0, TB);
        // invisible resize handles over the app's edges (created last, so they sit above it)
        w.handles = {};
        for (const dir of ['w', 'e', 's', 'sw', 'se']) {
          const hid = this.X.AllocID();
          // (they take their own presses: a focused window's frame no longer catches every click — setClickGrab)
          this.X.CreateWindow(hid, C, 0, 0, 1, 1, 0, 0, x11.InputOnly, 0, { eventMask: EM.ButtonPress, ...(this.edgeCursors?.[dir] ? { cursor: this.edgeCursors[dir] } : {}) });
          this.X.MapWindow(hid);
          w.handles[dir] = hid;
          this.byXid.set(hid, w);
        }
      } else w.kind = 'csd';
    }
    // initial size/position: frame wraps the client's requested size — within its min/max size hints
    // (some toolkits create the window at 1×1 and rely on the WM to apply the minimum size)
    const [cw, ch] = clampToHints(w, g.width, g.height);
    if (w.kind === 'native') { w.w = cw + EDGE * 2; w.h = ch + TB + EDGE; } else { w.w = cw; w.h = ch; }
    if (!hasPos || w.dialog) { w.x = null; w.y = null; } else { w.x = g.xPos; w.y = Math.max(this.workarea.top, g.yPos); }
    this.placeIfNeeded(w);
    this.X.MapWindow(wid);
    this.grabClicks(w.frame);
    this.setState(w, 1);
    this.setCardinal(wid, '_NET_FRAME_EXTENTS', this.frameExtents(w));
    this.setCardinal(wid, '_NET_WM_DESKTOP', [w.space]);
    this.showWindow(w);
    if (states.includes(A._NET_WM_STATE_FULLSCREEN)) this.setFullscreen(w.id, true);
    else if (states.includes(A._NET_WM_STATE_MAXIMIZED_VERT) && states.includes(A._NET_WM_STATE_MAXIMIZED_HORZ)) this.toggleMaximize(w.id);
  }

  requestFrame(w) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('frame timeout')), 8000);
      this.emit('need-frame', w, (xid) => { clearTimeout(t); resolve(xid); });
    });
  }

  placeIfNeeded(w) {
    // the monitor the window asked to be on (its middle), or the main one
    const m = (w.x != null && w.y != null && this.monAt(w.x + w.w / 2, w.y + Math.min(w.h / 2, 40), true)) || this.prim();
    const a = this.area(m);
    w.w = Math.min(w.w, a.w); w.h = Math.min(w.h, a.h);
    if (w.x == null || w.y == null || w.x < a.x || w.y < a.y - 1 || w.x + 40 > a.x + a.w || w.y + 40 > a.y + a.h) {
      const parent = w.transientFor && this.byXid.get(w.transientFor);
      if (parent) { w.x = parent.x + (parent.w - w.w) / 2; w.y = parent.y + Math.min(60, (parent.h - w.h) / 2); }
      else {
        const n = [...this.windows.values()].filter((o) => o !== w && o.space === this.space && !o.minimized).length;
        const off = (n % 7) * 28;
        w.x = a.x + (a.w - w.w) / 2 + off - 60; w.y = a.y + Math.max(8, (a.h - w.h) / 3) + off;
      }
    }
    w.x = Math.round(Math.max(a.x, Math.min(w.x, a.x + a.w - w.w))); w.y = Math.round(Math.max(a.y, w.y));
    this.applyGeometry(w);
  }

  unmanage(w, withdrawn) {
    if (DEBUG) console.log('[wm] unmanage', w.id, 'withdrawn', withdrawn, 'known', this.windows.has(w.id));
    if (!this.windows.has(w.id)) return;
    this.windows.delete(w.id);
    for (const [k, v] of this.byXid) if (v === w) this.byXid.delete(k);
    if (this.clickFocused === w) this.clickFocused = null;
    this.stack = this.stack.filter((x) => x !== w);
    if (withdrawn && w.kind === 'native' && w.frame !== w.client) {
      this.X.ReparentWindow(w.client, this.root, w.x, w.y);
      this.X.ChangeSaveSet(false, w.client);
      this.setState(w, 0);
    }
    if (w.fb) {
      this.X.ReparentWindow(w.fb, this.root, -10000, -10000);   // Electron destroys its own window (frame-gone)
      if (w.frame !== w.client) this.X.DestroyWindow(w.frame);
    }
    if (w.frame !== w.client || w.fb) this.emit('frame-gone', w);
    if (this.focused === w) { this.focused = null; this.focusTop(); }
    this.updateClientList();
    this.emit('changed');
  }

  setState(w, state) {
    const b = Buffer.alloc(8); b.writeUInt32LE(state, 0); b.writeUInt32LE(0, 4);
    this.X.ChangeProperty(0, w.client, this.A.WM_STATE, this.A.WM_STATE, 32, b);
  }

  grabClicks(xid) {
    // sync grab: we see the click first (to focus/raise), then replay it to the app
    this.X.GrabButton(xid, false, EM.ButtonPress, 0, 1, 0, 0, ANY_BUTTON, ANY_MODIFIER);
  }
  /**
   * Which clicks on a window go through the window manager first. A window that isn't focused: every click (it's
   * focused and raised by it, then the click goes on to the app). The focused one: only Alt/Super + left/right
   * (move / resize from anywhere) — like KWin. Catching every click of the focused window too (each one held until
   * the window manager let it go, the app told the pointer had left and come back) broke games' menus: in
   * Minecraft's inventory, Shift-click and the scroll wheel did nothing (in-game, with the pointer captured, it was
   * fine).
   */
  setClickGrab(w, focused) {
    if (!w || !this.windows.has(w.id)) return;
    const xid = w.frame;
    if (!focused) { this.grabClicks(xid); return; }
    this.X.UngrabButton(xid, ANY_BUTTON, ANY_MODIFIER);
    for (const button of [1, 3]) for (const mod of [ALT, SUPER]) for (const extra of [0, LOCK, NUMLOCK, LOCK | NUMLOCK]) {
      this.X.GrabButton(xid, false, EM.ButtonPress, 0, 1, 0, 0, button, mod | extra);
    }
  }
  // the window whose clicks aren't caught (it has the keyboard): set as focus moves
  clickFocus(w) {
    if (this.clickFocused === w) return;
    const prev = this.clickFocused;
    this.clickFocused = w || null;
    if (prev) this.setClickGrab(prev, false);
    if (w) this.setClickGrab(w, true);
  }

  /* ================================================================ geometry */
  prim() { return this.mons.find((m) => m.primary) || this.mons[0] || { x: 0, y: 0, w: this.sw, h: this.sh }; }
  /** The monitor at a point (screen pixels); the nearest one unless strict. */
  monAt(x, y, strict = false) {
    const hit = this.mons.find((m) => x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h);
    if (hit || strict) return hit || null;
    let best = this.prim(), bd = Infinity;
    for (const m of this.mons) {
      const dx = Math.max(m.x - x, 0, x - (m.x + m.w)), dy = Math.max(m.y - y, 0, y - (m.y + m.h)), d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }
  monOf(w) { return this.monAt(w.x + w.w / 2, w.y + Math.min(w.h / 2, 60)); }
  /** Menu bar / Dock space reserved on a monitor (told by the shell window on it). */
  workFor(m) {
    for (const s of this.shells.values()) if (s.ox === m.x && s.oy === m.y && s.work) return s.work;
    return m.primary ? this.workarea : { top: this.workarea.top, bottom: 0 };
  }
  area(m = this.prim()) {
    const wk = this.workFor(m);
    return { x: m.x, y: m.y + wk.top, w: m.w, h: m.h - wk.top - wk.bottom };
  }
  /** main/session/session.js: the monitors (screen pixels) and the size of the whole screen changed. */
  setMonitors(mons, rw, rh) {
    // which monitor (by id) each window is on now, so it can go along when that monitor moves or changes size
    const home = new Map();
    for (const w of this.windows.values()) if (w.x != null && w.y != null) { const m = this.monAt(w.x + w.w / 2, w.y + Math.min(w.h / 2, 60), true); if (m && m.id != null) home.set(w, m); }
    this.mons = mons.length ? mons : [{ x: 0, y: 0, w: rw, h: rh, primary: true }];
    for (const [w, om] of home) {
      const nm = this.mons.find((m) => m.id === om.id);
      if (!nm || (nm.x === om.x && nm.y === om.y && nm.w === om.w && nm.h === om.h)) continue;
      const move = (r) => {
        if (!r) return;
        r.w = Math.min(r.w, nm.w); r.h = Math.min(r.h, nm.h);
        r.x = nm.x + Math.max(0, Math.min(r.x - om.x, nm.w - r.w));
        r.y = nm.y + Math.max(0, Math.min(r.y - om.y, nm.h - r.h));
      };
      move(w); move(w.restoreRect); move(w.preFull);
      w.moved = true;   // refit() applies it
    }
    this.rw = rw; this.rh = rh;
    const p = this.prim();
    this.sw = p.w; this.sh = p.h;   // kept for older callers: the main monitor's size
    this.X.ConfigureWindow(this.catcher, { x: 0, y: 0, width: Math.max(1, rw), height: Math.max(1, rh) });
    this.placeEdges();
    this.setCardinal(this.root, '_NET_DESKTOP_GEOMETRY', [rw, rh]);
    this.updateWorkarea();
  }
  shellEntry(xid) {
    if (!this.shells.has(xid)) {
      const entry = { ox: 0, oy: 0, w: this.sw, h: this.sh, work: null, blurPool: [], primary: xid === this.shell, opaque: false };
      this.shells.set(xid, entry);
      // Chromium only makes a window see-through (a 32-bit ARGB visual) when a compositor is already running as
      // it's created. A shell made while there was none (picom still starting, or restarting after a crash) is
      // opaque for good: shown whole under a compositor that comes later, it would cover the monitor in black
      // except for the menu bar and Dock. Such a shell stays cut to what it shows, compositor or not.
      this.X.GetGeometry(xid, (err, g) => {
        if (err || !g || g.depth === 32) return;
        entry.opaque = true;
        console.log(`[wm] shell window 0x${xid.toString(16)} isn't see-through (depth ${g.depth}): kept cut to its visible parts`);
        this.applyShellBounding(xid);
      });
    }
    return this.shells.get(xid);
  }
  /**
   * Chromium resets a window's input shape to the whole window whenever it's resized or moved (a display
   * change): the transparent shell then swallowed every click on that monitor (Settings looked frozen after
   * Apply). Put each shell's own shape back.
   */
  reapplyShellInput() {
    for (const [xid, s] of this.shells) if (s.input) this.setShellInput(s.input.rects, s.input.modal, xid); else this.setShellInput([], false, xid);
  }
  /** Where a shell / menu bar window sits (screen pixels): its input shapes and blur regions are relative to it. */
  setShellGeometry(xid, g) {
    const s = this.shellEntry(xid), moved = (g.ox != null && g.ox !== s.ox) || (g.oy != null && g.oy !== s.oy);
    Object.assign(s, g);
    // its blur windows sit on the root at the shell's offset: put them where the shell now is. (Another monitor's
    // menu bar can report its glass before it's told where it is; it never reports again while nothing on it
    // changes, so its blur stayed on the main monitor, hidden under that one's menu bar.)
    if (moved && s.blurLocal) this.setBlurRegions(s.blurLocal, xid);
  }

  // Where the app itself is (inside its frame). In full screen the title bar is out of sight and the app fills
  // the frame — it used to be told it was still a title bar lower and shorter: apps that trust that (Chromium,
  // Electron, Firefox) drew themselves short (the bottom cut off) and took clicks a title bar too high.
  clientRect(w) {
    if (w.kind === 'native' && !w.fullscreen) return { x: w.x + EDGE, y: w.y + TB, w: w.w - EDGE * 2, h: w.h - TB - EDGE };
    return { x: w.x, y: w.y, w: w.w, h: w.h };
  }
  setClientRect(w, x, y, cw, ch) {
    if (w.kind === 'native' && !w.fullscreen) { w.x = x - EDGE; w.y = y - TB; w.w = cw + EDGE * 2; w.h = ch + TB + EDGE; }
    else { w.x = x; w.y = y; w.w = cw; w.h = ch; }
    this.applyGeometry(w);
  }
  // A native app sits inside its frame, an Electron window. Chromium draws the frame on its own surface
  // inside that same window, and when the frame resizes or repaints it can end up stacked above the app,
  // whose content then seems to vanish until the window is moved. Keep the app on top inside its frame:
  // right away, once more after Chromium has caught up, and (see startClientGuard) every so often.
  raiseClient(w, later = true) {
    if (!w || w.kind !== 'native' || w.frame === w.client || w.fb || !this.windows.has(w.id)) return;
    try { this.X.ConfigureWindow(w.client, { stackMode: 0 }); } catch { /* gone */ }
    if (later) { clearTimeout(w.raiseTimer); w.raiseTimer = setTimeout(() => { this.raiseClient(w, false); setTimeout(() => this.raiseClient(w, false), 250); }, 60); }
  }
  startClientGuard() {
    if (this.clientGuard) return;
    this.clientGuard = setInterval(() => { for (const w of this.windows.values()) if (w.kind === 'native' && !w.minimized) this.raiseClient(w, false); }, 1500);
    // Chromium resets a window's input shape to the whole window when it's mapped, moved or resized, at times
    // we don't hear about: a transparent shell / menu bar layer then swallows every click on its monitor (apps
    // under it can't be clicked or moved). Re-assert each one's own shape every second; it's a tiny request.
    this.shapeGuard = setInterval(() => this.reapplyShellInput(), 1000);
    this.checkCompositor();
    this.compositorGuard = setInterval(() => this.checkCompositor(), 1500);
  }
  /**
   * How often drags and animations step: once per frame of the fastest screen (a 240 Hz panel gets ~4 ms,
   * not a fixed 16 ms that capped window dragging at 60 fps and stuttered against the display).
   */
  frameMs() {
    let hz = 60;
    try { hz = Math.max(...require('electron').screen.getAllDisplays().map((d) => d.displayFrequency || 60)); } catch { /* no screen info */ }
    return Math.max(3, Math.round(1000 / Math.min(Math.max(hz, 30), 360)));
  }

  /** Only the position changed (dragging): moving the outer window is enough; nothing inside is resized. */
  moveGeometry(w) {
    if (w.kind === 'native') { this.X.ConfigureWindow(w.frame, { x: w.x, y: w.y }); this.sendConfigureNotify(w); }
    else this.X.ConfigureWindow(w.client, { x: w.x, y: w.y });
  }

  applyGeometry(w) {
    const full = w.fullscreen;
    if (w.kind === 'native') {
      const W = Math.max(1, w.w), H = Math.max(1, w.h);
      this.X.ConfigureWindow(w.frame, { x: w.x, y: w.y, width: W, height: H });
      if (w.fb) {
        // title bar on top (pushed out of sight in full screen), the app below it, handles on the edges
        this.X.ConfigureWindow(w.fb, { x: 0, y: full ? -TB - 50 : 0, width: W, height: TB });
        this.X.ConfigureWindow(w.client, { x: 0, y: full ? 0 : TB, width: W, height: Math.max(1, full ? H : H - TB) });
        const hs = HANDLE, off = full || !w.resizable;
        const place = { w: [0, TB, hs, H - TB - hs], e: [W - hs, TB, hs, H - TB - hs], s: [hs, H - hs, W - 2 * hs, hs], sw: [0, H - hs, hs, hs], se: [W - hs, H - hs, hs, hs] };
        for (const [dir, [x, y, ww, hh]] of Object.entries(place)) if (w.handles?.[dir]) this.X.ConfigureWindow(w.handles[dir], off ? { x: -100, y: -100, width: 1, height: 1 } : { x, y, width: Math.max(1, ww), height: Math.max(1, hh) });
      } else {
        const inset = full ? { l: 0, t: 0 } : { l: EDGE, t: TB };
        this.X.ConfigureWindow(w.client, { x: inset.l, y: inset.t, width: Math.max(1, w.w - (full ? 0 : EDGE * 2)), height: Math.max(1, w.h - (full ? 0 : TB + EDGE)) });
      }
      this.sendConfigureNotify(w);
    } else {
      this.X.ConfigureWindow(w.client, { x: w.x, y: w.y, width: Math.max(1, w.w), height: Math.max(1, w.h) });
    }
  }

  /**
   * After a display change: put a window where it belongs on its monitor right away — full screen, fill and tiles
   * fitted again, other windows kept on screen — without the zoom animation (a dozen resizes per window while the
   * driver was still busy with the mode set). Only windows whose geometry actually changes are touched.
   */
  refit(w) {
    if (w.anim) { clearInterval(w.anim); w.anim = null; }
    const m = this.monOf(w), before = `${w.x},${w.y},${w.w},${w.h}`;
    if (w.fullscreen) Object.assign(w, { x: m.x, y: m.y, w: m.w, h: m.h });
    else if (w.maximized || w.tile) {
      const r = this.tileRect(w.tile || 'fill', m);
      if (r) { const [x, y, ww, hh] = r.map(Math.round); Object.assign(w, { x, y, w: ww, h: hh }); }
    } else {
      const a = this.area(m);
      w.w = Math.min(w.w, a.w); w.h = Math.min(w.h, a.h);
      w.x = Math.round(Math.max(a.x, Math.min(w.x, a.x + a.w - w.w)));
      w.y = Math.round(Math.max(a.y, Math.min(w.y, a.y + a.h - Math.min(w.h, 60))));
    }
    const moved = w.moved; w.moved = false;
    if (moved || `${w.x},${w.y},${w.w},${w.h}` !== before) this.applyGeometry(w);
  }

  tileRect(kind, m = this.prim()) {
    // tiled windows keep a small margin between them and around the edges (Settings › Desktop & Dock)
    const a = this.area(m), g = this.tileMargins === false ? 0 : 6, hw = (a.w - g * 3) / 2, hh = (a.h - g * 3) / 2;
    return {
      fill: [a.x + g, a.y + g, a.w - g * 2, a.h - g * 2], left: [a.x + g, a.y + g, hw, a.h - g * 2], right: [a.x + g * 2 + hw, a.y + g, hw, a.h - g * 2],
      top: [a.x + g, a.y + g, a.w - g * 2, hh], bottom: [a.x + g, a.y + g * 2 + hh, a.w - g * 2, hh],
      tl: [a.x + g, a.y + g, hw, hh], tr: [a.x + g * 2 + hw, a.y + g, hw, hh], bl: [a.x + g, a.y + g * 2 + hh, hw, hh], br: [a.x + g * 2 + hw, a.y + g * 2 + hh, hw, hh],
      center: [a.x + a.w * 0.15, a.y + a.h * 0.08, a.w * 0.7, a.h * 0.84],
      'fill-nodock': [m.x, m.y + this.workFor(m).top, m.w, m.h - this.workFor(m).top],
    }[kind];
  }

  /* ================================================================ actions */
  showWindow(w) {
    if (w.space !== this.space) return;
    if (w.minimized) return;
    this.X.MapWindow(w.frame);
    if (!this.stack.includes(w)) this.stack.push(w);
    this.activate(w.id);
    this.updateClientList();
  }

  activate(id) {
    const w = this.windows.get(id);
    if (!w || this.locked) return;
    if (w.space !== this.space) this.switchSpace(w.space);
    if (w.minimized) return this.restore(id);
    if (this.showingDesktop) this.toggleDesktop();
    this.stack = this.stack.filter((x) => x !== w);
    this.stack.push(w);
    // transient dialogs ride along on top of their parent
    for (const d of [...this.windows.values()]) if (d.transientFor === w.client && !d.minimized) { this.stack = this.stack.filter((x) => x !== d); this.stack.push(d); }
    this.focused = w;
    this.restack();
    this.focusClient(w);
    this.emit('changed');
  }

  focusClient(w) {
    const target = w.client;
    this.clickFocus(w);
    if (w.protocols && w.protocols.has(this.A.WM_TAKE_FOCUS)) this.sendClientMessage(target, this.A.WM_PROTOCOLS, [this.A.WM_TAKE_FOCUS, 0]);
    this.X.SetInputFocus(target, 1);
    this.setWindows(this.root, '_NET_ACTIVE_WINDOW', [target]);
  }

  focusTop() {
    const top = [...this.stack].reverse().find((w) => w.space === this.space && !w.minimized);
    if (top) this.activate(top.id);
    else { this.focused = null; this.clickFocus(null); if (this.desktop) this.X.SetInputFocus(this.desktop, 1); this.emit('changed'); }
  }

  /** Give the keyboard to the shell (Spotlight, Apps search, lock screen), or hand it back. */
  focusShell(on, xid = this.shell) {
    // (while the shell or desktop has the keyboard, a click on the app catches it again, so it takes the keyboard back)
    if (on && xid) { this.clickFocus(null); this.X.SetInputFocus(xid, 1); }
    else if (this.focused) this.focusClient(this.focused);
  }

  restack() {
    const X = this.X;
    const order = [];   // bottom → top
    for (const d of this.desktops) order.push(d);
    for (const w of this.stack) if (w.space === this.space && !w.minimized && !w.hidden) order.push(w.frame);
    for (const o of this.others) order.push(o);
    if (this.catcherOn) order.push(this.catcher);
    for (const e of Object.values(this.edges || {})) if (e.armed) order.push(e.id);
    // each menu bar / shell window with its blur windows right below it; the main shell on top of all
    const shells = [...this.shells.keys()].sort((a, b) => (a === this.shell) - (b === this.shell));
    for (const sx of shells) {
      for (const b of this.shells.get(sx).blurPool) if (b.mapped) order.push(b.id);
      order.push(sx);
    }
    // Place windows top-down, each directly below its neighbour, inside a server grab: the compositor
    // only ever sees the final order (raising them one by one from the bottom made windows flash).
    // (A throw while the server is grabbed would leave every other client — the compositor, Chromium's GPU
    // process — frozen for good: the whole desktop hung. So the grab is always released.)
    X.GrabServer();
    try {
      let above = null;
      for (let i = order.length - 1; i >= 0; i--) {
        if (!order[i]) continue;
        if (above == null) X.ConfigureWindow(order[i], { stackMode: 0 });
        else X.ConfigureWindow(order[i], { sibling: above, stackMode: 1 });
        above = order[i];
      }
    } finally { X.UngrabServer(); }
    this.setWindows(this.root, '_NET_CLIENT_LIST_STACKING', this.stack.map((w) => w.client));
  }

  updateClientList() { this.setWindows(this.root, '_NET_CLIENT_LIST', [...this.windows.values()].map((w) => w.client)); }

  close(id) {
    const w = this.windows.get(id);
    if (!w) return;
    if (w.kind === 'app') { this.emit('close-app-window', w); return; }
    if (w.protocols.has(this.A.WM_DELETE_WINDOW)) this.sendClientMessage(w.client, this.A.WM_PROTOCOLS, [this.A.WM_DELETE_WINDOW, 0]);
    else this.X.KillClient(w.client);
  }

  minimize(id) {
    const w = this.windows.get(id);
    if (!w || w.minimized || w.minimizing) return;
    // the Genie / Scale animation (main/session/session.js draws it in the shell): the window is taken away once its
    // picture is on screen in its place; no compositor, no animation (the shell can't draw over the apps then)
    if (this.animateMinimize && this.composited !== false && !w.hidden && w.space === this.space) {
      w.minimizing = true;
      Promise.resolve(this.animateMinimize(w, false)).catch(() => {}).finally(() => { w.minimizing = false; this.doMinimize(w); });
      return;
    }
    this.doMinimize(w);
  }
  doMinimize(w) {
    if (!this.windows.has(w.id) || w.minimized) return;
    w.minimized = true;
    if (w.frame === w.client) w.ignoreUnmaps++;
    this.X.UnmapWindow(w.frame);
    this.setState(w, 3);
    if (this.focused === w) { this.focused = null; this.focusTop(); }
    this.emit('changed');
  }

  async restore(id) {
    const w = this.windows.get(id);
    if (!w || w.restoring) return;
    if (w.space !== this.space) this.switchSpace(w.space);
    if (w.minimized) {
      // back out of the Dock first (the reverse animation), then the window itself
      if (this.animateMinimize && this.composited !== false) {
        w.restoring = true;
        try { await this.animateMinimize(w, true); } catch { /* shown right away */ }
        w.restoring = false;
        if (!this.windows.has(id) || !w.minimized) return;
      }
      w.minimized = false; this.X.MapWindow(w.frame); this.setState(w, 1);
    }
    this.activate(id);
  }

  toggleMaximize(id) {
    const w = this.windows.get(id);
    if (!w || !w.resizable) return;
    if (w.fullscreen) return this.setFullscreen(id, false);
    if (w.maximized || w.tile) {
      const r = w.restoreRect || { x: w.x + 60, y: w.y + 60, w: w.w * 0.7, h: w.h * 0.7 };
      w.maximized = false; w.tile = null;
      this.animateTo(w, { x: r.x, y: r.y, w: r.w, h: r.h });
    } else this.tile(id, 'fill');
    this.emit('changed');
  }

  /** The green button: fill (default), fill and hide the Dock, or real full screen — chosen in Settings. */
  zoom(id, mode = 'fill') {
    const w = this.windows.get(id);
    if (!w) return;
    if (mode === 'fullscreen') return this.setFullscreen(id, !w.fullscreen);
    if (mode === 'fill-nodock') { if (w.tile === 'fill-nodock') return this.toggleMaximize(id); return this.tile(id, 'fill-nodock'); }
    return this.toggleMaximize(id);
  }

  /** Move/resize with a short ease-out animation (zoom, tiling, full screen, restore). */
  animateTo(w, target, done) {
    if (w.anim) clearInterval(w.anim);
    const from = { x: w.x, y: w.y, w: w.w, h: w.h }, t0 = Date.now(), D = 210;
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    w.anim = setInterval(() => {
      if (!this.windows.has(w.id)) { clearInterval(w.anim); return; }
      const k = Math.min(1, (Date.now() - t0) / D), e = ease(k);
      Object.assign(w, { x: Math.round(from.x + (target.x - from.x) * e), y: Math.round(from.y + (target.y - from.y) * e), w: Math.round(from.w + (target.w - from.w) * e), h: Math.round(from.h + (target.h - from.h) * e) });
      this.applyGeometry(w);
      // tell the web UI where the window ended up (the Dock's smart hide, Mission Control… use it)
      if (k >= 1) { clearInterval(w.anim); w.anim = null; Object.assign(w, target); this.applyGeometry(w); done?.(); this.emit('changed'); }
    }, this.frameMs());
  }

  tile(id, kind, mon) {
    const w = this.windows.get(id);
    if (!w || !w.resizable) return;
    // Return to Previous Size
    if (kind === 'restore') { if (w.maximized || w.tile) this.toggleMaximize(id); return; }
    if (w.fullscreen) this.setFullscreen(id, false);
    if (!w.maximized && !w.tile) w.restoreRect = { x: w.x, y: w.y, w: w.w, h: w.h };
    const [x, y, ww, hh] = this.tileRect(kind, mon || this.monOf(w)).map(Math.round);
    Object.assign(w, { tile: kind === 'center' ? null : kind, maximized: kind === 'fill' || kind === 'fill-nodock' });
    this.animateTo(w, { x, y, w: ww, h: hh });
    this.emit('changed');
  }

  /**
   * Arrange (macOS Tahoe): the window takes the first place of the layout, the windows behind it on this
   * Desktop and monitor (most recently used first) the others. places: ['left', 'right'], ['tl', 'tr', 'bl', 'br']…
   */
  arrange(id, places) {
    const w = this.windows.get(id);
    if (!w || !Array.isArray(places)) return;
    const m = this.monOf(w);
    const others = [...this.stack].reverse().filter((o) => o !== w && o.space === this.space && !o.minimized && !o.hidden && o.resizable && this.monOf(o) === m);
    [w, ...others].slice(0, places.length).forEach((o, i) => { if (o.fullscreen) this.setFullscreen(o.id, false); this.tile(o.id, places[i], m); });
    // the windows that were arranged come forward, the first one on top
    for (const o of [w, ...others].slice(1, places.length).reverse()) { this.stack = this.stack.filter((x) => x !== o); this.stack.push(o); }
    this.activate(id);
  }

  /**
   * The frame around an app ([left, right, top, bottom]), told to it as _NET_FRAME_EXTENTS: our title bar on top —
   * none in full screen, where the title bar is out of sight. Apps that work out where they are on screen from it
   * (Firefox and its forks, like Zen) still thought it was there in full screen: their page was drawn as if 36 px
   * lower than where clicks landed, so you had to point below a button to press it.
   */
  frameExtents(w) { return w.kind === 'native' && !w.fullscreen ? [EDGE, EDGE, TB, EDGE] : [0, 0, 0, 0]; }

  setFullscreen(id, on) {
    const w = this.windows.get(id);
    if (!w || !!w.fullscreen === on) return;
    // (before the window is resized, so the app has the new frame by the time it's told where it is)
    if (w.kind === 'native') this.setCardinal(w.client, '_NET_FRAME_EXTENTS', on ? [0, 0, 0, 0] : [EDGE, EDGE, TB, EDGE]);
    if (on) {
      w.preFull = { x: w.x, y: w.y, w: w.w, h: w.h };
      w.fullscreen = true;
      const m = this.monOf(w);
      this.animateTo(w, { x: m.x, y: m.y, w: m.w, h: m.h });
    } else {
      w.fullscreen = false;
      const p = w.preFull || { x: w.x + 60, y: w.y + 60, w: w.w * 0.7, h: w.h * 0.7 };
      this.animateTo(w, { x: p.x, y: p.y, w: p.w, h: p.h });
    }
    const b = Buffer.alloc(on ? 4 : 0); if (on) b.writeUInt32LE(this.A._NET_WM_STATE_FULLSCREEN);
    this.X.ChangeProperty(0, w.client, this.A._NET_WM_STATE, this.A.ATOM, 32, b);
    this.activate(id);
    this.emit('changed');
  }

  moveToSpace(id, space) {
    const w = this.windows.get(id);
    if (!w) return;
    w.space = space;
    this.setCardinal(w.client, '_NET_WM_DESKTOP', [space]);
    this.syncSpaceVisibility();
    this.emit('changed');
  }

  switchSpace(i) {
    i = Math.max(0, Math.min(this.spaces - 1, i));
    if (i === this.space) return;
    this.space = i;
    this.setCardinal(this.root, '_NET_CURRENT_DESKTOP', [i]);
    this.syncSpaceVisibility();
    this.focusTop();
    this.emit('changed');
  }
  setSpaces(n) {
    this.spaces = Math.max(1, n);
    for (const w of this.windows.values()) if (w.space >= this.spaces) w.space = this.spaces - 1;
    if (this.space >= this.spaces) this.space = this.spaces - 1;
    this.setCardinal(this.root, '_NET_NUMBER_OF_DESKTOPS', [this.spaces]);
    this.syncSpaceVisibility();
    this.emit('changed');
  }
  syncSpaceVisibility() {
    for (const w of this.windows.values()) {
      const visible = w.space === this.space && !w.minimized && !this.showingDesktop;
      if (visible && w.hidden) { w.hidden = false; this.X.MapWindow(w.frame); }
      if (!visible && !w.hidden && !w.minimized) { w.hidden = true; if (w.frame === w.client) w.ignoreUnmaps++; this.X.UnmapWindow(w.frame); }
    }
    this.restack();
  }

  toggleDesktop() {
    this.showingDesktop = !this.showingDesktop;
    this.syncSpaceVisibility();
    if (!this.showingDesktop) this.focusTop();
    this.emit('changed');
  }

  /* ================================================================ interactive move / resize */
  // The pointer is polled rather than grabbed: the button press already belongs to the window that was
  // clicked (often a Chromium title bar), and polling works no matter who holds the implicit grab.
  async beginMove(id) {
    const w = this.windows.get(id);
    if (!w || w.fullscreen || this.dragging) return;
    const p0 = await this.pointer();
    if (!p0) return;
    this.dragging = true;
    let start = { px: p0.rootX, py: p0.rootY, x: w.x, y: w.y };
    let snap = null, snapMon = null, moved = false, resized = false, lastSnap = 'none';
    const tick = async () => {
      const p = await this.pointer();
      if (!p || !(p.keyMask & BUTTON1)) return end();
      const dx = p.rootX - start.px, dy = p.rootY - start.py;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!moved) {
        moved = true;
        if (w.maximized || w.tile) {   // tear a tiled window off at its old size, under the pointer
          const r = w.restoreRect || { w: w.w * 0.7, h: w.h * 0.7 };
          const rel = (start.px - w.x) / w.w;
          w.maximized = false; w.tile = null; w.w = r.w; w.h = r.h; resized = true;
          start = { px: p.rootX, py: p.rootY, x: Math.round(p.rootX - r.w * rel), y: w.y };
          this.emit('changed');
        }
      }
      // the monitor under the pointer decides the top limit and where the window snaps
      const pm = this.monAt(p.rootX, p.rootY), top = this.area(pm).y;
      const nx = start.x + (p.rootX - start.px), ny = Math.max(top, start.y + (p.rootY - start.py));
      // (the pointer is asked twice a frame: only an actual move is sent, so the compositor isn't made to redraw
      // for nothing, and a native app isn't sent the same ConfigureNotify over and over)
      if (resized) { resized = false; w.x = nx; w.y = ny; this.applyGeometry(w); }
      else if (nx !== w.x || ny !== w.y) { w.x = nx; w.y = ny; this.moveGeometry(w); }
      // holding Alt (⌥): tile wherever the pointer is (macOS Sequoia), see zoneAt
      const edge = 3, corner = pm.h * 0.18, bottom = pm.y + pm.h;
      if (p.keyMask & ALT && w.resizable) snap = zoneAt((p.rootX - pm.x) / pm.w, (p.rootY - pm.y) / pm.h);
      else if (this.edgeTiling === false || !w.resizable) snap = null;
      else {
        // only edges with no other monitor beyond them snap (the pointer crosses shared edges freely)
        const atL = p.rootX <= pm.x + edge && !this.monAt(pm.x - 1, p.rootY, true);
        const atR = p.rootX >= pm.x + pm.w - edge - 1 && !this.monAt(pm.x + pm.w, p.rootY, true);
        snap = p.rootY <= top - 2 && !this.monAt(p.rootX, pm.y - 1, true) ? 'fill'
          : atL ? (p.rootY < corner + top ? 'tl' : p.rootY > bottom - corner ? 'bl' : 'left')
            : atR ? (p.rootY < corner + top ? 'tr' : p.rootY > bottom - corner ? 'br' : 'right') : null;
      }
      snapMon = pm;
      if (snap !== lastSnap) { lastSnap = snap; this.emit('snap-preview', snap ? this.tileRect(snap, pm) : null); }
    };
    let busy = false;
    // twice per refresh of the fastest monitor: polled once a frame, the timer drifts against the compositor's
    // vsync, so some frames got no move and the next one two — the window visibly juddered while dragged
    const timer = setInterval(async () => { if (busy) return; busy = true; try { await tick(); } finally { busy = false; } }, Math.max(2, Math.floor(this.frameMs() / 2)));
    const end = () => {
      clearInterval(timer);
      this.dragging = false;
      this.emit('snap-preview', null);
      if (snap) { w.restoreRect = { x: start.x, y: start.y, w: w.w, h: w.h }; this.tile(id, snap, snapMon); }
      else this.emit('changed');
    };
  }

  async beginResize(id, dir) {
    const w = this.windows.get(id);
    if (!w || w.fullscreen || !w.resizable || this.dragging) return;
    const p0 = await this.pointer();
    if (!p0) return;
    this.dragging = true;
    w.tile = null; w.maximized = false;
    const f = { x: w.x, y: w.y, w: w.w, h: w.h };
    const extraW = w.kind === 'native' ? EDGE * 2 : 0, extraH = w.kind === 'native' ? TB + EDGE : 0;
    const minW = w.minW + extraW, minH = w.minH + extraH;
    const ra = this.area(this.monOf(w));
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      const p = await this.pointer();
      busy = false;
      if (!p || !(p.keyMask & BUTTON1)) { clearInterval(timer); this.dragging = false; this.emit('changed'); return; }
      const dx = p.rootX - p0.rootX, dy = p.rootY - p0.rootY;
      let { x, y, w: ww, h: hh } = f;
      if (dir.includes('e')) ww = Math.max(minW, f.w + dx);
      if (dir.includes('s')) hh = Math.max(minH, f.h + dy);
      if (dir.includes('w')) { ww = Math.max(minW, f.w - dx); x = f.x + f.w - ww; }
      if (dir.includes('n')) { hh = Math.max(minH, f.h - dy); y = f.y + f.h - hh; if (y < ra.y) { hh -= ra.y - y; y = ra.y; } }
      const s = w.hints || {};
      if (s.aspect) {
        // keep the app's shape: the width decides (or the height, when only the top/bottom edge is dragged)
        let cw = ww - extraW, ch = hh - extraH;
        if (dir.includes('e') || dir.includes('w')) ch = cw / s.aspect; else cw = ch * s.aspect;
        // …and it stops at the edges of the usable screen (the side being dragged grows; the other stays put)
        const roomW = (dir.includes('w') ? f.x + f.w - ra.x : ra.x + ra.w - f.x) - extraW;
        const roomH = (dir.includes('n') ? f.y + f.h - ra.y : ra.y + ra.h - f.y) - extraH;
        const k = Math.min(1, s.maxW ? s.maxW / cw : 1, s.maxH ? s.maxH / ch : 1, roomW > 0 ? roomW / cw : 1, roomH > 0 ? roomH / ch : 1);
        const kk = Math.max(k, s.minW ? s.minW / cw : 0, s.minH ? s.minH / ch : 0);
        cw = Math.round(cw * kk); ch = Math.round(ch * kk);
        ww = cw + extraW; hh = ch + extraH;
        if (dir.includes('w')) x = f.x + f.w - ww;
        if (dir.includes('n')) y = f.y + f.h - hh;
      }
      if (x === w.x && y === w.y && ww === w.w && hh === w.h) return;   // the pointer didn't move: nothing to redo
      Object.assign(w, { x, y, w: ww, h: hh });
      this.applyGeometry(w);
      // at most 60 resizes a second: each one makes Chromium and the compositor rebuild the window's buffers,
      // and faster than that (a 240 Hz screen) stalled NVIDIA's driver until Chromium restarted its GPU process
    }, Math.max(16, this.frameMs()));
  }

  /* ================================================================ shell layer */
  /**
   * The shell (menu bar, Dock, popovers) is one transparent fullscreen window. It always draws everywhere,
   * but only these rects take clicks — everything else passes through to the apps below. While a popover
   * is open (modal) the whole screen is clickable, so a click outside it can close it.
   */
  setShellInput(rects, modal, xid = this.shell) {
    if (!xid || !this.Shape) return;
    const s = this.shellEntry(xid);
    s.input = { rects, modal };
    const r = modal ? [[0, 0, s.w, s.h]] : rects.length ? rects : [[0, 0, 1, 1]];
    this.Shape.Rectangles(this.Shape.Op.Set, this.Shape.Kind.Input, xid, 0, 0, r);
    this.applyShellBounding(xid);
  }

  /**
   * The shell and menu bar windows are transparent and cover their whole monitor. That only looks right while a
   * compositor (picom) is running: without one (it failed to start, crashed during a display change, isn't
   * installed) a transparent window is drawn black, and the monitor went black except for the menu bar and Dock.
   * So while there is no compositor each of them is cut down to the parts it actually shows (what takes clicks,
   * plus the glass surfaces); the wallpaper and apps below show through. With a compositor: the whole window.
   */
  applyShellBounding(xid) {
    const s = this.shells.get(xid);
    if (!s || !this.Shape) return;
    if (this.composited !== false && !s.opaque) {
      if (s.bounded) { s.bounded = false; this.Shape.Mask(this.Shape.Op.Set, this.Shape.Kind.Bounding, xid, 0, 0, 0); }
      return;
    }
    s.bounded = true;
    const full = this.locked && (xid === this.shell || s.primary === false);   // the lock screen covers every monitor
    const r = full ? [[0, 0, s.w, s.h]] : [...(s.input?.rects || []), ...(s.blurLocal || []).map((g) => [g.x, g.y, g.w, g.h])]
      .filter((q) => q[2] > 0 && q[3] > 0).map((q) => q.map(Math.round));
    this.Shape.Rectangles(this.Shape.Op.Set, this.Shape.Kind.Bounding, xid, 0, 0, r.length ? r : [[0, 0, 1, 1]]);
  }

  /** Resolves true once a compositor owns _NET_WM_CM_S0, or false after `ms`. */
  waitForCompositor(ms) {
    return new Promise((resolve) => {
      if (!this.A._NET_WM_CM_S0) return resolve(false);
      const t0 = Date.now();
      const ask = () => this.X.GetSelectionOwner(this.A._NET_WM_CM_S0, (err, owner) => {
        if (!err && owner) return resolve(true);
        if (Date.now() - t0 >= ms) return resolve(false);
        setTimeout(ask, 100);
      });
      ask();
    });
  }

  /** Is a compositor running (it owns the _NET_WM_CM_S0 selection)? Checked now and every couple of seconds. */
  checkCompositor() {
    if (!this.A._NET_WM_CM_S0) return;
    this.X.GetSelectionOwner(this.A._NET_WM_CM_S0, (err, owner) => {
      if (err) return;
      const on = !!owner;
      if (on === this.composited) return;
      const first = this.composited === undefined;
      this.composited = on;
      if (!first || !on) console.log(`[wm] compositor ${on ? 'running' : 'not running: shell windows cut to their visible parts'}`);
      for (const xid of this.shells.keys()) this.applyShellBounding(xid);
      this.emit('compositor', on);
    });
  }

  /**
   * Blur behind glass: one invisible, click-through window per glass surface, stacked just under the
   * shell. picom blurs what is behind each of them, with rounded corners chosen by the window's name.
   * regions: [{ x, y, w, h, r, glass }] — r is one of the radius buckets listed in session/picom.conf; glass: Liquid
   * Glass refraction at its edge.
   */
  setBlurRegions(regions, xid = this.shell) {
    if (!this.argbVisual || !xid) return;
    const X = this.X, s = this.shellEntry(xid), pool = s.blurPool;
    let restack = false;
    // the shell reports them relative to itself; blur windows live on the root: add where the shell sits
    s.blurLocal = regions;
    regions = regions.map((g) => ({ ...g, x: g.x + s.ox, y: g.y + s.oy }));
    regions.forEach((g, i) => {
      let b = pool[i];
      if (!b) {
        b = { id: X.AllocID(), mapped: false, geo: '', name: '' };
        X.CreateWindow(b.id, this.root, g.x, g.y, Math.max(1, g.w), Math.max(1, g.h), 0, 32, x11.InputOutput, this.argbVisual,
          { backgroundPixel: 0, borderPixel: 0, overrideRedirect: 1, colormap: this.argbColormap });
        if (this.Shape) this.Shape.Rectangles(this.Shape.Op.Set, this.Shape.Kind.Input, b.id, 0, 0, []);
        pool[i] = b;
      }
      // (" glass": refracted too — LiquidDesktop's picom build, tools/build-picom.sh)
      const name = 'LiquidBlur r' + g.r + (g.glass ? ' glass' : '');
      if (b.name !== name) { b.name = name; X.ChangeProperty(0, b.id, this.A.WM_NAME, this.A.STRING, 8, Buffer.from(name)); }
      const geo = `${g.x},${g.y},${g.w},${g.h}`;
      if (b.geo !== geo) { b.geo = geo; X.ConfigureWindow(b.id, { x: g.x, y: g.y, width: Math.max(1, g.w), height: Math.max(1, g.h) }); }
      // fading with its glass (o: how opaque the glass is drawn, 0–1): LiquidDesktop's picom build fades the blur
      // with the window's opacity, so it comes and goes with the panel instead of popping in at full strength
      const op = g.o == null || g.o >= 0.995 ? 1 : Math.max(0, g.o);
      if (b.op !== op) {
        b.op = op;
        if (op === 1) X.DeleteProperty(b.id, this.A._NET_WM_WINDOW_OPACITY);
        else this.setCardinal(b.id, '_NET_WM_WINDOW_OPACITY', [Math.round(op * 0xffffffff)]);
      }
      if (!b.mapped) { b.mapped = true; X.MapWindow(b.id); restack = true; }
    });
    for (let i = regions.length; i < pool.length; i++) {
      const b = pool[i];
      if (b.mapped) { b.mapped = false; b.geo = ''; X.UnmapWindow(b.id); }
    }
    if (restack) for (const b of pool) if (b.mapped) X.ConfigureWindow(b.id, { sibling: xid, stackMode: 1 });
  }

  async reloadCursor() {
    try { this.cursor = await loadCursor(this.X, this.root); this.X.ChangeWindowAttributes(this.root, { cursor: this.cursor }); } catch (e) { console.warn('[wm] cursor', e.message); }
  }

  /** Arm/disarm the screen-edge strips (only while the Dock or menu bar is hidden). */
  /** The reveal strips sit on the main monitor's top and bottom edges. */
  placeEdges() {
    const m = this.prim();
    for (const [side, e] of Object.entries(this.edges || {})) this.X.ConfigureWindow(e.id, { x: m.x, y: side === 'bottom' ? m.y + m.h - e.hgt : m.y, width: m.w, height: e.hgt });
  }
  setEdges({ top, bottom }) {
    let changed = false;
    for (const [side, on] of [['top', !!top], ['bottom', !!bottom]]) {
      const e = this.edges[side];
      if (e.armed === on) continue;
      e.armed = on; changed = true;
      if (on) { this.X.MapWindow(e.id); if (this.shell) this.X.ConfigureWindow(e.id, { sibling: this.shell, stackMode: 1 }); }
      else { this.X.UnmapWindow(e.id); clearTimeout(e.timer); }
    }
    void changed;   // an edge strip is slipped in right under the shell; no full restack (that flashed windows)
  }
  onEdge(wid, entered) {
    const side = Object.keys(this.edges || {}).find((k) => this.edges[k].id === wid);
    if (!side) return;
    const e = this.edges[side];
    clearTimeout(e.timer);
    if (!entered) return;
    // the pointer has to rest at the edge for a moment, and nobody may be holding the pointer:
    // games that lock the cursor grab it, and a Dock popping up then would be a nuisance
    e.timer = setTimeout(() => {
      this.X.GrabPointer(e.id, false, 0, 1, 1, 0, 0, 0, (err, status) => {
        if (err || status !== 0) return;          // AlreadyGrabbed / frozen: someone else owns the pointer
        this.X.UngrabPointer(0);
        this.emit('edge', side);
      });
    }, side === 'bottom' ? 280 : 220);
  }

  setWorkarea(top, bottom, xid = this.shell) {
    if (xid && this.shells.has(xid)) this.shells.get(xid).work = { top, bottom };
    if (!xid || xid === this.shell) this.workarea = { top, bottom };
    this.updateWorkarea();
  }
  updateWorkarea() {
    const a = this.area();
    const vals = [];
    for (let i = 0; i < this.spaces; i++) vals.push(a.x, a.y, a.w, a.h);
    this.setCardinal(this.root, '_NET_WORKAREA', vals);
  }
  setLocked(on) { this.locked = on; for (const xid of this.shells.keys()) this.applyShellBounding(xid); if (on) this.focusShell(true); else this.focusTop(); }

  /* ================================================================ keyboard */
  async setupKeys() {
    const X = this.X, d = this.display;
    const min = d.min_keycode, max = d.max_keycode;
    const map = await new Promise((res) => X.GetKeyboardMapping(min, max - min + 1, (e, m) => res(e ? [] : m)));
    this.keycodeOf = {};
    this.keysymOf = {};
    this.keymap = { min, map, per: map[0]?.length || 1 };   // for typeText: which keycodes are unused
    map.forEach((syms, i) => {
      const code = min + i;
      this.keysymOf[code] = syms[0];
      for (const s of syms) if (s && !(s in this.keycodeOf)) this.keycodeOf[s] = code;
    });
    this.grabbed = [];
    for (const [name, mods, key] of SHORTCUTS) {
      const code = this.keycodeOf[KS[key]];
      if (!code) continue;
      for (const extra of [0, LOCK, NUMLOCK, LOCK | NUMLOCK]) X.GrabKey(this.root, true, mods | extra, code, 1, 1);
      this.grabbed.push({ name, mods, code });
    }
    if (process.env.LIQUID_WM_DEBUG) console.log('[wm] grabbed', this.grabbed.length, 'shortcuts');
  }

  /**
   * Accessibility › Keyboard: Sticky Keys (press ⇧, Ctrl, Alt… one at a time for shortcuts; twice locks it), Slow Keys
   * (a key counts only when held for a moment) and Bounce Keys (a quick repeat of the same key is ignored). These are
   * the X server's own AccessX controls (XKB), so they work in every app. node-x11 has no XKB wrapper, so the two
   * requests are packed here by hand (XKBproto: UseExtension, SetControls).
   */
  async xkb() {
    if (this._xkb !== undefined) return this._xkb;
    const X = this.X;
    const ext = await new Promise((res) => X.QueryExtension('XKEYBOARD', (err, e) => res(err || !e?.present ? null : e)));
    this._xkb = ext;
    if (ext) await new Promise((res) => {
      X.seq_num++;
      X.pack_stream.pack('CCSSS', [ext.majorOpcode, 0, 2, 1, 0]);   // XkbUseExtension 1.0 (must be the first XKB request)
      X.replies[X.seq_num] = [(buf, opt) => opt, () => res()];
      X.pack_stream.flush();
      setTimeout(res, 1000);
    });
    return ext;
  }
  async setAccessX({ sticky = false, slow = false, bounce = false, slowDelay = 300, bounceDelay = 300 } = {}) {
    const ext = await this.xkb();
    if (!ext) return false;
    const STICKY = 1 << 3, SLOW = 1 << 1, BOUNCE = 1 << 2, ENABLED = 0x80000000, LATCH_TO_LOCK = 1 << 7, SK_PRESS_FB = 1 << 0;
    const affect = STICKY | SLOW | BOUNCE;
    const enabled = (sticky ? STICKY : 0) | (slow ? SLOW : 0) | (bounce ? BOUNCE : 0);
    const change = (ENABLED | STICKY | (slow ? SLOW : 0) | (bounce ? BOUNCE : 0)) >>> 0;
    const X = this.X;
    X.seq_num++;
    X.pack_stream.pack('CCSSCCCCSSSSCCSxxLLLSSSSSSSSsSLLSSxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', [
      ext.majorOpcode, 7, 25, 0x0100,          // XkbSetControls, 100 bytes, the core keyboard
      0, 0, 0, 0, 0, 0, 0, 0,                  // internal / ignore-lock modifiers: unchanged
      0, 0,                                    // mouse keys button, groups wrap
      LATCH_TO_LOCK | SK_PRESS_FB, // AccessX options: pressing a modifier twice locks it
      affect >>> 0, enabled >>> 0, change,
      0, 0, Math.max(50, Math.min(2000, slowDelay | 0)), Math.max(50, Math.min(2000, bounceDelay | 0)), 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
    ]);
    X.pack_stream.flush();
    return true;
  }

  /**
   * Type text into the focused window (the Emoji & Symbols picker): each character goes in as a key press. A key
   * nobody uses is pointed at the character's keysym for a moment, the way xdotool does it, so any character works
   * in any app — no clipboard involved.
   */
  async typeText(text) {
    const X = this.X;
    if (!this.xtest) this.xtest = await new Promise((res) => X.require('xtest', (e, t) => res(e ? null : t)));
    if (!this.xtest || !this.keymap) return false;
    const { min, map, per } = this.keymap;
    // a spare keycode: no keysyms at all (the top of the range usually is), and not one of our shortcuts
    let spare = 0;
    for (let i = map.length - 1; i >= 0 && !spare; i--) if (map[i].every((k) => !k) && !this.grabbed?.some((g) => g.code === min + i)) spare = min + i;
    if (!spare) return false;
    const setKey = (keysym) => {
      // ChangeKeyboardMapping (opcode 100): one keycode, `per` keysyms (the same one at every level)
      X.seq_num++;
      X.pack_stream.pack('CCSCCxx' + 'L'.repeat(per), [100, 1, 2 + per, spare, per, ...Array(per).fill(keysym)]);
      X.pack_stream.flush();
    };
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    // let go of the keyboard first: the app has to be focused, and modifiers still held (Ctrl from the shortcut,
    // say) would turn the character into a shortcut
    if (this.focused) this.focusClient(this.focused);
    await pause(60);
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      setKey(cp >= 0x20 && cp <= 0x7e || cp >= 0xa0 && cp <= 0xff ? cp : 0x01000000 + cp);
      await pause(25);   // apps re-read the keyboard map when they're told it changed
      this.xtest.FakeInput(this.xtest.KeyPress, spare, 0, this.root, 0, 0);
      this.xtest.FakeInput(this.xtest.KeyRelease, spare, 0, this.root, 0, 0);
      await pause(15);
    }
    await pause(60);
    setKey(0);   // and the key is unused again
    return true;
  }

  /** Clipboard History: give the keyboard back to the app and press Ctrl+V in it (Ctrl+Shift+V for terminals). */
  async pasteKeys(shift = false) {
    const X = this.X;
    if (!this.xtest) this.xtest = await new Promise((res) => X.require('xtest', (e, t) => res(e ? null : t)));
    if (!this.xtest || !this.keycodeOf) return false;
    const ctrl = this.keycodeOf[0xffe3], sh = this.keycodeOf[0xffe1], v = this.keycodeOf[0x76];
    if (!ctrl || !v || (shift && !sh)) return false;
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    if (this.focused) this.focusClient(this.focused);
    await pause(90);
    const { KeyPress, KeyRelease } = this.xtest;
    const fake = (t, k) => this.xtest.FakeInput(t, k, 0, this.root, 0, 0);
    fake(KeyPress, ctrl); if (shift) fake(KeyPress, sh);
    fake(KeyPress, v); fake(KeyRelease, v);
    if (shift) fake(KeyRelease, sh); fake(KeyRelease, ctrl);
    X.pack_stream.flush?.();
    return true;
  }

  onKey(ev, down) {
    const code = ev.keycode, mods = ev.buttons & (SHIFT | CTRL | ALT | SUPER);
    if (process.env.LIQUID_WM_DEBUG) console.log('[wm] key', down ? 'down' : 'up', code, 'mods', ev.buttons);
    const sym = this.keysymOf[code];
    if (this.switching) {
      // while Alt+Tab is held we own the keyboard; releasing Alt/Super picks the app
      if (!down && [KS.Alt_L, KS.Alt_R, KS.Super_L, KS.Super_R].includes(sym)) {
        this.switching = false; this.X.UngrabKeyboard(0); this.emit('shortcut', 'switcher-commit');
      } else if (down && sym === KS.Tab) this.emit('shortcut', mods & SHIFT ? 'switcher-prev' : 'switcher-next');
      else if (down && sym === 0xff1b) { this.switching = false; this.X.UngrabKeyboard(0); this.emit('shortcut', 'switcher-cancel'); }
      return;
    }
    if (!down) return;
    const hit = this.grabbed.find((g) => g.code === code && g.mods === mods);
    if (!hit) return;
    if (this.locked && hit.name !== 'lock') return;
    if (hit.name.startsWith('switcher')) {
      this.switching = true;
      this.X.GrabKeyboard(this.root, false, 0, 1, 1);
    }
    const w = this.focused;
    switch (hit.name) {
      case 'close': if (w) this.close(w.id); return;
      case 'minimize': if (w) this.minimize(w.id); return;
      case 'quit': if (w) this.emit('quit-app', w); return;
      case 'fullscreen': if (w) this.setFullscreen(w.id, !w.fullscreen); return;
      case 'tile-left': case 'tile-right': case 'tile-fill': case 'tile-center': case 'tile-top': case 'tile-bottom': case 'tile-restore': if (w) this.tile(w.id, hit.name.slice(5)); return;
      case 'space-left': this.switchSpace(this.space - 1); return;
      case 'space-right': this.switchSpace(this.space + 1); return;
      case 'desktop': this.toggleDesktop(); return;
    }
    this.emit('shortcut', hit.name);
  }

  /* ================================================================ startup */
  async adoptExisting() {
    const tree = await new Promise((res) => this.X.QueryTree(this.root, (e, t) => res(e ? { children: [] } : t)));
    for (const wid of tree.children) {
      if (wid === this.check || wid === this.catcher) continue;
      const a = await this.attrs(wid);
      if (a && !a.overrideRedirect && a.mapState === 2) this.manageNative(wid);
    }
  }

  /** Settings › Developer › App Title Bars: windows of these apps (their WM_CLASS, either part) get no title bar. */
  setNoFrame(list) { this.noFrame = new Set((list || []).map((c) => String(c).toLowerCase()).filter(Boolean)); }
  unframed(cls) { return !!this.noFrame?.size && (cls || []).some((c) => c && this.noFrame.has(String(c).toLowerCase())); }

  /* ================================================================ snapshot for the web UI */
  snapshot() {
    const order = this.stack.map((w) => w.id);
    return [...this.windows.values()].map((w) => ({
      id: w.id, kind: w.kind, appId: w.appId || null, title: w.title, wmClass: w.wmClass || null, menus: w.menus || null, appmenu: !!this.hasAppMenu?.(w),
      x: w.x, y: w.y, w: w.w, h: w.h, minimized: w.minimized, maximized: !!w.maximized, fullscreen: !!w.fullscreen, tile: w.tile,
      space: w.space, focused: this.focused === w, z: order.indexOf(w.id), frame: w.frame,
    }));
  }
  state() { return { windows: this.snapshot(), space: this.space, spaces: this.spaces, showingDesktop: this.showingDesktop }; }
  changed(w) { this.emit('changed', w); }
}

module.exports = { WindowManager, TB, EDGE };
