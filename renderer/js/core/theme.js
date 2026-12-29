// Appearance: light/dark, accent, glass material, refraction lenses, wallpaper, Night Shift.
import { store } from './store.js';
import { rgb, bus, $ } from './util.js';
import { wallpaperUrl } from '../wallpaper/wallpapers.js';
import { layer, isSession } from './layer.js';

const root = document.documentElement;
// How bright the wallpaper is, for glass that sits right on it (desktop widgets): over a dark wallpaper light glass
// turns a muddy grey with dark text on it, so there it turns dark, as Control Center does. (Kept here, and not
// where it's used, because the first report can come before the desktop has started listening.)
bus.on('wallpaper-luma', (l) => root.classList.toggle('wall-dark', root.classList.contains('wall-dark') ? l < 0.45 : l < 0.38));
export const theme = { dark: false };

export function isNightTime(d = new Date()) { const h = d.getHours(); return h < 7 || h >= 19; }

function computeDark() {
  const t = store.get('theme');
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return isNightTime();
}

let sentDark = null;
export function applyTheme() {
  const dark = computeDark();
  const changed = dark !== theme.dark;
  theme.dark = dark;
  // Linux apps' "Automatic" GTK/Qt theme follows light/dark (main/session/appthemes.js); one layer reports it
  if (layer === 'shell' && sentDark !== dark && window.sys?.apptheme?.dark) { sentDark = dark; window.sys.apptheme.dark(dark); }
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.glass = store.get('glass');
  root.dataset.refraction = String(store.get('refraction'));
  root.dataset.reduceTransparency = String(store.get('reduceTransparency'));
  applyGlassTransparency();
  // Accessibility: Reduce motion (no sliding and zooming), Increase contrast (darker edges, more solid surfaces)
  root.dataset.reduceMotion = String(!!store.get('reduceMotion'));
  root.dataset.increaseContrast = String(!!store.get('increaseContrast'));
  root.dataset.iconStyle = store.get('iconStyle');
  const a = store.get('accent');
  root.style.setProperty('--accent', a);
  root.style.setProperty('--accent-rgb', rgb(a));
  // for tinting Linux app icons: sepia lands at ~38° hue, rotate from there to the accent's hue
  const [hh, ss] = hueSat(a);
  root.style.setProperty('--accent-shift', Math.round(hh - 38) + 'deg');
  root.style.setProperty('--accent-sat', ss < 0.15 ? '0' : (2.5 + ss * 3).toFixed(2));
  // (in the session the compositor warms the whole screen instead: shell/nightshift.js)
  $('#night-shift')?.classList.toggle('on', !!store.get('nightShift') && !isSession);
  applyCursors();
  if (changed) bus.emit('theme', dark);
  applyWallpaper();
}

// Settings › Appearance › Glass transparency and Window transparency: the middle is each surface's own glass;
// left of it every surface moves towards solid, right of it towards clear (never all the way: the blur still has
// to carry the text). base.css turns --tint-up / --tint-dn into each material's opacity.
export function applyGlassTransparency() {
  for (const [key, pre] of [['glassTransparency', '--tint'], ['windowTransparency', '--wtint']]) {
    const t = Math.max(0, Math.min(100, Number(store.get(key) ?? 50)));
    root.style.setProperty(pre + '-up', t < 50 ? (((50 - t) / 50) * 0.9).toFixed(3) : '0');
    root.style.setProperty(pre + '-dn', t > 50 ? (((t - 50) / 50) * 0.8).toFixed(3) : '0');
  }
}

/* ------------------------------------------------------------------ wallpaper */
let currentWall = '';
export function wallpaperFor(w = innerWidth, h = innerHeight) {
  const custom = store.get('customWallpaper');
  if (custom) return custom;
  const night = store.get('dynamicWallpaper') ? theme.dark : false;
  const dpr = Math.min(2, devicePixelRatio || 1);
  return wallpaperUrl(store.get('wallpaper'), Math.round(w * dpr), Math.round(h * dpr), night);
}

