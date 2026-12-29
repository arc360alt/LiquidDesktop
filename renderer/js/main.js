// LiquidDesktop boot. The same web app runs as the whole desktop in a window (layer "full"), or — in a real
// session — as separate layers that the window manager stacks: desktop, shell, and one per app window.
import { $, bus, sleep } from './core/util.js';
import { logoBadge } from './core/icons.js';
import { api, isNative } from './core/sys.js';
import { store } from './core/store.js';
import { initTheme } from './core/theme.js';
import { wm, registry } from './wm/wm.js';
import { catalog } from './core/catalog.js';
import { status } from './core/status.js';
import { initMenubar } from './shell/menubar.js';
import { initDock } from './shell/dock.js';
import { initControlCenter } from './shell/controlcenter.js';
import { initNotifications, notify } from './shell/notifications.js';
import { initDesktop } from './shell/desktop.js';
import { shell, initShortcuts, initSessionShell } from './shell/shell.js';
import { layer, params, isSession, session as S } from './core/layer.js';
import { enhanceSelects } from './shell/menus.js';
enhanceSelects();

// built-in apps register themselves when their file loads (apps/index.js): every app in the desktop, the shell and
// the testing window; only its own in an app's window (bootApp)
import { loadAllApps, loadApp, appManifest, registerStubs } from './apps/index.js';

const progress = (p) => { const b = $('#boot .bar i'); if (b) b.style.width = p + '%'; };
const hideBoot = () => {
  // the session's main process remembers it's done, so a reload never shows it again (main/session/session.js)
  if (isSession && layer === 'shell') S.send('shell:bootDone');
  const b = $('#boot'); if (!b) return; b.classList.add('out'); setTimeout(() => b.remove(), 700);
};

async function common() {
  import('./addons/addonsui.js').then((m) => m.initAddonsUi()).catch(() => {});   // addons' menu bar items, widgets, notifications
  initTheme();
  shell.info = await api.sys.info().catch(() => ({ mode: 'browser', user: 'user', fullName: 'User' }));
  shell.home = shell.info.home || (await api.fs.home().catch(() => '/'));
  document.documentElement.dataset.mode = shell.info.mode;
}

