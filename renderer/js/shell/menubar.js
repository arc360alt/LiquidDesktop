// The menu bar: system menu, app menus, status items and clock. Transparent over the wallpaper (macOS 26).
import { h, $, bus } from '../core/util.js';
import { sym, logo } from '../core/icons.js';
import { showMenu, closeMenu } from './menus.js';
import { wm } from '../wm/wm.js';
import { store } from '../core/store.js';
import { status } from '../core/status.js';
import { shell } from './shell.js';
import { catalog } from '../core/catalog.js';
import { api } from '../core/sys.js';
import { isSession, session as S, onThisScreen, wmScale } from '../core/layer.js';
import { recordingIndicator } from './recording.js';
import { itemDef, menubarOrder, editMenubar, editingMenubar, dragMenubarItem } from './menubaritems.js';
import { HALVES, QUARTERS, ARRANGE, layoutIcon } from '../wm/tiling.js';

let bar, appArea, statusArea, clockEl, battEl, wifiEl, openTitle = null, openEditorRef = null;
/** Edit Menu Bar (Settings › Menu Bar, in the testing window; a session asks the shell). */
export const openMenubarEditor = () => openEditorRef?.();

function fmtClock(d = new Date()) {
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: store.get('showSeconds') ? '2-digit' : undefined, hour12: !store.get('clock24') });
  return `${day} ${time}`;
}

function editItems() {
  // in a session the focused app is another window, so ask the WM to run the command there
  const ex = (c) => () => (isSession ? S.send('wm:edit', c) : document.execCommand(c));
  return [
    { label: 'Undo', shortcut: '⌃Z', action: ex('undo') }, { label: 'Redo', shortcut: '⇧⌃Z', action: ex('redo') }, '-',
    { label: 'Cut', shortcut: '⌃X', action: ex('cut') }, { label: 'Copy', shortcut: '⌃C', action: ex('copy') },
    { label: 'Paste', shortcut: '⌃V', action: ex('paste') }, { label: 'Select All', shortcut: '⌃A', action: ex('selectAll') }, '-',
    { label: 'Emoji & Symbols', shortcut: '⌃⌘Space', action: () => import('./emoji.js').then((m) => { const r = $('#menubar')?.getBoundingClientRect(); m.openEmoji({ x: 120, y: r ? r.bottom - 10 : 20 }); }) },
    { label: 'Clipboard History', shortcut: 'Super+V', action: () => import('./cliphistory.js').then((m) => { const r = $('#menubar')?.getBoundingClientRect(); m.openClipboard({ x: 120, y: r ? r.bottom - 10 : 20 }); }) },
  ];
}

function windowItems(win) {
  const items = [
    { label: 'Minimize', shortcut: '⌘M', disabled: !win, action: () => win.minimize() },
    { label: 'Zoom', disabled: !win, action: () => win.toggleMaximize() },
    { label: 'Fill', shortcut: '⌥⇧F', disabled: !win, action: () => win.tileTo('fill') },
    { label: 'Center', disabled: !win, action: () => win.tileTo('center') },
    { label: 'Move & Resize', disabled: !win, submenu: win ? [
      ...HALVES.map(([k, l]) => ({ label: l, icon: layoutIcon([k]), action: () => win.tileTo(k) })), '-',
      ...QUARTERS.map(([k, l]) => ({ label: l, icon: layoutIcon([k]), action: () => win.tileTo(k) })), '-',
      ...Object.entries(ARRANGE).map(([k, a]) => ({ label: a.name, icon: layoutIcon(a.places), action: () => win.arrange?.(k) })),
      ...(win.maximized || win.tile ? ['-', { label: 'Return to Previous Size', action: () => win.tileTo('restore') }] : [])] : [] },
    { label: 'Full Screen', shortcut: '⌃⌘F', disabled: !win, action: () => win.toggleFullscreen() },
    '-', { label: 'Mission Control', shortcut: 'F3', action: () => wm.mission() },
    { label: 'Bring All to Front', action: () => win && wm.activate(win.app.id) }, '-',
  ];
  for (const w of wm.windows.filter((x) => win && x.app === win.app)) items.push({ label: w.title, checked: w === wm.focused, action: () => w.focus() });
  return items;
}

