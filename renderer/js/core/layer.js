// Which part of the desktop this page is. One web app, several layers:
//   full     — everything in one window (npm start, testing)
//   desktop  — wallpaper, widgets and desktop icons (session, bottom of the stack)
//   shell    — menu bar, Dock and popovers (session, top of the stack)
//   app      — a single built-in app in its own real window (session)
//   frame    — the title bar around a native Linux app's window (session)
const q = new URLSearchParams(location.search);
export const layer = q.get('layer') || document.documentElement.dataset.layer || 'full';
export const params = q;
export const isSession = q.get('mode') === 'session';
export const session = window.sys?.session || null;
document.documentElement.dataset.layer = layer;
// drawn without a GPU: solid glass instead of blurred glass (renderer/css/base.css)
if (window.sys?.softwareRendering) document.documentElement.dataset.render = 'software';

/**
 * Where this page's window is on the whole screen. Under Wayland a window isn't told where it is (screenX and
 * screenY are always 0), so in a session the main process tells each desktop and shell page the corner of its
 * monitor (main/session/wm.js, placeLayer); screenX, screenY, screenLeft and screenTop say it again.
 */
export const origin = { x: 0, y: 0 };
if (isSession && session && (layer === 'shell' || layer === 'desktop')) {
  for (const [k, axis] of [['screenX', 'x'], ['screenLeft', 'x'], ['screenY', 'y'], ['screenTop', 'y']]) {
    try { Object.defineProperty(window, k, { configurable: true, get: () => origin[axis] }); } catch { /* left as it is */ }
  }
  session.on('session:origin', (x, y) => { origin.x = x || 0; origin.y = y || 0; });
}
/**
 * The window manager's units per CSS pixel: 1. The compositor works in layout coordinates, which are the CSS pixels
 * of every window whatever the scale of the monitor it's on (a 4K monitor at 200 % is 1920 wide).
 */
export const wmScale = () => 1;

/**
 * Is this window (session geometry) on the monitor this page covers? Each monitor has its own menu bar page; the
 * Dock is on the main one. Outside a session there's one screen: always.
 */
export function onThisScreen(w) {
  if (!isSession || !w || w.x == null) return true;
  const cx = w.x + (w.w || 0) / 2 - (screenX || 0), cy = w.y + (w.h || 0) / 2 - (screenY || 0);
  return cx >= 0 && cx < innerWidth && cy >= 0 && cy < innerHeight;
}