/* ---------------------------------------------------------------- the whole desktop in one window */
async function bootFull() {
  const bootLogo = $('#boot-logo'); if (bootLogo) bootLogo.innerHTML = logoBadge();
  progress(10);
  await loadAllApps();
  await common();
  api.sys.onUpdated?.(() => shell.updatedPrompt());
  import('./shell/notifications.js').then(({ notifyRemote, closeRemote }) => { api.notif?.onShow(notifyRemote); api.notif?.onClose(closeRemote); });
  import('./devices/phone.js').then((m) => m.initPhoneNotices());   // files received from the phone
  import('./data/reminders.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initReminderAlerts(notify)));   // reminders' alerts
  import('./data/calendardata.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initCalendarAlerts(notify)));   // events' alerts
  import('./data/screentime.js').then((m) => m.initScreenTime());   // Screen Time: which app is in front, and for how long
  import('./data/clock.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initClockAlerts(notify)));   // alarms and timers
  import('./devices/airpods.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initPodsActions(notify)));   // AirPods: pause when one comes out, Conversation Awareness, battery alerts
  import('./shell/sessionextras.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.startSessionExtras({ notify })));   // Focus and Night Shift schedules, gestures, Game Mode, Shortcuts
  import('./shell/a11y.js').then((m) => m.initA11y());
  progress(35);
  wm.init();
  initMenubar();
  initNotifications();
  initControlCenter();
  status.start();
  progress(55);
  await catalog.load();
  progress(75);
  initDock();
  await initDesktop();
  initShortcuts();
  api.shell.onOpenUrl?.((url) => wm.open('browser', { url }));
  progress(100);
  await sleep(450);
  hideBoot();
  welcome();
  browserWarning();
  autoUpdateCheck();
}

/* ---------------------------------------------------------------- session layers */
async function bootShell() {
  await loadAllApps();
  if (params.get('secondary')) return bootBar();
  // what app windows need to know about the apps they don't load (apps/index.js)
  S.send('shell:appManifest', appManifest());
  // reloaded after the start-up screen was already done (a crash): don't show it again
  if (params.get('boot') === '0') $('#boot')?.remove();
  S.on('session:hideBoot', hideBoot);
  try { await bootShellSteps(); } catch (e) {
    // a start-up step failed: the desktop may be missing a piece, but the start-up screen must not stay up
    console.error('[LiquidDesktop] start-up:', e);
    hideBoot();
  }
}
async function bootShellSteps() {
  const bootLogo = $('#boot-logo'); if (bootLogo) bootLogo.innerHTML = logoBadge();
  progress(15);
  await common();
  api.sys.onUpdated?.(() => shell.updatedPrompt());
  import('./shell/notifications.js').then(({ notifyRemote, closeRemote }) => { api.notif?.onShow(notifyRemote); api.notif?.onClose(closeRemote); });
  import('./devices/phone.js').then((m) => m.initPhoneNotices());   // files received from the phone
  import('./data/reminders.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initReminderAlerts(notify)));   // reminders' alerts
  import('./data/calendardata.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initCalendarAlerts(notify)));   // events' alerts
  import('./data/screentime.js').then((m) => m.initScreenTime());   // Screen Time: which app is in front, and for how long
  import('./shell/polkit.js').then((m) => m.initPolkit());   // the password sheet for apps asking for admin rights
  import('./shell/a11y.js').then((m) => m.initA11y());   // Accessibility: Zoom, the screen reader, Sticky Keys…
  import('./data/tmshared.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initTimeMachineNotices(notify)));   // a failed backup
  import('./data/clock.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initClockAlerts(notify)));   // alarms and timers
  import('./devices/airpods.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.initPodsActions(notify)));   // AirPods: pause when one comes out, Conversation Awareness, battery alerts
  import('./shell/sessionextras.js').then((m) => import('./shell/notifications.js').then(({ notify }) => m.startSessionExtras({ notify })));   // Focus and Night Shift schedules, gestures, Game Mode, Shortcuts
  S.on('session:runSetup', () => import('./shell/setup.js').then((m) => m.runSetup()));
  const { installSessionWM, windowMenu } = await import('./wm/sessionwm.js');
  const { initShellShape } = await import('./wm/shellshape.js');
  await catalog.load();
  progress(50);
  await installSessionWM();
  initMenubar();
  initNotifications();
  initControlCenter();
  status.start();
  initDock();
  initSessionShell({ windowMenu });
  // menus of app windows on this monitor (drawn here, over everything: see setRemoteMenus in menus.js)
  { const { appMenu, appMenuClose } = await import('./wm/sessionwm.js'); S.on('session:appMenu', (...a) => appMenu(...a)); S.on('session:appMenuClose', (...a) => appMenuClose(...a)); }
  initShellShape();
  import('./shell/genie.js').then((m) => m.initGenie());
  progress(100);
  // LiquidDesktop's own login screen at startup — skipped when you just logged in through the LiquidDesktop
  // login screen (SDDM), so you don't type your password twice (Settings › Lock Screen)
  const bootLogin = store.get('bootLogin') || 'auto';
  let askLogin = store.get('requirePassword') && params.get('login') !== '0' && bootLogin !== 'never';
  if (askLogin && bootLogin === 'auto') { try { if ((await api.sddm.status()).usingOurs) askLogin = false; } catch { /* keep asking */ } }
  // LiquidDesktop started again while the screen was locked (a crash): the compositor kept it locked, and only the
  // lock screen can open it again (main/session/session.js, relock)
  if (params.get('relock') === '1') askLogin = true;
  await sleep(500);
  hideBoot();
  if (askLogin) shell.lock(true);
  welcome();
  softwareRenderingNotice();
  autoUpdateCheck();
  // a test run (tools/wl-test.sh --open, LIQUID_TEST_OPEN=settings,files): these apps open once the desktop is up
  // (:controlcenter opens Control Center, to look at the glass)
  if (window.sys?.testOpen?.length && !params.get('secondary')) {
    setTimeout(() => window.sys.testOpen.forEach((id) => (id === ':controlcenter' ? shell.toggleControlCenter?.() : wm.open(id))), 1500);
  }
}

// A monitor other than the main one: its own menu bar (menus, status items, Control Center, Notification
// Center), no Dock. Toasts, Spotlight, the lock screen… stay on the main monitor.
async function bootBar() {
  $('#boot')?.remove();
  await common();
  const { installSessionWM, windowMenu, appMenu, appMenuClose } = await import('./wm/sessionwm.js');
  const { initShellShape } = await import('./wm/shellshape.js');
  await catalog.load();
  await installSessionWM();
  // the menu of a window on this monitor (a title bar right-click, the green button's tiling menu)
  S.on('session:windowMenu', (id, x, y, kind) => windowMenu(id, x, y, kind));
  S.on('session:appMenu', (...a) => appMenu(...a));
  S.on('session:appMenuClose', (...a) => appMenuClose(...a));
  initMenubar();
  initNotifications();
  initControlCenter();
  status.start();
  initShellShape({ secondary: true });
  // while the screen is locked, this monitor is covered (and takes every click) too
  S.on('session:locked', (on) => {
    $('#lock-cover')?.remove();
    if (on) document.body.append(Object.assign(document.createElement('div'), { id: 'lock-cover' }));
  });
}

async function bootDesktop() {
  $('#boot')?.remove();
  await loadAllApps();
  await common();
  if (params.get('secondary')) return;   // another monitor: just the wallpaper (icons and widgets are on the main one)
  const { installSessionWM } = await import('./wm/sessionwm.js');
  await catalog.load();
  await installSessionWM();
  await initDesktop();
  // Typing on the desktop — a dialog (a widget's Choose Devices…, Rename…) or a text field in a widget: the window
  // manager gives this window the keyboard while it lasts, and back to your app after. (The desktop window never
  // gets the keyboard otherwise: keys went on to the last app you used, even on another monitor.)
  let kb = false;
  const typing = () => !!document.querySelector('.global-alert-layer') || !!document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]');
  const check = () => { const k = typing(); if (k !== kb) { kb = k; S.send('shell:focus', k); } };
  new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('focusin', check);
  document.addEventListener('focusout', () => setTimeout(check, 0));
}

async function bootApp() {
  $('#boot')?.remove();
  // A warm window (main/session/session.js): loaded ahead of time and kept hidden, so the next app you open only has to load
  // its own code. It waits here until the main process gives it an app.
  const startP = params.get('warm') ? new Promise((res) => S.on('appwin:start', res)) : null;
  const manifestP = S.invoke('appwin:manifest').catch(() => []);
  if (startP) { import('./wm/sessionwm.js'); import('./shell/menus.js'); }   // ready in memory before they're needed
  await common();
  if (startP) {
    const st = await startP;
    params.set('app', st.appId); params.set('wid', String(st.wid)); params.set('args', JSON.stringify(st.args || {})); params.delete('warm');
  }
  const appId = params.get('app');
  // only this app's code; the others are known by their details (name, size…), for opening them and for lists
  await loadApp(appId);
  registerStubs(await manifestP);
  const args = JSON.parse(params.get('args') || '{}');
  wm.init();
  if (appId === 'settings') status.start();
  const win = wm.open(appId, args);
  // anything this window opens after itself (another app, a file…) becomes its own real window
  const { installSessionWM } = await import('./wm/sessionwm.js');
  await installSessionWM();
  wm.windows = [win]; wm.mru = [win]; wm.focused = win;
  // keep the WM's menu bar in sync with this app's menus, and react to its state
  const myId = Number(params.get('wid'));
  const serialize = () => {
    const def = registry.get(appId);
    let seq = 0;
    actions.clear();
    const conv = (items) => (items || []).filter(Boolean).map((it) => {
      if (it === '-') return '-';
      if (it.header) return { header: it.header };
      const id = ++seq;
      if (it.action) actions.set(id, it.action);
      return { id, label: it.label, shortcut: it.shortcut, checked: it.checked, disabled: it.disabled, submenu: it.submenu ? conv(it.submenu) : undefined };
    });
    const menus = (def.menus ? def.menus(win) : []).map((m) => ({ title: m.title, items: conv(m.items) }));
    const key = JSON.stringify([win.title, menus]);
    if (key === lastSent) return;   // nothing new: don't wake the window manager
    lastSent = key;
    S.send('appwin:info', { title: win.title, menus });
  };
  const actions = new Map();
  let lastSent = '';
  S.on('appwin:menuAction', (id) => actions.get(id)?.());
  // this window's menus (right-click, dropdowns) are drawn by the shell, so they can reach past the window's edges
  const { setRemoteMenus } = await import('./shell/menus.js');
  let menuSeq = 0, popup = null;   // { token, actions, onClose, closed }
  setRemoteMenus((items, x, y, { onClose, minWidth, className } = {}) => {
    const acts = new Map();
    let n = 0;
    const conv = (list) => list.filter(Boolean).map((it) => {
      if (it === '-') return '-';
      if (it.header) return { header: String(it.header) };
      if (it.grid) return { grid: it.grid.map((g) => { const gid = ++n; if (g.action) acts.set(gid, g.action); return { id: gid, title: String(g.title ?? ''), icon: String(g.icon ?? '') }; }) };
      const id = ++n;
      if (it.action) acts.set(id, it.action);
      return { id, label: String(it.label ?? ''), shortcut: it.shortcut, checked: it.checked, disabled: !!it.disabled, danger: !!it.danger,
        icon: typeof it.icon === 'string' ? it.icon : undefined, submenu: it.submenu ? conv(it.submenu) : undefined };
    });
    if (popup && !popup.closed) { popup.closed = true; popup.onClose?.(); }
    const token = ++menuSeq;
    popup = { token, actions: acts, onClose, closed: false };
    S.send('appwin:menu', token, conv(items), Math.round(x), Math.round(y), { minWidth, className });
    return () => S.send('appwin:menuClose', token);
  });
  // (the shell says "closed" before "picked": the item's action still runs)
  S.on('appwin:menuPick', (token, id) => { if (popup?.token === token) popup.actions.get(id)?.(); });
  S.on('appwin:menuClosed', (token) => { if (popup?.token !== token || popup.closed) return; popup.closed = true; popup.onClose?.(); });
  S.on('appwin:reopen', (a) => win.emit('reopen', a));
  S.on('appwin:close', () => win.close());
  S.on('appwin:openUrl', (url) => wm.open('browser', { url }));
  S.on('session:windows', (st) => {
    const me = st.windows.find((w) => w.id === myId);
    if (!me) return;
    win.maximized = me.maximized; win.fullscreen = me.fullscreen;
    const was = win.el.classList.contains('focused');
    win.el.classList.toggle('focused', me.focused);
    if (me.focused && !was) serialize();
  });
  win.on('title', serialize);
  addEventListener('mouseup', () => setTimeout(serialize, 50));
  serialize();
  initShortcuts();
  import('./wm/glasspanels.js').then((m) => m.initGlassPanels());   // its sidebar refracts too (the compositor)
  // drawn: the main process can put the window on screen (a warm window waits for this rather than for its first
  // paint, which happened long ago, while it had nothing in it)
  let painted = false;
  const done = () => { if (!painted) { painted = true; S.send('appwin:painted'); } };
  requestAnimationFrame(() => requestAnimationFrame(done));
  setTimeout(done, 150);
}

// once a day, quietly check GitHub for a newer LiquidDesktop
function autoUpdateCheck() {
  if (!isNative || Date.now() - (store.get('lastUpdateCheck') || 0) < 864e5) return;
  setTimeout(async () => {
    try {
      const u = await api.sys.updateCheck();
      store.set('lastUpdateCheck', Date.now());
      if (!u.upToDate && u.current) notify({ app: 'settings', title: 'LiquidDesktop update available', body: `${u.behind || 'New'} change${u.behind === 1 ? '' : 's'} on GitHub. Click to update.`, timeout: 15000, action: () => wm.open('settings', { pane: 'general' }) });
    } catch { /* offline */ }
  }, 20000);
}

// Browser preview only (the installed desktop always runs on Chromium): Firefox and its forks (LibreWolf,
// Zen, Waterfox, Floorp…) don't support the SVG-filter backdrops the Liquid Glass blur and refraction use.
function browserWarning() {
  if (isNative || store.get('geckoWarningOff')) return;
  const gecko = /\bGecko\/\d/.test(navigator.userAgent) || (window.CSS?.supports?.('-moz-appearance', 'none') ?? false);
  if (!gecko) return;
  setTimeout(async () => {
    const { alertDialog } = await import('./shell/menus.js');
    const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="#ff9f0a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="width:56px;height:56px"><path d="M10.3 3.9 1.8 18.6A2 2 0 0 0 3.5 21.6h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4.5M12 17.2v.3"/></svg>';
    const r = await alertDialog({
      icon, title: 'Your browser may not show Liquid Glass properly',
      message: 'You’re using a Firefox-based browser, which doesn’t fully support the blur and refraction effects LiquidDesktop is built on, so glass may look flat, sharp or wrong. For the proper effects, open this page in a Chromium-based browser such as Chrome, Edge, Brave, Vivaldi or Opera. (The installed desktop always shows them correctly.)',
      buttons: [{ label: 'Don’t Show Again', value: 'never' }, { label: 'OK', value: 'ok', primary: true }],
    });
    if (r.button === 'never') store.set('geckoWarningOff', true);
  }, 900);
}

// No GPU (software rendering): blur and glass effects are off. Says why, and what brings them back: on a
// Lumen live session that's installing Lumen, otherwise installing the graphics drivers.
function softwareRenderingNotice() {
  const r = shell.info?.rendering;
  if (!r?.software || r.nested || store.get('softwareNoticeOff')) return;
  setTimeout(async () => {
    const { alertDialog } = await import('./shell/menus.js');
    const lumenLive = r.live && /lumen/.test(r.osId || '');
    const res = await alertDialog({
      icon: logoBadge(), title: 'Software rendering',
      message: 'LiquidDesktop is running without graphics acceleration, so blur and glass effects are turned off.'
        + (lumenLive ? ' They’ll work once Lumen is installed.' : ' They’ll work once the graphics drivers for your computer are installed.'),
      buttons: [{ label: 'Don’t Show Again', value: 'never' }, { label: 'OK', value: 'ok', primary: true }],
    });
    if (res.button === 'never') store.set('softwareNoticeOff', true);
  }, 1200);
}

function welcome() {
  // a test run (tools/wl-test.sh, LIQUID_SKIP_SETUP=1): straight to the desktop, as if set up long ago, with no
  // first-start notices or update check to cover what's being looked at
  if (window.sys?.skipSetup && !store.get('welcomed')) {
    store.set('setupDone', true); store.set('welcomed', true); store.set('lastUpdateCheck', Date.now()); store.set('softwareNoticeOff', true);
    return;
  }
  if (store.get('welcomed')) { if (!store.get('setupDone')) store.set('setupDone', true); return; }
  // a first start: the Setup Assistant (it marks LiquidDesktop as welcomed when it's done)
  // (not on an installer's live system: that's only there to install the OS — its own installer opens instead)
  if (!store.get('setupDone') && !params.get('secondary') && !shell.info?.live?.live) { import('./shell/setup.js').then((m) => m.maybeRunSetup()); return; }
  store.set('welcomed', true);
  setTimeout(() => notify({ app: 'about', appName: 'LiquidDesktop', title: 'Welcome to LiquidDesktop', body: 'Alt+Space for Spotlight · F4 for Apps · F3 for Mission Control · click the clock for widgets.', timeout: 9000 }), 1500);
}

window.addEventListener('error', (e) => console.error('[LiquidDesktop]', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => console.error('[LiquidDesktop]', e.reason));
addEventListener('dragover', (e) => e.preventDefault());
// Toggles can be dragged, as on a Mac: the knob follows the pointer (as glass), the track shows which way it will go,
// and only letting go changes the setting. A press without moving is an ordinary click.
addEventListener('pointerdown', (e) => {
  const t = e.target.closest?.('.toggle');
  const input = t?.querySelector('input');
  if (!t || !input || input.disabled || e.button !== 0) return;
  const TRAVEL = 10;   // how far the knob moves (base.css)
  const x0 = e.clientX, from = input.checked ? TRAVEL : 0;
  let moved = false, pos = from;
  const move = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 3) return;
    moved = true;
    pos = Math.max(0, Math.min(TRAVEL, from + dx));
    t.classList.add('dragging');
    t.classList.toggle('drag-on', pos > TRAVEL / 2);
    t.style.setProperty('--knob-x', pos + 'px');
  };
  const up = () => {
    removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true);
    if (!moved) return;
    // the click that follows the drag would flip it again: it's settled here instead
    const eat = (ev) => { if (t.contains(ev.target)) { ev.preventDefault(); ev.stopPropagation(); } };
    addEventListener('click', eat, true);
    setTimeout(() => removeEventListener('click', eat, true), 0);
    t.classList.remove('dragging', 'drag-on'); t.style.removeProperty('--knob-x');
    const want = pos > TRAVEL / 2;
    if (want !== input.checked) {
      input.checked = want;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
}, true);

// Slider knobs turn into a drop of glass while held (.slider-lens in base.css): a real element over the thumb that
// bends the track under it, following the value. It starts as the white knob, swells into glass, and shrinks back
// into the knob when let go.
addEventListener('pointerdown', (e) => {
  const s = e.target.closest?.('input.slider');
  if (!s || s.disabled || e.button !== 0) return;
  s.classList.add('dragging');
  const lens = document.createElement('div');
  lens.className = 'slider-lens';
  const KW = 34, KH = 22;   // the thumb (base.css)
  const place = () => {
    const r = s.getBoundingClientRect(), min = +s.min || 0, max = s.max === '' ? 100 : +s.max;
    const f = max > min ? (s.value - min) / (max - min) : 0;
    lens.style.translate = `${r.left + f * (r.width - KW)}px ${r.top + (r.height - KH) / 2}px`;
  };
  place();
  document.body.append(lens);
  requestAnimationFrame(() => requestAnimationFrame(() => lens.classList.add('on')));
  s.addEventListener('input', place);
  const end = () => {
    removeEventListener('pointerup', end, true); removeEventListener('pointercancel', end, true);
    s.removeEventListener('input', place);
    place(); lens.classList.remove('on');
    setTimeout(() => { s.classList.remove('dragging'); lens.remove(); }, 200);
  };
  addEventListener('pointerup', end, true); addEventListener('pointercancel', end, true);
}, true);
addEventListener('drop', (e) => e.preventDefault());

({ full: bootFull, shell: bootShell, desktop: bootDesktop, app: bootApp })[isSession ? layer : 'full']?.();
Object.assign(window, { liquid: { wm, store, shell, catalog, status, api } });