/* ---------------------------------------------- apps' own menus (Linux apps, through main/session/appmenu.js) */
const globalMenus = new Map();   // window id → its menu bar (top-level items, each with its menu)
const fetching = new Map();
function fetchGlobal(win) {
  if (!api.appmenu?.layout || fetching.has(win.id)) return;
  const id = win.id;
  fetching.set(id, api.appmenu.layout(id).then((list) => {
    globalMenus.set(id, Array.isArray(list) ? list.filter((m) => !m.sep && m.label) : []);
  }).catch(() => globalMenus.set(id, [])).finally(() => { fetching.delete(id); if (wm.focused?.id === id) renderAppMenus(); }));
}
const dbusItems = (winId, list) => list.map((m) => (m.sep ? '-' : {
  label: m.label, shortcut: m.shortcut, disabled: !m.enabled, checked: m.toggle ? m.checked : undefined,
  icon: m.icon ? `<img src="${m.icon}" alt="">` : undefined,
  submenu: m.children?.length ? dbusItems(winId, m.children) : undefined,
  action: m.children?.length ? undefined : () => api.appmenu.event(winId, m.id).catch(() => {}),
}));
// the app's own menus, or null when it has none (it keeps them in its window, or isn't sharing them)
function nativeMenus(win) {
  if (!win || (win.kind !== 'native' && win.kind !== 'csd') || !win.appmenu) return null;
  if (!globalMenus.has(win.id)) { fetchGlobal(win); return null; }
  const list = globalMenus.get(win.id);
  return list.length ? list : null;
}

