// Generates LiquidDesktop's cursor set, LiquidCursor: an original drawing in the macOS Tahoe style. A black arrow
// with a bold white rim and a soft shadow, a white glove hand, a thin I-beam, double arrows for resizing, and the
// rainbow wheel (animated) for busy. It is LiquidDesktop's default and ships in this repository (MIT, like the rest),
// so nothing is downloaded.
//
//   node tools/gen-cursors.js
//
// Writes:
//   session/cursors/LiquidCursor/   an X11 (Xcursor) theme, used by the session and by Linux apps in it
//   renderer/css/cursors.css        the same cursors as CSS, so the web UI shows them in any mode
// Shapes are drawn on a 24-unit grid, placed on a 32-unit canvas (room for the rim and the shadow, and the same
// proportions as other Tahoe-style themes at the same nominal size: at 48 px the arrow is about 21×33 px), and
// rendered at 24, 32, 48, 64 and 96 px with 4×4 supersampling.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const THEME = 'LiquidCursor';
const SIZES = [24, 32, 48, 64, 96];
const CANVAS = 32, PAD = 4;          // the 24-unit drawing sits PAD units in from the canvas's top-left
const FRAMES = 12, DELAY = 50;       // the busy wheel: one turn in 12 frames of 50 ms

/* ------------------------------------------------------------------ shapes */
const BLACK = [18, 18, 20], WHITE = [255, 255, 255], RED = [236, 66, 56], GREEN = [48, 196, 86], BLUE = [10, 122, 255];
const rot = (pts, deg, cx = 12, cy = 12) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]); };
const scale = (pts, k, cx = 12, cy = 12) => pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
const move = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);
const mirror = (pts, cx = 12) => pts.map(([x, y]) => [2 * cx - x, y]);

// the arrow: slimmer than a classic X11 one, with macOS's long tail
const ARROW = [[3, 2], [3, 19.4], [7, 15.7], [9.5, 21.4], [12.3, 20.2], [9.9, 14.6], [14.9, 14.6]];
const IBEAM = [[8.6, 2.6], [11, 2.6], [12, 3.6], [13, 2.6], [15.4, 2.6], [15.4, 4.2], [12.8, 4.2], [12.8, 19.8], [15.4, 19.8], [15.4, 21.4], [13, 21.4], [12, 20.4], [11, 21.4],
  [8.6, 21.4], [8.6, 19.8], [11.2, 19.8], [11.2, 4.2], [8.6, 4.2]];
const DOUBLE = [[2.5, 12], [7, 7.5], [7, 10.75], [17, 10.75], [17, 7.5], [21.5, 12], [17, 16.5], [17, 13.25], [7, 13.25], [7, 16.5]];
// one arrow of a column resizer, pointing left, ending short of the middle bar
const HALF = [[2.5, 12], [6.8, 7.7], [6.8, 10.8], [10, 10.8], [10, 13.2], [6.8, 13.2], [6.8, 16.3]];
const SLASH = rot([[6.5, 11], [17.5, 11], [17.5, 13], [6.5, 13]], 45);
const PLUS = [[11.2, 7.5], [12.8, 7.5], [12.8, 11.2], [16.5, 11.2], [16.5, 12.8], [12.8, 12.8], [12.8, 16.5], [11.2, 16.5], [11.2, 12.8], [7.5, 12.8], [7.5, 11.2], [11.2, 11.2]];
const MINUS = [[7.5, 11.2], [16.5, 11.2], [16.5, 12.8], [7.5, 12.8]];

const poly = (pts, fill) => ({ kind: 'poly', pts, fill });
const circle = (cx, cy, r, fill) => ({ kind: 'circle', cx, cy, r, fill });
const ring = (cx, cy, r1, r2, fill) => ({ kind: 'ring', cx, cy, r1, r2, fill });
// a stroke with round ends (fingers, handles, bars): every point within r of the segment a–b
const cap = (a, b, r, fill) => ({ kind: 'cap', a, b, r, fill });
// the rainbow wheel, turned by `turn` (0…1)
const wheel = (cx, cy, r, turn = 0) => ({ kind: 'circle', cx, cy, r, fill: 'wheel', turn });

