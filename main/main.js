// LiquidDesktop — Electron entry point.
//   electron . --windowed   the whole desktop inside one normal window (for testing)
//   electron . --session    the real desktop, inside LiquidDesktop's Wayland compositor (see main/session/session.js)
//   electron . --greeter    the login screen, run by greetd (see main/login/greeter.js)
const { app, BrowserWindow, screen, session } = require('electron');
// before anything starts a program: they mustn't inherit Electron's own connections (see the file)
require('./core/cleanspawn').install();
// LIQUID_PROFILE=<dir>: settings, widgets and caches in that folder instead of ~/.config/LiquidDesktop — a test
// copy of the desktop running next to your own (tools/nested-x11.sh), which mustn't share (and fight over) yours
if (process.env.LIQUID_PROFILE) app.setPath('userData', require('path').resolve(process.env.LIQUID_PROFILE));
const path = require('path');
const system = require('./core/system');

const argv = process.argv.slice(1);
// the login screen (run by greetd) is its own small program: nothing below applies to it
if (argv.includes('--greeter')) { require('./login/greeter').run(); return; }
const mode = argv.includes('--session') ? 'session' : 'windowed';
const sizeArg = (argv.find((a) => a.startsWith('--size=')) || '').slice(7);
const preload = path.join(__dirname, 'preload', 'preload.js');

// Software rendering (no usable GPU: llvmpipe, VMs without virgl, distros that set it up that way): Chromium's
// GPU path on llvmpipe can leave transparent windows empty, so everything is drawn by Chromium's software
// compositor instead. Set by LIQUID_SOFTWARE_RENDERING=1 or LIBGL_ALWAYS_SOFTWARE=1 (the session script also
// sets it when OpenGL turns out to be llvmpipe). Must happen before the app is ready; covers every window,
// the shell and all of LiquidDesktop's own apps, since they share this process.
const softwareRendering = process.env.LIQUID_SOFTWARE_RENDERING === '1' || process.env.LIBGL_ALWAYS_SOFTWARE === '1';
if (softwareRendering) {
  app.disableHardwareAcceleration();
  console.log('[LiquidDesktop] software rendering (LIQUID_SOFTWARE_RENDERING / LIBGL_ALWAYS_SOFTWARE)');
} else {
  // Chromium's own GPU blocklist decides what's safe on this driver. Overriding it (as LiquidDesktop used to) turned
  // on GPU paths Chromium had turned off for that driver because they draw garbage or crash — which they did when
  // a monitor was plugged in (rainbow corruption on AMD, GPU process crashes on NVIDIA). LIQUID_FORCE_GPU=1 still
  // forces them, for drivers where they're known to be fine and faster.
  if (process.env.LIQUID_FORCE_GPU === '1') {
    app.commandLine.appendSwitch('enable-gpu-rasterization');
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
  }
}
process.env.LIQUID_SOFTWARE_RENDERING = softwareRendering ? '1' : '';
if (mode === 'session') {
  // the session runs inside LiquidDesktop's own Wayland compositor (compositor/): Chromium talks Wayland to it, so
  // the window manager can tell our windows apart and every monitor is drawn at its own scale
  app.commandLine.appendSwitch('ozone-platform', 'wayland');
  // (fractional scales such as 150 % drawn sharp, not at 200 % and shrunk; DISPLAY stays set: it's Xwayland's, for
  // the X11 apps LiquidDesktop starts)
  app.commandLine.appendSwitch('enable-features', 'WaylandFractionalScaleV1');
  // Chromium gives up when its GPU process crashed a few times in a row ("GPU process isn't usable. Goodbye.") and
  // takes the whole process — here the whole desktop — with it. NVIDIA's driver can crash it a few times in a row
  // while monitors are rearranged; restarting it again is what's wanted.
  if (!softwareRendering) app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
  // Chromium redraws only the changed part of a window and reuses an older buffer for the rest ("partial swap").
  // Under a CSS backdrop-filter that older buffer is what gets blurred: the desktop widgets' glass showed blurred
  // leftovers of their own content (the clock face, a calendar's red day) instead of the wallpaper, coming and going
  // as the clock ticked. Whole redraws keep the backdrop right; the compositor composites every frame anyway.
  app.commandLine.appendSwitch('ui-disable-partial-swap');
  // A mistake in the main process must not end the session (by default Electron puts up an error dialog over
  // the desktop): log it to crashes.log and carry on.
  process.on('uncaughtException', (err) => {
    const line = `${new Date().toISOString()} [main] uncaught: ${err && err.stack || err}`;
    console.error(line);
    try {
      const dir = path.join(process.env.LIQUID_PROFILE || path.join(process.env.XDG_CONFIG_HOME || path.join(require('os').homedir(), '.config'), 'LiquidDesktop'));
      require('fs').mkdirSync(dir, { recursive: true });
      require('fs').appendFileSync(path.join(dir, 'crashes.log'), line + '\n');
    } catch { /* not writable */ }
  });
  // (Interface size is each monitor's own scale under Wayland: Settings › Displays sets it in the compositor, and
  // Chromium draws every window crisply at the scale of the monitor it's on — nothing to force here)
}
app.setName('LiquidDesktop');

