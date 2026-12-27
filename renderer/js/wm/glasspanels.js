// An app window's own glass panels — its floating sidebar — for the compositor. LiquidDesktop's picom build
// refracts and lights the edge of each one, not just the window's own edge (tools/picom/liquid-glass.patch reads
// _LIQUID_GLASS_RECTS, which the window manager sets from this). The panels are see-through, so the blurred desktop
// behind the window shows bent at their edges, as in macOS 26.
// Rectangles are in the window's pixels: x, y, width, height, corner radius each; at most 4.
import { session as S } from '../core/layer.js';

const PANELS = '.win .sidebar, .win .glass-pane';
const MAX = 4;

export function initGlassPanels() {
  if (!S) return;
  let last = '', queued = false;
  const measure = () => {
    queued = false;
    const dpr = devicePixelRatio || 1, out = [];
    for (const el of document.querySelectorAll(PANELS)) {
      if (out.length >= MAX * 5) break;
      if (!el.offsetParent) continue;   // hidden
      const b = el.getBoundingClientRect();
      if (b.width < 8 || b.height < 8) continue;
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      out.push(Math.round(b.left * dpr), Math.round(b.top * dpr), Math.round(b.width * dpr), Math.round(b.height * dpr), Math.round(r * dpr));
    }
    const key = out.join(',');
    if (key === last) return;
    last = key;
    S.send('appwin:glassRects', out);
  };
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(measure); } };
  new ResizeObserver(soon).observe(document.documentElement);
  new MutationObserver(soon).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  addEventListener('transitionend', soon, true);
  soon();
}
