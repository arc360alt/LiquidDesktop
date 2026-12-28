// Development only: makes Electron's screen module report several monitors in the testing window. (In a session
// LIQUID_FAKE_MONITORS is read by the compositor instead, which makes them real outputs: compositor/output.c.)
//   LIQUID_FAKE_MONITORS="1280x800+0+0,1280x800+1280+0"    monitors in screen pixels; the first is the main one
//                                                           (or mark it with a *: "1280x800+0+0,*1280x800+1280+0")
//   LIQUID_FAKE_MONITORS="@/path/to/file"                   the same, read from a file, and again whenever it
//                                                           changes: monitors plugged in, unplugged, rearranged
// Electron's screen module then answers with these monitors, and sends display-added / -removed /
// -metrics-changed when the file changes, as for real ones. Nothing changes when the variable isn't set.
const fs = require('fs');

function parse(text) {
  const mons = [];
  for (const part of String(text).split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\*?)(\d+)x(\d+)\+(-?\d+)\+(-?\d+)$/.exec(part.trim());
    if (m) mons.push({ primary: !!m[1], w: +m[2], h: +m[3], x: +m[4], y: +m[5] });
  }
  if (mons.length && !mons.some((m) => m.primary)) mons[0].primary = true;
  return mons;
}

function install() {
  const spec = process.env.LIQUID_FAKE_MONITORS;
  if (!spec) return false;
  const { screen } = require('electron');
  const realPrimary = screen.getPrimaryDisplay.bind(screen);
  const file = spec.startsWith('@') ? spec.slice(1) : null;
  const read = () => { try { return parse(file ? fs.readFileSync(file, 'utf8') : spec); } catch { return []; } };

  // each monitor keeps its id by its place in the list (so unplugging the second one removes the same display)
  let displays = [];
  const build = () => {
    const base = realPrimary();
    const k = base.scaleFactor || 1;
    const mons = read();
    if (!mons.length) return [base];
    return mons.map((m, i) => {
      const bounds = { x: Math.round(m.x / k), y: Math.round(m.y / k), width: Math.round(m.w / k), height: Math.round(m.h / k) };
      return { ...base, id: 7000 + i, label: `Nested monitor ${i + 1}`, internal: false, primary: m.primary,
        bounds, workArea: { ...bounds }, size: { width: bounds.width, height: bounds.height }, workAreaSize: { width: bounds.width, height: bounds.height },
        scaleFactor: k, rotation: 0 };
    });
  };
  displays = build();
  const strip = (d) => { const { primary, ...rest } = d; void primary; return rest; };
  const center = (d) => ({ x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 });
  const nearest = (p) => {
    const inside = displays.find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width && p.y >= d.bounds.y && p.y < d.bounds.y + d.bounds.height);
    if (inside) return inside;
    return displays.reduce((best, d) => { const c = center(d), bc = center(best); return Math.hypot(c.x - p.x, c.y - p.y) < Math.hypot(bc.x - p.x, bc.y - p.y) ? d : best; });
  };
  const overlap = (r, d) => Math.max(0, Math.min(r.x + r.width, d.bounds.x + d.bounds.width) - Math.max(r.x, d.bounds.x))
    * Math.max(0, Math.min(r.y + r.height, d.bounds.y + d.bounds.height) - Math.max(r.y, d.bounds.y));

  screen.getAllDisplays = () => displays.map(strip);
  screen.getPrimaryDisplay = () => strip(displays.find((d) => d.primary) || displays[0]);
  screen.getDisplayNearestPoint = (p) => strip(nearest(p));
  screen.getDisplayMatching = (r) => {
    const best = displays.reduce((b, d) => (overlap(r, d) > overlap(r, b) ? d : b), displays[0]);
    return strip(overlap(r, best) > 0 ? best : nearest({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));
  };

  const desc = () => displays.map((d) => `${d.bounds.width}x${d.bounds.height}+${d.bounds.x}+${d.bounds.y}${d.primary ? ' (main)' : ''}`).join(', ');
  console.log('[fakescreens] pretending the screen is these monitors:', desc());
  if (file) {
    let last = JSON.stringify(displays);
    fs.watchFile(file, { interval: 500 }, () => {
      const before = displays;
      displays = build();
      const now = JSON.stringify(displays);
      if (now === last) return;
      last = now;
      console.log('[fakescreens] monitors now:', desc());
      const ids = new Set(displays.map((d) => d.id)), had = new Set(before.map((d) => d.id));
      for (const d of before) if (!ids.has(d.id)) screen.emit('display-removed', {}, strip(d));
      for (const d of displays) if (!had.has(d.id)) screen.emit('display-added', {}, strip(d));
      for (const d of displays) if (had.has(d.id)) screen.emit('display-metrics-changed', {}, strip(d), ['bounds', 'workArea']);
    });
  }
  return true;
}

module.exports = { install, parse };