function appMenus() {
  const win = wm.focused;
  const app = win ? win.app : { id: 'files', name: 'Files', builtin: true };
  const own = nativeMenus(win);
  if (own) {
    // a Linux app with its own menus: the app's name menu, then exactly its menus (File, Edit, View…), then
    // Window and Help (merged with the app's own Window / Help, if it has them)
    const titled = (t) => own.find((m) => m.label.replace(/[^\p{L}]/gu, '').toLowerCase() === t);
    const menus = [{ title: app.name, bold: true, items: [
      { label: `About ${app.name}`, action: () => shell.aboutApp(app) }, '-',
      { label: 'System Settings…', action: () => wm.open('settings') }, '-',
      { label: `Hide ${app.name}`, shortcut: '⌘H', action: () => wm.appWindows(app.id).forEach((w) => w.minimize()) },
      { label: 'Hide Others', shortcut: '⌥⌘H', action: () => wm.hideOthers() }, '-',
      { label: `Quit ${app.name}`, shortcut: '⌘Q', action: () => wm.quitApp(app.id) },
    ] }];
    const appWin = titled('window'), appHelp = titled('help');
    for (const m of own) {
      if (m === appWin || m === appHelp) continue;
      // like on a Mac, every app's Edit menu ends with Emoji & Symbols
      const edit = m === titled('edit') ? ['-', editItems().at(-1)] : [];
      menus.push({ title: m.label, menuId: m.id, items: () => [...dbusItems(win.id, m.children || []), ...edit], disabledTitle: !m.enabled });
    }
    menus.push({ title: 'Window', items: () => [...windowItems(win), ...(appWin?.children?.length ? ['-', ...dbusItems(win.id, appWin.children)] : [])] });
    menus.push({ title: 'Help', items: () => [...(appHelp?.children?.length ? [...dbusItems(win.id, appHelp.children), '-'] : []),
      { label: 'Keyboard Shortcuts', action: () => wm.open('settings', { pane: 'keyboard' }) }, { label: 'About LiquidDesktop', action: () => wm.open('about') }] });
    return menus;
  }
  const custom = app.menus ? app.menus(win) : [];
  const has = (t) => custom.some((m) => m.title === t);
  const menus = [{
    title: app.name, bold: true, items: [
      { label: `About ${app.name}`, action: () => shell.aboutApp(app) }, '-',
      app.settings ? { label: 'Settings…', shortcut: '⌘,', action: () => import('../apps/settings/index.js').then((m) => m.openAppSettings(app.settings)) } : null,
      { label: 'System Settings…', shortcut: app.settings ? undefined : '⌘,', action: () => wm.open('settings') }, '-',
      { label: `Hide ${app.name}`, shortcut: '⌘H', disabled: !win, action: () => wm.appWindows(app.id).forEach((w) => w.minimize()) },
      { label: 'Hide Others', shortcut: '⌥⌘H', action: () => wm.hideOthers() }, '-',
      { label: `Quit ${app.name}`, shortcut: '⌘Q', disabled: !win, action: () => wm.quitApp(app.id) },
    ],
  }];
  if (!has('File')) menus.push({ title: 'File', items: [
    { label: 'New Window', shortcut: '⌘N', disabled: !app.builtin && !app.exec, action: () => (app.builtin ? wm.open(win ? app.id : 'files') : api.apps.launch(app.exec, app.terminal)) },
    '-', { label: 'Close Window', shortcut: '⌘W', disabled: !win, action: () => win.close() }] });
  if (!has('Edit')) menus.push({ title: 'Edit', items: editItems() });
  menus.push(...custom.filter((m) => m.title !== 'Window' && m.title !== 'Help'));
  // Android apps (separate windows): a few fixed shapes, like iPhone and iPad apps on a Mac
  const droid = (win?.wmClass || []).find((c) => /^waydroid\./.test(c));
  if (droid && api.android?.resizeApp) {
    const size = (shape) => () => api.android.resizeApp(droid, shape).catch((e) => shell.notify({ app: 'settings', title: 'Android', body: e.message }));
    const zoom = (how) => () => api.android.zoomApp(droid, how).catch((e) => shell.notify({ app: 'settings', title: 'Android', body: e.message }));
    menus.push({ title: 'View', items: [
      { label: 'Back', action: () => api.android.back().catch((e) => shell.notify({ app: 'settings', title: 'Android', body: e.message })) }, '-',
      { label: 'Zoom In', action: zoom('in') },
      { label: 'Zoom Out', action: zoom('out') },
      { label: 'Actual Size', action: zoom('reset') }, '-',
      { label: 'Rotate', action: size('rotate') }, '-',
      { label: 'Phone (Portrait)', action: size('phone') },
      { label: 'Phone (Landscape)', action: size('phone-landscape') }, '-',
      { label: 'Tablet (Portrait)', action: size('tablet') },
      { label: 'Tablet (Landscape)', action: size('tablet-landscape') }, '-',
      { label: 'Large', action: size('large') },
      '-', { label: 'Mission Control', shortcut: 'F3', action: () => wm.mission() }] });
  }
  if (!custom.some((m) => m.title === 'View') && !droid) menus.push({ title: 'View', items: [
    { label: 'Show Desktop', shortcut: 'F11', action: () => wm.toggleDesktop() },
    { label: 'Mission Control', shortcut: 'F3', action: () => wm.mission() },
    { label: 'Apps', shortcut: 'F4', action: () => shell.launchpad() },
    '-', { label: 'Enter Full Screen', disabled: !win, action: () => win.toggleFullscreen() }] });
  menus.push({ title: 'Window', items: windowItems(win) });
  const appHelp = custom.find((m) => m.title === 'Help')?.items || [];
  menus.push({ title: 'Help', items: [...appHelp, ...(appHelp.length ? ['-'] : []),
    { label: 'Keyboard Shortcuts', action: () => wm.open('settings', { pane: 'keyboard' }) },
    { label: 'About LiquidDesktop', action: () => wm.open('about') }] });
  return menus;
}

function systemMenu() {
  return [
    { label: 'About This Computer', action: () => wm.open('about') }, '-',
    { label: 'System Settings…', action: () => wm.open('settings') },
    { label: 'Apps', action: () => shell.launchpad() }, '-',
    { label: 'Force Quit…', shortcut: '⌥⌘⎋', action: () => wm.open('monitor') }, '-',
    { label: 'Sleep', action: () => shell.power('suspend') },
    { label: 'Restart…', action: () => shell.power('restart') },
    { label: 'Shut Down…', action: () => shell.power('shutdown') }, '-',
    { label: 'Lock Screen', shortcut: '⌃⌘Q', action: () => shell.lock() },
    { label: `Log Out ${shell.info?.fullName || ''}…`, shortcut: '⇧⌘Q', action: () => shell.power('logout') },
  ];
}

