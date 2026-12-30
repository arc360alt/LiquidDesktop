// Night Shift: its schedule and colour temperature, run once per session (the main screen's shell, or the testing
// window).
//
// Settings › Displays › Night Shift: on now ('nightShift'), on a schedule ('nightShiftSchedule': off, sunset to
// sunrise, or custom from–to) and how warm ('nightShiftWarmth', 0–100: about 5500 K down to 2700 K). Like the Mac's,
// the schedule turns it on as it starts and off as it ends, and you can still turn it off or on in between.
// In the session the compositor makes the colours warmer, for every app (compositor/nightshift.c); in the testing
// window it's the page's own orange overlay (#night-shift).
import { store } from '../core/store.js';
import { isSession, session as S } from '../core/layer.js';

export const kelvinOf = (warmth) => Math.round(5500 - (Math.max(0, Math.min(100, warmth ?? 50)) / 100) * 2800);

// Sunrise and sunset for a place and day (NOAA's simplified solar position equations); minutes after local
// midnight, or null where the sun doesn't rise or set that day.
export function sunTimes(lat, lon, date = new Date()) {
  const rad = Math.PI / 180;
  const start = new Date(date.getFullYear(), 0, 0);
  const day = Math.floor((date - start) / 864e5);
  const g = (2 * Math.PI / 365) * (day - 1);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosH = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl);
  if (cosH > 1 || cosH < -1) return null;
  const ha = Math.acos(cosH) / rad;
  const tz = -date.getTimezoneOffset();
  return { rise: 720 - 4 * (lon + ha) - eqtime + tz, set: 720 - 4 * (lon - ha) - eqtime + tz };
}

const mins = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

/** The schedule's from and to, in minutes after midnight (sunset to sunrise: from the weather's place, or 19:00–07:00). */
export function scheduleWindow(now = new Date()) {
  const kind = store.get('nightShiftSchedule') || 'off';
  if (kind === 'custom') return { from: mins(store.get('nightShiftFrom') || '22:00'), to: mins(store.get('nightShiftTo') || '07:00') };
  if (kind !== 'sunset') return null;
  const city = store.get('weatherCity');
  const sun = city && Number.isFinite(+city.lat) && Number.isFinite(+city.lon) ? sunTimes(+city.lat, +city.lon, now) : null;
  return sun ? { from: Math.round(sun.set), to: Math.round(sun.rise) } : { from: 19 * 60, to: 7 * 60 };
}
const inside = (w, now) => {
  if (!w || w.from === w.to) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return w.from < w.to ? t >= w.from && t < w.to : t >= w.from || t < w.to;
};

function apply() {
  const on = !!store.get('nightShift');
  if (isSession) S?.send('wm:setNightShift', on ? kelvinOf(store.get('nightShiftWarmth')) : 0);
  else {
    const el = document.getElementById('night-shift');
    if (el) el.style.opacity = on ? String(0.45 + (store.get('nightShiftWarmth') ?? 50) / 100 * 0.75) : '';
  }
}

let started = false;
export function startNightShift() {
  if (started) return;
  started = true;
  let was;
  const tick = () => {
    const now = inside(scheduleWindow(), new Date());
    if (was !== undefined && now !== was) store.set('nightShift', now);
    else if (was === undefined && now && !store.get('nightShift')) store.set('nightShift', true);   // logging in after it started
    was = now;
  };
  store.on('change', (k) => {
    if (k === 'nightShift' || k === 'nightShiftWarmth') apply();
    if (k === 'nightShiftSchedule' || k === 'nightShiftFrom' || k === 'nightShiftTo') { was = undefined; tick(); }
  });
  apply();
  tick();
  setInterval(tick, 30000);
}
