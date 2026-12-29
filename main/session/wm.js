// LiquidDesktop window manager: the policy half of the Wayland session.
//
// The UI is the LiquidDesktop web app. The screen itself is drawn by LiquidDesktop's compositor (compositor/,
// liquid-compositor), which does the mechanics: it shows windows where it is told, passes keys and clicks to
// them, blurs the glass and draws shadows. Every decision is made here and sent to it (main/session/compositor.js):
// where windows go, which one is in front and has the keyboard, which are hidden (minimized, on another
// Space), the desktop at the bottom and the menu bar, Dock and popovers on top, and the frames whose title bar the
// web app draws around normal Linux app windows, so native apps get the macOS-style chrome. Moving, resizing,
// focus, tiling, Spaces, minimize and keyboard shortcuts are handled here and reported to the web UI.
//
// Coordinates are the compositor's layout coordinates (logical pixels: a 4K monitor at 200 % is 1920 wide), the
// same units Electron's windows use on Wayland.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Compositor, set: setShared, hex } = require('./compositor');

// Alt-dragging a window: where it tiles, from the pointer's place on the monitor (same as renderer/js/wm/tiling.js)
function zoneAt(x, y) {
  if (x < 1 / 3) return y < 0.25 ? 'tl' : y > 0.75 ? 'bl' : 'left';
  if (x > 2 / 3) return y < 0.25 ? 'tr' : y > 0.75 ? 'br' : 'right';
  return y < 1 / 3 ? 'top' : y > 2 / 3 ? 'bottom' : 'fill';
}
// modifier bits, as the compositor reports them (xkbcommon's: the same as X11's)
const SHIFT = 1, CTRL = 4, ALT = 8, SUPER = 64;
const LEFT_BUTTON = 1;  // the compositor's button bits: 1 left, 2 right, 4 middle
const TB = 36;          // title bar height of native frames
const EDGE = 0;         // no visible border around native frames (the compositor has invisible resize handles outside each window)
const RADIUS = 22;      // corner radius of windows (Tahoe's large radius)
const DEBUG = !!process.env.LIQUID_WM_DEBUG;

// Other apps that ask for the compositor's blur, in their desktop entry. A translucent app that draws its own rounded
// window (Lumen's installer and Software Update: frameless, transparent Electron windows) can't blur what's behind it
// by itself, and without this it's a flat sheet with square corners and no shadow. With X-LiquidDesktop-Blur=true it
// gets the blur LiquidDesktop's own windows have, and a shadow; X-LiquidDesktop-CornerRadius=N (default RADIUS) is
// how round the corners it draws are, for the blur and the shadow to follow them.
// An entry matches a window by its file name (without .desktop) or its StartupWMClass, against the window's Wayland
// app_id or X11 WM_CLASS, case ignored. Folders in the launcher's order (yours first): the first file of a name wins,
// so your own copy of an entry, without the key, turns it off.
class BlurApps {
  constructor() { this.map = new Map(); this.sig = null; }
  dirs() { return require('../core/system').APP_DIRS; }
  /** Re-reads the entries when a folder changed (an app installed or removed: cheap to tell); true if any changed. */
  refresh() {
    const sig = this.dirs().map((d) => { try { return fs.statSync(d).mtimeMs; } catch { return '-'; } }).join('|');
    if (sig === this.sig) return false;
    this.sig = sig;
    const { parseDesktopFile } = require('../core/system');
    const map = new Map(), seen = new Set();
    for (const dir of this.dirs()) {
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch { continue; }
      for (const f of files) {
        if (seen.has(f)) continue;
        seen.add(f);
        let e;
        try { e = parseDesktopFile(path.join(dir, f)); } catch { continue; }
        if (String(e['X-LiquidDesktop-Blur'] || '').toLowerCase() !== 'true') continue;
        const r = parseInt(e['X-LiquidDesktop-CornerRadius'], 10);
        const radius = Number.isFinite(r) && r >= 0 ? Math.min(r, 200) : RADIUS;
        for (const k of [f.slice(0, -'.desktop'.length), e.StartupWMClass]) if (k && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), radius);
      }
    }
    const changed = JSON.stringify([...map]) !== JSON.stringify([...this.map]);
    this.map = map;
    return changed;
  }
  /** The corners of a window of this class (app_id / WM_CLASS) that asked for blur; null if it didn't. */
  radius(cls) {
    for (const c of cls || []) {
      if (!c) continue;
      const r = this.map.get(String(c).toLowerCase());
      if (r != null) return r;
    }
    return null;
  }
}

