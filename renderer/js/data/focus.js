// Focus modes, like the Mac's: Do Not Disturb, Sleep, Personal, Work, Gaming, and ones you make.
//
// One Focus at most is on. While it is, notifications wait in Notification Center instead of popping up, except from
// the apps (and people's messages, through those apps) the Focus allows, and alarms and timers, which always come
// through. A Focus can turn itself on and off on a schedule (days of the week, from–to; Settings › Focus), and the
// Gaming Focus can come on by itself with Game Mode (main/session/gamemode.js).
//
// In the store: 'focusModes' (the list, editable), 'focusActive' (the id of the one that's on, or null), 'dnd'
// (true while any Focus is on: older code and addons look at that), 'focusBy' (what turned it on: 'manual',
// 'schedule', 'game') and 'focusUntil' (a time it turns off by itself, or 0).
import { store } from '../core/store.js';
import { bus } from '../core/util.js';

const svg = (d, fill = false) => `<svg class="sym" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const FOCUS_ICONS = {
  moon: svg('<path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/>', true),
  bed: svg('<path d="M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.6"/>'),
  person: svg('<circle cx="12" cy="8" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/>'),
  briefcase: svg('<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 12.5h18"/>'),
  gamepad: svg('<path d="M7 8h10a4 4 0 0 1 4 4v1.5a3 3 0 0 1-5.4 1.8L14.5 14h-5l-1.1 1.3A3 3 0 0 1 3 13.5V12a4 4 0 0 1 4-4z"/><path d="M8 10.5v3M6.5 12h3"/><circle cx="15.5" cy="11" r=".8" fill="currentColor"/><circle cx="17" cy="12.8" r=".8" fill="currentColor"/>'),
  book: svg('<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 21H20"/>'),
  leaf: svg('<path d="M5 19c0-8 5-13 15-14-1 10-6 15-14 15M5 19l7-7"/>'),
  heart: svg('<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.3 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>'),
};
export const FOCUS_COLORS = ['#5e5ce6', '#bf5af2', '#ff9f0a', '#30d158', '#0a84ff', '#ff375f', '#64d2ff', '#ac8e68'];

/** The Focus modes there are to start with (store 'focusModes' keeps your changes). */
export const DEFAULT_FOCUS_MODES = [
  { id: 'dnd', name: 'Do Not Disturb', icon: 'moon', color: '#5e5ce6', allow: [], schedule: null },
  { id: 'sleep', name: 'Sleep', icon: 'bed', color: '#64d2ff', allow: ['clock'], schedule: { on: false, days: [0, 1, 2, 3, 4, 5, 6], from: '22:30', to: '07:00' } },
  { id: 'personal', name: 'Personal', icon: 'person', color: '#bf5af2', allow: ['messages', 'phone'], schedule: null },
  { id: 'work', name: 'Work', icon: 'briefcase', color: '#30d158', allow: ['calendar', 'reminders', 'notes'], schedule: { on: false, days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' } },
  { id: 'gaming', name: 'Gaming', icon: 'gamepad', color: '#0a84ff', allow: [], schedule: null, withGameMode: true },
];

export const focusModes = () => { const l = store.get('focusModes'); return Array.isArray(l) && l.length ? l : DEFAULT_FOCUS_MODES; };
export const focusMode = (id) => focusModes().find((m) => m.id === id) || null;

/** The Focus that's on now, or null. (Do Not Disturb if something only set 'dnd'.) */
export function activeFocus() {
  if (!store.get('dnd')) return null;
  return focusMode(store.get('focusActive')) || focusMode('dnd') || focusModes()[0];
}

/** Turn a Focus on (its id) or off (null). `by` says what did it; `until` (a time in ms) turns it off by itself. */
export function setFocus(id, { by = 'manual', until = 0 } = {}) {
  const m = id ? focusMode(id) : null;
  if (id && !m) return;
  store.set('focusActive', m ? m.id : null);
  store.set('focusBy', m ? by : null);
  store.set('focusUntil', m ? until : 0);
  store.set('dnd', !!m);
  bus.emit('focus-changed', m);
}

/** Saves an edited list of Focus modes. */
export function saveFocusModes(list) { store.set('focusModes', list); bus.emit('focus-changed', activeFocus()); }

/** Whether a notification pops up now: no Focus, an app the Focus allows, or something urgent (alarms, timers). */
export function allowsNotification(n) {
  const f = activeFocus();
  if (!f || n.urgent) return true;
  const app = String(n.app || '').toLowerCase();
  return !!app && (f.allow || []).some((a) => String(a).toLowerCase() === app);
}

const minutes = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
/** Is `now` inside a schedule? (An overnight one, 22:30–07:00, counts for the day it starts on.) */
export function inSchedule(s, now = new Date()) {
  if (!s?.on || !s.days?.length) return false;
  const t = now.getHours() * 60 + now.getMinutes(), a = minutes(s.from), b = minutes(s.to);
  const day = now.getDay(), prev = (day + 6) % 7;
  if (a === b) return false;
  if (a < b) return s.days.includes(day) && t >= a && t < b;
  return (s.days.includes(day) && t >= a) || (s.days.includes(prev) && t < b);
}

// Schedules and "until": checked every half minute, by the one page that runs things once per session (the main
// screen's shell, or the testing window). A schedule turns its Focus on as it starts and off as it ends — you can
// still turn it off in between, as on a Mac, and it comes back at the next start.
let ticking = false;
const wasIn = new Map();
export function startFocusSchedules() {
  if (ticking) return;
  ticking = true;
  const tick = () => {
    const until = store.get('focusUntil');
    if (until && Date.now() >= until && store.get('dnd')) setFocus(null);
    for (const m of focusModes()) {
      const inside = inSchedule(m.schedule);
      const before = wasIn.get(m.id);
      wasIn.set(m.id, inside);
      if (before === inside) continue;
      if (inside && (before === false || !store.get('dnd'))) setFocus(m.id, { by: 'schedule' });
      // (only a Focus the schedule turned on goes off with it)
      else if (!inside && before && store.get('focusActive') === m.id && store.get('focusBy') === 'schedule') setFocus(null);
    }
  };
  tick();
  setInterval(tick, 30000);
}

/** The items of a Focus menu (the menu bar's Focus item, Control Center's Focus button): pick one, or turn it off. */
export function focusMenuItems(openSettings) {
  const on = activeFocus();
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + (d.getHours() >= 7 ? 1 : 0)); d.setHours(7, 0, 0, 0); return d.getTime(); };
  return [
    { header: 'Focus' },
    ...focusModes().map((m) => ({ label: m.name, icon: FOCUS_ICONS[m.icon] || FOCUS_ICONS.moon, checked: on?.id === m.id, action: () => setFocus(on?.id === m.id ? null : m.id) })),
    '-',
    { label: `${on ? on.name : 'Do Not Disturb'} for 1 Hour`, action: () => setFocus(on?.id || 'dnd', { until: Date.now() + 3600e3 }) },
    { label: `${on ? on.name : 'Do Not Disturb'} until Tomorrow Morning`, action: () => setFocus(on?.id || 'dnd', { until: tomorrow() }) },
    on ? { label: `Turn Off ${on.name}`, action: () => setFocus(null) } : null,
    openSettings ? '-' : null,
    openSettings ? { label: 'Focus Settings…', action: openSettings } : null,
  ].filter(Boolean);
}
