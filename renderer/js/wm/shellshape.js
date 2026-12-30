// Session mode, shell layer: this page covers the whole screen, transparently.
// It tells the window manager two things whenever they change:
//   • which rectangles take clicks (everything else passes through to the apps below)
//   • where its glass surfaces are, so the compositor can blur what's behind each one
import { $, $$, bus } from '../core/util.js';
import { session as S, wmScale } from '../core/layer.js';
import { store, dockReserve } from '../core/store.js';
import { closeMenu } from '../shell/menus.js';
import { dockHidden, revealDock } from '../shell/dock.js';
import { menubarHidden, revealMenubar } from '../shell/menubar.js';
import { initGlassRim, setGlassItems } from './glassrim.js';

const INTERACTIVE = ['#menubar', '#dock', '#dock .dock-floor', '.dock-item', '#dock-preview', '.menu', '.cc', '.cc-addpanel', '.mb-edit-panel', '.mb-gallery', '#nc.open', '#toasts > *', '#switcher', '#spotlight .bar',
  '#spotlight .chips > *', '#spotlight .results:not([hidden])', '#launcher', '#widget-gallery', '.global-alert-layer .alert', '#mission', '#lock', '#boot', '.quicklook', '#shot-layer', '#lock-cover', '#emoji-picker', '#clip-picker', '#setup', '#lumen-banner'];
const MODAL = ['.menu', '.cc', '.cc-addpanel', '.mb-edit-panel', '.mb-gallery', '#nc.open', '#spotlight-layer', '#launcher-layer', '.global-alert-layer', '#mission', '#lock', '#boot', '#switcher', '.quicklook', '#shot-layer', '#lock-cover', '#emoji-layer', '#clip-layer', '#setup'];
const KEYBOARD = ['#emoji-layer', '#clip-layer', '#setup', '#spotlight-layer', '#launcher-layer', '#lock', '.global-alert-layer', '#shot-layer'];
// glass that gets a real blur behind it: these, plus anything the stylesheets give a backdrop blur (see glassSelectors)
const GLASS = ['.glass', '#menubar', '#mission', '#launchpad', '.snap-preview'];

// The shell page is transparent, so a CSS backdrop-filter in it has nothing to blur: it only shows a faint tint.
// Every rule that asks for one is collected here, so those elements get a real (compositor) blur too.
function glassSelectors() {
  const out = new Set(GLASS);
  const splitTop = (sel) => {
    const parts = []; let depth = 0, cur = '';
    for (const ch of sel) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch; }
    parts.push(cur);
    return parts.map((x) => x.trim()).filter(Boolean);
  };
  const walk = (rules) => {
    for (const r of rules) {
      if (r.cssRules && !r.selectorText) { walk(r.cssRules); continue; }
      if (!r.selectorText || !r.style) continue;
      const bf = r.style.getPropertyValue('backdrop-filter') || r.style.getPropertyValue('-webkit-backdrop-filter');
      if (!bf || bf === 'none' || !/blur\(/.test(bf)) continue;
      for (const sel of splitTop(r.selectorText)) {
        if (sel.includes('::') || /#lock|#boot|data-layer='(app|desktop)'/.test(sel)) continue;
        try { document.querySelector(sel); out.add(sel); } catch { /* not a selector the DOM can match */ }
      }
    }
  };
  for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* cross-origin sheet */ } }
  return [...out].join(', ');
}
let glassSel = GLASS.join(', ');
const RIMLESS = '#menubar, #mission, #launchpad, .snap-preview, #lock, #boot';
const RADII = [0, 6, 10, 14, 18, 22, 26, 30, 36, 44, 56, 72];   // (corner radii, rounded to a few sizes so small changes don't resend the glass)

const visible = (el) => {
  if (!el.isConnected || el.closest('[hidden]')) return null;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) return null;
  const b = el.getBoundingClientRect();
  // (off any side of this monitor counts as not shown: something sliding off its right edge, like Notification
  // Center closing, must not leave its blur on the monitor next to it)
  if (b.width < 2 || b.height < 2 || b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) return null;
  return { b, cs };
};

