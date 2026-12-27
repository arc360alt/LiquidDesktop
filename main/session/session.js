// Session mode: LiquidDesktop as the real desktop on an X11 display.
//
//   desktop layer  — the web UI's wallpaper, widgets and desktop icons (bottom of the stack)
//   app windows    — each built-in web app opens as its own real window
//   native apps    — any Linux app; its window is put inside a frame drawn by the web UI
//   shell layer    — the web UI's menu bar, Dock and popovers, on top, shaped to just those parts
//
// All of it is the same web app (renderer/index.html) loaded with a different ?layer=.
const { BrowserWindow, ipcMain, screen, desktopCapturer, app, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { WindowManager, TB, EDGE } = require('./wm');

const INDEX = path.join(__dirname, '..', '..', 'renderer', 'index.html');
const FRAME = path.join(__dirname, '..', '..', 'renderer', 'frame.html');

const xidOf = (bw) => { const b = bw.getNativeWindowHandle(); return b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0); };

async function startSession({ preload }) {
  await require('../hardware/displays').restoreSaved().catch(() => {});
  require('../hardware/input').watchDevices().catch(() => {});
  const wm = new WindowManager();
  await wm.start();
  // the session script starts picom alongside us: give it a moment, so the shell windows are made see-through
  // (Chromium only does that while a compositor runs; see shellEntry in main/session/wm.js for when it still isn't)
  if (process.env.LIQUID_PICOM_PIDFILE) {
    const on = await wm.waitForCompositor(3000);
    if (!on) console.log('[session] no compositor after 3 s: starting without one');
  }
  // apps' own menus in the menu bar: the registrar has to be there before apps start (they look for it then)
  require('./appmenu').register({ wm, resolveIcon: require('../core/system').resolveIcon });
  require('./clipboard').register({ wm });   // Clipboard History hears about copies from the X server
  require('./a11y').register({ wm });   // Accessibility: Sticky / Slow / Bounce Keys go through the window manager
  const { width: sw, height: sh } = screen.getPrimaryDisplay().bounds;
  const prefs = { preload, contextIsolation: true, nodeIntegration: false, sandbox: false, webviewTag: true, spellcheck: false };
  const appWindows = new Map();   // session id → BrowserWindow
  const frames = new Map();       // session id → frame BrowserWindow
  const fixedTitle = (bw, t) => { bw.setTitle(t); bw.on('page-title-updated', (e) => e.preventDefault()); };

  /* ------------------------------------------------------------ layers */
  // every monitor: the main one gets the full desktop + shell below; the others get their own wallpaper and
  // menu bar windows (made in relayout)
  const desktop = new BrowserWindow({ x: 0, y: 0, width: sw, height: sh, frame: false, show: false, resizable: false, skipTaskbar: true,
    backgroundColor: '#0b1220', type: 'desktop', webPreferences: prefs });
  fixedTitle(desktop, 'LiquidDesktop Desktop');
  wm.registerOwn(xidOf(desktop), { role: 'desktop' });
  desktop.loadFile(INDEX, { query: { mode: 'session', layer: 'desktop' } });

  const shell = new BrowserWindow({ x: 0, y: 0, width: sw, height: sh, frame: false, show: false, resizable: false, skipTaskbar: true,
    transparent: true, backgroundColor: '#00000000', hasShadow: false, type: 'dock', webPreferences: { ...prefs, autoplayPolicy: 'no-user-gesture-required' } });   // alarms and timers ring from here
  fixedTitle(shell, 'LiquidDesktop Shell');
  wm.registerOwn(xidOf(shell), { role: 'shell', primary: true });
  const extra = new Map();   // display id → { desktop, bar } on monitors other than the main one
  // Our layer windows are shown at their first paint (ready-to-show). NVIDIA's driver can deliver that late or
  // never for a hidden window (the same thing that made apps need a second click), which left a monitor black
  // with nothing on it: so they're also shown once the page has loaded, and after a few seconds at the latest.
  const showLayer = (bw, after) => {
    let done = false;
    const show = () => { if (done || bw.isDestroyed()) return; done = true; clearTimeout(late); bw.showInactive(); after?.(); };
    const late = setTimeout(show, 4000);
    bw.once('ready-to-show', show);
    bw.webContents.once('did-finish-load', () => setTimeout(show, 150));
  };
  // The start-up screen (inside the shell page) is shown once per session. Whether it's done is kept here, in
  // the main process: a reload of the shell (after a crash) asks for it not to be shown at all, and if start-up
  // never reports back, it's taken down anyway, so it can't come back or stay up for good.
  let bootDone = false;
  const loadShell = () => shell.loadFile(INDEX, { query: { mode: 'session', layer: 'shell',
    login: bootDone || process.env.LIQUID_SKIP_LOGIN ? '0' : '1', boot: bootDone || process.env.LIQUID_RECOVERED ? '0' : '1' } });
  ipcMain.on('shell:bootDone', (e) => { if (e.sender === shell.webContents) bootDone = true; });
  setTimeout(() => { if (!bootDone && !shell.isDestroyed()) { console.warn('[session] start-up screen still up after 25s: taking it down'); bootDone = true; shell.webContents.send('session:hideBoot'); } }, 25000);
  loadShell();
  if (process.env.LIQUID_DEBUG) for (const bw of [shell, desktop]) bw.webContents.on('console-message', (e) => console.log('[' + bw.getTitle() + ']', e.message));
  // links open in the default browser (Settings › Default Apps): LiquidDesktop's own unless another was picked
  const openLink = (url) => { if (!require('../apps/defaultapps').openUrlExternally(url)) openApp('browser', { url }); };
  shell.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });

  showLayer(desktop);
  showLayer(shell, () => setTimeout(() => wm.setShellInput([], false), 50));

  // A page of ours crashed (common without a GPU): log it and reload, the shell without its start-up screen.
  // A few times only: a page that keeps crashing isn't reloaded forever.
  const crashes = new Map();
  // crashes also go to ~/.config/LiquidDesktop/crashes.log (the session's own output ends up wherever the login
  // screen puts it), so they can be looked up and reported
  // displays.log: what happened around every monitor change (the X server's view, what LiquidDesktop did, GPU
  // process crashes, compositor resets), for finding out why a monitor change went wrong on someone's machine
  const dlog = (line) => {
    try {
      const f = path.join(app.getPath('userData'), 'displays.log');
      try { if (fs.statSync(f).size > 512 * 1024) fs.renameSync(f, f + '.old'); } catch { /* no log yet */ }
      fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
    } catch { /* not writable */ }
  };
  const crashLog = (line) => {
    console.error(line);
    try {
      const f = path.join(app.getPath('userData'), 'crashes.log');
      try { if (fs.statSync(f).size > 256 * 1024) fs.renameSync(f, f + '.old'); } catch { /* no log yet */ }
      fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
    } catch { /* not writable */ }
  };
  const recover = (name, bw, reload) => {
    bw.webContents.on('render-process-gone', (_e, d) => {
      crashLog(`[session] ${name} crashed: ${d.reason} (exit ${d.exitCode})`);
      if (bw.isDestroyed() || d.reason === 'clean-exit') return;
      const now = Date.now(), recent = (crashes.get(name) || []).filter((t) => now - t < 120000);
      recent.push(now); crashes.set(name, recent);
      if (recent.length > 3) { console.error(`[session] ${name} keeps crashing: not reloading it again`); return; }
      setTimeout(() => { if (!bw.isDestroyed()) reload(); }, 500 * recent.length);
    });
  };
  recover('shell', shell, loadShell);
  recover('desktop', desktop, () => desktop.loadFile(INDEX, { query: { mode: 'session', layer: 'desktop' } }));
  app.on('child-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    crashLog(`[session] ${d.type}${d.name ? ' (' + d.name + ')' : ''} process gone: ${d.reason} (exit ${d.exitCode})`);
    if (d.type === 'GPU') dlog(`GPU process gone: ${d.reason} (exit ${d.exitCode})`);
  });

  const toShell = (ch, ...a) => { if (!shell.isDestroyed()) shell.webContents.send(ch, ...a); };
  const bars = () => [...extra.values()].map((x) => x.bar);
  const toLayers = (ch, ...a) => { for (const bw of [shell, desktop, ...bars(), ...appWindows.values()]) if (!bw.isDestroyed()) bw.webContents.send(ch, ...a); };
  // which shell window (main one or a monitor's menu bar) a message came from
  const shellOf = (e) => { for (const bw of [shell, ...bars()]) if (!bw.isDestroyed() && bw.webContents === e.sender) return xidOf(bw); return null; };

  /* ------------------------------------------------------------ built-in app windows */
  // One process for all of them. A window opened by a page (window.open) stays in that page's process, so every app
  // window is opened by one hidden host page: each window then costs only its own page, not a whole renderer process
  // (~80–150 MB each before). LIQUID_SEPARATE_APP_PROCESSES=1 gives each window its own process again (an app that
  // hangs then can't stall the others). If the host can't open a window (it crashed, say), that window gets its own.
  const SHARED = process.env.LIQUID_SEPARATE_APP_PROCESSES !== '1';
  const APPHOST = path.join(__dirname, '..', '..', 'renderer', 'apphost.html');
  const appUrl = (q) => require('url').pathToFileURL(INDEX).href + '?' + new URLSearchParams({ mode: 'session', layer: 'app', ...q });
  const appWinOptions = (b, extraPrefs) => ({ ...b, frame: false, transparent: true, backgroundColor: '#00000000', show: false, webPreferences: { ...prefs, ...extraPrefs } });
  let host = null, hostReady = null, openSeq = 0;
  const opening = new Map();   // window name → { options, resolve }
  const appHost = () => {
    if (host && !host.isDestroyed()) return hostReady;
    const me = host = new BrowserWindow({ show: false, width: 64, height: 64, frame: false, skipTaskbar: true, focusable: false, webPreferences: { ...prefs, backgroundThrottling: false } });
    me.setTitle('LiquidDesktop App Host');
    me.webContents.setWindowOpenHandler(({ frameName }) => {
      const o = opening.get(frameName);
      return o ? { action: 'allow', overrideBrowserWindowOptions: o.options } : { action: 'deny' };
    });
    me.webContents.on('did-create-window', (bw, d) => {
      const o = opening.get(d.frameName);
      opening.delete(d.frameName);
      if (o) o.resolve(bw); else bw.destroy();   // asked for too long ago: it was given up on (and made another way)
    });
    // the apps' process crashed: their windows reload on their own (recover); the next window gets a new host
    me.webContents.on('render-process-gone', (_e, d) => { crashLog(`[session] app host crashed: ${d.reason} (exit ${d.exitCode})`); if (host === me) host = null; if (!me.isDestroyed()) me.destroy(); });
    hostReady = me.loadFile(APPHOST).then(() => true, () => false);
    return hostReady;
  };
  const createAppWindow = async (url, options) => {
    if (SHARED && await appHost() && host && !host.isDestroyed()) {
      const name = 'app' + (++openSeq);
      const bw = await new Promise((resolve) => {
        opening.set(name, { options, resolve });
        host.webContents.executeJavaScript(`void window.open(${JSON.stringify(url)}, ${JSON.stringify(name)}, '')`, true).catch(() => {});
        setTimeout(() => { if (opening.delete(name)) resolve(null); }, 4000);
      });
      if (bw && !bw.isDestroyed()) return bw;
      console.warn('[session] the app host could not open a window: it gets a process of its own');
    }
    const bw = new BrowserWindow(options);
    bw.loadURL(url);
    return bw;
  };

  // A warm window: an app window loaded ahead of time and kept hidden, so opening an app only loads that app's
  // code into a page that's already up — the way a Mac app window is just there. One is kept ready; it's replaced
  // a moment after it's used. LIQUID_NO_WARM_WINDOW=1 turns it off (it costs one page's memory).
  const WARM = process.env.LIQUID_NO_WARM_WINDOW !== '1';
  let warm = null, warmTimer = null;   // { bw, loaded }
  const makeWarm = (delay = 1500) => {
    if (!WARM || warm || warmTimer) return;
    warmTimer = setTimeout(async () => {
      warmTimer = null;
      if (warm) return;
      const entry = warm = { bw: null, loaded: false };
      const bw = await createAppWindow(appUrl({ warm: '1' }), appWinOptions({ x: 0, y: 0, width: 800, height: 520, title: 'LiquidDesktop' }, { backgroundThrottling: false }));
      if (!bw || warm !== entry) { if (warm === entry) warm = null; if (bw && !bw.isDestroyed()) bw.destroy(); return; }
      entry.bw = bw;
      bw.webContents.once('did-finish-load', () => { entry.loaded = true; });
      bw.webContents.on('render-process-gone', () => { if (warm !== entry) return; warm = null; if (!bw.isDestroyed()) bw.destroy(); makeWarm(10000); });
    }, delay);
  };
  const takeWarm = () => {
    if (!warm?.loaded || !warm.bw || warm.bw.isDestroyed()) return null;   // not ready yet: this one opens the usual way
    const bw = warm.bw;
    warm = null;
    makeWarm(2500);
    return bw;
  };
  ipcMain.once('shell:bootDone', () => makeWarm(3000));
  setTimeout(() => makeWarm(), 20000);   // (a shell that never said it's done)

  let appSeq = 100000;
  const starting = new Map();   // appId → a window that was asked for but isn't on screen yet
  const showers = new Map();    // session id → show(): put the window on screen once it's drawn
  function openApp(appId, args = {}, opts = {}) {
    // clicked again while it's still starting: show that window rather than starting another hidden one
    const waiting = starting.get(appId);
    if (waiting && Date.now() - waiting.at < 15000 && !Object.keys(args || {}).length) {
      if (!waiting.bw) return waiting.id;   // still being made
      if (!waiting.bw.isDestroyed()) { waiting.show(); waiting.bw.focus(); return waiting.id; }
    }
    const id = ++appSeq;
    const [w0, h0] = opts.size || [820, 540];
    // the window manager works in screen pixels, Electron in scaled (DIP) units
    const k = screen.getPrimaryDisplay().scaleFactor || 1, ap = wm.area();
    const a = { x: ap.x / k, y: ap.y / k, w: ap.w / k, h: ap.h / k };
    const n = appWindows.size % 7;
    const w = Math.min(w0, a.w - 20), h = Math.min(h0, a.h - 20);
    const bounds = { x: Math.round(a.x + (a.w - w) / 2 + n * 26 - 60), y: Math.round(a.y + Math.max(10, (a.h - h) / 3) + n * 26), width: w, height: h };
    const title = opts.name || appId;
    const query = { app: appId, wid: String(id), args: JSON.stringify(args || {}) };
    const entry = { id, bw: null, show: () => {}, at: Date.now() };
    starting.set(appId, entry);
    (async () => {
      let bw = takeWarm();
      const claimed = !!bw;
      if (claimed) {
        bw.setBounds(bounds);
        bw.setMinimumSize(Math.round(opts.minSize?.[0] || 0), Math.round(opts.minSize?.[1] || 0));
        bw.setTitle(title);
      } else bw = await createAppWindow(appUrl(query), appWinOptions({ ...bounds, minWidth: opts.minSize?.[0], minHeight: opts.minSize?.[1], title }));
      if (!bw || bw.isDestroyed()) { if (starting.get(appId) === entry) starting.delete(appId); return; }
      appWindows.set(id, bw);
      const xid = xidOf(bw);
      wm.registerOwn(xid, { role: 'app', id, appId, title, minW: opts.minSize?.[0], minH: opts.minSize?.[1], resizable: opts.resizable, webContents: bw.webContents });
      // shown once it's drawn: a new window at its first paint (ready-to-show), a warm one when its app says it's
      // drawn (appwin:painted; its first paint was long ago). With some drivers (NVIDIA) ready-to-show comes late or
      // not at all for a hidden window, which left the app invisible until it was clicked again: so it's also shown
      // once the page has loaded, and after a few seconds at the latest.
      let shown = false;
      const show = () => {
        if (shown || bw.isDestroyed()) return;
        shown = true; clearTimeout(late); bw.show();
        if (claimed) bw.webContents.setBackgroundThrottling(true);   // (kept running while it waited hidden)
        // (still counted as starting for a moment after it appears: the clicks that were waiting on it don't open more)
        setTimeout(() => { if (starting.get(appId) === entry) starting.delete(appId); }, 1500);
      };
      const late = setTimeout(show, claimed ? 1500 : 3000);
      entry.bw = bw; entry.show = show;
      showers.set(id, show);
      if (claimed) bw.webContents.send('appwin:start', { appId, args: args || {}, wid: id });
      else { bw.once('ready-to-show', show); bw.webContents.once('did-finish-load', () => setTimeout(show, 120)); }
      bw.on('page-title-updated', (e, t) => { const mw = wm.windows.get(id); if (mw) { mw.title = t; wm.changed(mw); } });
      bw.on('closed', () => { appWindows.delete(id); showers.delete(id); forgetSleep(id); clearTimeout(late); if (starting.get(appId) === entry) starting.delete(appId); });
      recover(`app ${appId}#${id}`, bw, () => bw.loadURL(appUrl(query)));
      bw.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
      bw.webContents.on('did-attach-webview', (_e, wc) => wc.setWindowOpenHandler(({ url }) => { bw.webContents.send('browser:newTab', url); return { action: 'deny' }; }));
    })().catch((err) => { console.error('[session] opening', appId, err); if (starting.get(appId) === entry) starting.delete(appId); });
    return id;
  }

  /* ------------------------------------------------------------ sleeping windows */
  // An app window you can't see (minimized, or on another desktop) for a while is frozen, the way macOS's App Nap
  // works: its timers, animations and polling stop, and its memory is tidied up. It's woken before it's shown again.
  // Not frozen: apps that work while you can't see them (playing music, a running command, a download, a backup…),
  // and any window making sound. LIQUID_NO_APP_SLEEP=1 turns it off.
  const SLEEP = process.env.LIQUID_NO_APP_SLEEP !== '1';
  const SLEEP_AFTER = 15000;
  const NEVER_SLEEP = new Set(['music', 'terminal', 'browser', 'mirroring', 'archive', 'appstore', 'timemachine', 'console', 'clock', 'filepicker', 'appchooser', 'lighting']);
  const sleepers = new Map();   // session id → { timer, frozen }
  const lifecycle = async (bw, state) => {
    const d = bw.webContents.debugger;
    try {
      if (!d.isAttached()) d.attach('1.3');
      await d.sendCommand('Page.setWebLifecycleState', { state });
      if (state === 'frozen') d.sendCommand('HeapProfiler.collectGarbage').catch(() => {});
      else d.detach();
      return true;
    } catch { return false; }   // DevTools has it, or it's going away: it just stays awake
  };
  const forgetSleep = (id) => { const s = sleepers.get(id); if (s) { clearTimeout(s.timer); sleepers.delete(id); } };
  const wake = (id) => {
    const s = sleepers.get(id);
    if (!s) return;
    forgetSleep(id);
    const bw = appWindows.get(id);
    if (s.frozen && bw && !bw.isDestroyed()) lifecycle(bw, 'active');
  };
  const updateSleep = () => {
    if (!SLEEP) return;
    for (const w of wm.windows.values()) {
      if (w.kind !== 'app' || !appWindows.has(w.id)) continue;
      if (!w.minimized && w.space === wm.space) { wake(w.id); continue; }
      if (sleepers.has(w.id) || NEVER_SLEEP.has(w.appId)) continue;
      const s = { frozen: false, timer: null };
      sleepers.set(w.id, s);
      s.timer = setTimeout(async () => {
        const bw = appWindows.get(w.id);
        if (!bw || bw.isDestroyed() || sleepers.get(w.id) !== s) return;
        // making sound, or being debugged: not now (looked at again at the next change)
        if (bw.webContents.isCurrentlyAudible() || bw.webContents.isDevToolsOpened()) { sleepers.delete(w.id); return; }
        s.frozen = await lifecycle(bw, 'frozen');
      }, SLEEP_AFTER);
    }
  };
  // woken before it's on screen again (a frozen page can't draw), not after
  { const restore = wm.restore.bind(wm), switchSpace = wm.switchSpace.bind(wm);
    wm.restore = (id) => { wake(id); return restore(id); };
    wm.switchSpace = (i) => { for (const w of wm.windows.values()) if (w.space === i) wake(w.id); return switchSpace(i); }; }

  /* ------------------------------------------------------------ frames for native windows */
  wm.on('need-frame', (w, done) => {
    const fb = new BrowserWindow({ x: 0, y: 0, width: Math.max(200, w.w + EDGE * 2), height: TB, frame: false, show: false,
      backgroundColor: '#f6f6f8', focusable: false, skipTaskbar: true, webPreferences: { ...prefs, webviewTag: false } });
    fb.setTitle(w.title || 'Window');
    fb.on('page-title-updated', (e) => e.preventDefault());
    const xid = xidOf(fb);
    wm.registerOwn(xid, { role: 'frame', id: w.id });
    frames.set(w.id, fb);
    fb.loadFile(FRAME, { query: { id: String(w.id), layer: 'frame', mode: 'session' } });
    if (process.env.LIQUID_DEBUG) fb.webContents.on('console-message', (e) => console.log('[frame]', e.message));
    // the window can be gone by the time its frame has loaded (it opened and closed at once): then the frame
    // goes too, instead of staying behind as an empty title bar
    const gone = () => !wm.windows.has(w.id) || frames.get(w.id) !== fb;
    fb.webContents.once('did-finish-load', () => {
      if (gone()) { if (frames.get(w.id) === fb) frames.delete(w.id); if (!fb.isDestroyed()) fb.destroy(); done(null); return; }
      done(xid); sendFrame(w);
      setTimeout(() => { if (fb.isDestroyed()) return; if (gone()) { fb.destroy(); return; } fb.showInactive(); }, 30);
    });
  });
  wm.on('frame-gone', (w) => { const fb = frames.get(w.id); frames.delete(w.id); if (fb && !fb.isDestroyed()) fb.destroy(); });
  function sendFrame(w) {
    const fb = frames.get(w.id);
    if (fb && !fb.isDestroyed()) {
      fb.webContents.send('frame:update', { title: w.title, wmClass: w.wmClass || null, focused: wm.focused === w, maximized: !!w.maximized || !!w.tile, fullscreen: !!w.fullscreen });
      if (fb.getTitle() !== w.title) fb.setTitle(w.title);
      wm.raiseClient(w);   // the frame repaints after an update: keep the app's content on top
    }
  }

  /* ------------------------------------------------------------ WM → web UI */
  let pending = false;
  const broadcast = () => {
    if (pending) return;
    pending = true;
    setImmediate(() => {
      pending = false;
      const st = wm.state();
      toLayers('session:windows', st);
      updateSleep();
      for (const w of wm.windows.values()) if (w.kind === 'native') sendFrame(w);
    });
  };
  wm.on('changed', broadcast);
  wm.on('shortcut', (name) => toShell('session:shortcut', name));
  wm.on('outside-click', (p) => toShell('session:outside', p));
  wm.on('edge', (side) => toShell('session:edge', side));
  // the preview is drawn by the shell window on that monitor, in its own coordinates
  wm.on('snap-preview', (r) => {
    const k = screen.getPrimaryDisplay().scaleFactor || 1;
    for (const bw of [shell, ...bars()]) if (!bw.isDestroyed()) {
      const b = bw.getBounds(), ox = Math.round(b.x * k), oy = Math.round(b.y * k);
      const mine = r && r[0] + r[2] / 2 >= ox && r[0] + r[2] / 2 < ox + b.width * k && r[1] + r[3] / 2 >= oy && r[1] + r[3] / 2 < oy + b.height * k;
      bw.webContents.send('session:snap', mine ? [r[0] - ox, r[1] - oy, r[2], r[3]] : null);
    }
  });
  wm.on('quit-app', (w) => toShell('session:shortcut', 'quit', w.id));

  // (a sleeping window is woken first: it couldn't hear the message otherwise)
  wm.on('close-app-window', (w) => { wake(w.id); const bw = appWindows.get(w.id); if (bw && !bw.isDestroyed()) bw.webContents.send('appwin:close'); });

  /* ------------------------------------------------------------ web UI → WM */
  const on = (ch, fn) => ipcMain.on(ch, (e, ...a) => { try { fn(...a, e); } catch (err) { console.error('[session]', ch, err); } });
  // for messages from a window about itself: the sender comes first, since the other arguments are optional
  const onSelf = (ch, fn) => ipcMain.on(ch, (e, ...a) => { try { fn(e, ...a); } catch (err) { console.error('[session]', ch, err); } });
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => fn(...a, e));
  const idOfSender = (e) => { for (const [id, bw] of appWindows) if (!bw.isDestroyed() && bw.webContents === e.sender) return id; return null; };

  /* ------------------------------------------------------------ minimize: Genie / Scale into the Dock */
  // The shell draws the window's picture flying into the Dock (renderer/js/shell/genie.js); the window itself is
  // unmapped once the first frame is up, and on restore it's mapped once the picture has flown back out.
  let minimizeEffect = 'genie', genieSeq = 0;
  const genieWait = new Map();
  on('wm:setMinimizeEffect', (fx) => { minimizeEffect = ['genie', 'scale', 'none'].includes(fx) ? fx : 'genie'; });
  on('shell:genie', (req) => { genieWait.get(req)?.(); genieWait.delete(req); });
  // the window's picture, at most 900 px wide (it only has to look right while it's moving)
  const grab = async (w) => {
    const bw = w.kind === 'app' ? appWindows.get(w.id) : null;
    let img = null;
    if (bw && !bw.isDestroyed()) img = await bw.webContents.capturePage().catch(() => null);
    else {
      const X = wm.X, W = w.w, H = w.h;
      if (!W || !H || W * H > 16e6) return null;
      const out = Buffer.alloc(W * H * 4);
      const rows = Math.max(1, Math.floor(262144 / W));
      for (let y = 0; y < H; y += rows) {
        const hh = Math.min(rows, H - y);
        const part = await new Promise((res) => X.GetImage(2, w.frame, 0, y, W, hh, 0xffffffff, (e, im) => res(e ? null : im)));
        if (!part || part.data.length < W * hh * 4) return null;
        part.data.copy(out, y * W * 4, 0, W * hh * 4);
        // a window without an alpha channel: the fourth byte is padding, not transparency
        if (part.depth !== 32) for (let i = y * W * 4 + 3; i < (y + hh) * W * 4; i += 4) out[i] = 255;
      }
      // a 24-bit app inside a 32-bit frame: its part of the picture has no real alpha either
      if (w.frame !== w.client) {
        const g = await wm.geometry(w.client).catch(() => null);
        if (g && g.depth !== 32) {
          const x0 = Math.max(0, g.xPos), y0 = Math.max(0, g.yPos), x1 = Math.min(W, g.xPos + g.width), y1 = Math.min(H, g.yPos + g.height);
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[(y * W + x) * 4 + 3] = 255;
        }
      }
      img = nativeImage.createFromBitmap(out, { width: W, height: H });
    }
    if (!img || img.isEmpty()) return null;
    const sz = img.getSize();
    if (sz.width > 900) img = img.resize({ width: 900, quality: 'good' });
    const fin = img.getSize();
    return { w: fin.width, h: fin.height, data: img.toBitmap() };
  };
  wm.animateMinimize = async (w, restoring) => {
    if (minimizeEffect === 'none' || shell.isDestroyed()) return;
    const img = restoring ? null : await grab(w).catch(() => null);
    if (!restoring && !img) return;
    const k = screen.getPrimaryDisplay().scaleFactor || 1, p = wm.prim();
    const rect = { x: (w.x - p.x) / k, y: (w.y - p.y) / k, w: w.w / k, h: w.h / k };
    const req = ++genieSeq;
    toShell('session:genie', { req, id: w.id, rect, img, restore: restoring, effect: minimizeEffect });
    // minimizing: until the first frame is drawn; restoring: until the picture is back where the window goes
    await new Promise((res) => { genieWait.set(req, res); setTimeout(res, restoring ? 1000 : 300); });
    genieWait.delete(req);
  };

  handle('wm:state', () => wm.state());
  on('wm:activate', (id) => wm.activate(id));
  on('wm:close', (id) => wm.close(id));
  on('wm:minimize', (id) => wm.minimize(id));
  on('wm:restore', (id) => wm.restore(id));
  on('wm:toggleMaximize', (id) => wm.toggleMaximize(id));
  on('wm:tile', (id, kind) => wm.tile(id, kind));
  on('wm:arrange', (id, places) => wm.arrange(id, places));
  // Settings › Desktop & Dock: tile by dragging to the edges, margins around tiled windows
  on('wm:setNoFrame', (list) => wm.setNoFrame(Array.isArray(list) ? list : []));
  on('wm:setTiling', (o) => { wm.edgeTiling = o?.edges !== false; wm.tileMargins = o?.margins !== false; });
  on('wm:fullscreen', (id, onOff) => { const w = wm.windows.get(id); if (w) wm.setFullscreen(id, onOff ?? !w.fullscreen); });
  on('wm:beginMove', (id) => wm.beginMove(id));
  on('wm:beginResize', (id, dir) => wm.beginResize(id, dir));
  on('wm:moveToSpace', (id, i) => wm.moveToSpace(id, i));
  on('wm:switchSpace', (i) => wm.switchSpace(i));
  on('wm:setSpaces', (n) => wm.setSpaces(n));
  on('wm:toggleDesktop', () => wm.toggleDesktop());
  on('wm:openApp', (appId, args, opts) => openApp(appId, args, opts));
  on('wm:reopen', (id, args) => { wake(id); const bw = appWindows.get(id); if (bw) bw.webContents.send('appwin:reopen', args); });
  on('wm:menuAction', (id, actionId) => { const bw = appWindows.get(id); if (bw) bw.webContents.send('appwin:menuAction', actionId); });
  on('wm:edit', (cmd) => {
    const w = wm.focused;
    const bw = w && appWindows.get(w.id);
    if (bw && ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].includes(cmd)) bw.webContents[cmd]();
  });
  handle('wm:typeText', (text) => wm.typeText(String(text).slice(0, 200)));
  handle('wm:pointer', async () => { const p = await wm.pointer(); return p ? { x: p.rootX, y: p.rootY, button: !!(p.keyMask & 0x100) } : null; });
  handle('wm:thumbnails', async () => {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 640, height: 400 } });
    const out = {};
    for (const s of sources) {
      const xid = Number(s.id.split(':')[1]);
      const w = wm.byXid.get(xid);
      if (w) out[w.id] = s.thumbnail.toDataURL();
    }
    return out;
  });
  // app windows tell the WM about themselves
  onSelf('appwin:info', (e, info) => {
    const id = idOfSender(e);
    const w = id && wm.windows.get(id);
    if (!w) return;
    let changed = false;
    if (info.title && info.title !== w.title) { w.title = info.title; changed = true; }
    if (info.menus) { const m = JSON.stringify(info.menus); if (m !== w.menusKey) { w.menusKey = m; w.menus = info.menus; changed = true; } }
    if (changed) wm.changed(w);
  });
  onSelf('appwin:self', (e, op, arg) => {
    const id = idOfSender(e);
    if (!id) return;
    ({ activate: () => wm.activate(id), minimize: () => wm.minimize(id), toggleMaximize: () => wm.toggleMaximize(id), tile: () => wm.tile(id, arg),
      fullscreen: () => { const w = wm.windows.get(id); if (w) wm.setFullscreen(id, !w.fullscreen); }, zoom: () => wm.zoom(id, arg), beginMove: () => wm.beginMove(id),
      beginResize: () => wm.beginResize(id, arg), moveToSpace: () => wm.moveToSpace(id, arg) })[op]?.();
  });
  handle('appwin:id', (e) => idOfSender(e));
  // an app window's glass panels (its sidebar: renderer/js/wm/glasspanels.js), for the compositor to refract
  on('appwin:glassRects', (rects, e) => { const id = idOfSender(e); if (id && Array.isArray(rects)) wm.setGlassRects(id, rects.slice(0, 20).map((v) => Math.max(0, v | 0))); });
  onSelf('appwin:painted', (e) => { const id = idOfSender(e); if (id) showers.get(id)?.(); });
  // what app windows know about the apps they don't load (renderer/js/apps/index.js): sent by the shell, which
  // loads them all, and kept for the next session, so warm windows made before the shell is up have it too
  const MANIFEST_FILE = path.join(app.getPath('userData'), 'app-manifest.json');
  let appManifest = null;
  try { appManifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')); } catch { /* the first session */ }
  on('shell:appManifest', (list, e) => {
    if (e.sender !== shell.webContents || !Array.isArray(list)) return;
    appManifest = list;
    fs.writeFile(MANIFEST_FILE, JSON.stringify(list), () => {});
  });
  handle('appwin:manifest', () => appManifest || []);
  // the shell
  // Liquid Glass refraction on app windows too (Settings → Appearance; the main shell says)
  on('shell:windowGlass', (onOff, e) => { if (e.sender === shell.webContents) wm.setWindowGlass(onOff); });
  on('shell:regions', (input, modal, blur, e) => { const x = shellOf(e); if (x) { wm.setShellInput(input, modal, x); wm.setBlurRegions(blur, x); backdrop.regionsChanged(); } });
  // Liquid Glass refraction: the pixels behind each shell's glass, for it to bend through the glass's edge (main/session/backdrop.js)
  const backdrop = require('./backdrop').createBackdrop({ wm, appWindows,
    shells: () => [shell, ...bars()], desktops: () => [desktop, ...[...extra.values()].map((x) => x.desktop)] });
  on('shell:glassrim', (onOff, e) => {
    const bw = [shell, ...bars()].find((b) => !b.isDestroyed() && b.webContents === e.sender);
    if (bw) backdrop.set(bw, xidOf(bw), !!onOff);
  });
  // a layer needs the keyboard (Spotlight, a dialog…) — or gives it back. Desktop windows ask too: a dialog on the
  // desktop (a widget's Choose Devices…, Rename…) got no keys at all, and typing went to the last app instead.
  const desktopOf = (e) => { for (const bw of [desktop, ...[...extra.values()].map((x) => x.desktop)]) if (!bw.isDestroyed() && bw.webContents === e.sender) return xidOf(bw); return null; };
  on('shell:focus', (onOff, e) => { const x = shellOf(e) || desktopOf(e); if (x) wm.focusShell(onOff, x); });
  on('shell:workarea', (top, bottom, e) => { const x = shellOf(e); if (x) wm.setWorkarea(top, bottom, x); });
  on('shell:edges', (v, e) => { if (e.sender === shell.webContents) wm.setEdges(v); });
  on('wm:zoom', (id, mode) => wm.zoom(id, mode));
  // (the desktops too: an animated wallpaper pauses while the screen is locked)
  on('shell:locked', (v) => { wm.setLocked(v); for (const b of [...bars(), desktop, ...[...extra.values()].map((x) => x.desktop)]) if (b && !b.isDestroyed()) b.webContents.send('session:locked', v); });
  on('shell:notify', (n) => toShell('session:notify', n));
  on('shell:runSetup', () => toShell('session:runSetup'));
  on('shell:editMenubar', () => toShell('session:editMenubar'));   // Settings › Menu Bar › Edit Menu Bar… (the editor is in the shell)   // Settings › General › Setup Assistant (shown full screen by the shell)
  // polkit: apps asking for administrator rights get LiquidDesktop's password sheet (main/session/polkit.js ↔ renderer/js/shell/polkit.js)
  const pkWaiting = new Map();   // cookie → resolve
  on('shell:polkitAnswer', (cookie, answer) => { const r = pkWaiting.get(cookie); pkWaiting.delete(cookie); r?.(answer || null); });
  const pkAsk = (info) => new Promise((resolve) => { pkWaiting.set(info.cookie, resolve); toShell('session:polkit', info); });
  pkAsk.cancel = pkAsk.close = (cookie) => { const r = pkWaiting.get(cookie); pkWaiting.delete(cookie); r?.(null); toShell('session:polkitClose', cookie); };
  require('./polkit').register(pkAsk);
  // screen sleep, auto-lock, lock before sleeping, the lid (Settings › Lock Screen)
  require('./idle').register({ wm, lock: () => toShell('session:shortcut', 'lock') });
  on('shell:windowMenu', (id, x, y, kind, rel) => {
    // where that is on the whole screen, in pixels: from a title bar its coordinates are relative to the window
    // (it sits inside the frame container), otherwise to the main monitor's shell
    const k = screen.getPrimaryDisplay().scaleFactor || 1, p = wm.prim();
    const w = rel && wm.windows.get(id);
    const ax = w ? w.x + x * k : p.x + x * k, ay = w ? w.y + y * k : p.y + y * k;
    // the menu is shown by the menu-bar layer of the monitor it's on (before, always the main one's: a window on
    // another monitor got its menu on the main monitor)
    for (const bw of [shell, ...bars()]) {
      if (bw.isDestroyed()) continue;
      const b = bw.getBounds(), ox = Math.round(b.x * k), oy = Math.round(b.y * k);
      if (ax >= ox && ax < ox + b.width * k && ay >= oy && ay < oy + b.height * k) {
        bw.webContents.send('session:windowMenu', id, Math.round((ax - ox) / k), Math.round((ay - oy) / k), kind);
        return;
      }
    }
    toShell('session:windowMenu', id, Math.round((ax - p.x) / k), Math.round((ay - p.y) / k), kind);
  });
  // an app window's own menus (right-click, dropdowns): drawn by the menu-bar layer of the monitor the point is on,
  // over everything, so a long menu isn't cut off at the window's edge. The pick goes back to the window.
  let appMenuShell = null;
  onSelf('appwin:menu', (e, token, items, x, y, opts) => {
    const id = idOfSender(e);
    const w = id && wm.windows.get(id);
    if (!w || !Array.isArray(items)) return;
    const k = screen.getPrimaryDisplay().scaleFactor || 1;
    const ax = w.x + Number(x) * k, ay = w.y + Number(y) * k;
    let target = shell, lx = 0, ly = 0;
    const p = wm.prim();
    lx = (ax - p.x) / k; ly = (ay - p.y) / k;
    for (const bw of [shell, ...bars()]) {
      if (bw.isDestroyed()) continue;
      const b = bw.getBounds(), ox = Math.round(b.x * k), oy = Math.round(b.y * k);
      if (ax >= ox && ax < ox + b.width * k && ay >= oy && ay < oy + b.height * k) { target = bw; lx = (ax - ox) / k; ly = (ay - oy) / k; break; }
    }
    if (appMenuShell && appMenuShell !== target && !appMenuShell.isDestroyed()) appMenuShell.webContents.send('session:appMenuClose', id, token - 1);
    appMenuShell = target;
    target.webContents.send('session:appMenu', id, token, items, Math.round(lx), Math.round(ly), opts || {});
  });
  onSelf('appwin:menuClose', (e, token) => { const id = idOfSender(e); if (id && appMenuShell && !appMenuShell.isDestroyed()) appMenuShell.webContents.send('session:appMenuClose', id, token); });
  on('wm:appMenuPick', (id, token, actionId) => { const bw = appWindows.get(id); if (bw && !bw.isDestroyed()) bw.webContents.send('appwin:menuPick', token, actionId); });
  on('wm:appMenuClosed', (id, token) => { const bw = appWindows.get(id); if (bw && !bw.isDestroyed()) bw.webContents.send('appwin:menuClosed', token); });
  on('frame:op', (id, op, arg) => {
    ({ activate: () => wm.activate(id), close: () => wm.close(id), minimize: () => wm.minimize(id), toggleMaximize: () => wm.toggleMaximize(id), zoom: () => wm.zoom(id, arg),
      beginMove: () => wm.beginMove(id), beginResize: () => wm.beginResize(id, arg) })[op]?.();
  });

  // resolution / monitor changes: the main desktop + shell follow the primary display, every other display gets
  // its own wallpaper and menu bar, and the window manager learns where all of them are (in screen pixels)
  const pxOf = (d) => { const k = d.scaleFactor || 1, b = d.bounds; return { x: Math.round(b.x * k), y: Math.round(b.y * k), w: Math.round(b.width * k), h: Math.round(b.height * k) }; };
  const makeExtra = (d) => {
    const b = d.bounds, q = { mode: 'session', secondary: '1' };
    const dk = new BrowserWindow({ ...b, frame: false, show: false, resizable: false, skipTaskbar: true, backgroundColor: '#0b1220', type: 'desktop', webPreferences: prefs });
    fixedTitle(dk, 'LiquidDesktop Desktop');
    wm.registerOwn(xidOf(dk), { role: 'desktop', primary: false });
    dk.loadFile(INDEX, { query: { ...q, layer: 'desktop' } });
    showLayer(dk);
    const bar = new BrowserWindow({ ...b, frame: false, show: false, resizable: false, skipTaskbar: true, transparent: true, backgroundColor: '#00000000', hasShadow: false, type: 'dock', webPreferences: prefs });
    fixedTitle(bar, 'LiquidDesktop Shell');
    const bx = xidOf(bar);
    wm.registerOwn(bx, { role: 'shell', primary: false });
    bar.loadFile(INDEX, { query: { ...q, layer: 'shell', boot: '0', login: '0' } });
    showLayer(bar, () => setTimeout(() => wm.setShellInput([], false, bx), 50));
    recover('desktop ' + d.id, dk, () => dk.loadFile(INDEX, { query: { ...q, layer: 'desktop' } }));
    recover('menu bar ' + d.id, bar, () => bar.loadFile(INDEX, { query: { ...q, layer: 'shell', boot: '0', login: '0' } }));
    return { desktop: dk, bar };
  };
  // A monitor that went away keeps its windows for a while, hidden: a mode set (NVIDIA's especially) often drops a
  // monitor and brings it back a moment later, and making and loading two new windows right then — while the
  // driver was busiest — is what took the whole desktop down. They're reused for the next monitor that appears.
  const spares = [];
  const retire = (x) => {
    for (const bw of [x.desktop, x.bar]) if (!bw.isDestroyed()) bw.hide();
    if (!x.bar.isDestroyed()) { const bx = xidOf(x.bar); wm.setBlurRegions([], bx); wm.setShellGeometry(bx, { ox: -100000, oy: -100000 }); }
    x.until = Date.now() + 20000;
    spares.push(x);
    setTimeout(() => {
      const i = spares.indexOf(x);
      if (i < 0 || Date.now() < x.until) return;
      spares.splice(i, 1);
      for (const bw of [x.desktop, x.bar]) if (!bw.isDestroyed()) bw.destroy();
    }, 20500);
  };
  const reuse = () => {
    while (spares.length) {
      const x = spares.pop();
      if (x.desktop.isDestroyed() || x.bar.isDestroyed()) { for (const bw of [x.desktop, x.bar]) if (!bw.isDestroyed()) bw.destroy(); continue; }
      for (const bw of [x.desktop, x.bar]) bw.showInactive();
      return x;
    }
    return null;
  };
  // After the monitors were rearranged or changed mode, the compositor is reset (picom: SIGUSR1) once things have
  // settled: with NVIDIA's driver picom could keep drawing for the old layout, leaving a monitor (or the part of
  // the screen that moved) black until the next login. The session script writes picom's pid to this file.
  let compositorTimer;
  const resetCompositor = () => {
    clearTimeout(compositorTimer);
    compositorTimer = setTimeout(() => {
      try {
        const pid = parseInt(fs.readFileSync(process.env.LIQUID_PICOM_PIDFILE || '', 'utf8'), 10);
        if (pid > 1) { process.kill(pid, 'SIGUSR1'); console.log('[session] display layout changed: compositor reset'); dlog('compositor reset (picom SIGUSR1)'); }
      } catch { /* no picom of ours */ }
    }, 1500);
  };

  // NVIDIA with several monitors: picom must sync to the main monitor (session/liquid-desktop-session sets
  // __GL_SYNC_DISPLAY_DEVICE as it starts picom). The main monitor often changes after picom started — your saved
  // layout is applied after login — and synced to the other one, everything on the main monitor judders (frames
  // land at a drifting point of its refresh: dragging windows, animations). When they differ, picom is restarted
  // (the session script picks the main monitor again; the .restart file tells it this isn't a crash).
  let syncTimer;
  const checkVsync = () => {
    if (process.env.LIQUID_NVIDIA !== '1' || process.env.LIQUID_SYNC_FIXED) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        const pidfile = process.env.LIQUID_PICOM_PIDFILE || '';
        const pid = parseInt(fs.readFileSync(pidfile, 'utf8'), 10);
        if (!(pid > 1)) return;
        const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
        const synced = (env.find((l) => l.startsWith('__GL_SYNC_DISPLAY_DEVICE=')) || '').slice(25);
        const outs = (await require('../hardware/displays').outputs()).filter((o) => o.enabled);
        const main = outs.find((o) => o.primary)?.name || '';
        const want = outs.length > 1 ? main : '';
        if (synced === want || (outs.length > 1 && !main)) return;
        fs.writeFileSync(pidfile + '.restart', '');
        process.kill(pid, 'SIGTERM');
        console.log(`[session] picom synced to ${synced || 'its own choice'}, main monitor is ${want || 'the only one'}: restarting it`);
        dlog(`compositor vsync: ${synced || '-'} → ${want || '-'} (picom restarted)`);
      } catch { /* no picom of ours, or no xrandr */ }
    }, 2500);
  };

  let lastLayout = '', lastGeom = '';
  const relayoutNow = () => {
    const all = screen.getAllDisplays(), pd = screen.getPrimaryDisplay();
    // in the middle of a mode set the driver can report no monitor, or a 0×0 one, for a moment: wait for the real layout
    if (!all.length || !pd || !pd.bounds.width || !pd.bounds.height || all.some((d) => !d.bounds.width || !d.bounds.height)) { scheduleRelayout(700); return; }
    // Only the monitors' places, sizes and scale matter here. The same event also fires when just the work area
    // changed (which our own _NET_WORKAREA does all the time): redoing everything then was pure load.
    const key = JSON.stringify([pd.id, all.map((d) => [d.id, d.bounds, d.scaleFactor])]);
    if (key === lastLayout) { wm.reapplyShellInput(); return; }
    const first = !lastLayout;
    lastLayout = key;
    const b = pd.bounds;
    const desc = all.map((d) => `${d.id}${d.id === pd.id ? '*' : ''} ${d.bounds.width}x${d.bounds.height}+${d.bounds.x}+${d.bounds.y}@${d.scaleFactor}`).join(', ');
    console.log('[session] displays:', desc);
    dlog(`layout: ${desc}`);
    for (const bw of [desktop, shell]) if (!bw.isDestroyed()) bw.setBounds(b);
    const mons = all.map((d) => ({ ...pxOf(d), id: d.id, primary: d.id === pd.id }));
    const rw = Math.max(...mons.map((m) => m.x + m.w)), rh = Math.max(...mons.map((m) => m.y + m.h));
    // the other displays: move their windows, give windows to new ones, put away those of monitors that are gone
    const want = new Set(all.filter((d) => d.id !== pd.id).map((d) => d.id));
    for (const [id, x] of extra) if (!want.has(id)) { extra.delete(id); retire(x); }
    for (const d of all) {
      if (d.id === pd.id) continue;
      if (!extra.has(d.id)) extra.set(d.id, reuse() || makeExtra(d));
      const x = extra.get(d.id);
      for (const bw of [x.desktop, x.bar]) if (!bw.isDestroyed()) bw.setBounds(d.bounds);
    }
    wm.setMonitors(mons, rw, rh);
    checkVsync();
    const pm = pxOf(pd);
    wm.setShellGeometry(xidOf(shell), { ox: pm.x, oy: pm.y, w: pm.w, h: pm.h });
    for (const [id, x] of extra) {
      const d = all.find((o) => o.id === id), m = pxOf(d);
      if (!x.bar.isDestroyed()) wm.setShellGeometry(xidOf(x.bar), { ox: m.x, oy: m.y, w: m.w, h: m.h });
    }
    // windows left on a monitor that's gone come back to one that's there; the others went along with their
    // monitor (wm.setMonitors) and are fitted to it again — maximized / tiled / full-screen ones included
    for (const w of wm.windows.values()) {
      if (w.x == null || !wm.monAt(w.x + w.w / 2, w.y + 20, true)) { w.x = null; w.y = null; w.maximized = false; w.tile = null; if (w.fullscreen) { w.fullscreen = false; wm.setCardinal(w.client, '_NET_FRAME_EXTENTS', wm.frameExtents(w)); } wm.placeIfNeeded(w); continue; }
      wm.refit(w);
    }
    wm.restack();
    wm.changed();
    // A mode set (NVIDIA especially) can leave Chromium showing a stale frame: the window still takes clicks but
    // never repaints, so a dialog that opened meanwhile (Settings' "Keep these display settings?") was invisible
    // and swallowed every click. Make every window of ours draw a fresh frame, now and once the GPU has settled.
    // …and the shells' click-through shapes, which Chromium reset when they were resized
    // (shapes are cheap and re-sent a few times; the repaint is one, once the driver has settled — repainting
    // every window during a mode set added GPU load right when NVIDIA's driver could least take it)
    for (const ms of [0, 150, 600, 2000]) setTimeout(() => wm.reapplyShellInput(), ms);
    if (first) return;
    setTimeout(() => { for (const bw of BrowserWindow.getAllWindows()) if (!bw.isDestroyed()) bw.webContents.invalidate(); }, 2500);
    // the monitors themselves moved or changed size (not just the scale): the compositor starts over with them
    const geom = JSON.stringify(mons.map((m) => [m.id, m.x, m.y, m.w, m.h]));
    if (geom !== lastGeom) resetCompositor();
    lastGeom = geom;
  };
  // an error here must not take the session down with it: log it, and try once more when things have settled
  let relayoutTimer, relayoutErrors = 0;
  const relayout = () => {
    try { relayoutNow(); relayoutErrors = 0; } catch (err) {
      crashLog(`[session] display change failed: ${err && err.stack || err}`);
      lastLayout = '';
      if (++relayoutErrors <= 3) scheduleRelayout(1500);
    }
  };
  const scheduleRelayout = (ms) => { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(relayout, ms); };
  relayout();
  lastGeom = JSON.stringify(wm.mons.map((m) => [m.id, m.x, m.y, m.w, m.h]));
  // While the X server is reconfiguring monitors (RandR events still coming) nothing is resized or created: making
  // Chromium build new GPU surfaces mid mode set is what crashed its GPU process on NVIDIA and drew garbage on
  // AMD. Once the changes stop (wm 'randr', ~1 s of quiet): monitors plugged in are turned on / unplugged ones off
  // (displays.hotplug), then everything is laid out for the result, once.
  let changing = false;
  wm.on('randr-start', () => { changing = true; clearTimeout(relayoutTimer); dlog('X server: monitor change started'); });
  wm.on('randr', async () => {
    let outs = [];
    try { outs = await require('../hardware/displays').outputs(); } catch { /* no xrandr */ }
    dlog('X server: ' + (outs.map((o) => `${o.name} ${o.connected ? 'connected' : 'disconnected'}${o.enabled ? ` ${o.w}x${o.h}+${o.x}+${o.y}` : ' off'}${o.primary ? ' primary' : ''}`).join(', ') || 'no outputs (xrandr missing?)'));
    try {
      const r = await require('../hardware/displays').hotplug();
      if (r) dlog(`hotplug: ${r.did.join('; ')}${r.ok ? '' : ` — xrandr failed: ${r.err}`}`);
      // that changed the layout: its own RandR events end in another 'randr', which lays out (and if they never
      // come, lay out anyway after a while, so nothing stays waiting)
      if (r && r.ok) { setTimeout(() => { if (changing) { changing = false; scheduleRelayout(300); } }, 6000); return; }
    } catch (e) { dlog('hotplug failed: ' + e.message); }
    changing = false;
    scheduleRelayout(300);
  });
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => { if (!changing) scheduleRelayout(1000); });

  app.on('liquid-cursor-changed', () => wm.reloadCursor());

  app.on('before-quit', () => { for (const w of wm.windows.values()) if (w.kind !== 'app') wm.close(w.id); });
  return { wm, shell, desktop, getWindow: () => shell, openApp };
}

module.exports = { startSession };
