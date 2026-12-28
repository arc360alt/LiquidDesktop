// Global menu bar: Linux apps' own menus (File, Edit, View…) shown in LiquidDesktop's menu bar, like on a Mac.
// Apps publish their menu bar over D-Bus and say which window it belongs to:
//   • X11 apps (through Xwayland) tell the "AppMenu registrar" (com.canonical.dbusmenu menus, by X window id).
//     LiquidDesktop is that registrar in its session: Qt / KDE apps, Chromium and Electron apps, GTK 2/3 apps with
//     appmenu-gtk-module do it.
//   • Native Wayland apps tell the compositor (compositor/appmenu.c), which tells the window manager (wm.wlMenus):
//     Qt / KDE apps through KDE's appmenu protocol (a dbusmenu again), GtkApplication windows through gtk_shell1
//     (a GMenuModel: org.gtk.Menus + org.gtk.Actions, read below).
// An app that finds a registrar hides its own menu bar, so this can be turned off (Settings › Menu Bar); apps
// started after that keep their menus in their windows again.
const { ipcMain, webContents, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
let dbus = null;
try { dbus = require('dbus-next'); } catch { dbus = null; }

const REG = 'com.canonical.AppMenu.Registrar', REG_PATH = '/com/canonical/AppMenu/Registrar', MENU = 'com.canonical.dbusmenu';
const menus = new Map();   // X window id → { service, path }
let bus = null, wm = null, owned = false, resolveIcon = () => null;

const cfgDir = () => path.join(process.env.LIQUID_PROFILE || path.join(process.env.XDG_CONFIG_HOME || path.join(require('os').homedir(), '.config'), 'LiquidDesktop'));
// a file, so the session script can see it too (it loads appmenu-gtk-module for GTK apps only when this is on)
const OFF = () => path.join(cfgDir(), 'global-menu-off');
const enabled = () => !fs.existsSync(OFF());

const unwrap = (v) => (v instanceof dbus.Variant ? unwrap(v.value) : v);
const call = (dest, objPath, iface, member, signature = '', body = []) =>
  bus.call(new dbus.Message({ destination: dest, path: objPath, interface: iface, member, signature, body })).then((r) => r?.body || []);
const busCall = (member, signature = '', body = []) => call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', member, signature, body);
const send = (ch, ...a) => { for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send(ch, ...a); };

function windowOf(xid) { return wm?.byXid?.get(xid) || [...(wm?.windows?.values() || [])].find((w) => w.client === xid) || null; }
function changed(xid) {
  const w = windowOf(xid);
  if (w) { wm.changed(w); send('appmenu:changed', w.id); }
}

/* ------------------------------------------------------------------ the registrar */
function makeRegistrar() {
  const { Interface } = dbus.interface;
  class Registrar extends Interface {
    RegisterWindow(windowId, menuPath) {
      const service = this.__sender;
      if (!service) return;
      menus.set(windowId, { service, path: menuPath });
      watch(service);
      this.WindowRegistered(windowId, service, menuPath);
      changed(windowId);
    }
    UnregisterWindow(windowId) { if (menus.delete(windowId)) { this.WindowUnregistered(windowId); changed(windowId); } }
    GetMenuForWindow(windowId) { const m = menus.get(windowId); return m ? [m.service, m.path] : ['', '/']; }
    GetMenus() { return [...menus.entries()].map(([id, m]) => [id, m.service, m.path]); }
    WindowRegistered(id, service, p) { return [id, service, p]; }
    WindowUnregistered(id) { return id; }
  }
  Registrar.configureMembers({
    methods: {
      RegisterWindow: { inSignature: 'uo', outSignature: '' }, UnregisterWindow: { inSignature: 'u', outSignature: '' },
      GetMenuForWindow: { inSignature: 'u', outSignature: 'so' }, GetMenus: { inSignature: '', outSignature: 'a(uso)' },
    },
    signals: { WindowRegistered: { signature: 'uso' }, WindowUnregistered: { signature: 'u' } },
  });
  return new Registrar(REG);
}

// live updates from an app's menu (items added, enabled, checked…)
const watched = new Set();
function watch(service) {
  if (watched.has(service)) return;
  watched.add(service);
  busCall('AddMatch', 's', [`type='signal',sender='${service}',interface='${MENU}'`]).catch(() => {});
}

/** Where a window's menu is: registered with us (X11), or announced through the compositor (Wayland). */
function menuFor(id) {
  const w = wm?.windows?.get(id);
  if (!w || (w.kind !== 'native' && w.kind !== 'csd') || !enabled()) return null;
  if (w.xid && owned && menus.has(w.xid)) return { kind: 'dbusmenu', ...menus.get(w.xid) };
  return wm.wlMenus?.get(w.cid) || null;
}

/* ------------------------------------------------------------------ reading a menu */
const KEY = { Control: '⌃', Shift: '⇧', Alt: '⌥', Super: '⌘', Meta: '⌘' };
const KEYNAME = { Return: '↩', Enter: '↩', Delete: '⌦', BackSpace: '⌫', Backspace: '⌫', Escape: '⎋', Tab: '⇥', Left: '←', Right: '→', Up: '↑', Down: '↓', space: 'Space', plus: '+', minus: '-', equal: '=', comma: ',', period: '.', slash: '/', Page_Up: '⇞', Page_Down: '⇟', Home: '↖', End: '↘' };
function shortcut(sc) {
  const first = Array.isArray(sc) ? sc[0] : null;
  if (!Array.isArray(first) || !first.length) return undefined;
  return first.map((k) => KEY[k] || KEYNAME[k] || (k.length === 1 ? k.toUpperCase() : k)).join('');
}
const iconCache = new Map();
function icon(p) {
  if (p['icon-data']?.length) {
    try { return nativeImage.createFromBuffer(Buffer.from(p['icon-data'])).resize({ width: 16, height: 16 }).toDataURL(); } catch { /* bad image */ }
  }
  const name = p['icon-name'];
  if (!name) return undefined;
  if (!iconCache.has(name)) {
    let url = null;
    const f = resolveIcon(name);
    try { if (f) url = `data:${f.endsWith('.svg') ? 'image/svg+xml' : 'image/png'};base64,${fs.readFileSync(f).toString('base64')}`; } catch { url = null; }
    iconCache.set(name, url);
  }
  return iconCache.get(name) || undefined;
}
function convert(node, depth = 0) {
  const [id, raw, children] = node;
  const p = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [k, unwrap(v)]));
  if (p.visible === false) return null;
  if (p.type === 'separator') return { sep: true };
  const kids = (children || []).map((c) => convert(unwrap(c), depth + 1)).filter(Boolean);
  // trailing / doubled separators make empty-looking gaps
  const tidy = kids.filter((k, i, a) => !(k.sep && (i === 0 || i === a.length - 1 || a[i - 1]?.sep)));
  return {
    id, label: String(p.label ?? '').replace(/_(?!_)/g, '').replace(/__/g, '_'), enabled: p.enabled !== false,
    toggle: p['toggle-type'] || null, checked: p['toggle-state'] === 1, shortcut: shortcut(p.shortcut),
    icon: depth > 1 ? icon(p) : undefined, submenu: p['children-display'] === 'submenu' || tidy.length > 0, children: tidy,
  };
}
async function layout(id, parent = 0) {
  const m = menuFor(id);
  if (!m) return null;
  if (m.kind === 'gtk') return gtkLayout(id, m, parent);
  // a menu about to open fills itself in (Qt and GTK build submenus lazily)
  await call(m.service, m.path, MENU, 'AboutToShow', 'i', [parent]).catch(() => {});
  const [, tree] = await call(m.service, m.path, MENU, 'GetLayout', 'iias', [parent, -1, []]);
  const root = convert(tree);
  return root?.children || [];
}
async function event(id, itemId, kind = 'clicked') {
  const m = menuFor(id);
  if (!m) return false;
  if (m.kind === 'gtk') return gtkActivate(id, m, itemId);
  await call(m.service, m.path, MENU, 'Event', 'isvu', [itemId, kind, new dbus.Variant('s', ''), Math.floor(Date.now() / 1000)]);
  return true;
}

