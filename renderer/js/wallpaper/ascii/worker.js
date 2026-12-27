// The animated wallpaper's worker: runs the asciianimations project's scenes (downloaded by main/apps/asciiwall.js) and
// draws them — off the desktop's main thread, and away from LiquidDesktop's system functions (a worker has none).
// Messages in:  { type: 'init', base, canvas?, sceneId, look, display, w, h, dpr, playing }
//               { type: 'scene', sceneId, look } | { type: 'look', look } | { type: 'display', display }
//               { type: 'resize', w, h, dpr } | { type: 'play', playing } | { type: 'thumbs', ids, w, h, look }
// Messages out: { type: 'scenes', list, defaults } | { type: 'ready', engine } | { type: 'thumb', id, blob }
//               { type: 'luma', value } | { type: 'error', message }
import { GLAsciiRenderer } from './engine-gl.js';

let lib = null, scenes = null, defaults = null;
let R = null, engine = '', playing = false, fps = 30, last = 0, raf = 0, sceneId = null;
let size = { w: 1, h: 1, dpr: 1 };

async function load(base) {
  if (scenes) return;
  const [idx, pal, def] = await Promise.all([import(base + 'scenes/index.js'), import(base + 'engine/palettes.js'), import(base + 'defaults.js').catch(() => ({}))]);
  scenes = idx.SCENES; lib = pal; defaults = def;
  // the 3D Shapes scene's own lists (its settings: which shape, drawn how)
  const shapes = await import(base + 'scenes/shapes3d.js').catch(() => ({}));
  postMessage({ type: 'scenes', list: scenes.map((s) => ({ id: s.id, name: s.name, description: s.description, category: s.category })), categories: idx.CATEGORIES || [], defaults: def.DEFAULT_LOOK || null,
    palettes: (pal.PALETTES || []).map((p) => ({ id: p.id, name: p.name })), charsets: (pal.CHARSETS || []).map((c) => ({ id: c.id, name: c.name })),
    sceneDefaults: Object.fromEntries(scenes.map((s) => [s.id, s.defaults || {}])),
    controls: Object.fromEntries(scenes.map((s) => [s.id, s.controls || []])),
    shapes: (shapes.SHAPES || []).map((x) => ({ id: x.id, name: x.name })), shapeStyles: (shapes.SHAPE_STYLES || []).map((x) => ({ id: x.id, name: x.name })) });
}
// a scene's look: the project's defaults, the scene's own, then yours (like the website's resolveLook)
const lookFor = (scene, mine = {}) => ({ ...(defaults?.DEFAULT_LOOK || {}), ...(scene?.defaults || {}), ...Object.fromEntries(Object.entries(mine || {}).filter(([, v]) => v != null && v !== '')) });

// The fallback without WebGL: the project's own renderer (it makes its canvases with document.createElement)
async function fallbackRenderer(base, canvas, look) {
  self.document ||= { createElement: () => new OffscreenCanvas(1, 1) };
  self.devicePixelRatio = size.dpr;
  const { AsciiRenderer } = await import(base + 'engine/renderer.js');
  const r = new AsciiRenderer(canvas, look, { lite: true, maxDpr: 1 });
  // (its own loop uses requestAnimationFrame: this worker paces it instead)
  return { kind: '2d', setScene: (s, t) => r.setScene(s, t), setLook: (l) => r.setLook(l), setDisplay: (d) => r.setDisplay(d), resize: (w, h) => r.resize(w, h), frame: (e) => r.frame(e), warmup: (s) => r.warmup(s), topLuma: () => 0.1, destroy: () => r.destroy() };
}
async function makeRenderer(base, canvas, look, opts = {}) {
  try { const r = new GLAsciiRenderer(canvas, look, lib, opts); r.kind = 'webgl'; return r; }
  catch (e) { console.warn('[ascii wallpaper] WebGL unavailable, using the 2D renderer:', e.message); return fallbackRenderer(base, canvas, look); }
}

