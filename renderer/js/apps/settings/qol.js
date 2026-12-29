// Settings for Night Shift (in Displays), trackpad gestures (in Mouse & Trackpad), Focus, and Game Mode.
import { h } from '../../core/util.js';
import { store } from '../../core/store.js';
import { isSession } from '../../core/layer.js';
import { catalog } from '../../core/catalog.js';
import { appIcon } from '../../core/icons.js';
import { focusModes, saveFocusModes, activeFocus, setFocus, FOCUS_ICONS, FOCUS_COLORS, DEFAULT_FOCUS_MODES } from '../../data/focus.js';
import { kelvinOf, scheduleWindow } from '../../shell/nightshift.js';

const time = (m) => { const d = new Date(2000, 0, 1, Math.floor(m / 60), Math.round(m % 60)); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const timeField = (key, dflt, after) => h('input.field', { type: 'time', value: store.get(key) || dflt, style: { height: '26px', width: '110px' }, onchange: (e) => { store.set(key, e.target.value); after?.(); } });

/* ------------------------------------------------------------------ Displays › Night Shift */
export function nightShiftGroups({ row, toggle, select, rerender, liveSlider }) {
  const kind = store.get('nightShiftSchedule') || 'off';
  const w = scheduleWindow();
  const warm = liveSlider(store.get('nightShiftWarmth') ?? 50, (v) => store.set('nightShiftWarmth', v));
  return [
    h('div.group-title', 'Night Shift'),
    h('div.group',
      row('Schedule', select('nightShiftSchedule', [['off', 'Off'], ['sunset', 'Sunset to Sunrise'], ['custom', 'Custom']], () => rerender()),
        kind === 'sunset' ? (store.get('weatherCity')?.lat != null ? `Tonight: ${time(w.from)} to ${time(w.to)}, for ${store.get('weatherCity').name || 'your city in Weather'}.` : 'From 7 PM to 7 AM. Pick your city in Weather for your real sunset and sunrise.') : null),
      kind === 'custom' ? row('From', h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, timeField('nightShiftFrom', '22:00'), h('span.muted', 'to'), timeField('nightShiftTo', '07:00'))) : null,
      row(kind === 'off' ? 'Turn on now' : 'Turn on until the schedule changes', toggle('nightShift'), isSession ? 'Warms the colors of everything on screen, apps and games included.' : 'Warms the colors of the desktop.'),
      row('Color temperature', h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, h('small.muted', 'Less Warm'), warm, h('small.muted', 'More Warm')),
        `About ${kelvinOf(store.get('nightShiftWarmth') ?? 50).toLocaleString()} K`)),
  ];
}

/* ------------------------------------------------------------------ Mouse & Trackpad › More Gestures */
export function gestureGroups({ row, toggle, select }) {
  const f = store.get('gestureFingers') === 4 ? 'four' : 'three';
  return [
    h('div.group-title', 'More Gestures'),
    h('div.group',
      row('Fingers', select('gestureFingers', [[3, 'Three fingers'], [4, 'Four fingers']]), 'Two-finger gestures — scrolling, pinching to zoom — always go to the app.'),
      row('Swipe between desktops', toggle('gestureSpaces'), `Swipe left or right with ${f} fingers`),
      row('Mission Control', toggle('gestureMission'), `Swipe up with ${f} fingers; down to leave it`),
      row('Launchpad', toggle('gestureLaunchpad'), `Pinch with your thumb and ${f} fingers`),
      row('Show Desktop', toggle('gestureDesktop'), `Spread your thumb and ${f} fingers`)),
    isSession ? null : h('p.muted', { style: { fontSize: '11.5px', margin: '6px 10px 0' } }, 'Gestures work in the LiquidDesktop session.'),
  ];
}

/* ------------------------------------------------------------------ Game Mode */
export function gameModePane({ row, toggle, hero }) {
  return [
    hero('gamemode', 'Game Mode', 'When a game is full screen, it gets the most from this computer: the display can follow its frame rate, notifications wait, and the computer runs at full speed.'),
    h('div.group', row('Game Mode', toggle('gameMode'), 'Comes on by itself when a game is full screen and in front, and goes off when you leave it.')),
    h('div.group-title', 'While a game is playing'),
    h('div.group',
      row('Variable refresh rate', toggle('gameModeVrr'), 'The display refreshes when a frame is ready (FreeSync, G-Sync Compatible, VRR), on displays that can.'),
      row('Allow tearing', toggle('gameModeTearing'), 'Games that ask can show each frame at once instead of waiting for the display: less delay, but a visible line when the picture changes fast.'),
      row('Gaming Focus', toggle('gameModeFocus'), 'Notifications wait until you’re done (Settings › Focus › Gaming chooses which apps can still get through).'),
      row('Performance power mode', toggle('gameModePerformance'), 'Switches to Performance (power-profiles-daemon), and back afterwards.')),
    h('p.muted', { style: { fontSize: '11.5px', margin: '6px 10px 0' } }, 'A game counts when it says it’s one (most SDL and Proton games do), when it’s a Steam game, or when its app is in the Games category.'),
  ];
}

