// Screenshot of a LiquidDesktop Wayland session as PNG, for checking what a session (nested, or headless with
// tools/wl-test.sh) really shows, with no screenshot tool installed. It asks the session's compositor itself
// (compositor/ipc.c, capture-output) through the window manager's socket, so it sees exactly what's drawn.
//   node tools/wlshot.js out.png              the main monitor
//   node tools/wlshot.js out.png HEADLESS-2   another monitor, by name
//   node tools/wlshot.js --list               the monitors
// It uses the compositor's tools socket ($LIQUID_TOOL_SOCKET, else the only liquid-wm.*.tools.sock in
// $XDG_RUNTIME_DIR), which only answers questions, so LiquidDesktop keeps running undisturbed.
// (No node? ELECTRON_RUN_AS_NODE=1 electron tools/wlshot.js …)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Compositor } = require(path.join(__dirname, '..', 'main', 'session', 'compositor.js'));

const args = process.argv.slice(2);
const list = args.includes('--list');
const [out = 'wlshot.png', which = '*'] = args.filter((a) => !a.startsWith('--'));

function socketPath() {
  if (process.env.LIQUID_TOOL_SOCKET) return process.env.LIQUID_TOOL_SOCKET;
  const dir = process.env.XDG_RUNTIME_DIR || '/tmp';
  const found = fs.readdirSync(dir).filter((f) => /^liquid-wm\..*\.tools\.sock$/.test(f));
  if (found.length !== 1) {
    console.error(found.length ? `several sessions (${found.join(', ')}): set LIQUID_TOOL_SOCKET` : `no LiquidDesktop session in ${dir}`);
    process.exit(2);
  }
  return path.join(dir, found[0]);
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
/** BGRA pixels → an RGB PNG. */
function png(w, h, bgra) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, j = o + 1 + x * 3;
      raw[j] = bgra[i + 2]; raw[j + 1] = bgra[i + 1]; raw[j + 2] = bgra[i];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  const c = new Compositor(socketPath());
  try { await c.connect(2000); } catch (e) { console.error(e.message); process.exit(1); }
  if (list) {
    const r = await c.request('outputs');
    for (const o of (r && r.outputs) || []) console.log(`${o.primary ? '*' : ' '} ${o.name}  ${o.enabled ? `${o.lw}x${o.lh}+${o.x}+${o.y}  scale ${o.scale}` : 'off'}`);
    process.exit(0);
  }
  const shot = await c.capture('output', which);
  if (!shot) { console.error(`no picture of ${which === '*' ? 'the main monitor' : which}`); process.exit(1); }
  fs.writeFileSync(out, png(shot.w, shot.h, shot.data));
  console.log(`${out}: ${shot.w}x${shot.h}`);
  process.exit(0);
})();