// the white glove: fingers and thumb as round strokes on a palm, with black creases between the fingers
const POINTING = [
  cap([10.6, 3.1], [10.6, 12.5], 1.55, WHITE),                                   // index finger
  cap([13.5, 10.4], [13.5, 13.4], 1.5, WHITE), cap([16.1, 11.1], [16.1, 14], 1.45, WHITE), cap([18.4, 12.3], [18.4, 14.8], 1.3, WHITE),
  poly([[9.1, 11.6], [19.7, 13.2], [19.6, 17], [17.8, 21.6], [10.6, 21.6], [7.6, 18.4], [9.1, 16]], WHITE),          // palm
  cap([9.4, 17], [5.5, 13.9], 1.45, WHITE),                                       // thumb
  cap([12.05, 12.2], [12.05, 14.6], 0.32, BLACK), cap([14.8, 12.9], [14.8, 15.1], 0.32, BLACK), cap([17.25, 13.7], [17.25, 15.5], 0.3, BLACK),
];
const OPEN_HAND = [
  cap([8.4, 6.2], [9.6, 13], 1.45, WHITE), cap([11.5, 4.4], [11.9, 12.6], 1.5, WHITE), cap([14.6, 5], [14.3, 12.8], 1.5, WHITE), cap([17.4, 7.2], [16.5, 13.4], 1.35, WHITE),
  poly([[8.6, 12], [17.8, 12.2], [18.6, 15.6], [17, 20.8], [10.4, 20.8], [7.4, 17.4], [8.2, 14.2]], WHITE),
  cap([8.8, 16.3], [5, 12.6], 1.45, WHITE),
  cap([10.6, 10.6], [10.85, 13.4], 0.3, BLACK), cap([13.15, 10.5], [13.1, 13.4], 0.3, BLACK), cap([15.75, 11], [15.5, 13.6], 0.3, BLACK),
];
const CLOSED_HAND_SMALL = [
  cap([9.4, 10.8], [9.4, 12.6], 1.45, WHITE), cap([12.2, 9.9], [12.2, 12.4], 1.5, WHITE), cap([15, 10.1], [15, 12.6], 1.5, WHITE), cap([17.5, 11], [17.4, 13.2], 1.35, WHITE),
  poly([[8.3, 12], [18.6, 12.2], [19, 15.4], [17.3, 20.4], [10.6, 20.4], [7.9, 17.2]], WHITE),
  cap([8.9, 15.4], [7.2, 13.4], 1.4, WHITE),
  cap([10.8, 11.4], [10.8, 13.6], 0.3, BLACK), cap([13.6, 11.2], [13.6, 13.6], 0.3, BLACK), cap([16.25, 11.7], [16.25, 13.8], 0.3, BLACK),
];
// (drawn small: grown to the open hand's size)
const grow = (k, cx, cy) => (p) => (p.kind === 'cap' ? { ...p, a: scale([p.a], k, cx, cy)[0], b: scale([p.b], k, cx, cy)[0], r: p.r * k } : { ...p, pts: scale(p.pts, k, cx, cy) });
const CLOSED_HAND = CLOSED_HAND_SMALL.map(grow(1.2, 13, 15.5));
// the magnifying glass: a white lens in a black ring, a black handle; with + or −
const LENS = [circle(10.6, 10.2, 5.4, WHITE), ring(10.6, 10.2, 5.4, 6.8, BLACK), cap([15.4, 15], [19.6, 19.2], 1.55, BLACK)];

