// Screen recording (the screenshot tool's Record mode): wf-recorder records the screen (all or part of it) through
// the compositor's screencopy protocol, with the microphone or what the computer plays (PulseAudio / PipeWire),
// and encodes it on the graphics card when it can (NVENC on NVIDIA, VA-API on AMD / Intel), on the processor
// otherwise (it uses ffmpeg's encoders, so the same ones are tried in the same order).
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
let recorder = null;   // wf-recorder's path, once found

const findRecorder = () => {
  if (recorder !== null) return recorder;
  for (const d of (process.env.PATH || '/usr/bin').split(':')) if (exists(path.join(d, 'wf-recorder'))) return (recorder = path.join(d, 'wf-recorder'));
  return (recorder = '');
};
const nvidia = () => exists('/proc/driver/nvidia/version') || exists('/sys/module/nvidia_drm');
const renderNode = () => ['/dev/dri/renderD128', '/dev/dri/renderD129'].find(exists);

// the video encoders to try, best first: the first one that starts is used
// (size: H.264 on NVIDIA stops at 4096 pixels wide/high; a recording of several monitors is often wider, so HEVC first)
function encoders(format, size = { w: 0, h: 0 }) {
  const node = renderNode(), list = [];
  // (wf-recorder's -p passes an option to the encoder)
  const p = (o) => Object.entries(o).flatMap(([k, v]) => ['-p', `${k}=${v}`]);
  const vaapi = (codec, extra = {}) => node && list.push({ name: codec, args: ['-c', codec, '-d', node, ...p(extra)] });
  if (format === 'webm') {
    if (nvidia()) list.push({ name: 'av1_nvenc', args: ['-c', 'av1_nvenc', '-x', 'yuv420p', ...p({ preset: 'p4', cq: 32 })] });
    vaapi('av1_vaapi', { qp: 120 });
    vaapi('vp9_vaapi', { global_quality: 60 });
    list.push({ name: 'libvpx-vp9', args: ['-c', 'libvpx-vp9', '-x', 'yuv420p', ...p({ deadline: 'realtime', 'cpu-used': 8, 'row-mt': 1, crf: 34, b: 0 })] });
    return list;
  }
  if (nvidia() && Math.max(size.w, size.h) > 4096) list.push({ name: 'hevc_nvenc', args: ['-c', 'hevc_nvenc', '-x', 'yuv420p', ...p({ preset: 'p4', cq: 25 })] });
  if (nvidia()) list.push({ name: 'h264_nvenc', args: ['-c', 'h264_nvenc', '-x', 'yuv420p', ...p({ preset: 'p4', cq: 23 })] });
  vaapi('h264_vaapi', { qp: 23 });
  list.push({ name: 'libx264', args: ['-c', 'libx264', '-x', 'yuv420p', ...p({ preset: 'veryfast', crf: 23 })] });
  return list;
}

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
    const proc = spawn(findRecorder(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', done = false;
    const ok = () => { if (!done) { done = true; resolve(proc); } };
    const hear = (d) => {
      err = (err + d).slice(-4000);
      if (/Recording|frame=\s*\d/i.test(err)) ok();
    };
    proc.stdout.on('data', hear);
    proc.stderr.on('data', hear);
    proc.on('error', (e) => { if (!done) { done = true; reject(e); } });
    proc.on('exit', (code) => { if (!done) { done = true; reject(Object.assign(new Error(lastLine(err) || `wf-recorder stopped (${code})`), { fullLog: err })); } });
    setTimeout(ok, 2500);   // it hasn't said so, but it hasn't failed either
  });
}
const lastLine = (s) => s.split('\n').map((l) => l.trim()).filter((l) => l && !/^\s*(frame|size)=/.test(l)).pop() || '';

async function start(o = {}) {
  if (rec) throw new Error('Already recording');
  if (mode !== 'session' || !process.env.WAYLAND_DISPLAY) throw new Error('Screen recording works in the LiquidDesktop session');
  if (!findRecorder()) throw new Error('Screen recording needs wf-recorder (install the wf-recorder package)');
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

  let lastErr = null;
  for (const enc of encoders(format, r)) {
    try {
      const proc = await launch(['-y', '-g', `${r.x},${r.y} ${r.w}x${r.h}`, '-r', String(fps), ...enc.args, ...audio, '-f', file]);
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
    // (SIGINT: wf-recorder finishes the file properly)
    r.proc.kill('SIGINT');
  });
  return r.stopping;
}

const status = () => ({
  // Record is offered whenever the session can record; without wf-recorder, starting says what to install
  supported: mode === 'session' && !!process.env.WAYLAND_DISPLAY, ffmpeg: !!findRecorder(),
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