/* ------------------------------------------------------------------ GTK's menu models (Wayland GTK apps) */
// org.gtk.Menus: Start(groups) subscribes to menu groups and returns their menus as (group, menu, items); items are
// dictionaries (label, action, target, accel…) whose ":section" / ":submenu" point at another (group, menu).
// The menu bar is group 0, menu 0. org.gtk.Actions on the window's and the application's object paths (the "win."
// and "app." actions) says which actions are enabled and checked, and runs them.
const GMENUS = 'org.gtk.Menus', GACTIONS = 'org.gtk.Actions';
const gtkItems = new Map();   // window id → Map(item id → { action, target }) from the last layout
const GKEY = { Primary: '⌃', Control: '⌃', Ctrl: '⌃', Shift: '⇧', Alt: '⌥', Super: '⌘', Meta: '⌘' };
function accel(a) {
  if (!a) return undefined;
  const mods = [...a.matchAll(/<(\w+)>/g)].map((x) => GKEY[x[1]] || '').join('');
  const k = a.replace(/<\w+>/g, '');
  return mods + (KEYNAME[k] || (k.length === 1 ? k.toUpperCase() : k));
}
async function describe(bus_, objPath) {
  if (!objPath) return {};
  const [all] = await call(bus_, objPath, GACTIONS, 'DescribeAll').catch(() => [{}]);
  return all || {};
}
async function readGroups(m) {
  const groups = new Map();   // "group/menu" → items
  const asked = new Set();
  let want = [0];
  while (want.length) {
    want.forEach((g) => asked.add(g));
    const [rows] = await call(m.bus, m.menubar, GMENUS, 'Start', 'au', [want]);
    want = [];
    for (const [g, menu, items] of rows || []) {
      const list = (items || []).map((it) => Object.fromEntries(Object.entries(it).map(([k, v]) => [k, k === 'target' ? v : unwrap(v)])));
      groups.set(`${g}/${menu}`, list);
      for (const it of list) for (const ref of [it[':section'], it[':submenu']]) if (ref && !asked.has(ref[0]) && !want.includes(ref[0])) want.push(ref[0]);
    }
  }
  call(m.bus, m.menubar, GMENUS, 'End', 'au', [[...asked]]).catch(() => {});
  return groups;
}
async function gtkTree(id, m) {
  const [groups, win, app] = await Promise.all([readGroups(m), describe(m.bus, m.win), describe(m.bus, m.app)]);
  const actionOf = (name) => {
    const [ns, ...rest] = String(name).split('.');
    const d = ns === 'win' ? win : ns === 'app' ? app : null;
    return d ? d[rest.join('.')] : undefined;   // [enabled, parameter type, [state]]
  };
  const items = new Map();
  let seq = 0;
  // the items of a menu, with its sections flattened into separators
  const build = (key, depth) => {
    const out = [];
    for (const it of groups.get(key) || []) {
      if (it[':section']) {
        const kids = build(it[':section'].join('/'), depth);
        if (kids.length) out.push({ sep: true }, ...kids, { sep: true });
        continue;
      }
      const a = it.action ? actionOf(it.action) : undefined;
      const hidden = it['hidden-when'];
      if (hidden === 'macos-menubar' || (hidden === 'action-missing' && !a) || (hidden === 'action-disabled' && (!a || !a[0]))) continue;
      const nid = ++seq;
      const node = { id: nid, label: String(it.label ?? '').replace(/_(?!_)/g, '').replace(/__/g, '_'), enabled: true, toggle: null, checked: false, shortcut: accel(it.accel) };
      if (it[':submenu']) {
        node.children = tidy(build(it[':submenu'].join('/'), depth + 1));
        node.submenu = true;
      } else {
        node.children = [];
        node.submenu = false;
        node.enabled = !!(a && a[0]);
        const state = a?.[2]?.length ? unwrap(a[2][0]) : undefined;
        const target = it.target === undefined ? undefined : unwrap(it.target);
        if (typeof state === 'boolean' && target === undefined) { node.toggle = 'checkmark'; node.checked = state; }
        else if (state !== undefined && target !== undefined) { node.toggle = 'radio'; node.checked = state === target; }
        items.set(nid, { action: it.action, target: it.target });
      }
      out.push(node);
    }
    return out;
  };
  const tidy = (kids) => kids.filter((k, i, a) => !(k.sep && (i === 0 || i === a.length - 1 || a[i - 1]?.sep)));
  const top = tidy(build('0/0', 0));
  gtkItems.set(id, items);
  return top;
}
const findNode = (list, nid) => {
  for (const n of list) { if (n.id === nid) return n; const f = n.children && findNode(n.children, nid); if (f) return f; }
  return null;
};
async function gtkLayout(id, m, parent) {
  const top = await gtkTree(id, m);
  if (!parent) return top;
  return findNode(top, parent)?.children || [];
}
async function gtkActivate(id, m, itemId) {
  if (!gtkItems.has(id)) await gtkTree(id, m);
  const it = gtkItems.get(id)?.get(itemId);
  if (!it?.action) return false;
  const [ns, ...rest] = it.action.split('.');
  const objPath = ns === 'win' ? m.win : ns === 'app' ? m.app : null;
  if (!objPath) return false;
  // the target keeps its D-Bus type (a Variant), which is what the action's parameter must be
  const param = it.target instanceof dbus.Variant ? [it.target] : [];
  await call(m.bus, objPath, GACTIONS, 'Activate', 'sava{sv}', [rest.join('.'), param, {}]);
  return true;
}