const CURSORS = {
  default: { hot: [3, 2], parts: [poly(ARROW, BLACK)], outline: WHITE },
  pointer: { hot: [10.6, 1.6], parts: POINTING, outline: BLACK, outlineW: 1.05 },
  grab: { hot: [12, 11], parts: OPEN_HAND, outline: BLACK, outlineW: 1.05 },
  grabbing: { hot: [12, 12], parts: CLOSED_HAND, outline: BLACK, outlineW: 1.05 },
  text: { hot: [12, 12], parts: [poly(IBEAM, BLACK)], outline: WHITE, outlineW: 1.05 },
  'ew-resize': { hot: [12, 12], parts: [poly(DOUBLE, BLACK)], outline: WHITE },
  'ns-resize': { hot: [12, 12], parts: [poly(rot(DOUBLE, 90), BLACK)], outline: WHITE },
  'nwse-resize': { hot: [12, 12], parts: [poly(scale(rot(DOUBLE, 45), 0.95), BLACK)], outline: WHITE },
  'nesw-resize': { hot: [12, 12], parts: [poly(scale(rot(DOUBLE, -45), 0.95), BLACK)], outline: WHITE },
  'col-resize': { hot: [12, 12], parts: [poly(HALF, BLACK), poly(mirror(HALF), BLACK), cap([12, 5.5], [12, 18.5], 0.85, BLACK)], outline: WHITE },
  'row-resize': { hot: [12, 12], parts: [poly(rot(HALF, 90), BLACK), poly(rot(mirror(HALF), 90), BLACK), cap([5.5, 12], [18.5, 12], 0.85, BLACK)], outline: WHITE },
  move: { hot: [12, 12], parts: [poly(DOUBLE, BLACK), poly(rot(DOUBLE, 90), BLACK)], outline: WHITE },
  'not-allowed': { hot: [3, 2], parts: [poly(ARROW, BLACK), ring(17, 17, 3.3, 5.3, RED), poly(move(scale(SLASH, 0.5), 5, 5), RED)], outline: WHITE },
  copy: { hot: [3, 2], parts: [poly(ARROW, BLACK), circle(17.2, 17.2, 5.1, GREEN), poly(move(scale(PLUS, 0.62), 5.2, 5.2), WHITE)], outline: WHITE },
  alias: { hot: [3, 2], parts: [poly(ARROW, BLACK), circle(17.2, 17.2, 5.1, BLACK), cap([15, 19.4], [19, 15.4], 0.75, WHITE), poly([[16.4, 14.6], [19.8, 14.6], [19.8, 18]], WHITE)], outline: WHITE },
  'context-menu': { hot: [3, 2], parts: [poly(ARROW, BLACK), poly([[13.2, 13.4], [21.4, 13.4], [21.4, 21.6], [13.2, 21.6]], BLACK),
    cap([14.9, 15.7], [19.7, 15.7], 0.45, WHITE), cap([14.9, 17.5], [19.7, 17.5], 0.45, WHITE), cap([14.9, 19.3], [19.7, 19.3], 0.45, WHITE)], outline: WHITE },
  help: { hot: [3, 2], parts: [poly(ARROW, BLACK), circle(17.2, 17.2, 5.1, BLUE), { kind: 'arc', cx: 17.2, cy: 15.9, r1: 1.05, r2: 2.25, from: -200, to: 75, fill: WHITE },
    cap([17.8, 17.5], [17.2, 18.4], 0.62, WHITE), circle(17.2, 20.2, 0.75, WHITE)], outline: WHITE },
  // (the + and − sit in the lens: scaled about the grid's middle, then moved to the lens's)
  'zoom-in': { hot: [10.6, 10.2], parts: [...LENS, poly(move(scale(PLUS, 0.6), -1.4, -1.8), BLACK)], outline: WHITE },
  'zoom-out': { hot: [10.6, 10.2], parts: [...LENS, poly(move(scale(MINUS, 0.6), -1.4, -1.8), BLACK)], outline: WHITE },
  crosshair: { hot: [12, 12], parts: [cap([12, 4], [12, 20], 0.55, BLACK), cap([4, 12], [20, 12], 0.55, BLACK)], outline: WHITE, outlineW: 1.0 },
  // busy: the rainbow wheel, turning; and the arrow with a small one (busy, but you can still click)
  wait: { hot: [12, 12], frames: (t) => [wheel(12, 12, 8.6, t)], outline: WHITE, outlineW: 1.1 },
  progress: { hot: [3, 2], frames: (t) => [poly(ARROW, BLACK), wheel(17.4, 17.4, 4.7, t)], outline: WHITE },
};

