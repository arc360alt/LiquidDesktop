#!/usr/bin/env node
// Turns a Windows cursor scheme (.cur and .ani files) into a Linux (Xcursor) cursor theme. LiquidDesktop's default
// cursors, session/cursors/macOS-Tahoe, were made with it from the MIT-licensed "MacOS Cursors for Windows"
// (github.com/dazham/MacOS-Cursors-on-Windows, the "Tahoe and Newer / With shadow" set, drawn by Jimmyxd2):
//
//   git clone https://github.com/dazham/MacOS-Cursors-on-Windows /tmp/mac-cursors
//   node tools/win2xcursor.js "/tmp/mac-cursors/1. Tahoe and Newer/With shadow - Tahoe" session/cursors/macOS-Tahoe
//   node tools/win2xcursor.js SRC --preview OUTDIR    (writes each source cursor as PNGs, to check the mapping)
//
// Every size in the source files is kept (32–128 px), and animations keep their frames and timing. The names Linux
// apps ask for (CSS names, X11's old names, and the hashes GTK/Qt use) become links to the file that fits them.
// Cursors the scheme doesn't have (copy, alias, zoom, grab…) come from LiquidCursor (Inherits in index.theme).
//
// Formats, from their public descriptions: ICO/CUR (an icon directory whose images are PNG or a 32-bit DIB),
// ANI (a RIFF "ACON" file: anih header, optional rate and seq chunks, a LIST of icon frames), PNG (RFC 2083), and
// Xcursor (libXcursor's file format: a table of contents, then image chunks of premultiplied ARGB).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ------------------------------------------------------------------ decoding */

// PNG → { w, h, rgba } (8-bit RGBA, RGB, grey, or palette images; not interlaced: what cursor editors write)
function decodePng(buf) {
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'PLTE') palette = data;
    else if (kind === 'tRNS') trns = data;
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) throw new Error(`unsupported PNG colour type ${type}`);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * channels, out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0;
      const pr = () => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
      line[x] = (line[x] + [0, a, b, (a + b) >> 1, pr()][f]) & 255;
    }
    for (let x = 0; x < w; x++) {
      const s = x * channels, o = (y * w + x) * 4;
      if (type === 6) line.copy(out, o, s, s + 4);
      else if (type === 2) { out[o] = line[s]; out[o + 1] = line[s + 1]; out[o + 2] = line[s + 2]; out[o + 3] = 255; }
      else if (type === 0) { out[o] = out[o + 1] = out[o + 2] = line[s]; out[o + 3] = 255; }
      else if (type === 4) { out[o] = out[o + 1] = out[o + 2] = line[s]; out[o + 3] = line[s + 1]; }
      else { const i = line[s]; out[o] = palette[i * 3]; out[o + 1] = palette[i * 3 + 1]; out[o + 2] = palette[i * 3 + 2]; out[o + 3] = trns && i < trns.length ? trns[i] : 255; }
    }
    prev = line;
  }
  return { w, h, rgba: out };
}

// 32-bit DIB from an icon (height doubled for the AND mask, rows bottom-up, BGRA) → { w, h, rgba }
function decodeDib(buf, w, h) {
  const hdr = buf.readUInt32LE(0), bpp = buf.readUInt16LE(14);
  if (bpp !== 32) throw new Error(`unsupported ${bpp}-bit cursor image (only 32-bit)`);
  const px = buf.subarray(hdr), out = Buffer.alloc(w * h * 4);
  const maskStride = Math.ceil(w / 32) * 4, mask = px.subarray(w * h * 4);
  let anyAlpha = false;
  for (let i = 3; i < w * h * 4; i += 4) if (px[i]) { anyAlpha = true; break; }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((h - 1 - y) * w + x) * 4, o = (y * w + x) * 4;
      out[o] = px[s + 2]; out[o + 1] = px[s + 1]; out[o + 2] = px[s];
      // (old-style images with no alpha: the AND mask says which pixels are transparent)
      out[o + 3] = anyAlpha ? px[s + 3] : (mask[(h - 1 - y) * maskStride + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 255;
    }
  }
  return { w, h, rgba: out };
}

// ICO/CUR → [{ w, h, xhot, yhot, rgba }], one per size
function decodeCur(buf) {
  const n = buf.readUInt16LE(4), images = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + i * 16;
    const w = buf[e] || 256, h = buf[e + 1] || 256, xhot = buf.readUInt16LE(e + 4), yhot = buf.readUInt16LE(e + 6);
    const size = buf.readUInt32LE(e + 8), off = buf.readUInt32LE(e + 12), data = buf.subarray(off, off + size);
    const img = data.readUInt32BE(0) === 0x89504e47 ? decodePng(data) : decodeDib(data, w, h);
    images.push({ ...img, xhot: Math.min(xhot, img.w - 1), yhot: Math.min(yhot, img.h - 1) });
  }
  return images.sort((a, b) => a.w - b.w);
}

