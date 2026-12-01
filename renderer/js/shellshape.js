// Session mode, shell layer: this page covers the whole screen, transparently.
// It tells the window manager two things whenever they change:
//   • which rectangles take clicks (everything else passes through to the apps below)
//   • where its glass surfaces are, so the WM can put a blur window (blurred by picom) behind each one
import { $, $$, bus } from './util.js';
import { session as S } from './layer.js';
import { store, dockReserve } from './store.js';
import { closeMenu } from './menus.js';
import { dockHidden, revealDock } from './dock.js';
import { menubarHidden, revealMenubar } from './menubar.js';

const INTERACTIVE = ['#menubar', '#dock', '#dock .dock-floor', '.dock-item', '.menu', '.cc', '.cc-addpanel', '.mb-edit-panel', '.mb-gallery', '#nc.open', '#toasts > *', '#switcher', '#spotlight .bar',
  '#spotlight .chips > *', '#spotlight .results:not([hidden])', '#launcher', '#widget-gallery', '.global-alert-layer .alert', '#mission', '#lock', '#boot', '.quicklook', '#shot-layer', '#lock-cover', '#emoji-picker', '#clip-picker', '#setup'];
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
const RADII = [0, 6, 10, 14, 18, 22, 26, 30, 36, 44, 56, 72];   // must match the rules in session/picom.conf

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

// where an element sits once its animation is over: its layout box (no transform), in the viewport
function landing(el) {
  if (!el.isConnected || el.closest('[hidden]')) return null;
  const op = el.offsetParent;
  if (!op) return null;
  const r = op.getBoundingClientRect();
  const left = r.left + op.clientLeft + el.offsetLeft, top = r.top + op.clientTop + el.offsetTop;
  const b = { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight, width: el.offsetWidth, height: el.offsetHeight };
  if (b.width < 2 || b.height < 2) return null;
  return { b, cs: getComputedStyle(el) };
}

let lastKey = '', lastKb = null, lastWork = '', lastEdges = '';
function measure() {
  const dpr = devicePixelRatio || 1;
  const px = (b) => [Math.floor(b.left * dpr), Math.floor(b.top * dpr), Math.ceil(b.width * dpr), Math.ceil(b.height * dpr)];
  const input = [];
  for (const sel of INTERACTIVE) for (const el of $$(sel)) { const v = visible(el); if (v) input.push(px(v.b)); }
  const blur = [];
  // no GPU: picom can't blur (xrender), so no blur windows; glass is drawn solid instead (base.css)
  const all = window.sys?.softwareRendering ? new Set() : new Set($$(glassSel));
  for (const el of all) {
    {
      if (el.closest('#lock, #boot')) continue;
      // something closing (Control Center, the Apps launcher…: .closing while it fades out) lets go of its blur
      // at once — following its controls as they shrink moved ~15 compositor windows every frame of the closing
      // animation (it stuttered), and the blur outlasted the fading glass anyway
      if (el.closest('.closing')) continue;
      // glass inside other glass (e.g. widget previews in the gallery) is already covered by the outer blur
      let inner = false;
      for (let p = el.parentElement; p && !inner; p = p.parentElement) inner = all.has(p) && !!visible(p);
      if (inner) continue;
      // Control Center's tiles flying in (.cc-in): their blur goes straight to where they land, instead of
      // following each one frame by frame — that moved ~15 compositor windows every frame, and the blur trailed
      // behind the tiles (the opening looked broken, and stuttered)
      const settling = el.classList.contains('cc-in') && el.getAnimations?.().some((a) => a.playState === 'running');
      const v = settling ? landing(el) : visible(el);
      if (!v) continue;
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
      const [x, y, w, h] = px({ left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top });
      const want = Math.min((parseFloat(v.cs.borderTopLeftRadius) || 0) * dpr, h / 2, w / 2);
      const r = RADII.reduce((a, c) => (Math.abs(c - want) < Math.abs(a - want) ? c : a), 0);
      blur.push({ x, y, w, h, r });
    }
  }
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
    const k = devicePixelRatio || 1;   // the window manager's rectangles are in screen pixels
    Object.assign(el.style, { left: r[0] / k + 'px', top: r[1] / k + 'px', width: r[2] / k + 'px', height: r[3] / k + 'px', zIndex: 7000 });
  });
  bus.on('lock', (on) => S.send('shell:locked', on));
  S.on('session:edge', (side) => (side === 'bottom' ? revealDock() : revealMenubar()));
}