function openDropdown(item, items) {
  const r = item.getBoundingClientRect();
  item.classList.add('open');
  openTitle = item;
  showMenu(items, r.left, r.bottom + 4, { anchor: item, onClose: () => { item.classList.remove('open'); if (openTitle === item) openTitle = null; } });
}

function bindMenuTitle(item, getItems) {
  item.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (openTitle === item) { closeMenu(); return; }
    openDropdown(item, getItems());
  });
  item.addEventListener('mouseenter', () => {
    if (openTitle && openTitle !== item && openTitle.closest('#menubar')) { closeMenu(); openDropdown(item, getItems()); }
  });
}

function renderAppMenus() {
  appArea.innerHTML = '';
  const win = wm.focused;
  for (const m of appMenus()) {
    const it = h('div.mb-item' + (m.bold ? '.bold' : ''), m.title);
    bindMenuTitle(it, () => {
      // an app's own menu: ask it to bring the menu up to date (enabled items, recent files…) as it opens
      if (m.menuId != null && win) api.appmenu.layout(win.id, m.menuId).then((kids) => {
        const top = globalMenus.get(win.id)?.find((x) => x.id === m.menuId);
        if (top && Array.isArray(kids) && JSON.stringify(kids) !== JSON.stringify(top.children)) { top.children = kids; if (openTitle === it) { closeMenu(); openDropdown(it, m.items()); } }
      }).catch(() => {});
      return typeof m.items === 'function' ? m.items() : m.items;
    });
    appArea.append(it);
  }
}

function renderStatus() {
  const s = status.s;
  // battery
  if (s.battery && s.battery.percent != null && store.get('showBattery') !== false) {
    battEl.hidden = false;
    const p = s.battery.percent;
    battEl.innerHTML = '';
    if (store.get('showBatteryPct')) battEl.append(h('span', `${p}%`));
    // while charging, a lightning bolt sits on the battery (like macOS)
    const bolt = s.battery.charging ? h('span.batt-bolt', { html: '<svg viewBox="0 0 10 14"><path d="M6.2.6L1.2 8h3.3l-1 5.4L8.8 5.8H5.4z"/></svg>' }) : null;
    battEl.append(h('div.batt-icon' + (p <= 15 && !s.battery.charging ? '.low' : '') + (s.battery.charging ? '.charging' : ''), h('i', { style: { width: Math.max(8, p) + '%' } }), bolt));
    battEl.title = s.battery.charging ? `Charging — ${p}%` : `${p}%`;
  } else battEl.hidden = true;
  // network
  const w = s.wifi;
  wifiEl.innerHTML = !w ? sym.globe : w.wired && !w.ssid ? sym.ethernet : w.enabled && w.ssid ? sym.wifi : sym.wifiOff;
  wifiEl.title = w?.ssid || (w?.wired ? 'Ethernet' : 'Not connected');
}

/* ---------------------------------------------- hiding while a window is full screen */
let mbRevealed = false, mbTimer, mbEdge;
// (only a full-screen window on this monitor: one on another monitor hid every monitor's menu bar)
const mbCovered = () => { const w = wm.focused; return !!w && !w.minimized && !!w.fullscreen && onThisScreen(w); };
/**
 * The bar's material: see-through over the wallpaper, frosted when a window touches it so its text stays readable
 * (store 'menubarBackground': 'auto' — that; 'always' — always frosted; 'never' — always see-through).
 * In a session, windows are real X windows, placed in device pixels on the whole screen: they're brought to this
 * screen's CSS pixels first (with display scaling, or on a second monitor, "y ≤ 34" never matched before).
 */