// ANI → [{ images, delay (ms) }], in playing order
function decodeAni(buf) {
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'ACON') throw new Error('not an ANI file');
  let jif = 10, rate = null, seq = null;
  const frames = [];
  const walk = (start, end) => {
    for (let p = start; p + 8 <= end;) {
      const id = buf.toString('latin1', p, p + 4), len = buf.readUInt32LE(p + 4), d = p + 8;
      if (id === 'anih') jif = buf.readUInt32LE(d + 28) || jif;
      else if (id === 'rate') rate = Array.from({ length: len / 4 }, (_, i) => buf.readUInt32LE(d + i * 4));
      else if (id === 'seq ') seq = Array.from({ length: len / 4 }, (_, i) => buf.readUInt32LE(d + i * 4));
      else if (id === 'LIST') walk(d + 4, d + len);
      else if (id === 'icon') frames.push(decodeCur(buf.subarray(d, d + len)));
      p = d + len + (len & 1);
    }
  };
  walk(12, buf.length);
  const order = seq || frames.map((_, i) => i);
  // (rates are in jiffies, 1/60 s)
  return order.map((f, i) => ({ images: frames[f], delay: Math.round(((rate ? rate[i] : jif) * 1000) / 60) }));
}

const load = (file) => (file.toLowerCase().endsWith('.ani') ? decodeAni(fs.readFileSync(file)) : [{ images: decodeCur(fs.readFileSync(file)), delay: 0 }]);

/* ------------------------------------------------------------------ writing */

// frames → an Xcursor file: every size of every frame, each size's frames together and in order
function xcursor(frames) {
  const chunks = [];
  for (const size of [...new Set(frames.flatMap((f) => f.images.map((i) => i.w)))].sort((a, b) => a - b)) {
    for (const f of frames) {
      const img = f.images.find((i) => i.w === size);
      if (!img) continue;
      const c = Buffer.alloc(36 + img.w * img.h * 4);
      [36, 0xfffd0002, size, 1, img.w, img.h, img.xhot, img.yhot, f.delay].forEach((v, i) => c.writeUInt32LE(v, i * 4));
      for (let i = 0; i < img.w * img.h; i++) {
        const r = img.rgba[i * 4], g = img.rgba[i * 4 + 1], b = img.rgba[i * 4 + 2], a = img.rgba[i * 4 + 3];
        const o = 36 + i * 4;   // premultiplied ARGB, little-endian
        c[o] = Math.round((b * a) / 255); c[o + 1] = Math.round((g * a) / 255); c[o + 2] = Math.round((r * a) / 255); c[o + 3] = a;
      }
      chunks.push({ size, c });
    }
  }
  const head = Buffer.alloc(16 + chunks.length * 12);
  head.write('Xcur', 0, 'latin1'); head.writeUInt32LE(16, 4); head.writeUInt32LE(0x10000, 8); head.writeUInt32LE(chunks.length, 12);
  let pos = head.length;
  chunks.forEach((ch, i) => { head.writeUInt32LE(0xfffd0002, 16 + i * 12); head.writeUInt32LE(ch.size, 20 + i * 12); head.writeUInt32LE(pos, 24 + i * 12); pos += ch.c.length; });
  return Buffer.concat([head, ...chunks.map((ch) => ch.c)]);
}

// RGBA → PNG (for --preview)
function png({ w, h, rgba }) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ------------------------------------------------------------------ the theme */

// source file (its name without the S/NS shadow suffix) → the Xcursor file it becomes, then the names linked to it.
// (By what each one shows: the scheme's own names are swapped, as its install.inf says: Hsize is the up/down arrow,
// Vsize the left/right one, D1size points ↙↗ and D2size ↖↘.)
const MAP = {
  arrow: ['default', 'left_ptr', 'arrow', 'top_left_arrow', 'left_arrow', 'right_ptr', 'draft_large', 'draft_small'],
  link: ['pointer', 'hand2', 'hand1', 'hand', 'pointing_hand', '9d800788f1b08800ae810202380a0822', 'e29285e634086352946a0e7090d73106'],
  beam: ['text', 'xterm', 'ibeam', 'vertical-text'],
  cross: ['crosshair', 'cross', 'tcross', 'cross_reverse', 'diamond_cross', 'cell', 'plus'],
  help: ['help', 'question_arrow', 'whats_this', 'left_ptr_help', 'd9ce0ab605698f320427677b458ad60b', '5c6cd98b3f3ebcb1f9c7f1c204630408'],
  wait: ['progress', 'left_ptr_watch', 'half-busy', '3ecb610c1bf2410f44200f48c40d3599', '08e8e1c95fe2fc01f976f1e063a24ccd', '00000000000000020006000e7e9ffc3f'],
  busy: ['wait', 'watch', 'clock'],
  no: ['not-allowed', 'no-drop', 'forbidden', 'crossed_circle', 'circle', 'dnd-no-drop', 'dnd-none', 'pirate', 'X_cursor',
    '03b6e0fcb3499374a867c041f52298f0'],
  move: ['move', 'fleur', 'all-scroll', 'size_all', 'dnd-move', '4498f0e0c1937ffe01fd06f973665830', '9081237383d90e509aa00f00170e968f'],
  hsize: ['ns-resize', 'row-resize', 'n-resize', 's-resize', 'size_ver', 'sb_v_double_arrow', 'v_double_arrow', 'double_arrow',
    'top_side', 'bottom_side', 'split_v', '00008160000006810000408080010102', '2870a09082c103050810ffdffffe0204'],
  vsize: ['ew-resize', 'col-resize', 'e-resize', 'w-resize', 'size_hor', 'sb_h_double_arrow', 'h_double_arrow', 'left_side',
    'right_side', 'split_h', '028006030e0e7ebffc7f7070c0600140', '14fef782d02440884392942c11205230'],
  d2size: ['nwse-resize', 'nw-resize', 'se-resize', 'size_fdiag', 'bd_double_arrow', 'top_left_corner', 'bottom_right_corner',
    'c7088f0f3e6c8088236ef8e1e3e70000'],
  d1size: ['nesw-resize', 'ne-resize', 'sw-resize', 'size_bdiag', 'fd_double_arrow', 'top_right_corner', 'bottom_left_corner',
    'fcf1c3c7cd4491d801f1e1c78f100000'],
  pen: ['pencil'],
};

