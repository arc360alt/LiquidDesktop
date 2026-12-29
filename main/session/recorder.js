// Screen recording (the screenshot tool's Record mode): wf-recorder records the screen (all or part of it) through
// the compositor's screencopy protocol, with the microphone or what the computer plays (PulseAudio / PipeWire),
// and encodes it on the graphics card when it can (NVENC on NVIDIA, VA-API on AMD / Intel), on the processor
// otherwise (it uses ffmpeg's encoders, so the same ones are tried in the same order).
// Without wf-recorder (FreeTNU doesn't package it), main/helpers/screencopy-record.py reads the screen through the
// same protocol and gives the frames to ffmpeg itself: the same encoders and sound, with only Python and ffmpeg.
// Saved to ~/Videos/ScreenRecordings (Settings › General › Screen Recordings) when you stop it.
const { ipcMain, webContents, app } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const HOME = os.homedir();
const FORMATS = { mp4: 'aac', mov: 'aac', mkv: 'libopus', webm: 'libopus' };
const broadcast = (ch, ...a) => { for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() !== 'webview') wc.send(ch, ...a); };
const out = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 3000 }, (err, so) => resolve(err ? '' : String(so).trim())));
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

let mode = 'windowed';
let rec = null;        // { proc, file, started, opts }
let recorder = null;   // { kind: 'wf-recorder' | 'ffmpeg', bin }, once found ({} when neither works)
const HELPER = path.join(__dirname, '..', 'helpers', 'screencopy-record.py');

const onPath = (b) => { for (const d of (process.env.PATH || '/usr/bin').split(':')) if (exists(path.join(d, b))) return path.join(d, b); return ''; };
const findRecorder = () => {
  if (recorder) return recorder.kind ? recorder : null;
  const wf = onPath('wf-recorder'), py = onPath('python3');
  recorder = wf ? { kind: 'wf-recorder', bin: wf } : onPath('ffmpeg') && py ? { kind: 'ffmpeg', bin: py } : {};
  return recorder.kind ? recorder : null;
};
const nvidia = () => exists('/proc/driver/nvidia/version') || exists('/sys/module/nvidia_drm');
const renderNode = () => ['/dev/dri/renderD128', '/dev/dri/renderD129'].find(exists);

// the video encoders to try, best first: the first one that starts is used
// (size: H.264 on NVIDIA stops at 4096 pixels wide/high; a recording of several monitors is often wider, so HEVC first)
function encoders(format, size = { w: 0, h: 0 }) {
  const node = renderNode(), list = [];
  const enc = (name, opts, pix = 'yuv420p') => list.push({ name, opts, pix });
  const vaapi = (name, opts = {}) => node && list.push({ name, opts, device: node });
  if (format === 'webm') {
    if (nvidia()) enc('av1_nvenc', { preset: 'p4', cq: 32 });
    vaapi('av1_vaapi', { qp: 120 });
    vaapi('vp9_vaapi', { global_quality: 60 });
    enc('libvpx-vp9', { deadline: 'realtime', 'cpu-used': 8, 'row-mt': 1, crf: 34, b: 0 });
    return list;
  }
  if (nvidia() && Math.max(size.w, size.h) > 4096) enc('hevc_nvenc', { preset: 'p4', cq: 25 });
  if (nvidia()) enc('h264_nvenc', { preset: 'p4', cq: 23 });
  vaapi('h264_vaapi', { qp: 23 });
  enc('libx264', { preset: 'veryfast', crf: 23 });
  return list;
}
// …as wf-recorder's options (-c codec, -d device, -x pixel format, -p option=value)…
const wfArgs = (e) => ['-c', e.name, ...(e.device ? ['-d', e.device] : []), ...(e.pix ? ['-x', e.pix] : []), ...Object.entries(e.opts).flatMap(([k, v]) => ['-p', `${k}=${v}`])];
// …and as ffmpeg's (VA-API encoders take frames uploaded to the graphics card)
const ffArgs = (e) => [...(e.device ? ['-vaapi_device', e.device, '-vf', 'format=nv12,hwupload'] : ['-pix_fmt', e.pix]), '-c:v', e.name,
  ...Object.entries(e.opts).flatMap(([k, v]) => [k === 'b' ? '-b:v' : `-${k}`, String(v)])];   // (-b alone would set the sound's too)