/* ------------------------------------------------------------------ start */
async function own() {
  wm?.setGlobalMenu?.(enabled());
  if (owned || !enabled()) return;
  const r = await bus.requestName(REG, 4 /* DO_NOT_QUEUE */).catch(() => 0);
  if (r !== 1) { console.log('[appmenu] another app menu registrar is running: not taking over'); return; }
  owned = true;
  const reg = makeRegistrar();
  bus.export(REG_PATH, reg);
  bus.on('message', (msg) => { if (msg.member === 'RegisterWindow' && msg.path === REG_PATH) reg.__sender = msg.sender; });
}

async function start() {
  if (!dbus || !process.env.DBUS_SESSION_BUS_ADDRESS) return;
  try { bus = dbus.sessionBus(); } catch { return; }
  bus.on('error', () => {});
  await busCall('AddMatch', 's', ["type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged'"]).catch(() => {});
  bus.on('message', (msg) => {
    if (msg.type !== dbus.MessageType.SIGNAL) return;
    if (msg.member === 'NameOwnerChanged') {
      const [name, , now] = msg.body || [];
      if (now || !name?.startsWith(':')) return;
      for (const [xid, m] of [...menus]) if (m.service === name) { menus.delete(xid); changed(xid); }
      watched.delete(name);
      return;
    }
    if (msg.interface !== MENU || !['LayoutUpdated', 'ItemsPropertiesUpdated'].includes(msg.member)) return;
    // which window's menu changed
    for (const w of wm?.windows?.values() || []) {
      const m = menuFor(w.id);
      if (m && m.kind === 'dbusmenu' && m.service === msg.sender && m.path === msg.path) send('appmenu:changed', w.id);
    }
  });
  await own();
}