// Cursors whose hotspot is the middle of the shape. The source has one slip (the left/right arrows at 96 px: 9.5 px
// too high): a hotspot more than 3 px from the middle is moved there.
const CENTRED = new Set(['hsize', 'vsize', 'd1size', 'd2size', 'move', 'cross', 'busy']);
function centre(frames, what) {
  for (const f of frames) {
    for (const im of f.images) {
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) if (im.rgba[(y * im.w + x) * 4 + 3] > 200) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if (x1 < 0) continue;
      const cx = Math.floor((x0 + x1) / 2), cy = Math.floor((y0 + y1) / 2);
      if (Math.abs(im.xhot - cx) > 3 || Math.abs(im.yhot - cy) > 3) {
        console.warn(`(${what} at ${im.w} px: hotspot ${im.xhot},${im.yhot} moved to the middle, ${cx},${cy})`);
        im.xhot = cx; im.yhot = cy;
      }
    }
  }
  return frames;
}

function main(argv) {
  const [src, ...rest] = argv;
  if (!src || !rest.length) { console.error('usage: node tools/win2xcursor.js SRC-DIR OUT-THEME-DIR | SRC-DIR --preview OUT-DIR'); process.exit(2); }
  const files = fs.readdirSync(src).filter((f) => /\.(cur|ani)$/i.test(f));
  const base = (f) => f.replace(/\.(cur|ani)$/i, '').replace(/N?S$/, '').toLowerCase();

  if (rest[0] === '--preview') {
    const out = rest[1];
    fs.mkdirSync(out, { recursive: true });
    for (const f of files) {
      const frames = load(path.join(src, f)), img = frames[0].images.find((i) => i.w === 64) || frames[0].images.at(-1);
      fs.writeFileSync(path.join(out, `${base(f)}.png`), png(img));
      console.log(`${f}: ${frames.length} frame(s), sizes ${frames[0].images.map((i) => `${i.w} (hotspot ${i.xhot},${i.yhot})`).join(', ')}`);
    }
    return;
  }

  const out = rest[0], dir = path.join(out, 'cursors');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [from, [name, ...links]] of Object.entries(MAP)) {
    const f = files.find((x) => base(x) === from);
    if (!f) { console.warn(`(no ${from} cursor in ${src})`); continue; }
    const frames = load(path.join(src, f));
    fs.writeFileSync(path.join(dir, name), xcursor(CENTRED.has(from) ? centre(frames, from) : frames));
    for (const l of links) fs.symlinkSync(name, path.join(dir, l));
  }
  // the licence (MIT asks for its notice to go with every copy) and who made them
  for (let d = path.resolve(src), i = 0; i < 4; i++, d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'LICENSE'))) { fs.copyFileSync(path.join(d, 'LICENSE'), path.join(out, 'LICENSE')); break; }
  }
  fs.writeFileSync(path.join(out, 'README'), 'macOS Tahoe cursors for LiquidDesktop.\n\n'
    + 'From "MacOS Cursors for Windows" (https://github.com/dazham/MacOS-Cursors-on-Windows, MIT licence: see LICENSE),\n'
    + 'the "Tahoe and Newer / With shadow" set, drawn by Jimmyxd2 (https://github.com/jimmyxd2, https://ko-fi.com/jimmyxd2).\n'
    + 'Converted from Windows cursors by tools/win2xcursor.js; the missing cursors are inherited from LiquidCursor.\n');
  fs.writeFileSync(path.join(out, 'index.theme'), '[Icon Theme]\nName=macOS-Tahoe\nComment=macOS Tahoe cursors (MIT; from github.com/dazham/MacOS-Cursors-on-Windows, drawn by Jimmyxd2)\nInherits=LiquidCursor\n');
  console.log(`wrote ${fs.readdirSync(dir).length} cursor names to ${dir}`);
}

main(process.argv.slice(2));
