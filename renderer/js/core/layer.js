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
 * Is this window (session geometry: screen pixels) on the monitor this page covers? Each monitor has its own menu bar
 * page; the Dock is on the main one. Outside a session there's one screen: always.
 */
export function onThisScreen(w) {
  if (!isSession || !w || w.x == null) return true;
  const dpr = devicePixelRatio || 1;
  const cx = (w.x + (w.w || 0) / 2) / dpr - (screenX || 0), cy = (w.y + (w.h || 0) / 2) / dpr - (screenY || 0);
  return cx >= 0 && cx < innerWidth && cy >= 0 && cy < innerHeight;
}
