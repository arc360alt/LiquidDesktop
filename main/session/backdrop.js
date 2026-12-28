// Liquid Glass in a session: what's behind each glass surface of the shell (the Dock, Control Center, menus…).
//
// The shell is a see-through window over everything else, and the compositor blurs what's under its glass.
// Refraction needs more than that blur gives: the bend at the glass's edge pulls in what's beside it. So the
// pixels behind each glass surface are put together here — the desktop, then every window on it, bottom to top —
// and handed to the shell, which bends them through the glass's edge itself (renderer/js/wm/glassrim.js). The middle
// of the glass stays the compositor's live blur; only the refracting rim uses these pictures, so they don't have to be live:
// they're taken again whenever a window moves or a glass surface appears, and once a second while there's glass —
// and only sent on when they changed.
//
// The pictures are in the shell's own pixels (its monitor's scale times the compositor's layout coordinates, which
// is what renderer/js/wm/glassrim.js draws in), BGRA, premultiplied (what Chromium and the compositor give).
const { nativeImage } = require('electron');

const MARGIN = 56;       // around each glass surface: the refraction bends in what's just outside it, and the shell blurs
const IDLE_MS = 1000;    // how often while there's glass on screen (window contents change without telling us)
const GRAB_TIMEOUT = 400;

function createBackdrop({ wm, shells, desktops, appWindows }) {
  const want = new Map();   // shell webContents id → { bw, xid } that asked for pictures
  const last = new Map();   // shell webContents id → Map(area key → the picture sent last)
  let timer = null, busy = false, again = false;

  let k = 1;                // pixels per layout point of the shell being served (its monitor's scale)
  const scale = () => k;
  let pics = new Map();     // window id → its picture from the compositor, for one tick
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

  // a native window's pixels, drawn by the compositor (title bar and contents), cut to part of the screen
  async function grabX(w, part) {
    if (!pics.has(w.id)) pics.set(w.id, withTimeout(wm.capture(w)));
    const pic = await pics.get(w.id);
    if (!pic || !w.w) return null;
    // (the picture is at the window's own buffer scale: cut the part out, then bring it to the shell's pixels)
    const f = pic.w / (w.w * k);
    const ox = Math.round((part.x - w.x * k) * f), oy = Math.round((part.y - w.y * k) * f);
    const pw = Math.max(1, Math.round(part.w * f)), ph = Math.max(1, Math.round(part.h * f));
    if (ox < 0 || oy < 0 || ox + pw > pic.w || oy + ph > pic.h) return null;
    const out = Buffer.alloc(pw * ph * 4);
    for (let y = 0; y < ph; y++) pic.data.copy(out, y * pw * 4, ((oy + y) * pic.w + ox) * 4, ((oy + y) * pic.w + ox + pw) * 4);
    if (pw === part.w && ph === part.h) return out;
    return nativeImage.createFromBitmap(out, { width: pw, height: ph }).resize({ width: part.w, height: part.h }).toBitmap();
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
      const b = wm.ours.get(wm.keyOf(bw))?.rect || wm.prim();
      layers.push({ bw, rect: { x: Math.round(b.x * k), y: Math.round(b.y * k), w: Math.round(b.w * k), h: Math.round(b.h * k) } });
    }
    for (const w of wm.stack) {
      if (w.minimized || w.hidden || w.space !== wm.space || !w.w || !w.h) continue;
      const rect = { x: Math.round(w.x * k), y: Math.round(w.y * k), w: Math.round(w.w * k), h: Math.round(w.h * k) };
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
    // (the glass is reported in layout points; the pictures are in the shell's pixels)
    const sw = s.w * k, sh = s.h * k, M = MARGIN * k;
    let boxes = s.blurLocal.map((q) => ({ x: q.x * k, y: q.y * k, w: q.w * k, h: q.h * k })).map((g) => {
      const x = Math.max(0, Math.floor(g.x - M)), y = Math.max(0, Math.floor(g.y - M));
      return { x, y, w: Math.min(sw, Math.ceil(g.x + g.w + M)) - x, h: Math.min(sh, Math.ceil(g.y + g.h + M)) - y };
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
    return boxes.map((b) => ({ ...b, ox: Math.round(s.ox * k), oy: Math.round(s.oy * k) }));
  }

  async function tick() {
    timer = null;
    if (busy) { again = true; return; }
    busy = true;
    pics = new Map();
    let anyGlass = false;
    try {
      for (const [id, { bw, xid }] of want) {
        if (!bw || bw.isDestroyed()) { want.delete(id); continue; }
        const sh = wm.shells?.get(xid);
        k = (sh && wm.monAt(sh.ox + 1, sh.oy + 1)?.scale) || 1;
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
