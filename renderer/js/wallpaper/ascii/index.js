// Animated ASCII wallpapers on the desktop (the scenes of the asciianimations project — main/apps/asciiwall.js downloads
// them, ./worker.js draws them). Settings (Settings › Wallpaper › Animated):
//   asciiWallpaper  the scene shown ('' = a still wallpaper)
//   asciiLooks      your changes to each scene's look, by scene: { [id]: { palette, charset, word, message, shape… } }
//                   (missing = the scene's own, as on the website, which also keeps them per scene)
//   asciiBackground the color behind the characters (the website's Background)
//   asciiPlay       when it moves: 'always' | 'visible' (only while the desktop can be seen) | 'never' (a still frame)
//   asciiBattery    pause on battery power (default on)
//   asciiFps        frames a second (default 30)
//   asciiVignette, asciiScanlines   the website's two overlays
// Everything that isn't needed stops: no window covering the desktop being redrawn, nothing while the screen is
// locked, and the worker itself is gone when you choose a still wallpaper.
import { store } from '../../core/store.js';
import { bus } from '../../core/util.js';
import { api } from '../../core/sys.js';
import { wm } from '../../wm/wm.js';
import { layer, isSession, session as S } from '../../core/layer.js';

let worker = null, canvas = null, base = null, shown = null, locked = false, onBattery = false, battTimer = 0, observer = null;
let wantPlaying = null;

export const asciiOn = () => !!store.get('asciiWallpaper');
/** (for testing) whether it's playing right now */
export const asciiPlaying = () => !!worker && wantPlaying === true;
const display = () => ({ fps: store.get('asciiFps') || 30, vignette: store.get('asciiVignette') !== false, scanlines: !!store.get('asciiScanlines'), background: store.get('asciiBackground') || '#02040a' });
/** Your changes to a scene's look. */
export const lookOf = (id = store.get('asciiWallpaper')) => (store.get('asciiLooks') || {})[id] || {};

/** Show (or stop) the animated wallpaper to match the settings. Desktop layer (and the all-in-one window) only. */
export async function applyAscii() {
  if (layer !== 'desktop' && layer !== 'full') return;
  const id = store.get('asciiWallpaper');
  if (!id) return stop();
  let st = await api.ascii?.status().catch(() => null);
  if (!st?.url) st = await api.ascii?.sync({}).catch(() => null);
  if (!st?.url) return stop();   // never downloaded and offline: the still wallpaper stays
  if (worker && base === st.url) {
    if (shown !== id) { shown = id; worker.postMessage({ type: 'scene', sceneId: id, look: lookOf() }); }
    worker.postMessage({ type: 'look', look: lookOf() });
    worker.postMessage({ type: 'display', display: display() });
    policy();
    return;
  }
  stop();
  start(st.url, id);
}

function start(url, id) {
  base = url; shown = id;
  canvas = document.createElement('canvas');
  canvas.id = 'ascii-wall';
  const anchor = document.getElementById('wallpaper-next') || document.getElementById('wallpaper');
  anchor?.after(canvas);
  const off = canvas.transferControlToOffscreen();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { canvas?.classList.add('on'); policy(true); }
    else if (m.type === 'luma') { const v = Math.round(m.value * 20) / 20; if (store.get('asciiLuma') !== v) store.set('asciiLuma', v); bus.emit('wallpaper-luma', v); }
    else if (m.type === 'error') console.warn('[ascii wallpaper]', m.message);
  };
  worker.onerror = (e) => console.warn('[ascii wallpaper] worker:', e.message);
  worker.postMessage({ type: 'init', base: url, canvas: off, sceneId: id, look: lookOf(), display: display(), w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1, playing: false }, [off]);
  observer = () => worker?.postMessage({ type: 'resize', w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 });
  addEventListener('resize', observer);
  // pause on battery: ask now and then (only while an animated wallpaper is on)
  const batt = async () => { const s = await api.sys.status?.().catch(() => null); const b = s?.battery; const was = onBattery; onBattery = !!b && b.percent != null && !b.charging && b.status !== 'Full' && b.status !== 'Not charging'; if (was !== onBattery) policy(); };
  batt(); battTimer = setInterval(batt, 60_000);
}
function stop() {
  if (!worker && !canvas) return;
  worker?.terminate(); worker = null;
  const c = canvas; canvas = null;
  if (c) { c.classList.remove('on'); setTimeout(() => c.remove(), 600); }
  if (observer) removeEventListener('resize', observer);
  clearInterval(battTimer);
  base = null; shown = null; wantPlaying = null;
}

// Is the desktop covered? A window on this Space filling (nearly) the whole screen, maximised or full screen.
function covered() {
  const dpr = isSession ? devicePixelRatio || 1 : 1;
  const sw = innerWidth * dpr, sh = innerHeight * dpr;
  // (in a session, windows are placed on the whole screen area: only ones on this monitor count)
  const ox = isSession ? (screenX || 0) * dpr : 0, oy = isSession ? (screenY || 0) * dpr : 0;
  const here = (w) => { const cx = (w.x || 0) + (w.w || 0) / 2, cy = (w.y || 0) + (w.h || 0) / 2; return cx >= ox && cx < ox + sw && cy >= oy && cy < oy + sh; };
  return wm.windows.some((w) => w.space === wm.currentSpace && !w.minimized && w.visible !== false && here(w)
    && (w.fullscreen || w.maximized || ((w.w || 0) * (w.h || 0)) / (sw * sh) > 0.85));
}
/** Play or pause, by the settings and what's going on. */
function policy(force) {
  if (!worker) return;
  const mode = store.get('asciiPlay') || 'visible';
  const play = mode !== 'never' && !locked && document.visibilityState !== 'hidden'
    && !(store.get('asciiBattery') !== false && onBattery) && !(mode === 'visible' && covered());
  if (play === wantPlaying && !force) return;
  wantPlaying = play;
  worker.postMessage({ type: 'play', playing: play });
}

export function initAscii() {
  if (layer !== 'desktop' && layer !== 'full') return;
  bus.on('windows', () => policy());
  document.addEventListener('visibilitychange', () => policy());
  S?.on?.('session:locked', (on) => { locked = !!on; policy(); });
  store.on('change', (k) => {
    if (k === 'asciiWallpaper' || k === 'asciiLooks' || k === 'asciiFps' || k === 'asciiVignette' || k === 'asciiScanlines' || k === 'asciiBackground') applyAscii();
    if (k === 'asciiPlay' || k === 'asciiBattery') policy();
    if (k === 'locked') { locked = !!store.get('locked'); policy(); }
  });
  // a newer version of the project: load it
  api.ascii?.onUpdated?.(() => { if (asciiOn()) { stop(); applyAscii(); } });
  applyAscii();
}
