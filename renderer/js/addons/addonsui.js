// Addons in the desktop's own pages (main/addons/addons.js runs them): the menu bar item and desktop widget each one can
// show, their clicks sent back to it, its notifications — and, in the main shell page, the settings it may read or
// change. Everything an addon shows is plain text and numbers (main/addons/addons.js cleans it): never markup here.
import { h, bus } from '../core/util.js';
import { store, defaults } from '../core/store.js';
import { api } from '../core/sys.js';
import { layer, params } from '../core/layer.js';
import { showMenu } from '../shell/menus.js';
import { ITEMS, menubarOrder, withItem } from '../shell/menubaritems.js';
import { WIDGETS } from '../widgets/widgets.js';

const ui = new Map();   // addon id → { name, menubar, widget }
const PUZZLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M10 4.5a2 2 0 1 1 4 0V6h4a1 1 0 0 1 1 1v4h-1.5a2 2 0 1 0 0 4H19v4a1 1 0 0 1-1 1h-4v-1.5a2 2 0 1 0-4 0V20H6a1 1 0 0 1-1-1v-4h1.5a2 2 0 1 0 0-4H5V7a1 1 0 0 1 1-1h4z"/></svg>';
export const ADDON_ICON = PUZZLE;
const send = (id, type, data) => api.addons?.event(id, type, data).catch(() => {});

/* ------------------------------------------------------------------ menu bar item */
function menubarItem(id) {
  return { name: () => ui.get(id)?.name || 'Addon', icon: PUZZLE, cat: 'addons', about: 'Shown by an addon',
    build: () => {
      const el = h('div.mb-item.mb-addon');
      let closeOpen = null;
      const draw = () => {
        const m = ui.get(id)?.menubar;
        el.hidden = !m;
        if (!m) return;
        el.replaceChildren(...(m.icon !== 'none' ? [h('span', { html: PUZZLE })] : []), ...(m.text ? [h('small', m.text)] : []));
        el.title = m.tooltip || ui.get(id)?.name || '';
      };
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const m = ui.get(id)?.menubar;
        if (!m) return;
        if (closeOpen) { closeOpen(); return; }
        if (!m.menu.length) { send(id, 'menubar:click', {}); return; }
        const r = el.getBoundingClientRect();
        closeOpen = showMenu(m.menu.map((it) => (it === '-' ? '-' : { label: it.label, checked: it.checked, disabled: it.disabled, action: () => send(id, 'menu:select', { id: it.id }) })),
          r.left, r.bottom + 4, { anchor: el, onClose: () => { closeOpen = null; } });
      });
      const off = bus.on('addon-ui:' + id, () => { if (!el.isConnected && el.dataset.built) return off(); el.dataset.built = '1'; draw(); });
      draw();
      return el;
    } };
}

/* ------------------------------------------------------------------ desktop widget */
function widgetDef(id) {
  const size = ui.get(id)?.widget?.size || 's';
  return { name: ui.get(id)?.name || 'Addon', cat: 'addons', size,
    build: (el) => {
      const pad = h('div.w-pad.w-addon');
      el.append(pad);
      const draw = () => {
        const w = ui.get(id)?.widget;
        if (!w) { pad.replaceChildren(h('div.w-addon-none', h('span', { html: PUZZLE }), h('small', `${ui.get(id)?.name || 'This addon'} isn’t running`))); return; }
        const parts = [h('div.w-addon-head', h('span.w-addon-ic', { html: PUZZLE }), h('b', w.title || ui.get(id)?.name || ''))];
        if (w.big) parts.push(h('div.w-addon-big', w.big));
        if (w.gauge) {
          const f = Math.max(0, Math.min(1, w.gauge.value / w.gauge.max));
          parts.push(h('div.w-addon-gauge', h('i', { style: { width: (f * 100).toFixed(1) + '%' } })), w.gauge.label ? h('small.w-addon-gl', w.gauge.label) : null);
        }
        if (w.text) parts.push(h('div.w-addon-text', w.text));
        if (w.rows.length) parts.push(h('div.w-addon-rows', ...w.rows.map(([a, b]) => h('div', h('span', a), h('b', b)))));
        if (w.buttons.length) parts.push(h('div.w-addon-btns', ...w.buttons.map((b) => h('button', { onclick: (e) => { e.stopPropagation(); send(id, 'widget:button', { id: b.id }); } }, b.label))));
        pad.replaceChildren(...parts.filter(Boolean));
      };
      el.addEventListener('click', () => send(id, 'widget:click', {}));
      const off = bus.on('addon-ui:' + id, () => { if (!el.isConnected && pad.dataset.built) return off(); pad.dataset.built = '1'; draw(); });
      draw();
    } };
}