function touchesBar(w) {
  if (w.space !== wm.currentSpace || w.minimized || w.fullscreen) return false;
  const dpr = isSession ? wmScale() : 1;
  const ox = isSession ? screenX || 0 : 0, oy = isSession ? screenY || 0 : 0;
  const x = w.x / dpr - ox, y = w.y / dpr - oy, ww = (w.w || 0) / dpr;
  const barH = bar.offsetHeight || 34;
  // on this screen, and its top within or just under the bar (maximised windows sit a few pixels below it)
  return y <= barH + 10 && y + 40 > 0 && x < innerWidth && x + ww > 0;
}
function applyBackground() {
  if (!bar) return;
  const mode = store.get('menubarBackground') || 'auto';
  bar.classList.toggle('solid', mode === 'always' || (mode === 'auto' && wm.windows.some(touchesBar)));
}
export function menubarHidden() { return !!bar?.classList.contains('autohidden'); }
function applyMenubar() {
  const cov = mbCovered();
  if (!cov) mbRevealed = false;
  bar.classList.toggle('autohidden', cov && !mbRevealed);
  // brought back over a full-screen window: give it a material so it stays readable
  bar.classList.toggle('revealed', cov && mbRevealed);
}
function concealMenubar(delay) {
  clearTimeout(mbTimer);
  mbTimer = setTimeout(() => {
    if (bar.matches(':hover') || document.querySelector('.menu')) return concealMenubar(400);
    mbRevealed = false; applyMenubar();
  }, delay);
}
export function revealMenubar() { mbRevealed = true; applyMenubar(); concealMenubar(1600); }

export function initMenubar() {
  bar = $('#menubar');
  const logoItem = h('div.mb-item.mb-logo', { html: logo() });
  bindMenuTitle(logoItem, systemMenu);
  appArea = h('div', { style: { display: 'flex', gap: '2px' } });
  battEl = h('div.mb-item.mb-batt', { onclick: () => shell.toggleControlCenter('battery') });
  wifiEl = h('div.mb-item', { onclick: () => shell.toggleControlCenter('wifi') });
  const search = h('div.mb-item', { html: sym.search, title: 'Spotlight (Alt+Space)', onclick: () => shell.spotlight() });
  const cc = h('div.mb-item', { html: sym.controls, title: 'Control Center', onclick: (e) => { e.stopPropagation(); shell.toggleControlCenter(); } });
  clockEl = h('div.mb-item', { onclick: () => shell.toggleNotificationCenter() });
  const trayArea = h('div#mb-tray');
  // the right side: the items you chose, in your order (menubaritems.js; right-click › Edit Menu Bar…)
  const own = { tray: trayArea, battery: battEl, wifi: wifiEl, spotlight: search, cc, clock: clockEl };
  const recEl = recordingIndicator();
  statusArea = h('div#mb-status');
  const ctx = { shell };
  const drawItems = () => {
    const kids = [recEl];
    for (const id of menubarOrder()) {
      const def = itemDef(id);
      let el = null;
      try { el = def.own ? own[id] : def.build(ctx, id); } catch (e) { console.error('[menubar]', id, e); }
      if (!el) continue;
      el.dataset.mb = id;
      kids.push(el);
    }
    statusArea.replaceChildren(...kids);
  };
  drawItems();
  store.on('change:menubarItems', () => { if (!editingMenubar()) drawItems(); });
  // editing: items don't do their thing, they move (drag along the bar)
  for (const t of ['click', 'mousedown']) statusArea.addEventListener(t, (e) => {
    if (!editingMenubar()) return;
    const it = e.target.closest('[data-mb]');
    e.stopPropagation(); e.preventDefault();
    if (t === 'mousedown' && it && e.button === 0) dragMenubarItem(it, e, drawItems);
  }, true);
  // the gallery's previews: a copy of one of menubar.js's own items, or a fresh one of the others (kept live)
  const preview = (id) => { const def = itemDef(id); return def.own ? own[id]?.cloneNode(true) : def.build(ctx, id); };
  const openEditor = () => editMenubar(drawItems, preview);
  openEditorRef = openEditor;
  statusArea.addEventListener('mb-edit', openEditor);   // an item's own right-click menu › Edit Menu Bar…
  statusArea.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;   // a background app's own menu
    e.preventDefault();
    showMenu([{ label: 'Edit Menu Bar…', action: openEditor }, { label: 'Menu Bar Settings…', action: () => shell.openSettings('menubar') }], e.clientX, e.clientY + 4);
  });
  if (isSession) S.on('session:editMenubar', openEditor);
  initTray(trayArea);
  bar.append(logoItem, appArea, statusArea);

  // only touch the DOM when the text changes, so the shell doesn't repaint every second
  const tick = () => { const t = fmtClock(); if (clockEl.textContent !== t) clockEl.textContent = t; };
  tick();
  setInterval(tick, 1000);
  renderAppMenus();
  // an app changed its menus (or registered them): read them again
  // (the old ones stay until the new ones arrive, so the menu bar doesn't flicker)
  api.appmenu?.onChanged?.((id) => { if (globalMenus.has(id) || wm.focused?.id === id) { const w = wm.windows.find((x) => x.id === id); if (w) fetchGlobal(w); } });
  bus.on('windows', () => { for (const id of globalMenus.keys()) if (!wm.windows.some((w) => w.id === id)) globalMenus.delete(id); });
  bus.on('focus', renderAppMenus);
  bus.on('focus', applyMenubar);
  bar.addEventListener('mouseenter', () => clearTimeout(mbTimer));
  bar.addEventListener('mouseleave', () => { if (mbRevealed) concealMenubar(500); });
  // in a window: rest the pointer at the top edge to bring the menu bar back (never while the pointer is locked)
  addEventListener('mousemove', (e) => {
    clearTimeout(mbEdge);
    if (!menubarHidden() || document.pointerLockElement || e.clientY > 1) return;
    mbEdge = setTimeout(revealMenubar, 220);
  });
  bus.on('windows', () => {
    renderAppMenus();
    applyMenubar();
    applyBackground();
  });
  store.on('change:menubarBackground', applyBackground);
  addEventListener('resize', applyBackground);
  applyBackground();
  bus.on('status', renderStatus);
  // a dead band around the threshold, so a wallpaper that sits near it doesn't make the text flicker between the two
  bus.on('wallpaper-luma', (l) => bar.classList.toggle('dark-text', bar.classList.contains('dark-text') ? l > 0.6 : l > 0.68));
  store.on('change', (k) => { if (['clock24', 'showSeconds'].includes(k)) tick(); if (k === 'showBatteryPct' || k === 'showBattery') renderStatus(); });
}

