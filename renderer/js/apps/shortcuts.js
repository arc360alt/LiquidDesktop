// Shortcuts: make your own automations from a list of actions (open apps and links, switch Wi-Fi, Focus, Night
// Shift, run a script, show a notification…), run them with one click, from Spotlight or with a keyboard shortcut.
// The actions and the running are in data/shortcuts.js.
import { h } from '../core/util.js';
import { registerApp } from '../wm/wm.js';
import { sym } from '../core/icons.js';
import { store } from '../core/store.js';
import { bus } from '../core/util.js';
import { catalog } from '../core/catalog.js';
import { showMenu, confirmDialog } from '../shell/menus.js';
import { focusModes } from '../data/focus.js';
import { ACTIONS, SHORTCUT_ICONS, SHORTCUT_COLORS, shortcutsList, saveShortcuts, requestRun, parseHotkey } from '../data/shortcuts.js';

const uid = () => Math.random().toString(36).slice(2, 10);
const CATS = ['Apps', 'Controls', 'Scripting'];

// a few to start from (the gallery offers them while you have none, or under “Starter Shortcuts”)
const STARTERS = [
  { name: 'Wind Down', icon: 'moon', color: '#5e5ce6', actions: [{ type: 'focus', mode: 'sleep' }, { type: 'nightShift', how: 'on' }, { type: 'brightness', level: 30 }] },
  { name: 'Start Work', icon: 'briefcase', color: '#30d158', actions: [{ type: 'focus', mode: 'work' }, { type: 'openApp', app: 'calendar' }, { type: 'openApp', app: 'notes' }] },
  { name: 'Where Am I Online', icon: 'globe', color: '#0a84ff', actions: [{ type: 'getUrl', url: 'https://ifconfig.me/ip' }, { type: 'notify', title: 'Your public IP address', body: '{{input}}' }] },
  { name: 'Search the Clipboard', icon: 'star', color: '#ff9f0a', actions: [{ type: 'paste' }, { type: 'searchWeb', q: '{{input}}' }] },
];