/* ------------------------------------------------------------------ keeping in step */
function apply(id, state) {
  const had = ui.has(id), hadWidget = !!ui.get(id)?.widget, hadBar = !!ui.get(id)?.menubar;
  if (state) ui.set(id, state); else ui.delete(id);
  const key = 'addon:' + id;
  if (state?.menubar) ITEMS[key] = { ...menubarItem(id), name: state.name };
  if (state?.widget) WIDGETS[key] = widgetDef(id);
  // an addon's first menu bar item goes into the menu bar by itself (once; remove it like any other item)
  if (state?.menubar && !hadBar && layer !== 'app') {
    const done = store.get('addonsBarAdded') || [];
    if (!done.includes(id) && isMain()) {
      store.set('addonsBarAdded', [...done, id]);
      if (!menubarOrder().includes(key)) store.set('menubarItems', withItem(menubarOrder(), key));
    }
  }
  // new or gone: the menu bar and the widgets are drawn again; otherwise the item updates itself
  if (!had || !state || (!hadBar && state?.menubar) || (!hadWidget && state?.widget)) {
    store.emit('change:menubarItems'); store.emit('change', 'widgets');
  }
  bus.emit('addon-ui:' + id);
}
// the page that answers for the desktop: the main monitor's shell (or the testing window)
const isMain = () => (layer === 'shell' && !params.get('secondary')) || layer === 'full';

// settings an addon may read and change: only LiquidDesktop's own, of the right kind; what it changed is put back
// when it's removed (store 'addonChanges' never shown; kept in localStorage directly so it isn't a "setting")
const CHANGES = 'liquid.addonChanges';
const changes = () => { try { return JSON.parse(localStorage.getItem(CHANGES) || '{}'); } catch { return {}; } };
function answer(req) {
  if (req.op === 'settings.get') {
    if (!(req.key in defaults)) throw new Error(`There's no setting "${req.key}"`);
    return store.get(req.key);
  }
  if (req.op === 'settings.set') {
    if (!(req.key in defaults)) throw new Error(`There's no setting "${req.key}"`);
    const d = defaults[req.key], v = req.value;
    if (d !== null && v !== null && (typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d))) throw new Error(`"${req.key}" needs a ${Array.isArray(d) ? 'list' : typeof d}`);
    const all = changes(), mine = all[req.id] || {};
    if (!(req.key in mine)) { mine[req.key] = store.get(req.key) ?? null; all[req.id] = mine; localStorage.setItem(CHANGES, JSON.stringify(all)); }
    store.set(req.key, v);
    return true;
  }
  if (req.op === 'restoreSettings') {
    const all = changes(), mine = all[req.id] || {};
    for (const [k, v] of Object.entries(mine)) if (k in defaults) store.set(k, v);
    delete all[req.id]; localStorage.setItem(CHANGES, JSON.stringify(all));
    return true;
  }
  throw new Error('Unknown request');
}

export async function initAddonsUi() {
  if (!api.addons || layer === 'app') return;
  api.addons.onUi((id, state) => apply(id, state));
  api.addons.onChanged?.(() => bus.emit('addons'));
  if (isMain()) {
    api.addons.hello();
    api.addons.onReq((req) => { let r; try { r = { value: answer(req) }; } catch (e) { r = { error: e.message }; } api.addons.reply(req.id, r); });
    api.addons.onNotify(async (n) => { const { shell } = await import('../shell/shell.js'); shell.notify({ app: 'addons', title: n.title, body: n.body ? `${n.body}\n— ${n.app}` : n.app }); });
  }
  try { const all = await api.addons.ui(); for (const [id, state] of Object.entries(all || {})) apply(id, state); } catch { /* none yet */ }
}