/* ---------------------------------------------- system tray (apps running in the background) */
// Left click opens/activates the app, right click shows its menu, middle click is its secondary action.
function initTray(area) {
  if (!api.tray?.list) return;
  const dpr = () => (isSession ? wmScale() : 1);
  const toMenu = (key, list) => list.map((m) => (m.sep ? '-' : {
    label: m.label, disabled: !m.enabled, checked: m.toggle ? m.checked : undefined,
    submenu: m.children?.length ? toMenu(key, m.children) : undefined,
    action: m.children?.length ? undefined : () => api.tray.event(key, m.id).catch(() => {}),
  }));
  const openMenu = async (it, el) => {
    const r = el.getBoundingClientRect();
    if (it.hasMenu) {
      const list = await api.tray.menu(it.key).catch(() => null);
      if (list?.length) { el.classList.add('open'); showMenu(toMenu(it.key, list), r.left, r.bottom + 4, { anchor: el, onClose: () => el.classList.remove('open') }); return; }
    }
    api.tray.contextMenu(it.key, (r.left + r.width / 2) * dpr(), r.bottom * dpr()).catch(() => {});
  };
  const draw = (list) => {
    area.innerHTML = '';
    for (const it of list || []) {
      const el = h('div.mb-item.mb-tray-item' + (it.status === 'NeedsAttention' ? '.attention' : ''), { title: it.tooltip || it.title },
        it.icon ? h('img', { src: it.icon, draggable: false }) : h('span', (it.title || it.id || '?')[0]));
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (it.itemIsMenu) return openMenu(it, el);
        const r = el.getBoundingClientRect();
        api.tray.activate(it.key, (r.left + r.width / 2) * dpr(), r.bottom * dpr(), false).catch(() => openMenu(it, el));
      });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openMenu(it, el); });
      el.addEventListener('auxclick', (e) => { if (e.button === 1) { const r = el.getBoundingClientRect(); api.tray.activate(it.key, r.left * dpr(), r.bottom * dpr(), true).catch(() => {}); } });
      area.append(el);
    }
  };
  api.tray.onItems?.(draw);
  api.tray.list().then(draw).catch(() => {});
}