// names apps ask for (CSS names, classic X11 names, and the hashes Qt/GTK use)
const ALIASES = {
  default: ['left_ptr', 'arrow', 'top_left_arrow', 'right_ptr', 'X_cursor', 'pirate', 'center_ptr'],
  pointer: ['hand1', 'hand2', 'pointing_hand', '9d800788f1b08800ae810202380a0822', 'e29285e634086352946a0e7090d73106'],
  grab: ['openhand', 'fleur_hand', '5aca4d189052212118709018842178c0', '9141b49c8149039304290b508d208c40'],
  grabbing: ['closedhand', 'dnd-move', 'dnd-none', 'fcf21c00b30f7e3f83fe0dfd12e71cff', '208530c400c041818281048008011002'],
  text: ['xterm', 'ibeam', 'vertical-text'],
  'ew-resize': ['sb_h_double_arrow', 'h_double_arrow', 'size_hor', 'left_side', 'right_side', 'e-resize', 'w-resize', 'ew_resize', '028006030e0e7ebffc7f7070c0600140', '14fef782d02440884392942c11205230'],
  'ns-resize': ['sb_v_double_arrow', 'v_double_arrow', 'size_ver', 'top_side', 'bottom_side', 'n-resize', 's-resize', 'ns_resize', '00008160000006810000408080010102', '2870a09082c103050810ffdffffe0204'],
  'nwse-resize': ['size_fdiag', 'bd_double_arrow', 'top_left_corner', 'bottom_right_corner', 'nw-resize', 'se-resize', 'c7088f0f3e6c8088236ef8e1e3e70000'],
  'nesw-resize': ['size_bdiag', 'fd_double_arrow', 'top_right_corner', 'bottom_left_corner', 'ne-resize', 'sw-resize', 'fcf1c3c7cd4491d801f1e1c78f100000'],
  'col-resize': ['split_h', 'sb_h_double_arrow_bar', '043a9f68147c53184671403ffa811cc5'],
  'row-resize': ['split_v', 'sb_v_double_arrow_bar', 'c07385c7190e701020ff7ffffd08103c'],
  move: ['fleur', 'all-scroll', 'size_all', '4498f0e0c1937ffe01fd06f973665830', '9081237383d90e509aa00f00170e968f'],
  'not-allowed': ['crossed_circle', 'forbidden', 'no-drop', 'circle', 'dnd-no-drop', '03b6e0fcb3499374a867c041f52298f0'],
  copy: ['dnd-copy', '1081e37283d90000800003c07f3ef6bf', '6407b0e94181790501fd1e167b474872', '08ffe1cb5fe6fc01f906f1c063814ccf'],
  alias: ['link', 'dnd-link', '640fb0e74195791501fd1ed57b41487f', '3085a0e285430894940527032f8b26df', 'a2a266d0498c3104214a47bd64ab0fc8', 'b66166c04f8c3109214a4fbd64a50fc8'],
  'context-menu': [],
  help: ['question_arrow', 'whats_this', 'dnd-ask', 'left_ptr_help', '5c6cd98b3f3ebcb1f9c7f1c204630408', 'd9ce0ab605698f320427677b458ad60b'],
  'zoom-in': ['zoom_in'],
  'zoom-out': ['zoom_out'],
  wait: ['watch', 'clock'],
  progress: ['left_ptr_watch', 'half-busy', '3ecb610c1bf2410f44200f48c40d3599', '08e8e1c95fe2fc01f976f1e063a24ccd', '00000000000000020006000e7e9ffc3f'],
  crosshair: ['cross', 'tcross', 'cross_reverse', 'diamond_cross', 'cell', 'plus', 'color-picker', 'pencil', 'dotbox', 'dot_box_mask', 'target'],
};

/* ------------------------------------------------------------------ rasterizer */
function inPoly(x, y, pts) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
// an angle (degrees, y down as on screen) within an arc's range, however the range is written
const inArc = (p, x, y) => { const g = (Math.atan2(y - p.cy, x - p.cx) * 180) / Math.PI; return [g - 360, g, g + 360].some((v) => v >= p.from && v <= p.to); };
const arcEnd = (p, deg) => { const r = (deg * Math.PI) / 180; return [[p.cx + p.r1 * Math.cos(r), p.cy + p.r1 * Math.sin(r)], [p.cx + p.r2 * Math.cos(r), p.cy + p.r2 * Math.sin(r)]]; };
function inside(p, x, y) {
  if (p.kind === 'poly') return inPoly(x, y, p.pts);
  if (p.kind === 'cap') return segDist(x, y, p.a, p.b) <= p.r;
  const d = Math.hypot(x - p.cx, y - p.cy);
  if (p.kind === 'circle') return d <= p.r;
  return d >= p.r1 && d <= p.r2 && (p.kind === 'ring' || inArc(p, x, y));
}
function edgeDist(p, x, y) {
  if (p.kind === 'poly') { let m = Infinity; for (let i = 0, j = p.pts.length - 1; i < p.pts.length; j = i++) m = Math.min(m, segDist(x, y, p.pts[j], p.pts[i])); return m; }
  if (p.kind === 'cap') return Math.abs(segDist(x, y, p.a, p.b) - p.r);
  const d = Math.hypot(x - p.cx, y - p.cy);
  if (p.kind === 'circle') return Math.abs(d - p.r);
  if (p.kind === 'ring' || inArc(p, x, y)) return Math.min(Math.abs(d - p.r1), Math.abs(d - p.r2));
  // outside an arc's range: the nearest of its two flat ends
  return Math.min(segDist(x, y, ...arcEnd(p, p.from)), segDist(x, y, ...arcEnd(p, p.to)));
}
const hsv = (h, s, v) => { const f = (n) => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5) * 255, f(3) * 255, f(1) * 255]; };
function partColor(p, x, y) {
  if (p.fill !== 'wheel') return p.fill;
  // the busy wheel: seven soft petals of the rainbow, swirling a little toward the middle, lit from the top left
  // and a little darker at its rim
  const d = Math.hypot(x - p.cx, y - p.cy) / p.r;
  const around = (((Math.atan2(y - p.cy, x - p.cx) / (2 * Math.PI) + 1) % 1) + p.turn + 0.06 * (1 - d) + 1) % 1;
  const band = around * 7, edge = band - Math.floor(band);
  // mostly one colour per petal, blending into the next over its last fifth
  const hue = (Math.floor(band) + Math.max(0, (edge - 0.8) / 0.2) ** 2) / 7;
  const [r, g, b] = hsv(hue % 1, 0.78, 1);
  const gloss = 0.42 * Math.max(0, 1 - Math.hypot(x - (p.cx - p.r * 0.32), y - (p.cy - p.r * 0.42)) / (p.r * 0.85)) ** 1.6;
  const shade = 1 - 0.16 * d ** 4;
  return [r, g, b].map((c) => (c * (1 - gloss) + 255 * gloss) * shade);
}