/* ------------------------------------------------------------------ Focus */
let openId = null;   // the Focus whose details are open
export function focusPane({ row, hero, rerender, confirmDialog }) {
  const modes = focusModes();
  const on = activeFocus();
  const save = (m) => { saveFocusModes(modes.map((x) => (x.id === m.id ? m : x))); };
  const card = (m) => {
    const open = openId === m.id;
    const ic = h('span.fc-ic', { style: { background: m.color }, html: FOCUS_ICONS[m.icon] || FOCUS_ICONS.moon });
    const sw = h('label.toggle', { onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', checked: on?.id === m.id, onchange: (e) => { setFocus(e.target.checked ? m.id : null); rerender(); } }), h('span'));
    const head = h('div.row.link', { onclick: () => { openId = open ? null : m.id; rerender(); } }, ic,
      h('div.label', h('b', m.name), h('small', [m.schedule?.on ? 'On a schedule' : null, m.withGameMode ? 'With Game Mode' : null, m.allow?.length ? `${m.allow.length} app${m.allow.length === 1 ? '' : 's'} allowed` : 'Silences all notifications'].filter(Boolean).join(' · '))),
      sw);
    if (!open) return h('div.group', head);
    return h('div.group', head, ...details(m, save, rerender, confirmDialog, row));
  };
  const add = () => {
    const id = 'f' + Math.random().toString(36).slice(2, 8);
    saveFocusModes([...modes, { id, name: 'New Focus', icon: 'leaf', color: FOCUS_COLORS[modes.length % FOCUS_COLORS.length], allow: [], schedule: null }]);
    openId = id; rerender();
  };
  return [
    hero('focus', 'Focus', 'Focus holds back notifications so you can concentrate. Alarms and timers always come through. Turn one on in Control Center, the menu bar or Spotlight.'),
    ...modes.map(card),
    h('div', { style: { display: 'flex', gap: '8px', margin: '4px 4px 0' } },
      h('button.btn', { onclick: add }, 'Add Focus…'),
      h('button.btn', { onclick: async () => { if (await confirmDialog('Restore the Focus modes you started with?', 'Your own Focus modes and changes are removed.', 'Restore')) { saveFocusModes(DEFAULT_FOCUS_MODES); openId = null; rerender(); } } }, 'Restore Defaults')),
  ];
}

function details(m, save, rerender, confirmDialog, row) {
  const set = (patch) => { Object.assign(m, patch); save(m); };
  const name = h('input.field', { value: m.name, style: { height: '26px', width: '200px' }, onchange: (e) => { set({ name: e.target.value.trim() || m.name }); rerender(); } });
  const icons = h('div.fc-swatches', ...Object.entries(FOCUS_ICONS).map(([k, svg]) => h('button.fc-swatch' + (m.icon === k ? '.on' : ''), { html: svg, onclick: () => { set({ icon: k }); rerender(); } })));
  const colors = h('div.fc-swatches', ...FOCUS_COLORS.map((c) => h('button.fc-color' + (m.color === c ? '.on' : ''), { style: { background: c }, onclick: () => { set({ color: c }); rerender(); } })));
  // apps allowed to notify
  const allowed = (m.allow || []).map((id) => catalog.find(id) || { id, name: id });
  const pick = h('select.field.square', { style: { height: '26px', minWidth: '180px' }, onchange: (e) => { if (e.target.value) { set({ allow: [...(m.allow || []), e.target.value] }); rerender(); } } },
    h('option', { value: '' }, 'Add an app…'),
    ...catalog.all().filter((a) => !(m.allow || []).includes(a.id)).sort((a, b) => a.name.localeCompare(b.name)).map((a) => h('option', { value: a.id }, a.name)));
  const apps = h('div.fc-apps', ...allowed.map((a) => h('div.fc-app', appIcon(a, 'icon'), h('span', a.name), h('button.fc-x', { title: 'Remove', onclick: () => { set({ allow: m.allow.filter((x) => x !== a.id) }); rerender(); } }, '✕'))), pick);
  // schedule
  const sch = m.schedule || { on: false, days: [1, 2, 3, 4, 5], from: '22:00', to: '07:00' };
  const setS = (patch) => { set({ schedule: { ...sch, ...patch } }); rerender(); };
  const dayNames = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' }));
  const days = h('div.fc-days', ...dayNames.map((d, i) => h('button.fc-day' + (sch.days.includes(i) ? '.on' : ''), { title: new Date(2023, 0, 1 + i).toLocaleDateString([], { weekday: 'long' }),
    onclick: () => setS({ days: sch.days.includes(i) ? sch.days.filter((x) => x !== i) : [...sch.days, i].sort() }) }, d)));
  const tf = (k) => h('input.field', { type: 'time', value: sch[k], style: { height: '26px', width: '110px' }, onchange: (e) => setS({ [k]: e.target.value }) });
  const tog = (checked, fn) => h('label.toggle', h('input', { type: 'checkbox', checked, onchange: (e) => fn(e.target.checked) }), h('span'));
  const custom = !DEFAULT_FOCUS_MODES.some((d) => d.id === m.id);
  return [
    row('Name', name),
    row('Icon', icons),
    row('Color', colors),
    row('Allowed apps', apps, 'Can still notify you'),
    row('Turn on automatically', tog(!!sch.on, (v) => setS({ on: v })), sch.on ? null : 'On a schedule: days and times'),
    sch.on ? row('Days', days) : null,
    sch.on ? row('From', h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, tf('from'), h('span.muted', 'to'), tf('to'))) : null,
    row('Turn on with Game Mode', tog(!!m.withGameMode, (v) => { set({ withGameMode: v }); rerender(); }), 'When a game is full screen (Settings › Game Mode)'),
    custom ? h('div.row', h('div.label'), h('button.btn.danger', { onclick: async () => {
      if (!(await confirmDialog(`Delete the ${m.name} Focus?`, '', 'Delete'))) return;
      if (activeFocus()?.id === m.id) setFocus(null);
      saveFocusModes(focusModes().filter((x) => x.id !== m.id)); openId = null; rerender();
    } }, 'Delete Focus')) : null,
  ].filter(Boolean);
}