// keysyms used for global shortcuts
const KS = { space: 0x20, period: 0x2e, equal: 0x3d, minus: 0x2d, 8: 0x38, s: 0x73, v: 0x76, r: 0x72, Tab: 0xff09, F3: 0xffc0, F4: 0xffc1, F11: 0xffc8, q: 0x71, w: 0x77, m: 0x6d, f: 0x66, 3: 0x33, Print: 0xff61,
  Left: 0xff51, Up: 0xff52, Right: 0xff53, Down: 0xff54, F4alt: 0xffc1, Alt_L: 0xffe9, Alt_R: 0xffea, Super_L: 0xffeb, Super_R: 0xffec, Escape: 0xff1b,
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

// Windows that aren't managed: shown where they ask, above the apps, without a frame, Dock icon or menu bar entry
// (X11 window types; Wayland apps put panels and notifications in the layer-shell, which the compositor handles).
const UNMANAGED_TYPES = new Set(['dock', 'desktop', 'notification', 'splash', 'tooltip', 'menu', 'dnd']);

// A browser's Picture in Picture window (Firefox: “Picture-in-Picture”; Chromium, Electron, our Browser: “Picture in
// picture”): it floats above everything on every Space, without a title bar, in a corner, like the Mac's.
const isPip = (title) => /^picture[- ]in[- ]picture$/i.test(String(title || '').trim());

// Trackpad gestures (compositor/gestures.c sends what three or more fingers do): how far they move, in the
// trackpad's units, before a swipe counts, and how far fingers pinch in or spread out (the scale) for a pinch.
const SWIPE_AT = 70, PINCH_IN = 0.72, PINCH_OUT = 1.4;

/** Size limits as the compositor reports them (WM_NORMAL_HINTS, xdg-shell min/max size, Android's fixed aspect). */
function sizeHints(m) {
  const r = { minW: m.minW | 0, minH: m.minH | 0, maxW: m.maxW | 0, maxH: m.maxH | 0, fixed: false };
  r.fixed = !!(r.maxW && r.maxH && r.minW === r.maxW && r.minH === r.maxH);
  // a fixed aspect ratio: resizing keeps its shape (zoomed Android apps)
  if (m.aspect > 0) r.aspect = m.aspect;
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
    this.byCid = new Map();        // compositor view id (an app's window or its title bar) → managed window
    this.byXid = new Map();        // X11 window id → managed window (apps under Xwayland: global menus look them up)
    this.views = new Map();        // compositor view id → what the compositor said about it
    this.ours = new Map();         // key (see keyOf) → { role, id?, appId?… } for windows LiquidDesktop itself created
    this.ownCid = new Map();       // key → compositor view id, while that window is on screen
    this.stack = [];               // managed windows, bottom → top
    this.others = new Set();       // unmanaged views (X11 notifications, foreign docks)
    this.focused = null;
    this.space = 0;
    this.spaces = 2;
    this.workarea = { top: 30, bottom: 80 };
    this.seq = 0;
    this.locked = false;
    this.showingDesktop = false;
    this.composited = true;        // the compositor is the display server: there is always one
    // Monitors, in layout coordinates (from the compositor). The primary one holds the Dock and the main menu bar;
    // every monitor gets its own desktop (wallpaper) and menu bar window.
    this.mons = [];
    this.shells = new Map();       // shell window key → { ox, oy, w, h, work: {top, bottom}, input, blurLocal, primary }
    this.desktops = new Map();     // desktop (wallpaper) window key → { rect }
    this.keySeq = 0;
    this.wlMenus = new Map();   // view id → where a Wayland app's menu bar is (onAppMenu)
    this.blurApps = new BlurApps();   // apps whose desktop entry asks for blur (X-LiquidDesktop-Blur)
  }

  /* ================================================================ connection */
  async start() {
    const sock = process.env.LIQUID_WM_SOCKET;
    if (!sock) throw new Error('Not inside LiquidDesktop’s compositor (LIQUID_WM_SOCKET is not set): start the session with liquid-desktop-session.');
    const C = this.C = new Compositor(sock);
    await C.connect();
    setShared(C);
    C.on('disconnected', () => { console.error('[wm] the compositor went away'); this.emit('compositor-gone'); });
    const on = (ev, fn) => C.on(ev, (m) => { try { fn.call(this, m); } catch (e) { console.error('[wm]', ev, e); } });
    on('new', this.onNew); on('map', this.onMap); on('unmap', this.onUnmap); on('destroy', this.onDestroy);
    on('title', this.onTitle); on('hints', this.onHints); on('size', this.onSize); on('configure', this.onConfigure);
    on('parent', this.onParent); on('ssd', this.onSsd); on('request', this.onRequest);
    on('click', this.onClick); on('modclick', this.onModClick); on('resize-press', this.onResizePress);
    on('key', (m) => this.onShortcut(m.name)); on('rawkey', this.onRawKey);
    on('motion', (m) => this.tracker?.motion(m));
    on('edge', (m) => this.emit('edge', m.side));
    on('outputs', (m) => this.onOutputs(m.outputs || []));
    on('zoom', (m) => this.emit('android-zoom', m.appId, m.zoom));
    on('selection', (m) => this.emit('selection', m));
    on('appmenu', this.onAppMenu);
    on('keymap', (m) => this.emit('keymap', m));   // the keyboard layout changed (main/hardware/keyboard.js)
    on('gesture', this.onGesture);
    on('handle', (m) => { const v = this.views.get(m.id); if (v) v.handle = m.handle; });
    // an app installed or removed may ask for blur, or stop asking: its open windows follow
    this.blurApps.refresh();
    setInterval(() => { try { if (this.blurApps.refresh()) for (const w of this.windows.values()) this.setFx(w); } catch (e) { console.error('[wm] blur entries', e); } }, 5000).unref();
    const ready = new Promise((res) => C.once('outputs', res));
    const hello = new Promise((res) => C.once('hello', res));
    C.send('hello');
    this.info = await hello;
    // LiquidDesktop crashed (or was restarted) while the screen was locked: the compositor kept it locked, and so
    // do we — the shell is told to show the lock screen (main/session/session.js)
    if (this.info?.locked) this.locked = true;
    await ready;
    this.setupKeys();
    this.updateWorkarea();
    if (DEBUG) console.log('[wm] connected to the compositor', this.info);
  }

  /* ================================================================ our own windows */
  /**
   * The key of one of LiquidDesktop's own windows. Wayland doesn't tell a client's window apart by any id we can
   * see, so each of ours is given a unique title before it's first shown (its real title isn't shown anywhere:
   * the Dock, menu bar and Mission Control take it from the window manager); when the compositor reports a window
   * with that title, it's ours. Kept for the window's life: Chromium makes a new Wayland window each time one is
   * hidden and shown again (a monitor's menu bar put away and reused), and that one has to be known as well.
   */
  keyOf(bw) {
    if (!bw) return null;
    if (bw.__liquidKey) return bw.__liquidKey;
    const key = `LiquidDesktop·${process.pid}·${++this.keySeq}`;
    bw.__liquidKey = key;
    bw.setTitle(key);
    bw.on('page-title-updated', (e) => e.preventDefault());
    this.bwOf ||= new Map();
    this.bwOf.set(key, bw);
    bw.on('closed', () => this.bwOf.delete(key));
    // (a page reloaded after a crash has to be told where it is again)
    bw.webContents.on('did-finish-load', () => this.sendOrigin(key));
    return key;
  }
  /** Register a window LiquidDesktop created, before it is shown. role: shell | desktop | frame | app */
  registerOwn(key, info) {
    this.ours.set(key, info);
    // it may already be on screen (a window reused for another job)
    const cid = this.ownCid.get(key);
    if (cid != null && this.views.has(cid)) this.adopt(this.views.get(cid));
  }
  /** Where a desktop (wallpaper) or shell layer window goes: its monitor. */
  placeLayer(key, r) {
    const own = this.ours.get(key);
    if (!own || !r) return;
    own.rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w ?? r.width), h: Math.round(r.h ?? r.height) };
    this.sendOrigin(key);
    const cid = this.ownCid.get(key);
    if (cid != null) this.C.send('geom', cid, own.rect.x, own.rect.y, Math.max(1, own.rect.w), Math.max(1, own.rect.h), 0);
  }

  /** Tells a layer page where its monitor is (renderer/js/core/layer.js: Wayland doesn't tell windows that). */
  sendOrigin(key) {
    const bw = this.bwOf?.get(key), r = this.ours.get(key)?.rect;
    if (bw && r && !bw.isDestroyed()) bw.webContents.send('session:origin', r.x, r.y);
  }

  /* ================================================================ compositor events */
  onNew(v) {
    this.views.set(v.id, v);
    if (v.mapped) this.adopt(v);
  }
  onMap(m) {
    const v = this.views.get(m.id);
    if (!v) return;
    v.mapped = true;
    if (!this.byCid.has(v.id) && !this.ownCid.has(v.title)) this.adopt(v);
  }
  onUnmap(m) {
    const v = this.views.get(m.id);
    if (v) v.mapped = false;
    const w = this.byCid.get(m.id);
    if (DEBUG && w) console.log('[wm] unmap', m.id, 'of', w.id);
    if (!w || w.cid !== m.id || w.kind === 'app') return;   // our own windows report closing when they're destroyed
    this.unmanage(w);
  }
  /**
   * A native Wayland app said where its menu bar is on D-Bus (compositor/appmenu.c): a com.canonical.dbusmenu
   * (Qt, KDE) or a GTK menu model. main/session/appmenu.js reads it; kind null means it has none any more.
   */
  onAppMenu(m) {
    if (m.kind) this.wlMenus.set(m.id, m); else this.wlMenus.delete(m.id);
    this.emit('appmenu', m.id);
  }

  /** Settings › Menu Bar: whether GTK apps hand their menu bar to ours (and hide their own). */
  setGlobalMenu(on) { this.C?.send('globalmenu', on ? 1 : 0); }

  onDestroy(m) {
    const v = this.views.get(m.id);
    this.wlMenus.delete(m.id);
    this.views.delete(m.id);
    this.others.delete(m.id);
    if (v && this.ownCid.get(v.title) === m.id) this.ownCid.delete(v.title);
    const w = this.byCid.get(m.id);
    if (!w) return;
    if (w.fcid === m.id) { w.fcid = null; this.byCid.delete(m.id); this.applyGeometry(w); return; }   // its title bar went (crashed): the app stays
    if (w.cid === m.id) this.unmanage(w);
  }
  onTitle(m) {
    const v = this.views.get(m.id);
    if (v) { v.title = m.title; v.appId = m.appId; }
    const w = this.byCid.get(m.id);
    // (a window of ours that wasn't recognised yet: Chromium sets the title just after the window appears)
    if (!w) { if (v && this.ours.has(m.title) && v.mapped) { this.dropForeign(v.id); this.adopt(v); } return; }
    if (w.cid !== m.id || w.kind === 'app') return;
    let diff = false;
    if (m.title && m.title !== w.title) { w.title = m.title; diff = true; if (isPip(m.title) && !w.pinned) this.placePip(w, true); }
    const cls = [v?.instance || m.appId || '', m.appId || ''];
    if (cls.join('\0') !== (w.wmClass || []).join('\0')) { w.wmClass = cls; diff = true; this.setFx(w); }
    if (diff) this.changed(w);
  }
  // A window first seen under its own title, managed as an app's, turned out to be one of ours.
  dropForeign(cid) {
    const w = this.byCid.get(cid);
    if (!w) return;
    this.windows.delete(w.id);
    for (const [k, o] of this.byCid) if (o === w) this.byCid.delete(k);
    this.stack = this.stack.filter((x) => x !== w);
    if (w.fcid) this.emit('frame-gone', w);
    if (this.focused === w) this.focused = null;
    this.emit('changed');
  }
  onHints(m) {
    const w = this.byCid.get(m.id);
    if (!w || w.cid !== m.id) return;
    // the app changed its min/max size: keep the window inside it
    w.hints = sizeHints(m);
    if (w.hints.minW) w.minW = Math.max(80, w.hints.minW);
    if (w.hints.minH) w.minH = Math.max(40, w.hints.minH);
    w.resizable = !w.hints.fixed && w.ownResizable !== false;
    if (!w.fullscreen && !w.maximized) {
      const c = this.clientRect(w), [cw, ch] = clampToHints(w, c.w, c.h);
      if (cw !== c.w || ch !== c.h) { this.setClientRect(w, c.x, c.y, cw, ch); this.changed(w); }
    }
  }
  /** The app drew itself at another size than it was given (it resized itself, or can't be that small). */
  onSize(m) {
    const w = this.byCid.get(m.id);
    if (!w || w.cid !== m.id) return;
    if (m.minW != null) w.hints = sizeHints(m);
    if (this.dragging === w || w.anim || w.fullscreen || w.maximized || w.tile) return;
    const c = this.clientRect(w);
    if (m.w === c.w && m.h === c.h) return;
    this.setClientRect(w, c.x, c.y, m.w, m.h);
    // an app that grew itself (an Android app reopening at its zoomed size) slides back onto the screen
    this.keepOnScreen(w);
    this.emit('changed');
  }
  /** An X11 app asking to move or resize itself (ConfigureRequest). */
  onConfigure(m) {
    const w = this.byCid.get(m.id);
    if (!w) {
      // not managed (yet): do what it asks
      const v = this.views.get(m.id);
      if (v && !v.managed) this.C.send('geom', m.id, m.x, m.y, Math.max(1, m.w), Math.max(1, m.h), 0);
      return;
    }
    if (w.cid !== m.id || w.fullscreen || w.maximized) { this.applyGeometry(w); return; }
    const M = m.mask, c = this.clientRect(w);
    // a framed app may resize itself, but where the window sits is up to the user (and the window manager)
    const nx = M & 1 && !w.fcid ? m.x : c.x, ny = M & 2 && !w.fcid ? m.y : c.y;
    const [nw, nh] = clampToHints(w, M & 4 ? m.w : c.w, M & 8 ? m.h : c.h);
    this.setClientRect(w, nx, ny, nw, nh);
    if (M & 12) this.keepOnScreen(w);
    this.emit('changed');
  }
  onParent(m) {
    const w = this.byCid.get(m.id);
    if (w) w.parent = m.parent ? this.byCid.get(m.parent) || null : null;
  }
  /** The app said whether it draws its own title bar (xdg-decoration, Motif hints): it gets one of ours or not. */
  onSsd(m) {
    const w = this.byCid.get(m.id);
    if (!w || w.cid !== m.id || w.kind === 'app') return;
    const want = m.on && !this.unframed(w.wmClass);
    if (want && w.kind === 'csd') {
      w.kind = 'native';
      if (!w.fullscreen) { w.y -= TB; w.h += TB; if (w.y < this.area(this.monOf(w)).y) w.y += TB; }
      this.attachFrame(w);
    } else if (!want && w.kind === 'native') {
      w.kind = 'csd';
      if (!w.fullscreen) { w.y += TB; w.h -= TB; }
      if (w.fcid) { this.byCid.delete(w.fcid); w.fcid = null; }
      this.emit('frame-gone', w);
      this.applyGeometry(w);
    }
  }
  /** The app asked for something (xdg-shell, _NET_WM_* messages, xdg-activation). */
  onRequest(m) {
    const w = this.byCid.get(m.id);
    if (!w) return;
    switch (m.what) {
      case 'move': return this.beginMove(w.id);
      case 'resize': return this.beginResize(w.id, m.edges || 'se');
      case 'maximize': case 'unmaximize': if ((m.what === 'maximize') !== !!w.maximized) this.toggleMaximize(w.id); return;
      case 'fullscreen': return this.setFullscreen(w.id, true);
      case 'unfullscreen': return this.setFullscreen(w.id, false);
      case 'minimize': return this.minimize(w.id);
      case 'activate': return this.activate(w.id);
    }
  }
  /** A click on a window that wasn't focused: it's focused and raised (the click still goes to the app). */
  onClick(m) {
    const w = this.byCid.get(m.id);
    if (w && this.focused !== w) this.activate(w.id);
  }
  /** Alt/Super + drag moves (left button) or resizes (right button) a window from anywhere in it. */
  onModClick(m) {
    const w = this.byCid.get(m.id);
    if (!w) return;
    this.activate(w.id);
    if (m.button === 1) this.beginMove(w.id); else this.beginResize(w.id, 'se');
  }
  /** A press just outside a window's edge (the compositor's invisible handles): resize. */
  onResizePress(m) {
    const w = this.byCid.get(m.id);
    if (!w || w.fullscreen || !w.resizable) return;
    this.activate(w.id);
    this.beginResize(w.id, m.dir);
  }

  /* ================================================================ managing windows */
  adopt(v) {
    if (this.byCid.has(v.id)) return;
    const own = this.ours.get(v.title);
    if (own) return this.adoptOwn(v, own);
    if (this.byCid.has(v.id) || this.others.has(v.id)) return;
    this.manageNative(v);
  }

  adoptOwn(v, own) {
    const C = this.C, key = v.title;
    this.ownCid.set(key, v.id);
    v.managed = true;
    if (own.role === 'desktop' || own.role === 'shell') {
      C.send('role', v.id, own.role);
      const r = own.rect || this.prim();
      C.send('geom', v.id, r.x, r.y, Math.max(1, r.w), Math.max(1, r.h), 0);
      C.send('show', v.id, 1);
      if (own.role === 'shell') {
        if (own.primary !== false) this.shell = key;
        const s = this.shellEntry(key);
        s.primary = own.primary !== false;
        this.setShellInput(s.input?.rects || [], !!s.input?.modal, key);
        if (s.blurLocal) this.setBlurRegions(s.blurLocal, key);
      } else {
        if (own.primary !== false) this.desktop = key;
        this.desktops.set(key, { rect: r });
        if (!this.focused) C.send('focus', v.id);
      }
      return;
    }
    if (own.role === 'frame') {
      const w = this.windows.get(own.id);
      if (!w) { C.send('role', v.id, 'hidden'); return; }
      w.fcid = v.id;
      this.byCid.set(v.id, w);
      C.send('frame', v.id, w.cid);
      clearTimeout(w.frameTimer);
      this.applyGeometry(w);
      if (w.waitingFrame) { w.waitingFrame = false; this.syncVisibility(w); }
      return;
    }
    if (own.role === 'app') {
      let w = this.windows.get(own.id);
      // (only ever one of ours, of the same app: an id that named another window — a native one — must never hand
      // that window over to this one; ids all come from nextId, so it shouldn't happen)
      if (w && !(w.kind === 'app' && w.appId === own.appId)) {
        if (DEBUG) console.log('[wm] app window', own.id, own.appId, 'has the id of', w.kind, w.id, JSON.stringify(w.title), ': not reused');
        w = null;
      }
      if (w) {
        // the same window back on screen as a new Wayland window (Chromium made a new one)
        if (w.cid != null) this.byCid.delete(w.cid);
        w.cid = v.id; this.byCid.set(v.id, w);
        C.send('role', v.id, 'window');
        w.shown = null;
        this.applyGeometry(w); this.setFx(w); this.syncVisibility(w);
        if (this.focused === w) this.focusClient(w);
        return;
      }
      w = this.newWindow({ id: this.windows.has(own.id) ? undefined : own.id, kind: 'app', cid: v.id, appId: own.appId, title: own.title || own.appId,
        x: own.x ?? null, y: own.y ?? null, w: v.w || 800, h: v.h || 500, minW: own.minW || 200, minH: own.minH || 120,
        wc: own.webContents, resizable: own.resizable !== false, ownResizable: own.resizable !== false, hints: sizeHints(v), pid: v.pid });
      C.send('role', v.id, 'window');
      this.placeIfNeeded(w);
      this.setFx(w);
      this.showWindow(w);
      return;
    }
    C.send('role', v.id, 'other');
  }

  /**
   * A new window id. Every window's comes from here — native ones (newWindow) and LiquidDesktop's own app windows
   * (main/session/session.js openApp asks before the window exists) — so no two can ever share one. (They used to
   * be counted apart: an app window could get a native window's id and take over its place, size and effects.)
   */
  nextId() { return ++this.seq; }

  newWindow(props) {
    const id = props.id ?? this.nextId();
    const w = { space: this.space, minimized: false, maximized: false, fullscreen: false, tile: null, title: '', fcid: null, xid: 0, ...props, id };
    this.windows.set(w.id, w);
    this.byCid.set(w.cid, w);
    if (w.xid) this.byXid.set(w.xid, w);
    // (older callers read these: the app's own window, and what it's inside)
    Object.defineProperty(w, 'client', { get: () => w.xid || w.cid, enumerable: false, configurable: true });
    Object.defineProperty(w, 'frame', { get: () => w.cid, enumerable: false, configurable: true });
    return w;
  }

  manageNative(v) {
    const C = this.C;
    v.managed = true;
    // panels, notifications, menus and the like: where they ask, above the apps
    // background helpers (e.g. Sober's "sober_services") map a 1×1 window that isn't meant to be seen: let it be,
    // without a frame, Dock icon or menu bar entry
    if (UNMANAGED_TYPES.has(v.wmType) || (v.w <= 2 && v.h <= 2 && !v.minW && !v.minH)) {
      this.others.add(v.id);
      C.send('role', v.id, 'other');
      C.send('geom', v.id, v.x | 0, v.y | 0, Math.max(1, v.w), Math.max(1, v.h), 0);
      return;
    }
    const cls = [v.instance || v.appId || '', v.appId || ''];
    const sh = sizeHints(v);
    // apps that draw their own title bar (GTK headerbars, Electron frameless…) are not framed — nor apps you
    // listed in Settings › Developer › App Title Bars (ones that have their own but don't say so: two title bars)
    const pip = isPip(v.title);
    const csd = !v.ssd || this.unframed(cls) || pip;
    const parent = v.parent ? this.byCid.get(v.parent) || null : null;
    const w = this.newWindow({
      kind: csd ? 'csd' : 'native', cid: v.id, xid: v.xid || 0, type: v.type, pid: v.pid, android: !!v.android,
      title: v.title || cls[1] || 'Window', wmClass: cls, minW: Math.max(80, sh.minW || 120), minH: Math.max(40, sh.minH || 60),
      x: v.x, y: v.y, w: v.w || 640, h: v.h || 480, hints: sh, resizable: !sh.fixed, parent, dialog: v.wmType === 'dialog' || !!parent,
    });
    if (DEBUG) console.log('[wm] manage', v.id, v.type, JSON.stringify(v.title), cls.join('/'), csd ? 'csd' : 'framed');
    C.send('role', v.id, 'window');
    // initial size: the app's own — within its min/max size hints (some toolkits start at 1×1 and rely on the window
    // manager to apply the minimum size)
    const [cw, ch] = clampToHints(w, w.w, w.h);
    if (w.kind === 'native') { w.w = cw + EDGE * 2; w.h = ch + TB + EDGE; } else { w.w = cw; w.h = ch; }
    if (!v.hasPos || w.dialog) { w.x = null; w.y = null; } else { w.x = v.x; w.y = Math.max(this.workarea.top, v.y - (w.kind === 'native' ? TB : 0)); }
    if (pip) this.placePip(w);
    this.placeIfNeeded(w);
    try { this.blurApps.refresh(); } catch { /* keep what was read before */ }
    this.setFx(w);
    // a framed app appears together with its title bar (an Electron window the web UI draws, ready in a moment)
    if (w.kind === 'native') this.attachFrame(w);
    this.showWindow(w);
    if (v.fullscreen) this.setFullscreen(w.id, true);
    else if (v.maximized) this.toggleMaximize(w.id);
  }

  /** Asks the web UI for a title bar window (main/session/session.js); it's put in place when it appears (adoptOwn). */
  attachFrame(w) {
    w.waitingFrame = true;
    this.syncVisibility(w);
    clearTimeout(w.frameTimer);
    // no title bar after a while (the web UI is busy or broken): the app is shown without one rather than not at all
    const giveUp = () => {
      if (!this.windows.has(w.id) || w.fcid || !w.waitingFrame) return;
      console.warn('[wm] no title bar for', w.title, '— shown without one');
      w.waitingFrame = false;
      w.kind = 'csd';
      if (!w.fullscreen) { w.y += TB; w.h -= TB; }
      this.emit('frame-gone', w);
      this.applyGeometry(w);
      this.syncVisibility(w);
    };
    w.frameTimer = setTimeout(giveUp, 6000);
    this.emit('need-frame', w, (key) => { if (!key) giveUp(); });
  }

  placeIfNeeded(w) {
    // the monitor the window asked to be on (its middle), or the main one
    const m = (w.x != null && w.y != null && this.monAt(w.x + w.w / 2, w.y + Math.min(w.h / 2, 40), true)) || this.prim();
    const a = this.area(m);
    w.w = Math.min(w.w, a.w); w.h = Math.min(w.h, a.h);
    if (w.x == null || w.y == null || w.x < a.x || w.y < a.y - 1 || w.x + 40 > a.x + a.w || w.y + 40 > a.y + a.h) {
      const parent = w.parent && this.windows.has(w.parent.id) ? w.parent : null;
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
  keepOnScreen(w) {
    const a = this.area(this.monOf(w)), bottom = a.y + a.h;
    let moved = false;
    if (w.y + w.h > bottom) { w.y = Math.max(a.y, bottom - w.h); moved = true; }
    if (w.x + w.w > a.x + a.w) { w.x = Math.max(a.x, a.x + a.w - w.w); moved = true; }
    if (moved) this.applyGeometry(w);
  }

  unmanage(w) {
    if (DEBUG) console.log('[wm] unmanage', w.id, 'known', this.windows.has(w.id));
    if (!this.windows.has(w.id)) return;
    this.windows.delete(w.id);
    for (const [k, v] of this.byCid) if (v === w) this.byCid.delete(k);
    if (w.xid) this.byXid.delete(w.xid);
    const v = this.views.get(w.cid);
    if (v) v.managed = false;
    clearTimeout(w.frameTimer);
    if (w.anim) clearInterval(w.anim);
    this.stack = this.stack.filter((x) => x !== w);
    if (w.kind === 'native' || w.fcid) this.emit('frame-gone', w);
    if (this.focused === w) { this.focused = null; this.focusTop(); }
    this.emit('changed');
  }

  /* ================================================================ geometry */
  prim() { return this.mons.find((m) => m.primary) || this.mons[0] || { x: 0, y: 0, w: 1280, h: 800, primary: true }; }
  /** The monitor at a point; the nearest one unless strict. */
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

  /** The compositor's monitors changed (one plugged in or out, a new mode, a new arrangement). */
  onOutputs(outs) {
    const mons = outs.filter((o) => o.enabled).map((o) => ({ id: o.name, name: o.name, label: o.label, x: o.x, y: o.y, w: o.lw, h: o.lh,
      primary: !!o.primary, scale: o.scale || 1, refresh: o.refresh || 60 }));
    const first = !this.mons.length;
    if (!mons.length) return;   // everything off (lid closed, screens asleep): keep the layout for when they're back
    if (!mons.some((m) => m.primary)) mons[0].primary = true;
    this.outputs = outs;
    if (first) { this.mons = mons; return; }
    const rw = Math.max(...mons.map((m) => m.x + m.w)), rh = Math.max(...mons.map((m) => m.y + m.h));
    this.setMonitors(mons, rw, rh);
    this.emit('monitors', mons);
  }
  /** The monitors and the size of the whole screen changed: windows go along with the monitor they're on. */
  setMonitors(mons, rw, rh) {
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
    this.updateWorkarea();
  }
  shellEntry(key) {
    if (!this.shells.has(key)) {
      const p = this.prim();
      this.shells.set(key, { ox: p.x, oy: p.y, w: p.w, h: p.h, work: null, primary: key === this.shell });
    }
    return this.shells.get(key);
  }
  /** (The X11 window manager put back what Chromium reset; the compositor keeps each shell's input region itself.) */
  reapplyShellInput() {}
  /** Where a shell / menu bar window sits: its input region and blur are relative to it. */
  setShellGeometry(key, g) {
    const s = this.shellEntry(key);
    Object.assign(s, g);
    if (g.ox != null) this.placeLayer(key, { x: s.ox, y: s.oy, w: s.w, h: s.h });
  }

  // Where the app itself is (below its title bar). In full screen the title bar is out of sight and the app
  // fills the whole window.
  clientRect(w) {
    if (w.kind === 'native' && !w.fullscreen) return { x: w.x + EDGE, y: w.y + TB, w: w.w - EDGE * 2, h: w.h - TB - EDGE };
    return { x: w.x, y: w.y, w: w.w, h: w.h };
  }
  setClientRect(w, x, y, cw, ch) {
    if (w.kind === 'native' && !w.fullscreen) { w.x = x - EDGE; w.y = y - TB; w.w = cw + EDGE * 2; w.h = ch + TB + EDGE; }
    else { w.x = x; w.y = y; w.w = cw; w.h = ch; }
    this.applyGeometry(w);
  }
  /** (The X11 window manager kept apps above their title bar this way; the compositor draws them side by side.) */
  raiseClient() {}
  /**
   * How often drags and animations step: once per frame of the fastest screen (a 240 Hz panel gets ~4 ms,
   * not a fixed 16 ms that capped window dragging at 60 fps and stuttered against the display).
   */
  frameMs() {
    const hz = Math.max(60, ...this.mons.map((m) => m.refresh || 60));
    return Math.max(3, Math.round(1000 / Math.min(Math.max(hz, 30), 360)));
  }

  /** Only the position changed (dragging): nothing inside is resized. */
  moveGeometry(w) { this.C.send('move', w.cid, Math.round(w.x), Math.round(w.y)); }

  applyGeometry(w) {
    if (w.cid == null) return;
    // the title bar's height inside the window: none in full screen (it's out of sight), nor without a frame
    const tb = w.kind === 'native' && !w.fullscreen ? TB : 0;
    this.C.send('geom', w.cid, Math.round(w.x ?? 0), Math.round(w.y ?? 0), Math.max(1, Math.round(w.w)), Math.max(1, Math.round(w.h)), tb);
    const st = `${w.maximized ? 1 : 0} ${w.fullscreen ? 1 : 0} ${w.tile && !w.maximized ? 1 : 0}`;
    if (st !== w.sentStates) { w.sentStates = st; this.C.send('states', w.cid, ...st.split(' ')); }
    this.setFx(w);
  }
  /**
   * The compositor's effects for a window: rounded corners and a soft shadow (none in full screen), and for
   * LiquidDesktop's own windows, which are see-through, the blur of what's behind them. Apps drawing their own
   * title bar under Wayland (GTK) also draw their own shadow and corners, so they get neither — unless their desktop
   * entry asks for blur (BlurApps): those draw no shadow, and get the blur and a shadow that follow their corners.
   * (No blur in software rendering: the compositor runs with --no-blur and ignores it.)
   */
  setFx(w) {
    const ownCsd = w.kind === 'csd' && w.type === 'xdg' && !w.android;
    const asked = w.kind === 'app' ? null : this.blurApps.radius(w.wmClass);
    const blur = w.kind === 'app' || asked != null ? 1 : 0;
    // (a framed app that asked keeps our title bar's corners: only the corners it draws itself are its own)
    const corners = asked != null && w.kind === 'csd' ? asked : ownCsd ? 0 : RADIUS;
    const radius = w.fullscreen ? 0 : corners;
    const shadow = w.fullscreen || (ownCsd && asked == null) ? 0 : 1;
    const key = `${blur} ${radius} ${shadow}`;
    if (key === w.fx) return;
    w.fx = key;
    this.C.send('winfx', w.cid, blur, radius, shadow);
  }

  /**
   * After a display change: put a window where it belongs on its monitor right away — full screen, fill and tiles
   * fitted again, other windows kept on screen — without the zoom animation. Only windows whose geometry actually
   * changes are touched.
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
  /** Shows or hides a window in the compositor as it should be now (its Space, minimized, Show Desktop). */
  syncVisibility(w) {
    const on = (w.space === this.space || w.pinned) && !w.minimized && (!this.showingDesktop || w.pinned) && !w.waitingFrame;
    w.hidden = !on && !w.minimized;
    if (w.shown === on) return;
    w.shown = on;
    this.C.send('show', w.cid, on ? 1 : 0);
  }

  showWindow(w) {
    this.syncVisibility(w);
    if (w.space !== this.space || w.minimized) return;
    if (!this.stack.includes(w)) this.stack.push(w);
    this.activate(w.id);
  }

  activate(id) {
    const w = this.windows.get(id);
    if (!w || this.locked) return;
    if (w.space !== this.space) this.switchSpace(w.space);
    if (w.minimized) return this.restore(id);
    if (this.showingDesktop) this.toggleDesktop();
    this.stack = this.stack.filter((x) => x !== w);
    this.stack.push(w);
    // dialogs ride along on top of their parent
    for (const d of [...this.windows.values()]) if (d.parent === w && !d.minimized) { this.stack = this.stack.filter((x) => x !== d); this.stack.push(d); }
    this.focused = w;
    this.restack();
    this.focusClient(w);
    this.emit('changed');
  }

  focusClient(w) { if (w?.cid != null) this.C.send('focus', w.cid); }

  focusTop() {
    const top = [...this.stack].reverse().find((w) => w.space === this.space && !w.minimized);
    if (top) this.activate(top.id);
    else {
      this.focused = null;
      const d = this.desktop && this.ownCid.get(this.desktop);
      this.C.send('focus', d ?? 0);
      this.emit('changed');
    }
  }

  /** Give the keyboard to the shell (Spotlight, Apps search, lock screen), or hand it back. */
  focusShell(on, key = this.shell) {
    const cid = key && this.ownCid.get(key);
    if (on && cid != null) this.C.send('focus', cid);
    else if (this.focused) this.focusClient(this.focused);
    else if (!on) this.focusTop();
  }

  restack() {
    const order = [];   // bottom → top
    // (windows floating on top — Picture in Picture, Float on Top — above the rest, on every Space)
    for (const w of this.stack) if (w.space === this.space && !w.minimized && !w.pinned) order.push(w.cid);
    for (const w of this.stack) if (w.pinned && !w.minimized) order.push(w.cid);
    for (const o of this.others) order.push(o);
    if (order.length) this.C.send('stack', ...order);
  }

  updateClientList() {}

  close(id) {
    const w = this.windows.get(id);
    if (!w) return;
    if (w.kind === 'app') { this.emit('close-app-window', w); return; }
    this.C.send('close', w.cid);
  }
  /** Force Quit for a window that doesn't answer. */
  kill(id) { const w = this.windows.get(id); if (w && w.kind !== 'app') this.C.send('kill', w.cid); }

  minimize(id) {
    const w = this.windows.get(id);
    if (!w || w.minimized || w.minimizing) return;
    // the Genie / Scale animation (main/session/session.js draws it in the shell): the window is taken away once its
    // picture is on screen in its place
    if (this.animateMinimize && !w.hidden && w.space === this.space) {
      w.minimizing = true;
      Promise.resolve(this.animateMinimize(w, false)).catch(() => {}).finally(() => { w.minimizing = false; this.doMinimize(w); });
      return;
    }
    this.doMinimize(w);
  }
  doMinimize(w) {
    if (!this.windows.has(w.id) || w.minimized) return;
    w.minimized = true;
    this.syncVisibility(w);
    if (this.focused === w) { this.focused = null; this.focusTop(); }
    this.emit('changed');
  }

  async restore(id) {
    const w = this.windows.get(id);
    if (!w || w.restoring) return;
    if (w.space !== this.space) this.switchSpace(w.space);
    if (w.minimized) {
      // back out of the Dock first (the reverse animation), then the window itself
      if (this.animateMinimize) {
        w.restoring = true;
        try { await this.animateMinimize(w, true); } catch { /* shown right away */ }
        w.restoring = false;
        if (!this.windows.has(id) || !w.minimized) return;
      }
      w.minimized = false;
      this.syncVisibility(w);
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
    // (an app redraws itself at every size it's given; Android apps are zoomed instead, which is cheap)
    w.anim = setInterval(() => {
      if (!this.windows.has(w.id)) { clearInterval(w.anim); return; }
      const k = Math.min(1, (Date.now() - t0) / D), e = ease(k);
      Object.assign(w, { x: Math.round(from.x + (target.x - from.x) * e), y: Math.round(from.y + (target.y - from.y) * e), w: Math.round(from.w + (target.w - from.w) * e), h: Math.round(from.h + (target.h - from.h) * e) });
      this.applyGeometry(w);
      // tell the web UI where the window ended up (the Dock's smart hide, Mission Control… use it)
      if (k >= 1) { clearInterval(w.anim); w.anim = null; Object.assign(w, target); this.applyGeometry(w); done?.(); this.emit('changed'); }
    }, Math.max(this.frameMs(), 8));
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

  /** The frame around an app ([left, right, top, bottom]): our title bar on top, none in full screen. */
  frameExtents(w) { return w.kind === 'native' && !w.fullscreen ? [EDGE, EDGE, TB, EDGE] : [0, 0, 0, 0]; }

  setFullscreen(id, on) {
    const w = this.windows.get(id);
    if (!w || !!w.fullscreen === on) return;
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
    this.activate(id);
    this.emit('changed');
  }

  moveToSpace(id, space) {
    const w = this.windows.get(id);
    if (!w) return;
    w.space = space;
    this.syncSpaceVisibility();
    this.emit('changed');
  }

  switchSpace(i) {
    i = Math.max(0, Math.min(this.spaces - 1, i));
    if (i === this.space) return;
    this.space = i;
    for (const w of this.windows.values()) if (w.pinned) w.space = i;   // (they come along)
    this.syncSpaceVisibility();
    this.focusTop();
    this.emit('changed');
  }
  setSpaces(n) {
    this.spaces = Math.max(1, n);
    for (const w of this.windows.values()) if (w.space >= this.spaces) w.space = this.spaces - 1;
    if (this.space >= this.spaces) this.space = this.spaces - 1;
    this.syncSpaceVisibility();
    this.emit('changed');
  }
  syncSpaceVisibility() {
    for (const w of this.windows.values()) this.syncVisibility(w);
    this.restack();
  }

  toggleDesktop() {
    this.showingDesktop = !this.showingDesktop;
    this.syncSpaceVisibility();
    if (!this.showingDesktop) this.focusTop();
    this.emit('changed');
  }

  /* ================================================================ floating on top */
  /** Float on Top (the window menu), and Picture in Picture windows: above every other window, on every Space. */
  setPinned(id, on) {
    const w = this.windows.get(id);
    if (!w || !!w.pinned === !!on) return;
    w.pinned = !!on;
    if (on) w.space = this.space;
    this.syncSpaceVisibility();
    this.emit('changed');
  }
  /** A Picture in Picture window: pinned, and (when it's new, or `move`) into the bottom-right corner. */
  placePip(w, move = false) {
    w.pinned = true;
    const a = this.area(this.monOf(w.x == null ? { x: this.prim().x, y: this.prim().y, w: 1, h: 1 } : w));
    // (a sensible size if the browser didn't pick one: a 16:9 quarter of the screen's width at most)
    if (!w.w || w.w < 120 || w.w > a.w * 0.6) { w.w = Math.round(Math.min(480, a.w * 0.3)); w.h = Math.round(w.w * 9 / 16); }
    w.x = a.x + a.w - w.w - 16; w.y = a.y + a.h - w.h - 16;
    if (move) { this.applyGeometry(w); this.syncSpaceVisibility(); this.changed(w); }
  }

  /* ================================================================ trackpad gestures */
  /** Settings › Trackpad › More Gestures: which there are, and with how many fingers (3 or 4). */
  setGestures(o = {}) {
    this.gestureCfg = { spaces: o.spaces !== false, mission: o.mission !== false, launchpad: o.launchpad !== false, desktop: o.desktop !== false, fingers: o.fingers === 4 ? 4 : 3 };
    const any = Object.entries(this.gestureCfg).some(([k, v]) => k !== 'fingers' && v);
    this.C.send('gestures', any ? 1 : 0, this.gestureCfg.fingers);
  }
  /**
   * A three- or four-finger swipe or pinch. A swipe counts once it has gone far enough one way, and acts right away
   * (with the fingers still down), so it feels immediate: up is Mission Control, down leaves it, left and right
   * switch Spaces (natural direction: fingers to the left bring in the Space on the right, as on a Mac). Pinching in
   * opens Launchpad, spreading out shows the desktop.
   */
  onGesture(m) {
    if (this.locked) return;
    const cfg = this.gestureCfg || { spaces: true, mission: true, launchpad: true, desktop: true };
    if (m.phase === 'begin') { this.gesture = { kind: m.kind, dx: 0, dy: 0, scale: 1, done: false }; return; }
    const g = this.gesture;
    if (!g || g.kind !== m.kind) return;
    if (m.phase === 'update') {
      g.dx += m.dx || 0; g.dy += m.dy || 0;
      if (m.kind === 'pinch') g.scale = m.scale || g.scale;
      if (g.done || m.kind !== 'swipe') return;
      const ax = Math.abs(g.dx), ay = Math.abs(g.dy);
      if (Math.max(ax, ay) < SWIPE_AT) return;
      g.done = true;
      if (ax > ay) { if (cfg.spaces) { this.emit('shortcut', 'gesture-space'); this.switchSpace(this.space + (g.dx < 0 ? 1 : -1)); } }
      else if (cfg.mission) this.emit('shortcut', g.dy < 0 ? 'mission-open' : 'mission-close');
      return;
    }
    // the end of a pinch: how far it went decides
    this.gesture = null;
    if (m.cancelled || g.kind !== 'pinch') return;
    if (g.scale < PINCH_IN && cfg.launchpad) this.emit('shortcut', 'launcher-open');
    // (the shell decides: a spread closes Launchpad when it's open, and shows the desktop otherwise)
    else if (g.scale > PINCH_OUT) this.emit('shortcut', 'gesture-spread', cfg.desktop);
  }

  /* ================================================================ Night Shift, Game Mode */
  /** Night Shift's colour temperature for every monitor (compositor/nightshift.c); 0: off. */
  setNightShift(kelvin) {
    const k = Math.round(kelvin) || 0;
    if (k === this.nightK) return;
    this.nightK = k;
    this.C.send('nightshift', k);
  }
  /** Whether a window says it's a game (the content-type protocol). */
  async saysGame(w) {
    if (w?.cid == null) return false;
    const r = await this.C.request('gametype', w.cid).catch(() => null);
    return !!r?.game;
  }
  /** Game Mode for a window (null: none): variable refresh on its monitor, tearing if it asks and that's allowed. */
  setGameMode(w, { vrr = true, tearing = false } = {}) {
    this.C.send('gamemode', w?.cid ?? 0, w && vrr ? 1 : 0, w && tearing ? 1 : 0);
  }

  /* ================================================================ interactive move / resize */
  /** Where the pointer is: { x, y, buttons, mods } (and rootX, rootY, keyMask for older callers). */
  async pointer() {
    const r = await this.C.request('pointer');
    if (!r) return null;
    return { x: r.x, y: r.y, buttons: r.buttons, mods: r.mods, rootX: Math.round(r.x), rootY: Math.round(r.y), keyMask: (r.buttons & LEFT_BUTTON ? 0x100 : 0) | r.mods };
  }

  /**
   * Follows the pointer while the left button is held: the compositor reports every movement while tracking is
   * on (whichever window the press went to), and the button being let go ends it. (A press the window manager
   * took — Alt+drag — has no release reported to anyone, so the pointer is also looked at now and then.)
   */
  follow(onMove, onEnd) {
    let done = false, last = null;
    const end = () => {
      if (done) return;
      done = true;
      clearInterval(check);
      if (this.tracker === t) { this.tracker = null; this.C.send('track', 0); }
      onEnd(last);
    };
    const t = { motion: (m) => { if (done) return; last = m; if (!(m.buttons & LEFT_BUTTON)) end(); else onMove(m); } };
    this.tracker = t;
    this.C.send('track', 1);
    const check = setInterval(async () => { const p = await this.pointer(); if (p && !(p.buttons & LEFT_BUTTON)) end(); }, 120);
  }

  async beginMove(id) {
    const w = this.windows.get(id);
    if (!w || w.fullscreen || this.dragging) return;
    const p0 = await this.pointer();
    if (!p0 || !(p0.buttons & LEFT_BUTTON)) return;
    this.dragging = w;
    let start = { px: p0.x, py: p0.y, x: w.x, y: w.y };
    let snap = null, snapMon = null, moved = false, lastSnap = 'none';
    this.follow((p) => {
      const dx = p.x - start.px, dy = p.y - start.py;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      let resized = false;
      if (!moved) {
        moved = true;
        if (w.maximized || w.tile) {   // tear a tiled window off at its old size, under the pointer
          const r = w.restoreRect || { w: w.w * 0.7, h: w.h * 0.7 };
          const rel = (start.px - w.x) / w.w;
          w.maximized = false; w.tile = null; w.w = r.w; w.h = r.h; resized = true;
          start = { px: p.x, py: p.y, x: Math.round(p.x - r.w * rel), y: w.y };
          this.emit('changed');
        }
      }
      // the monitor under the pointer decides the top limit and where the window snaps
      const pm = this.monAt(p.x, p.y), top = this.area(pm).y;
      const nx = Math.round(start.x + (p.x - start.px)), ny = Math.round(Math.max(top, start.y + (p.y - start.py)));
      if (resized) { w.x = nx; w.y = ny; this.applyGeometry(w); }
      else if (nx !== w.x || ny !== w.y) { w.x = nx; w.y = ny; this.moveGeometry(w); }
      // holding Alt (⌥): tile wherever the pointer is (macOS Sequoia), see zoneAt
      const edge = 3, corner = pm.h * 0.18, bottom = pm.y + pm.h;
      if (p.mods & ALT && w.resizable) snap = zoneAt((p.x - pm.x) / pm.w, (p.y - pm.y) / pm.h);
      else if (this.edgeTiling === false || !w.resizable) snap = null;
      else {
        // only edges with no other monitor beyond them snap (the pointer crosses shared edges freely)
        const atL = p.x <= pm.x + edge && !this.monAt(pm.x - 1, p.y, true);
        const atR = p.x >= pm.x + pm.w - edge - 1 && !this.monAt(pm.x + pm.w, p.y, true);
        snap = p.y <= pm.y + 2 && !this.monAt(p.x, pm.y - 1, true) ? 'fill'
          : atL ? (p.y < corner + top ? 'tl' : p.y > bottom - corner ? 'bl' : 'left')
            : atR ? (p.y < corner + top ? 'tr' : p.y > bottom - corner ? 'br' : 'right') : null;
      }
      snapMon = pm;
      if (snap !== lastSnap) { lastSnap = snap; this.emit('snap-preview', snap ? this.tileRect(snap, pm) : null); }
    }, () => {
      this.dragging = null;
      this.emit('snap-preview', null);
      if (snap) { w.restoreRect = { x: start.x, y: start.y, w: w.w, h: w.h }; this.tile(id, snap, snapMon); }
      else this.emit('changed');
    });
  }

  async beginResize(id, dir) {
    const w = this.windows.get(id);
    if (!w || w.fullscreen || !w.resizable || this.dragging) return;
    const p0 = await this.pointer();
    if (!p0 || !(p0.buttons & LEFT_BUTTON)) return;
    this.dragging = w;
    w.tile = null; w.maximized = false;
    const f = { x: w.x, y: w.y, w: w.w, h: w.h };
    const extraW = w.kind === 'native' ? EDGE * 2 : 0, extraH = w.kind === 'native' ? TB + EDGE : 0;
    const minW = w.minW + extraW, minH = w.minH + extraH;
    const ra = this.area(this.monOf(w));
    let latest = null;
    const step = () => {
      const p = latest;
      if (!p) return;
      latest = null;
      const dx = p.x - p0.x, dy = p.y - p0.y;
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
      x = Math.round(x); y = Math.round(y); ww = Math.round(ww); hh = Math.round(hh);
      if (x === w.x && y === w.y && ww === w.w && hh === w.h) return;
      Object.assign(w, { x, y, w: ww, h: hh });
      this.applyGeometry(w);
    };
    // at most one resize per frame (and 60 a second): each one makes the app draw itself again at the new size
    const timer = setInterval(step, Math.max(16, this.frameMs()));
    this.follow((p) => { latest = p; }, (p) => { clearInterval(timer); if (p && p.buttons === 0) { latest = p; step(); } this.dragging = null; this.emit('changed'); });
  }

  /* ================================================================ shell layer */
  /**
   * The shell (menu bar, Dock, popovers) is one transparent window covering its monitor. It always draws
   * everywhere, but only these rects take clicks — everything else passes through to the apps below. While a
   * popover is open (modal) the whole monitor is clickable, so a click outside it can close it.
   */
  setShellInput(rects, modal, key = this.shell) {
    if (!key) return;
    const s = this.shellEntry(key);
    s.input = { rects, modal };
    const cid = this.ownCid.get(key);
    if (cid == null) return;
    // (the lock screen covers every monitor: all of it takes clicks)
    const full = modal || this.locked;
    const flat = [];
    if (!full) for (const r of rects.slice(0, 60)) if (r[2] > 0 && r[3] > 0) flat.push(...r.map(Math.round));
    this.C.send('input', cid, full ? 1 : 0, ...flat);
  }

  /**
   * Blur behind glass: the compositor blurs what's behind each glass surface of a shell, with its rounded corners.
   * regions: [{ x, y, w, h, r, o }] relative to the shell; o: how opaque the glass is drawn (0–1), so the blur
   * comes and goes with its panel instead of popping in at full strength.
   */
  setBlurRegions(regions, key = this.shell) {
    if (!key) return;
    const s = this.shellEntry(key);
    s.blurLocal = regions;
    const cid = this.ownCid.get(key);
    if (cid == null) return;
    const flat = [];
    for (const g of regions.slice(0, 32)) {
      const o = g.o == null ? 1 : Math.max(0, Math.min(1, g.o));
      // (glass: Liquid Glass, whose rounded rim refracts what's behind it; the rest is a plain blur)
      flat.push(Math.round(g.x), Math.round(g.y), Math.max(0, Math.round(g.w)), Math.max(0, Math.round(g.h)), Math.round(g.r || 0), o.toFixed(3), g.glass ? 1 : 0);
    }
    const sig = flat.join(' ');
    if (sig === s.blurSent) return;
    s.blurSent = sig;
    this.C.send('blur', cid, ...flat);
  }
  /** (glass for the rims drawn in JavaScript: the compositor refracts itself, see setBlurRegions' glass) */
  setGlassRects() {}
  /** Settings › Appearance › refraction: app windows' see-through blur gets the refracting rim too. */
  setWindowGlass(on) { this.windowGlass = !!on; this.C.send('winglass', on ? 1 : 0); }

  /** Settings › Accessibility › Pointer: the cursor theme and size (system.js emits 'liquid-cursor-changed'). */
  reloadCursor(theme, size) {
    const t = theme || process.env.XCURSOR_THEME || 'default', s = Number(size || process.env.XCURSOR_SIZE) || 24;
    if (theme) process.env.XCURSOR_THEME = t;
    if (size) process.env.XCURSOR_SIZE = String(s);
    this.C.send('cursor', s, t);
  }

  /** Arm/disarm the screen edges (only while the Dock or menu bar is hidden): resting the pointer there reveals it. */
  setEdges({ top, bottom }) {
    const key = `${top ? 1 : 0} ${bottom ? 1 : 0}`;
    if (key === this.edgesSent) return;
    this.edgesSent = key;
    this.C.send('edges', top ? 1 : 0, bottom ? 1 : 0);
  }

  setWorkarea(top, bottom, key = this.shell) {
    if (key && this.shells.has(key)) this.shells.get(key).work = { top, bottom };
    if (!key || key === this.shell) this.workarea = { top, bottom };
    this.updateWorkarea();
  }
  /** Tells the compositor each monitor's usable part: X11 apps (_NET_WORKAREA) and Android's windows fit in it. */
  updateWorkarea() {
    if (!this.C) return;
    const list = [this.prim(), ...this.mons.filter((m) => m !== this.prim())].map((m) => this.area(m));
    const flat = list.flatMap((a) => [a.x, a.y, Math.max(1, a.w), Math.max(1, a.h)].map(Math.round));
    const sig = flat.join(' ');
    if (sig === this.workSent) return;
    this.workSent = sig;
    this.C.send('workarea', ...flat);
  }
  setLocked(on) {
    this.locked = !!on;
    this.C.send('locked', on ? 1 : 0);
    for (const [key, s] of this.shells) this.setShellInput(s.input?.rects || [], !!s.input?.modal, key);
    if (on) this.focusShell(true); else this.focusTop();
  }

  /* ================================================================ keyboard */
  /** The global shortcuts: the compositor keeps them from the apps and reports them by name. */
  setupKeys() {
    const binds = [];
    for (const [name, mods, key] of SHORTCUTS) if (KS[key]) binds.push(`${name}:${mods}:${KS[key]}`);
    // your own shortcuts' keys (the Shortcuts app): reported as "sc.ID" and run by the shell (a name holds no colon: it separates the fields)
    for (const b of this.userBinds || []) binds.push(`sc.${b.id}:${b.mods}:${b.sym}`);
    this.C.send('binds', ...binds);
  }
  /** Shortcuts' keyboard shortcuts: [{ id, mods, sym }] (ids are kept short: the compositor keeps 31 characters of a name). */
  setUserBinds(list) {
    this.userBinds = (Array.isArray(list) ? list : []).filter((b) => /^[\w-]{1,28}$/.test(String(b.id)) && (b.mods | 0) && (b.sym | 0))
      .map((b) => ({ id: String(b.id), mods: b.mods | 0, sym: b.sym | 0 }));
    this.setupKeys();
  }

  /**
   * Accessibility › Keyboard: Sticky Keys (press ⇧, Ctrl, Alt… one at a time for shortcuts; twice locks it), Slow Keys
   * (a key counts only when held for a moment) and Bounce Keys (a quick repeat of the same key is ignored). The
   * compositor does them for every app.
   */
  async setAccessX({ sticky = false, slow = false, bounce = false, slowDelay = 300, bounceDelay = 300 } = {}) {
    const clamp = (v) => Math.max(50, Math.min(2000, v | 0));
    return this.C.send('accessx', sticky ? 1 : 0, slow ? 1 : 0, bounce ? 1 : 0, clamp(slowDelay), clamp(bounceDelay));
  }

  /**
   * Type text into the focused window (the Emoji & Symbols picker): the compositor types it as key presses on a
   * keyboard of its own whose keys are those characters, so any character works in any app — no clipboard involved.
   */
  async typeText(text) {
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    // the app has to have the keyboard back first
    if (this.focused) this.focusClient(this.focused);
    await pause(60);
    return this.C.send('type', hex(text));
  }

  /** Clipboard History: give the keyboard back to the app and press Ctrl+V in it (Ctrl+Shift+V for terminals). */
  async pasteKeys(shift = false) {
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    if (this.focused) this.focusClient(this.focused);
    await pause(90);
    return this.C.send('paste', shift ? 1 : 0);
  }

  /** How long nobody has touched the keyboard or pointer (ms); 0 while something keeps the screen on (a video). */
  async idleTime() {
    const r = await this.C.request('idletime');
    return r ? { idle: r.idle, inhibited: !!r.inhibited } : { idle: 0, inhibited: false };
  }
  /** Screens to sleep (false) or awake (true). */
  setPower(on) { this.C.send('power', on ? 1 : 0); }

  /** A picture of a window, title bar included: { w, h, data } as BGRA pixels, or null. */
  capture(w) { return w?.cid != null ? this.C.capture('window', w.cid) : Promise.resolve(null); }

  // While Alt+Tab is held the compositor gives every key to us; letting go of Alt/Super picks the app.
  onRawKey(m) {
    if (!this.switching) return;
    const sym = m.sym;
    if (!m.down && [KS.Alt_L, KS.Alt_R, KS.Super_L, KS.Super_R].includes(sym)) {
      this.switching = false; this.C.send('kbgrab', 0); this.emit('shortcut', 'switcher-commit');
    } else if (m.down && sym === KS.Tab) this.emit('shortcut', m.mods & SHIFT ? 'switcher-prev' : 'switcher-next');
    else if (m.down && sym === KS.Escape) { this.switching = false; this.C.send('kbgrab', 0); this.emit('shortcut', 'switcher-cancel'); }
  }

  onShortcut(name) {
    if (DEBUG) console.log('[wm] shortcut', name);
    if (this.locked && name !== 'lock') return;
    if (name.startsWith('switcher')) {
      // (the compositor started the grab itself, so the keys right after this one aren't missed)
      this.switching = true;
    }
    const w = this.focused;
    switch (name) {
      case 'close': if (w) this.close(w.id); return;
      case 'minimize': if (w) this.minimize(w.id); return;
      case 'quit': if (w) this.emit('quit-app', w); return;
      case 'fullscreen': if (w) this.setFullscreen(w.id, !w.fullscreen); return;
      case 'tile-left': case 'tile-right': case 'tile-fill': case 'tile-center': case 'tile-top': case 'tile-bottom': case 'tile-restore': if (w) this.tile(w.id, name.slice(5)); return;
      case 'space-left': this.switchSpace(this.space - 1); return;
      case 'space-right': this.switchSpace(this.space + 1); return;
      case 'desktop': this.toggleDesktop(); return;
    }
    this.emit('shortcut', name);
  }

  /** Settings › Developer › App Title Bars: windows of these apps (their app id or WM_CLASS) get no title bar. */
  setNoFrame(list) { this.noFrame = new Set((list || []).map((c) => String(c).toLowerCase()).filter(Boolean)); }
  unframed(cls) { return !!this.noFrame?.size && (cls || []).some((c) => c && this.noFrame.has(String(c).toLowerCase())); }

  /* ================================================================ snapshot for the web UI */
  snapshot() {
    const order = this.stack.map((w) => w.id);
    return [...this.windows.values()].filter((w) => !w.waitingFrame || w.fcid).map((w) => ({
      id: w.id, kind: w.kind, appId: w.appId || null, title: w.title, wmClass: w.wmClass || null, menus: w.menus || null, appmenu: !!this.hasAppMenu?.(w),
      x: w.x, y: w.y, w: w.w, h: w.h, minimized: w.minimized, maximized: !!w.maximized, fullscreen: !!w.fullscreen, tile: w.tile, pinned: !!w.pinned,
      space: w.space, focused: this.focused === w, z: order.indexOf(w.id), frame: w.cid, pid: w.pid || 0,
    }));
  }
  state() { return { windows: this.snapshot(), space: this.space, spaces: this.spaces, showingDesktop: this.showingDesktop }; }
  changed(w) { this.emit('changed', w); }
}

module.exports = { WindowManager, TB, EDGE };