function render(def, parts, size) {
  const k = size / CANVAS, N = 4;
  const ow = def.outlineW ?? 1.35, sh = 2.8, drop = 1.0;
  const px = new Float32Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxl = 0; pxl < size; pxl++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const x = (pxl + (sx + 0.5) / N) / k - PAD, y = (py + (sy + 0.5) / N) / k - PAD;
          let col = null;
          for (let i = parts.length - 1; i >= 0; i--) if (inside(parts[i], x, y)) { col = partColor(parts[i], x, y); break; }
          if (col) { r += col[0]; g += col[1]; b += col[2]; a += 1; continue; }
          const d = Math.min(...parts.map((p) => edgeDist(p, x, y)));
          if (d <= ow) { r += def.outline[0]; g += def.outline[1]; b += def.outline[2]; a += 1; continue; }
          // a soft shadow, a little below the shape (and its rim)
          const ds = Math.min(...parts.map((p) => (inside(p, x, y - drop) ? 0 : edgeDist(p, x, y - drop))));
          if (ds <= ow + sh) { const al = 0.34 * (1 - Math.max(0, ds - ow) / sh) ** 1.7; a += al; }
        }
      }
      const n = N * N, i = (py * size + pxl) * 4;
      px[i + 3] = a / n;
      // r,g,b were summed only over opaque samples; shadows are black
      px[i] = r / n; px[i + 1] = g / n; px[i + 2] = b / n;   // premultiplied (shadow contributes 0 colour)
    }
  }
  return px;
}