let win;

function createWindowed() {
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
  const [w, h] = sizeArg ? sizeArg.split('x').map(Number) : [Math.min(1440, sw), Math.min(900, sh)];
  win = new BrowserWindow({
    width: w, height: h, minWidth: 900, minHeight: 600, title: 'LiquidDesktop', backgroundColor: '#0b1220', show: false, autoHideMenuBar: true,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, webviewTag: true, sandbox: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { mode, layer: 'full' } });
  win.once('ready-to-show', () => { win.show(); if (argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' }); });
  win.webContents.setWindowOpenHandler(({ url }) => { win.webContents.send('shell:openUrl', url); return { action: 'deny' }; });
  win.webContents.on('did-attach-webview', (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => { win.webContents.send('browser:newTab', url); return { action: 'deny' }; });
  });
}

// every web page in the Browser app gets a small helper script (password saving/filling)
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (_ev, prefs) => {
    prefs.preload = path.join(__dirname, 'preload', 'webview-preload.js');
    prefs.contextIsolation = true;
    prefs.nodeIntegration = false;
    prefs.sandbox = true;
  });
});

app.whenReady().then(async () => {
  // LIQUID_FAKE_MONITORS: several monitors to try multi-monitor layouts with (does nothing unless it’s set)
  // (in a session the compositor makes them real monitors itself: compositor/output.c)
  if (process.env.LIQUID_FAKE_MONITORS && mode !== 'session') require('./session/fakescreens').install();
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    // Accessibility › Zoom: the shell (or the whole desktop in a window) plays a picture of the screen to magnify it.
    // Only LiquidDesktop's own page, only video — app windows, websites and microphones still get no.
    if (perm === 'media') {
      const url = details?.requestingUrl || wc?.getURL?.() || '';
      const own = url.startsWith('file://') && /\/renderer\/index\.html/.test(url) && /[?&]layer=(shell|full)\b/.test(url);
      return cb(own && (details?.mediaTypes || []).every((t) => t === 'video'));
    }
    cb(['clipboard-sanitized-write', 'fullscreen', 'notifications'].includes(perm));
  });
  require('./apps/browser').register();
  require('./apps/appstore').register();
  require('./login/sddm').register();
  require('./session/notifications').register({ resolveIcon: require('./core/system').resolveIcon });
  require('./session/tray').register({ resolveIcon: require('./core/system').resolveIcon });
  require('./connectivity/bluetooth').register();
  require('./connectivity/airpods').register();   // AirPods & Beats: batteries, listening modes, settings
  require('./connectivity/kdeconnect').register();
  require('./hardware/audio').register(require('electron').ipcMain);
  // a page saved settings (renderer/js/core/store.js saveSoon): write every page's localStorage to disk now, so a
  // desktop that ends abruptly (a crash; a nested session's window closed) doesn't lose them. At most a few times a
  // second, however many windows ask.
  let flushing = null;
  require('electron').ipcMain.on('storage:flush', () => {
    if (flushing) return;
    flushing = setTimeout(() => { flushing = null; try { session.defaultSession.flushStorageData(); } catch { /* shutting down */ } }, 150);
  });
  require('./apps/defaultapps').register({ mode });
  require('./apps/android').register();
  require('./hardware/drives').register();
  require('./hardware/power').register();
  require('./hardware/battery').register();   // battery health, charge limit, Low Power Mode
  require('./login/fingerprint').register();   // fingerprint unlock (fprintd)
  require('./apps/games').register();   // the Games app's library (Steam, Heroic, Lutris, installed games)
  require('./apps/journal').register();   // Journal's pages and pictures
  require('./hardware/openrgb').register();
  require('./hardware/keyboard').register();   // Settings › Keyboard › Input Source (the keyboard layout)
  require('./session/recorder').register({ mode });
  require('./session/appthemes').register({ mode });   // before any app starts: Qt apps need QT_STYLE_OVERRIDE
  require('./hardware/printing').register();   // Printers & Scanners, the Print dialog (CUPS)
  require('./connectivity/vpn').register();        // VPN (NetworkManager)
  require('./apps/archive').register();    // Archive Utility (bsdtar)
  require('./apps/ocr').register();        // Live Text (tesseract)
  require('./apps/console').register();    // Console (journalctl, coredumpctl, bug reports)
  require('./apps/medialib').register();   // the Photos and Music libraries
  require('./apps/finder').register();     // Files' tags, Smart Folders and searching inside files
  require('./apps/backups').register({ mode });   // Time Machine
  require('./hardware/sensors').register();    // temperatures (the Temperature widgets and menu bar item)
  require('./apps/asciiwall').register();  // animated ASCII wallpapers (from the asciianimations project)
  require('./connectivity/homeassistant').register();   // Home Assistant: lights, switches and sensors in the menu bar, Control Center, widgets
  require('./addons/addons').register();   // Addons: sandboxed JavaScript extensions (see docs/ADDONS.md)
  require('./apps/adminfs').register();   // Files › Open as Admin: file operations as root, after the password (pkexec)
  require('./connectivity/mirror').register();     // iPhone-Mirroring-style phone mirroring (scrcpy)
  require('./session/idle').registerIpc();    // Settings › Lock Screen's power options (the timers run in a session)
  require('./session/autostart').register({ session: mode === 'session' });   // Login Items (started at login in a session)
  if (mode === 'session') {
    try {
      const { startSession } = require('./session/session');
      // (before the session starts: its lock screen and menu bar call these at once; registered after, an early
      // call — the password at the lock screen — failed with "no handler registered")
      system.register({ getWindow: () => win, mode });
      const s = await startSession({ preload });
      win = s.shell;
      require('./session/portal').register({ openApp: s.openApp });   // file dialogs + file manager for all apps
    } catch (err) {
      console.error('[LiquidDesktop] could not start the session:', err.message);
      console.error('Is another window manager running? Use `npm start` to run LiquidDesktop in a window instead.');
      app.exit(3);   // 3: not a crash (session/liquid-desktop-session-inner doesn't start it again)
    }
  } else {
    system.register({ getWindow: () => win, mode });
    require('./session/portal').register({});   // Open / Save dialogs for LiquidDesktop's own apps
    require('./session/appmenu').register({});   // (only the setting: no app menus in a window)
    require('./session/clipboard').register({});
    require('./session/a11y').register({});
    createWindowed();
  }
});
app.on('window-all-closed', () => { if (mode !== 'session') app.quit(); });