/** Called by the window manager's snapshot: does this window have its own menus to show? */
function hasMenu(w) { return !!(w.id != null && menuFor(w.id)); }

function register(opts = {}) {
  wm = opts.wm || null;
  if (opts.resolveIcon) resolveIcon = opts.resolveIcon;
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => { try { return await fn(...a); } catch (err) { return { __error: String(err.message || err) }; } });
  h('appmenu:layout', (id, parent) => layout(id, parent || 0));
  h('appmenu:event', (id, itemId, kind) => event(id, itemId, kind));
  h('appmenu:enabled', () => enabled());
  h('appmenu:setEnabled', async (on) => {
    fs.mkdirSync(cfgDir(), { recursive: true });
    if (on) { fs.rmSync(OFF(), { force: true }); if (bus) await own(); }
    else {
      fs.writeFileSync(OFF(), 'LiquidDesktop: apps keep their menus in their own windows\n');
      if (owned) { await bus.releaseName(REG).catch(() => {}); bus.unexport(REG_PATH); owned = false; }
      wm?.setGlobalMenu?.(false);
    }
    for (const w of wm?.windows?.values() || []) if (w.kind === 'native' || w.kind === 'csd') wm.changed(w);
    return true;
  });
  if (!wm) return;   // testing window: nothing to register for
  wm.hasAppMenu = hasMenu;
  // a Wayland app said where its menu is (or that it's gone)
  wm.on('appmenu', (cid) => {
    const m = wm.wlMenus.get(cid);
    if (m?.kind === 'dbusmenu' && bus) watch(m.service);
    const w = wm.byCid?.get(cid);
    if (w) { gtkItems.delete(w.id); wm.changed(w); send('appmenu:changed', w.id); }
  });
  wm.on('changed', () => { for (const id of gtkItems.keys()) if (!wm.windows.has(id)) gtkItems.delete(id); });
  start().catch((e) => console.error('[appmenu]', e.message));
}

module.exports = { register };