/* ------------------------------------------------------------------ encoders */
function xcursor(images) {
  const header = Buffer.alloc(16 + images.length * 12);
  header.write('Xcur', 0, 'latin1'); header.writeUInt32LE(16, 4); header.writeUInt32LE(0x10000, 8); header.writeUInt32LE(images.length, 12);
  const chunks = [];
  let pos = header.length;
  images.forEach((im, idx) => {
    const ch = Buffer.alloc(36 + im.size * im.size * 4);
    ch.writeUInt32LE(36, 0); ch.writeUInt32LE(0xfffd0002, 4); ch.writeUInt32LE(im.size, 8); ch.writeUInt32LE(1, 12);
    ch.writeUInt32LE(im.size, 16); ch.writeUInt32LE(im.size, 20); ch.writeUInt32LE(im.hot[0], 24); ch.writeUInt32LE(im.hot[1], 28); ch.writeUInt32LE(im.delay || 0, 32);
    for (let p = 0; p < im.size * im.size; p++) {
      const q = p * 4, A = Math.round(im.px[q + 3] * 255);
      const R = Math.round(Math.min(255, im.px[q])), G = Math.round(Math.min(255, im.px[q + 1])), B = Math.round(Math.min(255, im.px[q + 2]));
      ch.writeUInt32LE(((A << 24) | (R << 16) | (G << 8) | B) >>> 0, 36 + p * 4);   // premultiplied ARGB
    }
    header.writeUInt32LE(0xfffd0002, 16 + idx * 12); header.writeUInt32LE(im.size, 20 + idx * 12); header.writeUInt32LE(pos, 24 + idx * 12);
    pos += ch.length; chunks.push(ch);
  });
  return Buffer.concat([header, ...chunks]);
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(px, size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const q = (y * size + x) * 4, a = px[q + 3], o = y * (size * 4 + 1) + 1 + x * 4;
      // un-premultiply for PNG
      raw[o] = a ? Math.min(255, Math.round(px[q] / a)) : 0; raw[o + 1] = a ? Math.min(255, Math.round(px[q + 1] / a)) : 0; raw[o + 2] = a ? Math.min(255, Math.round(px[q + 2] / a)) : 0; raw[o + 3] = Math.round(a * 255);
    }
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/* ------------------------------------------------------------------ write everything */
const themeDir = path.join(ROOT, 'session', 'cursors', THEME);
const curDir = path.join(themeDir, 'cursors');
fs.rmSync(themeDir, { recursive: true, force: true });
fs.mkdirSync(curDir, { recursive: true });
fs.writeFileSync(path.join(themeDir, 'index.theme'), `[Icon Theme]\nName=${THEME}\nComment=LiquidDesktop’s cursors, in the macOS Tahoe style\nInherits=Adwaita\n`);

const css = [];
for (const [name, def] of Object.entries(CURSORS)) {
  const frames = def.frames ? FRAMES : 1;
  const hot = (size) => def.hot.map((v) => Math.round(((v + PAD) * size) / CANVAS));
  // every size, and at each size every frame of an animated one, in order (as libXcursor expects)
  const images = SIZES.flatMap((size) => Array.from({ length: frames }, (_, f) => ({
    size, hot: hot(size), delay: def.frames ? DELAY : 0, px: render(def, def.frames ? def.frames(f / FRAMES) : def.parts, size),
  })));
  fs.writeFileSync(path.join(curDir, name), xcursor(images));
  for (const alias of ALIASES[name] || []) if (alias !== name) fs.symlinkSync(name, path.join(curDir, alias));
  // the web UI: 32 px at 1x (the size macOS draws its cursors at), 64 px at 2x; a still frame for the animated ones
  const at = (size) => images.find((im) => im.size === size);
  const p1 = png(at(32).px, 32).toString('base64'), p2 = png(at(64).px, 64).toString('base64');
  const [hx, hy] = hot(32);
  css.push(`  --cur-${name}: -webkit-image-set(url("data:image/png;base64,${p1}") 1x, url("data:image/png;base64,${p2}") 2x) ${hx} ${hy}, ${name};`);
}

fs.writeFileSync(path.join(ROOT, 'renderer', 'css', 'cursors.css'), `/* Generated by tools/gen-cursors.js — LiquidDesktop's cursors for the web UI. */
:root {
${css.join('\n')}
}
html, body, button, select, label, .menu-item, .mb-item, .dock-item, .tb-btn, .btn, .win-titlebar, .sidebar, .sb-item, a, summary { cursor: var(--cur-default); }
a[href], .br-fav, .br-recent-row, [role='link'] { cursor: var(--cur-pointer); }
input:not([type='range']):not([type='checkbox']):not([type='button']), textarea, [contenteditable='true'], [contenteditable='true'] *, html .xterm, html .xterm .xterm-screen, html .xterm .xterm-viewport, html .xterm-helper-textarea { cursor: var(--cur-text); }
html .xterm.enable-mouse-events, html .xterm.enable-mouse-events .xterm-screen { cursor: var(--cur-default); }
html .xterm .xterm-cursor-pointer, html .xterm a { cursor: var(--cur-pointer); }
.rz.n, .rz.s { cursor: var(--cur-ns-resize); }
.rz.e, .rz.w { cursor: var(--cur-ew-resize); }
.rz.ne, .rz.sw { cursor: var(--cur-nesw-resize); }
.rz.nw, .rz.se { cursor: var(--cur-nwse-resize); }
:disabled, .disabled { cursor: var(--cur-default); }
body.resizing-win, body.resizing-win * { cursor: inherit; }
`);
console.log(`wrote ${Object.keys(CURSORS).length} cursors (+ aliases) to ${path.relative(ROOT, themeDir)} and renderer/css/cursors.css`);