export function applyWallpaper() {
  if (layer === 'shell') {
    // the shell has no wallpaper of its own; it only needs to know how bright the top of it is
    if (store.get('asciiWallpaper')) { currentWall = ''; bus.emit('wallpaper-luma', store.get('asciiLuma') ?? 0.1); return; }
    const small = wallpaperFor(320, 200);
    if (small !== currentWall) { currentWall = small; measureWallpaper(small); }
    return;
  }
  if (layer !== 'full' && layer !== 'desktop') return;
  const url = wallpaperFor();
  if (url === currentWall) return;
  const first = !currentWall;
  currentWall = url;
  const wp = $('#wallpaper'), next = $('#wallpaper-next');
  const css = `url("${url.startsWith('data:') ? url : url.replace(/"/g, '%22')}")`;
  if (first || !next) { wp.style.backgroundImage = css; }
  else {
    next.style.backgroundImage = css;
    next.style.opacity = '1';
    setTimeout(() => { wp.style.backgroundImage = css; next.style.transition = 'none'; next.style.opacity = '0'; requestAnimationFrame(() => (next.style.transition = '')); }, 950);
  }
  if (!store.get('asciiWallpaper')) measureWallpaper(url);   // (an animated one reports its own brightness)
  bus.emit('wallpaper', url);
}

// Menu bar text color follows the brightness of the top of the wallpaper, like macOS 26.
function measureWallpaper(url) {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 8;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, img.width, img.height * 0.05, 0, 0, 64, 8);
    let d; try { d = x.getImageData(0, 0, 64, 8).data; } catch { return; }
    let l = 0;
    for (let i = 0; i < d.length; i += 4) l += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    l /= d.length / 4;
    bus.emit('wallpaper-luma', l / 255);
  };
  img.src = url;
}

/* ------------------------------------------------------------------ refraction lenses */
// Each glass surface with .lens gets its own SVG displacement map sized to it, so the edges of the
// glass bend what's behind them. Maps are rebuilt (cheaply, at half resolution) when the element resizes.
const NS = 'http://www.w3.org/2000/svg';
let defs = null, lensSeq = 0;
function ensureDefs() {
  if (defs) return defs;
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('width', '0'); s.setAttribute('height', '0');
  s.style.position = 'absolute';
  defs = document.createElementNS(NS, 'defs');
  s.append(defs);
  document.body.append(s);
  return defs;
}

function lensMap(w, h, radius, edge, res = 0.5) {
  const sw = Math.max(2, Math.ceil(w * res)), sh = Math.max(2, Math.ceil(h * res));
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d');
  const img = x.createImageData(sw, sh), d = img.data;
  const r = Math.min(radius, w / 2, h / 2), hw = w / 2, hh = h / 2;
  for (let j = 0; j < sh; j++) {
    for (let i = 0; i < sw; i++) {
      const px = (i + 0.5) * (w / sw) - hw, py = (j + 0.5) * (h / sh) - hh;
      const qx = Math.abs(px) - (hw - r), qy = Math.abs(py) - (hh - r);
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
      const dist = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;     // signed distance, <0 inside
      const t = Math.min(1, Math.max(0, -dist / edge));
      const s = (1 - t) * (1 - t);
      let nx, ny;
      if (ox > 0 || oy > 0) { const l = Math.hypot(ox, oy) || 1; nx = Math.sign(px) * ox / l; ny = Math.sign(py) * oy / l; }
      else if (qx > qy) { nx = Math.sign(px); ny = 0; } else { nx = 0; ny = Math.sign(py); }
      const k = (j * sw + i) * 4;
      d[k] = 128 - nx * s * 127; d[k + 1] = 128 - ny * s * 127; d[k + 2] = 128; d[k + 3] = 255;
    }
  }
  x.putImageData(img, 0, 0);
  return c.toDataURL();
}