// Glass that's opening or closing (an animation of its own, or of something around it: Control Center springing
// open, the Apps panel shrinking away) has no blur behind it until it's done. Following it frame by frame moved
// compositor windows every frame (~15 for Control Center): it stuttered, the blur trailed behind the glass, and its
// edges showed as outlines around the moving panel. Once the glass has landed its blur fades in, quickly
// (BLUR_IN; the compositor fades the blur with the opacity it's given, main/session/wm.js).
// Only animations count (CSS ones, and ones started from script), not transitions — the Dock sliding in, or growing under the pointer, keeps its blur —
// and not ones that never end (a jiggle, a pulse).
// It doesn't wait for the very end: the springs (base.css) have done ~95% of their movement 40% of the way through
// (SETTLED) — waiting for the rest left the glass without its blur for most of a second (Control Center).
const BLUR_IN = 70;
const SETTLED = 0.05;
const shownAt = new WeakMap();   // glass element → when its blur appeared
function moving() {
  const out = new Set();
  for (const a of document.getAnimations()) {
    if (a.playState !== 'running' || a instanceof CSSTransition || !a.effect?.target) continue;
    const t = a.effect.getComputedTiming();
    if (!Number.isFinite(t.endTime)) continue;
    const delay = t.delay || 0, dur = t.activeDuration || 0;
    if ((+a.currentTime || 0) < delay + dur * SETTLED) out.add(a.effect.target);
  }
  return out;
}

let lastKey = '', lastKb = null, lastWork = '', lastEdges = '', lastWinGlass = null;
function measure() {
  const dpr = wmScale();   // (the compositor's units: see core/layer.js)
  const px = (b) => [Math.floor(b.left * dpr), Math.floor(b.top * dpr), Math.ceil(b.width * dpr), Math.ceil(b.height * dpr)];
  const input = [];
  for (const sel of INTERACTIVE) for (const el of $$(sel)) { const v = visible(el); if (v) input.push(px(v.b)); }
  const blur = [];
  const rims = [];   // the same glass, for its refracting edge (glassrim.js): unclipped, with its own shape
  // no GPU: the compositor doesn't blur (it runs with --no-blur), so no blur regions; glass is drawn solid instead (base.css)
  const all = window.sys?.softwareRendering ? new Set() : new Set($$(glassSel));
  // Liquid Glass refraction (Settings → Appearance): the edge of the glass bends what's behind it. The compositor does
  // it in its blur (each rectangle's last field; compositor/subprojects/packagefiles/scenefx-liquid-glass.patch);
  // glassrim.js is the older JS imitation, only with LIQUID_JS_GLASSRIM=1
  const refract = !!store.get('refraction') && !store.get('reduceTransparency');
  const anim = all.size ? moving() : new Set();
  const now = performance.now();
  let fading = false;
  for (const el of all) {
    {
      // (something closing — Control Center, the Apps panel… — lets go of its blur at once; the lock screen, the
      // Setup Assistant and the screenshot overlay draw a picture of their own under their glass, which blurs that in
      // the page: base.css)
      if (el.closest('#lock, #boot, #setup, #shot-layer, .closing')) { shownAt.delete(el); continue; }
      let busy = false;
      if (anim.size) for (let p = el; p && p !== document.body && !busy; p = p.parentElement) busy = anim.has(p);
      if (busy) { shownAt.delete(el); fading = true; continue; }
      // glass inside other glass (e.g. widget previews in the gallery) is already covered by the outer blur
      let inner = false;
      for (let p = el.parentElement; p && !inner; p = p.parentElement) inner = all.has(p) && !!visible(p);
      if (inner) continue;
      const v = visible(el);
      if (!v) { shownAt.delete(el); continue; }
      // only the part that's actually shown, on this monitor (the shell window is exactly the monitor), and
      // clipped to any scrolling / clipping container around it
      let b = { left: Math.max(0, v.b.left), top: Math.max(0, v.b.top), right: Math.min(innerWidth, v.b.right), bottom: Math.min(innerHeight, v.b.bottom) };
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const r = p.getBoundingClientRect();
        b = { left: Math.max(b.left, r.left), top: Math.max(b.top, r.top), right: Math.min(b.right, r.right), bottom: Math.min(b.bottom, r.bottom) };
      }
      if (b.right - b.left < 2 || b.bottom - b.top < 2) continue;
      // how opaque the glass is drawn (a transition fading it), and how far its blur has faded in
      let o = 1;
      for (let p = el; p && p !== document.body && o > 0; p = p.parentElement) o *= +getComputedStyle(p).opacity;
      if (!shownAt.has(el)) shownAt.set(el, now);
      const t = Math.min(1, (now - shownAt.get(el)) / BLUR_IN);
      if (t < 1) fading = true;
      o = Math.round(o * t * t * (3 - 2 * t) * 40) / 40;
      if (o <= 0) continue;
      // (not the menu bar — in macOS 26 it's no slab of glass — nor full-screen layers, nor small round bits)
      const rad = parseFloat(v.cs.borderTopLeftRadius) || 0;
      const glass = refract && rad >= 6 && !el.matches(RIMLESS);
      if (glass) rims.push({ x: v.b.left, y: v.b.top, w: v.b.width, h: v.b.height, r: rad, o });
      const [x, y, w, h] = px({ left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top });
      const want = Math.min((parseFloat(v.cs.borderTopLeftRadius) || 0) * dpr, h / 2, w / 2);
      const r = RADII.reduce((a, c) => (Math.abs(c - want) < Math.abs(a - want) ? c : a), 0);
      const region = glass ? { x, y, w, h, r, glass: true } : { x, y, w, h, r };
      blur.push(o < 1 ? { ...region, o } : region);
    }
  }
  if (fading) wake(BLUR_IN);   // (still landing, or fading in: keep measuring)
  setGlassItems(rims);
  if (!secondary && refract !== lastWinGlass) { lastWinGlass = refract; S.send('shell:windowGlass', refract); }
  const modal = MODAL.some((s) => $(s));
  const key = JSON.stringify([input, modal, blur]);
  if (key !== lastKey) { lastKey = key; S.send('shell:regions', input, modal, blur); }
  window.__liquidRegions = { input, modal, blur };   // for debugging: what the window manager was told
  const kb = KEYBOARD.some((s) => $(s));
  if (kb !== lastKb) { lastKb = kb; S.send('shell:focus', kb); }
  if (secondary) {   // a monitor's own menu bar: no Dock, no reveal strips
    const work = JSON.stringify([Math.round(30 * dpr), 0]);
    if (work !== lastWork) { lastWork = work; S.send('shell:workarea', ...JSON.parse(work)); }
    return;
  }
  const edges = JSON.stringify({ bottom: dockHidden(), top: menubarHidden() });
  if (edges !== lastEdges) { lastEdges = edges; S.send('shell:edges', JSON.parse(edges)); }
  // in screen pixels, like everything the window manager is told
  const work = JSON.stringify([Math.round(30 * dpr), Math.round(dockReserve() * dpr)]);
  if (work !== lastWork) { lastWork = work; S.send('shell:workarea', ...JSON.parse(work)); }
}