// frames at the chosen rate (requestAnimationFrame in the worker follows the display; frames in between are skipped)
// Frames fall on the same wall-clock beats in every monitor's worker (each desktop window has its own): the
// compositor then gets both monitors' new frames together and redraws once per beat. Unaligned, two monitors at
// 30 fps made picom redraw (and re-blur) the whole screen 60 times a second.
let slot = -1;
const tick = (now) => {
  if (!playing) return;
  raf = (self.requestAnimationFrame || ((f) => setTimeout(() => f(performance.now()), 1000 / fps)))(tick);
  const s = Math.floor((performance.timeOrigin + now) / (1000 / fps));
  if (s === slot) return;
  slot = s;
  const elapsed = Math.min(0.1, (now - last) / 1000);
  last = now;
  R.frame(elapsed);
};
let lumaTimer = 0;
function setPlaying(on) {
  if (on === playing) return;
  playing = on;
  if (on) { last = performance.now(); tick(last); }
  else (self.cancelAnimationFrame || clearTimeout)(raf);
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      await load(m.base);
      size = { w: m.w, h: m.h, dpr: m.dpr };
      if (m.display?.fps) fps = m.display.fps;
      if (m.canvas) {
        const scene = scenes.find((s) => s.id === m.sceneId) || scenes[0];
        sceneId = scene.id;
        R = await makeRenderer(m.base, m.canvas, lookFor(scene, m.look), { maxDpr: 2 });
        R.setDisplay({ ...(defaults?.DEFAULT_DISPLAY || {}), ...(m.display || {}) });
        R.resize(m.w, m.h, m.dpr);
        R.setScene(scene, 0);
        // start a little way in, so it doesn't begin from nothing (the website's thumbnails do the same)
        R.warmup(Math.min(4, scene.warmup ?? 2));
        R.frame(0);
        postMessage({ type: 'ready', engine: R.kind, scene: sceneId });
        setPlaying(!!m.playing);
        clearInterval(lumaTimer);
        lumaTimer = setInterval(() => postMessage({ type: 'luma', value: R.topLuma() }), 3000);
        postMessage({ type: 'luma', value: R.topLuma() });
      }
    } else if (m.type === 'scene' && R) {
      const scene = scenes.find((s) => s.id === m.sceneId) || scenes[0];
      sceneId = scene.id;
      R.setLook(lookFor(scene, m.look));
      R.setScene(scene, 0); R.warmup(Math.min(4, scene.warmup ?? 2)); R.frame(0);
    } else if (m.type === 'look' && R) {
      R.setLook(lookFor(scenes.find((s) => s.id === sceneId), m.look)); if (!playing) R.frame(0);
    } else if (m.type === 'display' && R) {
      if (m.display.fps) fps = m.display.fps;
      R.setDisplay(m.display); if (!playing) R.frame(0);
    } else if (m.type === 'resize' && R) {
      size = { w: m.w, h: m.h, dpr: m.dpr };
      R.resize(m.w, m.h, m.dpr); R.frame(0);
    } else if (m.type === 'play' && R) {
      setPlaying(!!m.playing);
    } else if (m.type === 'thumbs') {
      // a still of each scene, drawn the same way (lite glow), a few seconds in
      await load(m.base);
      const c = new OffscreenCanvas(m.w, m.h);
      const r = await makeRenderer(m.base, c, lookFor(scenes[0], m.look), { maxDpr: 1, lite: true, preserve: true });
      r.resize(m.w, m.h, 1);
      for (const id of m.ids) {
        const scene = scenes.find((s) => s.id === id);
        if (!scene) continue;
        // (with your changes to that scene, if any)
        const lk = lookFor(scene, { ...(m.look || {}), ...((m.looks || {})[id] || {}) });
        r.setLook({ ...lk, fontSize: Math.max(4, (lk.fontSize || 10) * 0.55) });
        r.setScene(scene, 0);
        if (scene.warmup) r.warmup(scene.warmup);
        r.warmup(Math.max(0, (scene.thumbTime ?? 4) - (scene.warmup || 0)), 1 / 10);
        r.frame(0);
        postMessage({ type: 'thumb', id, blob: await c.convertToBlob({ type: 'image/webp', quality: 0.85 }) });
      }
      r.destroy?.();
    }
  } catch (err) {
    postMessage({ type: 'error', message: String(err?.message || err) });
  }
};