// An SVG filter that bends what's behind an element through a lens (its map: feImage, set by the caller).
function lensFilter(id, strength) {
  const f = document.createElementNS(NS, 'filter');
  f.id = id;
  f.setAttribute('filterUnits', 'userSpaceOnUse');
  f.setAttribute('color-interpolation-filters', 'sRGB');
  const im = document.createElementNS(NS, 'feImage');
  im.setAttribute('preserveAspectRatio', 'none'); im.setAttribute('result', 'map');
  // each colour bent a little differently (red least, blue most), like real glass: the chromatic fringe at the edge.
  // Three displacements, each keeping one channel, put back together with lighten (each has only its own channel,
  // so that's the three side by side). (Each used to keep a third of the alpha and be added up: that's
  // premultiplied, so every channel came out a third as bright — the glass looked dark.)
  const node = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const parts = [['r', 0.92, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['g', 1, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['b', 1.1, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0']];
  f.append(im);
  for (const [c, k, m] of parts) {
    f.append(node('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: String(strength * k), xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' + c }));
    f.append(node('feColorMatrix', { in: 'd' + c, type: 'matrix', values: m, result: c }));
  }
  f.append(node('feBlend', { in: 'r', in2: 'g', mode: 'lighten', result: 'rg' }));
  f.append(node('feBlend', { in: 'rg', in2: 'b', mode: 'lighten' }));
  ensureDefs().append(f);
  return { f, im };
}

// The knobs of toggles and sliders turn into a drop of glass while they're held (base.css: --lens-toggle,
// --lens-slider, --lens-round): one lens per knob shape, the whole knob curved like a drop, so the track under it
// is magnified and bent toward its rim. Sizes are the knobs' own (base.css, shell.css), before they swell.
function knobLenses() {
  if (document.getElementById('lg-knob-slider')) return;
  for (const [id, w, h, strength] of [['lg-knob-toggle', 26, 18, 9], ['lg-knob-slider', 34, 22, 11], ['lg-knob-round', 22, 22, 10]]) {
    const { f, im } = lensFilter(id, strength);
    for (const n of [f, im]) { n.setAttribute('x', '0'); n.setAttribute('y', '0'); n.setAttribute('width', w); n.setAttribute('height', h); }
    im.setAttribute('href', lensMap(w, h, Math.min(w, h) / 2, Math.min(w, h) / 2, 2));
  }
}

// A toggle that was clicked (not held) still shows its knob as glass for the moment it slides across.
function flickToggles() {
  document.addEventListener('change', (e) => {
    const t = e.target?.closest?.('.toggle');
    if (!t || store.get('reduceMotion')) return;
    t.classList.add('flick');
    clearTimeout(t._flick);
    t._flick = setTimeout(() => t.classList.remove('flick'), 300);
  }, true);
}

export function attachLens(el, { strength = 40, edge = 22, blur = null } = {}) {
  // in the session's shell layer the compositor blurs what's behind the glass, so there is nothing to bend
  if (!store.get('refraction') || layer === 'shell' || layer === 'frame') return;
  const id = 'lens-' + ++lensSeq;
  const { f, im } = lensFilter(id, strength);
  let lastKey = '', pending = false;
  const update = () => {
    pending = false;
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (!w || !h) return;
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const key = `${w}x${h}x${radius}`;
    if (key === lastKey) return;
    lastKey = key;
    for (const n of [f, im]) { n.setAttribute('x', '0'); n.setAttribute('y', '0'); n.setAttribute('width', w); n.setAttribute('height', h); }
    im.setAttribute('href', lensMap(w, h, radius, edge));
    const b = blur || 'var(--glass-blur)';
    // blur first, then bend the frosted image: with the lens first, Chromium dropped the blur behind it altogether
    // (the backdrop came through sharp, only tinted)
    el.style.backdropFilter = `blur(${b}) url(#${id}) saturate(var(--glass-sat))`;
  };
  const ro = new ResizeObserver(() => { if (!pending) { pending = true; requestAnimationFrame(update); } });
  ro.observe(el);
  update();
  const off = store.on('change:refraction', (on) => { if (!on) { el.style.backdropFilter = ''; } else { lastKey = ''; update(); } });
  lenses.add({ el, cleanup: () => { ro.disconnect(); off(); f.remove(); } });
  watchLenses();
}

// One shared observer detaches lenses whose element has left the DOM.
const lenses = new Set();
let lensObserver = null, sweepQueued = false;
function watchLenses() {
  if (lensObserver) return;
  lensObserver = new MutationObserver(() => {
    if (sweepQueued) return;
    sweepQueued = true;
    requestAnimationFrame(() => {
      sweepQueued = false;
      for (const l of lenses) if (!l.el.isConnected) { l.cleanup(); lenses.delete(l); }
    });
  });
  lensObserver.observe(document.body, { childList: true, subtree: true });
}

export function initTheme() {
  knobLenses();
  flickToggles();
  applyTheme();
  // animated ASCII wallpapers (asciiwall/): drawn on the desktop; the menu bar follows how bright they are
  if (layer === 'desktop' || layer === 'full') import('../wallpaper/ascii/index.js').then((m) => m.initAscii());
  store.on('change', (k) => { if ((k === 'asciiLuma' || k === 'asciiWallpaper') && store.get('asciiWallpaper')) bus.emit('wallpaper-luma', store.get('asciiLuma') ?? 0.1); });
  store.on('change', (k) => {
    if (['theme', 'accent', 'glass', 'refraction', 'reduceTransparency', 'reduceMotion', 'increaseContrast', 'iconStyle', 'nightShift', 'wallpaper', 'customWallpaper', 'dynamicWallpaper', 'asciiWallpaper'].includes(k)) applyTheme();
    if (k === 'glassTransparency' || k === 'windowTransparency') applyGlassTransparency();   // (not all of applyTheme: it follows the slider as it moves)
    if (k === 'cursorTheme' || k === 'cursorSize') applyCursors();
    if (['iconStyle', 'accent', 'uniformIcons'].includes(k)) bus.emit('icons-changed');
  });
  setInterval(applyTheme, 60_000);
  switchToBundledCursors();
  biggerDefaultCursor();
  let t;
  addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { currentWall = ''; applyWallpaper(); }, 300); });
}