// the folder recordings go in: the setting, else ~/Videos/ScreenRecordings (your own Videos folder if it's renamed)
async function folder(dir) {
  if (dir) return dir.replace(/^~(?=\/|$)/, HOME);
  const videos = (await out('xdg-user-dir', ['VIDEOS'])) || path.join(HOME, 'Videos');
  return path.join(videos && videos !== HOME ? videos : path.join(HOME, 'Videos'), 'ScreenRecordings');
}

// the PulseAudio sources: the microphone, and the "monitor" of the speakers (what the computer plays)
async function audioSources(opts) {
  const list = [];
  if (opts.mic) list.push((await out('pactl', ['get-default-source'])) || 'default');
  if (opts.desktop) { const sink = await out('pactl', ['get-default-sink']); if (sink) list.push(sink + '.monitor'); }
  return list;
}

/** Start one wf-recorder; resolves once it's recording, rejects with its error when it can't start. */
function launch(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(findRecorder().bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', done = false;
    const ok = () => { if (!done) { done = true; resolve(proc); } };
    const hear = (d) => {
      err = (err + d).slice(-4000);
      if (/Recording|frame=\s*\d/i.test(err)) ok();
    };
    proc.stdout.on('data', hear);
    proc.stderr.on('data', hear);
    proc.on('error', (e) => { if (!done) { done = true; reject(e); } });
    proc.on('exit', (code) => { if (!done) { done = true; reject(Object.assign(new Error(lastLine(err) || `${findRecorder().kind} stopped (${code})`), { fullLog: err })); } });
    setTimeout(ok, 2500);   // it hasn't said so, but it hasn't failed either
  });
}
// ffmpeg's video options, with the even-size crop joined to a VA-API upload (one -vf only)
const ffVideo = (enc, even) => {
  const a = ffArgs(enc), vf = a.indexOf('-vf');
  if (vf < 0) return [...even, ...a];
  a[vf + 1] = `${even[1]},${a[vf + 1]}`;
  return a;
};
const lastLine = (s) => s.split('\n').map((l) => l.trim()).filter((l) => l && !/^\s*(frame|size)=/.test(l)).pop() || '';