registerApp({
  id: 'shortcuts', name: 'Shortcuts', size: [860, 560], minSize: [600, 400], overlayContent: true, hideTitle: true, className: 'sc-win',
  keywords: ['automation', 'automate', 'workflow', 'macro', 'script'],
  about: 'Your own automations, one click away.',
  async open(win) {
    if (!catalog.native.length) await catalog.load().catch(() => {});
    let editing = null;   // the shortcut being edited (a copy), or null: the gallery
    const main = h('div.sc-main');
    win.body.append(h('div.sc', main));
    const appName = (id) => (id ? catalog.find(id)?.name || id : '');

    const tb = () => {
      win.toolbar.replaceChildren(...[
        editing ? h('div.tb-group', h('button.tb-btn', { html: sym.back, title: 'All Shortcuts', onclick: () => { save(); editing = null; draw(); } })) : null,
        h('div.spacer'),
        editing ? h('div.tb-group', h('button.tb-btn', { html: SHORTCUT_ICONS.play, title: 'Run', onclick: () => { save(); requestRun(editing.id); } })) : null,
        !editing ? h('div.tb-group', h('button.tb-btn', { html: sym.plus, title: 'New Shortcut', onclick: () => edit({ id: uid(), name: 'New Shortcut', icon: 'bolt', color: SHORTCUT_COLORS[shortcutsList().length % SHORTCUT_COLORS.length], actions: [] }) })) : null,
      ].filter(Boolean));
    };
    const edit = (sc) => { editing = JSON.parse(JSON.stringify(sc)); draw(); };
    const save = () => {
      if (!editing) return;
      const list = shortcutsList();
      const i = list.findIndex((s) => s.id === editing.id);
      const next = i >= 0 ? list.map((s, j) => (j === i ? editing : s)) : [...list, editing];
      saveShortcuts(next);
    };

    /* ---------------------------------------------------------------- the gallery */
    function card(sc, starter = false) {
      const c = h('div.sc-card', { style: { '--c': sc.color || '#5e5ce6' }, title: starter ? 'Add this shortcut' : 'Run' },
        h('div.sc-card-top', h('span.sc-card-ic', { html: SHORTCUT_ICONS[sc.icon] || SHORTCUT_ICONS.bolt }),
          starter ? null : h('button.sc-card-more', { html: sym.more || '•••', title: 'Edit', onclick: (e) => { e.stopPropagation(); edit(sc); } })),
        h('div.sc-card-name', sc.name),
        h('small', starter ? 'Starter Shortcut' : `${sc.actions.length} action${sc.actions.length === 1 ? '' : 's'}${sc.hotkey ? ' · ' + sc.hotkey : ''}`));
      c.addEventListener('click', () => {
        if (starter) { saveShortcuts([...shortcutsList(), { ...JSON.parse(JSON.stringify(sc)), id: uid() }]); return draw(); }
        c.classList.add('running'); setTimeout(() => c.classList.remove('running'), 900);
        requestRun(sc.id);
      });
      if (!starter) c.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu([{ label: 'Run', action: () => requestRun(sc.id) }, { label: 'Edit', action: () => edit(sc) },
          { label: 'Duplicate', action: () => { saveShortcuts([...shortcutsList(), { ...JSON.parse(JSON.stringify(sc)), id: uid(), name: sc.name + ' copy', hotkey: '' }]); draw(); } }, '-',
          { label: 'Delete', danger: true, action: async () => { if (await confirmDialog(`Delete “${sc.name}”?`, 'This can’t be undone.', 'Delete')) { saveShortcuts(shortcutsList().filter((s) => s.id !== sc.id)); draw(); } } }], e.clientX, e.clientY);
      });
      return c;
    }
    function gallery() {
      const list = shortcutsList();
      const unused = STARTERS.filter((s) => !list.some((x) => x.name === s.name));
      return [
        h('div.sc-head', h('h1', 'All Shortcuts'), h('small.muted', 'Click a shortcut to run it. Run them from Spotlight too, or give them a keyboard shortcut.')),
        list.length ? h('div.sc-grid', ...list.map((s) => card(s))) : h('div.sc-empty.muted', 'No shortcuts yet. Make one with +, or start from one below.'),
        unused.length ? h('div.sc-sub', 'Starter Shortcuts') : null,
        unused.length ? h('div.sc-grid', ...unused.map((s) => card(s, true))) : null,
      ].filter(Boolean);
    }

    /* ---------------------------------------------------------------- the editor */
    function field(a, f) {
      const set = (v) => { a[f.key] = v; save(); };
      const v = a[f.key];
      if (f.type === 'select') return h('select.field.square', { onchange: (e) => set(e.target.value) }, ...f.options.map(([k, l]) => h('option', { value: k, selected: (v ?? f.options[0][0]) === k }, l)));
      if (f.type === 'number') return h('div.sc-num', h('input.field', { type: 'number', min: f.min, max: f.max, value: v ?? (f.max === 100 ? 50 : 1), oninput: (e) => set(Number(e.target.value)) }), f.suffix ? h('span.muted', f.suffix) : null);
      if (f.type === 'textarea') return h('textarea.field' + (f.mono ? '.mono' : ''), { rows: 3, placeholder: f.placeholder || '', spellcheck: false, value: v || '', oninput: (e) => set(e.target.value) });
      if (f.type === 'focus') return h('select.field.square', { onchange: (e) => set(e.target.value) }, h('option', { value: 'off', selected: !v || v === 'off' }, 'Turn Focus Off'), ...focusModes().map((m) => h('option', { value: m.id, selected: v === m.id }, m.name)));
      if (f.type === 'app') {
        const apps = catalog.all().slice().sort((x, y) => x.name.localeCompare(y.name));
        if (!v && apps[0]) a[f.key] = apps[0].id;
        return h('select.field.square', { onchange: (e) => set(e.target.value) }, ...apps.map((x) => h('option', { value: x.id, selected: (a[f.key] || '') === x.id }, x.name)));
      }
      return h('input.field', { placeholder: f.placeholder || '', spellcheck: false, value: v || '', oninput: (e) => set(e.target.value) });
    }
    function actionCard(a, i, list) {
      const def = ACTIONS[a.type];
      if (!def) return null;
      const move = (d) => { const j = i + d; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; save(); draw(); };
      return h('div.sc-action',
        h('div.sc-action-head', h('span.sc-action-ic', { style: { '--c': editing.color }, html: SHORTCUT_ICONS[def.icon] || SHORTCUT_ICONS.bolt }), h('b', def.name), h('div.spacer'),
          h('button.sc-mini', { html: '↑', title: 'Move up', disabled: i === 0, onclick: () => move(-1) }),
          h('button.sc-mini', { html: '↓', title: 'Move down', disabled: i === list.length - 1, onclick: () => move(1) }),
          h('button.sc-mini', { html: '✕', title: 'Remove', onclick: () => { list.splice(i, 1); save(); draw(); } })),
        def.fields.length ? h('div.sc-fields', ...def.fields.map((f) => h('label.sc-field', f.label ? h('span', f.label) : null, field(a, f)))) : null,
        h('small.muted.sc-sum', def.summary(a, appName)));
    }
    function addMenu(e) {
      const r = e.currentTarget.getBoundingClientRect();
      showMenu(CATS.flatMap((cat, i) => [i ? '-' : null, { header: cat },
        ...Object.entries(ACTIONS).filter(([, d]) => d.cat === cat).map(([type, d]) => ({ label: d.name, icon: SHORTCUT_ICONS[d.icon], action: () => { editing.actions.push({ type }); save(); draw(); } }))]).filter(Boolean),
      r.left, r.bottom + 4);
    }
    function hotkeyField() {
      const b = h('button.btn.sc-hotkey', editing.hotkey || 'Record Shortcut');
      b.addEventListener('click', () => {
        b.textContent = 'Press keys…';
        const onKey = (e) => {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { done(); return; }
          if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey) { editing.hotkey = ''; save(); done(); return; }
          if (['Control', 'Alt', 'Shift', 'Meta', 'Super'].includes(e.key)) return;
          const key = e.code.replace(/^Key|^Digit/, '');
          const hk = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+');
          if (parseHotkey(hk)) { editing.hotkey = hk; save(); }
          done();
        };
        const done = () => { removeEventListener('keydown', onKey, true); draw(); };
        addEventListener('keydown', onKey, true);
      });
      return b;
    }
    function editor() {
      const name = h('input.field.sc-name', { value: editing.name, spellcheck: false, oninput: (e) => { editing.name = e.target.value || 'Shortcut'; save(); } });
      const icons = h('div.sc-swatches', ...Object.entries(SHORTCUT_ICONS).map(([k, svg]) => h('button.sc-swatch' + (editing.icon === k ? '.on' : ''), { html: svg, onclick: () => { editing.icon = k; save(); draw(); } })));
      const colors = h('div.sc-swatches', ...SHORTCUT_COLORS.map((c) => h('button.sc-color' + (editing.color === c ? '.on' : ''), { style: { background: c }, onclick: () => { editing.color = c; save(); draw(); } })));
      return [
        h('div.sc-edit-head', h('span.sc-big-ic', { style: { '--c': editing.color }, html: SHORTCUT_ICONS[editing.icon] || SHORTCUT_ICONS.bolt }), name),
        h('div.sc-edit-cols',
          h('div.sc-actions',
            ...(editing.actions.length ? editing.actions.map((a, i, l) => actionCard(a, i, l)).filter(Boolean) : [h('div.sc-empty.muted', 'Add the first action: what should this shortcut do?')]),
            h('button.btn.sc-add', { onclick: addMenu }, '+ Add Action')),
          h('div.sc-side', h('div.sc-sub', 'Icon'), icons, h('div.sc-sub', 'Color'), colors, h('div.sc-sub', 'Keyboard Shortcut'), hotkeyField(),
            h('small.muted', 'Press keys with Ctrl, Alt or Super. Backspace clears it.'),
            h('div.sc-sub', 'Tip'), h('small.muted', 'Each action gets the result of the one before it. Type {{input}} in a text box to use it there.'))),
      ];
    }

    function draw() { tb(); main.replaceChildren(...(editing ? editor() : gallery())); main.classList.toggle('editing', !!editing); }
    bus.on('shortcuts', () => { if (!editing) draw(); });
    store.on('change:shortcuts', () => { if (!editing) draw(); });
    win.on('close', () => save());
    draw();
  },
});