// Measuring is only needed while something changes: after any DOM/style change (or pointer activity
// over the shell) we track every frame for a short while, then go idle.
let activeUntil = 0, looping = false;
function wake(ms = 450) {
  activeUntil = Math.max(activeUntil, performance.now() + ms);
  if (looping) return;
  looping = true;
  const loop = () => {
    measure();
    if (performance.now() < activeUntil) requestAnimationFrame(loop); else looping = false;
  };
  requestAnimationFrame(loop);
}

let secondary = false;
export function initShellShape(opts = {}) {
  secondary = !!opts.secondary;
  glassSel = glassSelectors();
  initGlassRim();
  store.on('change', (k) => { if (k === 'refraction' || k === 'reduceTransparency') wake(); });
  // an opening / closing animation finished: its glass gets its blur now
  for (const t of ['animationend', 'animationcancel']) document.addEventListener(t, () => wake(BLUR_IN + 80), true);
  new MutationObserver(() => wake()).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  addEventListener('mousemove', () => wake(200), { passive: true });
  addEventListener('transitionrun', () => wake(700));
  addEventListener('animationstart', () => wake(700));
  setInterval(() => wake(50), 2000);   // a slow safety net
  measure();
  // kept for compatibility: a WM-reported click outside every popover closes them
  S.on('session:outside', ({ x, y }) => {
    const target = document.elementFromPoint(x, y) || document.body;
    closeMenu();
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }));
  });
  // where a dragged window would tile
  S.on('session:snap', (r) => {
    let el = $('.snap-preview');
    if (!r) { el?.remove(); return; }
    if (!el) { el = document.createElement('div'); el.className = 'snap-preview'; el.style.position = 'fixed'; document.body.append(el); }
    const k = wmScale();   // the window manager's rectangles are in its layout coordinates
    Object.assign(el.style, { left: r[0] / k + 'px', top: r[1] / k + 'px', width: r[2] / k + 'px', height: r[3] / k + 'px', zIndex: 7000 });
  });
  bus.on('lock', (on) => S.send('shell:locked', on));
  S.on('session:edge', (side) => (side === 'bottom' ? revealDock() : revealMenubar()));
}