async function start(o = {}) {
  if (rec) throw new Error('Already recording');
  if (mode !== 'session' || !process.env.WAYLAND_DISPLAY) throw new Error('Screen recording works in the LiquidDesktop session');
  const how = findRecorder();
  if (!how) throw new Error('Screen recording needs wf-recorder, or ffmpeg and Python 3 (install the wf-recorder or ffmpeg package)');
  const format = FORMATS[o.format] ? o.format : 'mp4';
  const fps = [24, 30, 60].includes(+o.fps) ? +o.fps : 60;
  // most encoders want even sizes
  const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
  // and an area inside the screen (the compositor's layout coordinates, like the screenshot tool's)
  const C = require('./compositor').get();
  const mons = C?.monitors().length ? C.monitors() : [{ x: 0, y: 0, w: 1920, h: 1080 }];
  const sw = Math.max(...mons.map((m) => m.x + m.w)), sh = Math.max(...mons.map((m) => m.y + m.h));
  const x = Math.min(Math.max(0, Math.round(o.x || 0)), sw - 16), y = Math.min(Math.max(0, Math.round(o.y || 0)), sh - 16);
  const r = { x, y, w: even(Math.min(o.w || 0, sw - x)), h: even(Math.min(o.h || 0, sh - y)) };
  if (r.w < 16 || r.h < 16) throw new Error('That area is too small to record');

  const dir = await folder(o.dir);
  await fsp.mkdir(dir, { recursive: true });
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const file = path.join(dir, `Screen Recording ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} at ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.${format}`);

  // one sound source: wf-recorder records one (the microphone when both are asked for, with what the computer
  // plays mixed in by PipeWire's monitor of the speakers when only that is)
  const sources = await audioSources(o);
  const audio = sources.length ? [`--audio=${sources[0]}`, '-C', FORMATS[format]] : [];
  // the ffmpeg way reads one monitor: the one the area's middle is on, in that monitor's own coordinates
  const mon = mons.find((m) => r.x + r.w / 2 >= m.x && r.x + r.w / 2 < m.x + m.w && r.y + r.h / 2 >= m.y && r.y + r.h / 2 < m.y + m.h) || mons[0];
  const lx = Math.max(0, r.x - mon.x), ly = Math.max(0, r.y - mon.y);
  const local = { x: lx, y: ly, w: even(Math.min(r.w, mon.w - lx)), h: even(Math.min(r.h, mon.h - ly)) };
  const ffAudio = sources.length ? ['-f', 'pulse', '-thread_queue_size', '1024', '-i', sources[0], '-c:a', FORMATS[format]] : [];
  // (an odd size from a scaled monitor: the encoders want even ones)
  const ffEven = ['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2'];

  let lastErr = null;
  for (const enc of encoders(format, r)) {
    try {
      const args = how.kind === 'wf-recorder'
        ? ['-y', '-g', `${r.x},${r.y} ${r.w}x${r.h}`, '-r', String(fps), ...wfArgs(enc), ...audio, '-f', file]
        : [HELPER, mon.name || '', local.x, local.y, local.w, local.h, fps, '--', ...ffAudio, ...ffVideo(enc, ffEven), file].map(String);
      const proc = await launch(args);
      rec = { proc, file, started: Date.now(), encoder: enc.name, stopping: null };
      proc.on('exit', () => {
        if (rec?.proc !== proc || rec.stopping) return;   // stopped on purpose: stop() reports it
        // it stopped by itself (the screen went away, the disk filled…): what was recorded is still saved
        const was = rec; rec = null;
        broadcast('rec:changed', { recording: false, file: exists(was.file) ? was.file : null, error: 'The recording stopped unexpectedly' });
      });
      broadcast('rec:changed', status());
      return status();
    } catch (e) {
      lastErr = e;
      await fsp.rm(file, { force: true }).catch(() => {});
    }
  }
  throw new Error('Could not start recording: ' + (lastErr?.message || 'no video encoder works'));
}

function stop() {
  if (!rec) return Promise.resolve({ file: null });
  if (rec.stopping) return rec.stopping;
  const r = rec;
  r.stopping = new Promise((resolve) => {
    const hard = setTimeout(() => r.proc.kill('SIGKILL'), 12000);
    r.proc.once('exit', () => {
      clearTimeout(hard);
      if (rec === r) rec = null;
      const file = exists(r.file) ? r.file : null;
      broadcast('rec:changed', { recording: false, file, seconds: Math.round((Date.now() - r.started) / 1000) });
      resolve({ file });
    });
    // (SIGINT: wf-recorder, or the helper's ffmpeg, finishes the file properly)
    r.proc.kill('SIGINT');
  });
  return r.stopping;
}

const status = () => ({
  // Record is offered whenever the session can record; without wf-recorder or ffmpeg, starting says what to install
  supported: mode === 'session' && !!process.env.WAYLAND_DISPLAY, ffmpeg: !!findRecorder(), via: findRecorder()?.kind || null,
  recording: !!rec, started: rec?.started || 0, file: rec?.file || null, encoder: rec?.encoder || null,
});

function register(o = {}) {
  mode = o.mode || 'windowed';
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { __error: e.message }; } });
  h('rec:start', start);
  h('rec:stop', stop);
  h('rec:status', status);
  h('rec:folder', (dir) => folder(dir));
  // logging out mid-recording: finish the file properly first
  let quitting = false;
  app.on('before-quit', (e) => {
    if (!rec || quitting) return;
    quitting = true; e.preventDefault();
    stop().finally(() => app.quit());
  });
}

module.exports = { register, stop };
