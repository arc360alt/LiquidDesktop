// Liquid Glass in a session: what's behind each glass surface of the shell (the Dock, Control Center, menus…).
//
// The shell is a see-through window over everything else, and picom blurs what's under its glass. Refraction needs
// more than picom can give: its custom shaders only ever see the window they draw, never what's behind it. So the
// pixels behind each glass surface are put together here — the desktop, then every window on it, bottom to top —
// and handed to the shell, which bends them through the glass's edge itself (renderer/js/wm/glassrim.js). The middle
// of the glass stays picom's live blur; only the refracting rim uses these pictures, so they don't have to be live:
// they're taken again whenever a window moves or a glass surface appears, and once a second while there's glass —
// and only sent on when they changed.
//
// Everything is in screen pixels. The pictures are BGRA, premultiplied (what Chromium and the X server give).
const { screen } = require('electron');

const MARGIN = 56;       // around each glass surface: the refraction bends in what's just outside it, and the shell blurs
const IDLE_MS = 1000;    // how often while there's glass on screen (window contents change without telling us)
const GRAB_TIMEOUT = 400;

function createBackdrop({ wm, shells, desktops, appWindows }) {
  const want = new Map();   // shell webContents id → { bw, xid } that asked for pictures
  const last = new Map();   // shell webContents id → Map(area key → the picture sent last)
  let timer = null, busy = false, again = false;

  const scale = () => screen.getPrimaryDisplay().scaleFactor || 1;
  const inter = (a, b) => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), r = Math.min(a.x + a.w, b.x + b.w), btm = Math.min(a.y + a.h, b.y + b.h);
    return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null;
  };
  const withTimeout = (p) => Promise.race([p, new Promise((res) => setTimeout(() => res(null), GRAB_TIMEOUT))]);

  // a BrowserWindow's pixels (one of ours: the desktop or an app), for part of the screen
  async function grabPage(bw, win, part) {
    if (!bw || bw.isDestroyed()) return null;
    const k = scale();
    const img = await withTimeout(bw.webContents.capturePage({
      x: Math.floor((part.x - win.x) / k), y: Math.floor((part.y - win.y) / k), width: Math.ceil(part.w / k), height: Math.ceil(part.h / k),
    }).catch(() => null));
    if (!img || img.isEmpty()) return null;
    const sz = img.getSize();
    const fit = sz.width === part.w && sz.height === part.h ? img : img.resize({ width: part.w, height: part.h });
    return fit.toBitmap();
  }

  // a native window's pixels, straight from the X server (its frame: title bar and contents)
  function grabX(w, part) {
    return withTimeout(new Promise((res) => {
      wm.X.GetImage(2, w.frame, part.x - w.x, part.y - w.y, part.w, part.h, 0xffffffff, (err, im) => {
        if (err || !im || im.data.length < part.w * part.h * 4) return res(null);
        const d = im.data.subarray(0, part.w * part.h * 4);
        if (im.depth !== 32) for (let i = 3; i < d.length; i += 4) d[i] = 255;   // no alpha channel: opaque
        res(d);
      });
    }));
  }

  // src over dst, premultiplied
  function over(dst, W, ox, oy, src, w, h) {
    for (let y = 0; y < h; y++) {
      let s = y * w * 4, d = ((oy + y) * W + ox) * 4;
      for (let x = 0; x < w; x++, s += 4, d += 4) {
        const a = src[s + 3];
        if (a === 255) { dst[d] = src[s]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s + 2]; dst[d + 3] = 255; }
        else if (a) {
          const k = 255 - a;
          dst[d] = src[s] + ((dst[d] * k) / 255 | 0); dst[d + 1] = src[s + 1] + ((dst[d + 1] * k) / 255 | 0);
          dst[d + 2] = src[s + 2] + ((dst[d + 2] * k) / 255 | 0); dst[d + 3] = a + ((dst[d + 3] * k) / 255 | 0);
        }
      }
    }
  }

  // everything under the shell in one rectangle of the screen
  async function compose(area) {
    const out = Buffer.alloc(area.w * area.h * 4);
    const k = scale();
    const layers = [];
    for (const bw of desktops()) {
      if (!bw || bw.isDestroyed() || !bw.isVisible()) continue;
      const b = bw.getBounds();
      layers.push({ bw, rect: { x: Math.round(b.x * k), y: Math.round(b.y * k), w: Math.round(b.width * k), h: Math.round(b.height * k) } });
    }
    for (const w of wm.stack) {
      if (w.minimized || w.hidden || w.space !== wm.space || !w.w || !w.h) continue;
      const rect = { x: w.x, y: w.y, w: w.w, h: w.h };
      layers.push(w.kind === 'app' && appWindows.get(w.id) ? { bw: appWindows.get(w.id), rect } : { x11: w, rect });
    }
    // all grabbed at once, then laid down in order
    const parts = await Promise.all(layers.map(async (l) => {
      const part = inter(area, l.rect);
      if (!part) return null;
      const px = l.bw ? await grabPage(l.bw, l.rect, part) : await grabX(l.x11, part);
      return px ? { part, px } : null;
    }));
    for (const p of parts) if (p) over(out, area.w, p.part.x - area.x, p.part.y - area.y, p.px, p.part.w, p.part.h);
    return out;
  }

  // the rectangles to take for one shell: its glass, grown by the margin, overlapping ones merged
  function areasFor(xid) {
    const s = wm.shells?.get(xid);
    if (!s || !s.blurLocal?.length) return [];
    let boxes = s.blurLocal.map((g) => {
      const x = Math.max(0, g.x - MARGIN), y = Math.max(0, g.y - MARGIN);
      return { x, y, w: Math.min(s.w, g.x + g.w + MARGIN) - x, h: Math.min(s.h, g.y + g.h + MARGIN) - y };
    }).filter((b) => b.w > 0 && b.h > 0);
    for (let merged = true; merged;) {
      merged = false;
      for (let i = 0; i < boxes.length && !merged; i++) for (let j = i + 1; j < boxes.length && !merged; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h) {
          const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
          boxes[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
          boxes.splice(j, 1); merged = true;
        }
      }
    }
    return boxes.map((b) => ({ ...b, ox: s.ox, oy: s.oy }));
  }

  async function tick() {
    timer = null;
    if (busy) { again = true; return; }
    busy = true;
    let anyGlass = false;
    try {
      for (const [id, { bw, xid }] of want) {
        if (!bw || bw.isDestroyed()) { want.delete(id); continue; }
        const areas = areasFor(xid);
        if (!areas.length) continue;
        anyGlass = true;
        const regions = [], prev = last.get(id) || new Map(), now = new Map();
        let changed = false;
        for (const a of areas) {
          const key = `${a.x},${a.y},${a.w},${a.h}`;
          const data = await compose({ x: a.x + a.ox, y: a.y + a.oy, w: a.w, h: a.h });
          now.set(key, data);
          // (relative to the shell window; data null: the same as last time — kept, not sent again)
          const same = prev.has(key) && prev.get(key).equals(data);
          if (!same) changed = true;
          regions.push({ x: a.x, y: a.y, w: a.w, h: a.h, data: same ? null : data });
        }
        if (prev.size !== now.size) changed = true;
        last.set(id, now);
        if (changed && !bw.isDestroyed()) bw.webContents.send('session:backdrop', regions);
      }
    } catch (e) { console.warn('[backdrop]', e.message); }
    busy = false;
    if (again) { again = false; schedule(16); } else if (anyGlass) schedule(IDLE_MS);
  }
  function schedule(ms = 60) {
    if (!want.size) return;
    if (timer) { if (ms >= IDLE_MS) return; clearTimeout(timer); }
    timer = setTimeout(tick, ms);
  }

  wm.on('changed', () => schedule(60));
  return {
    /** A shell window wants pictures (its refraction is on) — or doesn't any more. */
    set(bw, xid, on) {
      if (on) want.set(bw.webContents.id, { bw, xid }); else want.delete(bw.webContents.id);
      last.delete(bw.webContents.id);
      if (on) schedule(30);
    },
    /** Its glass changed (a menu opened, the Dock moved): new pictures soon. */
    regionsChanged() { schedule(30); },
    shells,
  };
}

module.exports = { createBackdrop };