function hueSat(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l = (max + min) / 2;
  return [(h * 60 + 360) % 360, d ? d / (1 - Math.abs(2 * l - 1)) : 0];
}

/* ------------------------------------------------------------------ cursor theme (Settings › Mouse) */
// The web UI draws its own cursors; any installed theme is turned into CSS cursors by the back end.
let cursorKey = '';
const CURSOR_KEYWORDS = ['default', 'pointer', 'text', 'move', 'copy', 'crosshair', 'not-allowed', 'progress', 'wait', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize'];
export function applyCursors() {
  const theme = store.get('cursorTheme') || 'macOS-Tahoe', size = store.get('cursorSize') || 48;
  const key = theme + ':' + size;
  if (key === cursorKey || !window.sys?.sys?.cursorCss) return;
  cursorKey = key;
  // In the session, use the real (X) cursor: the same theme and size, set for the whole session by
  // Settings › Mouse. Chromium only shows cursor images over 32px when they fit inside the window, so
  // near any window edge it would swap ours for its native one and the cursor would jump in size.
  if (layer === 'shell' || layer === 'desktop' || layer === 'app') {
    for (const k of CURSOR_KEYWORDS) root.style.setProperty('--cur-' + k, k);
    return;
  }
  window.sys.sys.cursorCss(theme, size).then((css) => {
    if (cursorKey !== key) return;
    for (const [k, v] of Object.entries(css || {})) root.style.setProperty('--cur-' + k, v);
  }).catch(() => { /* keep the built-in cursors */ });
}

// One-time switch: the macOS Tahoe cursors that ship with LiquidDesktop (session/cursors/macOS-Tahoe, MIT) are the
// default, in place of the earlier defaults: MOYASH's theme, which was downloaded at install time and no longer is,
// and the generated LiquidCursor. Anyone on either moves over once; picking one again later sticks.
function switchToBundledCursors() {
  if (store.get('cursorBundledTahoe') || !(layer === 'full' || layer === 'shell') || !window.sys?.sys?.cursorApply) return;
  store.set('cursorBundledTahoe', true);
  if (!['MacOS-Tahoe-Cursor', 'LiquidCursor'].includes(store.get('cursorTheme'))) return;
  store.set('cursorTheme', 'macOS-Tahoe');
  window.sys.sys.cursorApply('macOS-Tahoe', store.get('cursorSize') || 48).catch(() => {});
}

// One-time: the default cursor size went from 24 to 48. The macOS Tahoe cursors start at 32px, so 24 and 32 both
// showed their smallest (too small) size. Anyone still at 32 or below moves up.
function biggerDefaultCursor() {
  if (store.get('cursorSize48') || !(layer === 'full' || layer === 'shell') || !window.sys?.sys?.cursorApply) return;
  store.set('cursorSize48', true);
  if ((store.get('cursorSize') || 48) <= 32) store.set('cursorSize', 48);
  // also rewrites the size saved for the login session (it may still say 24)
  window.sys.sys.cursorApply(store.get('cursorTheme') || 'macOS-Tahoe', store.get('cursorSize') || 48).catch(() => {});
}
