// Offscreen test harness: renders LiquidDesktop without showing a window, runs scripted steps, saves screenshots.
//   electron tools/shot.js <outdir> [steps.json]
// steps: [{ "js": "...", "wait": 800, "shot": "name" }, ...]
const { app, BrowserWindow } = require('electron');
// SHOT_PROFILE=<dir> (see below), SHOT_SIZE=2560x1600 (the window, in pixels) and SHOT_SCALE=1.5 (fractional scaling: CSS pixels = size / scale)
const [shotW, shotH] = (process.env.SHOT_SIZE || '1440x900').split('x').map(Number);
if (process.env.SHOT_SCALE) app.commandLine.appendSwitch('force-device-scale-factor', process.env.SHOT_SCALE);
const path = require('path');
const fs = require('fs');
// SHOT_PROFILE=<dir>: a separate profile (settings, widgets), so a test run doesn't change your own
if (process.env.SHOT_PROFILE) app.setPath('userData', path.resolve(process.env.SHOT_PROFILE));
const system = require('../main/core/system');

const out = process.argv[2] || 'shots';
const steps = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : [{ wait: 2500, shot: 'desktop' }];
app.commandLine.appendSwitch('enable-features', 'BackdropFilterSVG');
app.on('web-contents-created', (_e, wc) => wc.on('will-attach-webview', (_ev, prefs) => {
  prefs.preload = path.join(__dirname, '..', 'main', 'preload', 'webview-preload.js'); prefs.contextIsolation = true; prefs.nodeIntegration = false; prefs.sandbox = true;
}));
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const sc = Number(process.env.SHOT_SCALE) || 1;
  const win = new BrowserWindow({ width: Math.round(shotW / sc), height: Math.round(shotH / sc), show: false, webPreferences: {
    offscreen: true, preload: path.join(__dirname, '..', 'main', 'preload', 'preload.js'), contextIsolation: true, webviewTag: true, sandbox: false } });
  win.webContents.setFrameRate(30);
  system.register({ getWindow: () => win, mode: 'windowed' });
  require('../main/apps/browser').register();
  if (process.env.SW_DEBUG) {
    const { session } = require('electron');
    const sw = session.fromPartition('persist:browser').serviceWorkers;
    sw.on('console-message', (_e, d) => console.log('[sw]', JSON.stringify(d).slice(0, 300)));
    setInterval(() => console.log('[sw running]', JSON.stringify(sw.getAllRunning()).slice(0, 300)), 5000);
  }
  require('../main/apps/appstore').register();
  require('../main/login/sddm').register();
  require('../main/connectivity/bluetooth').register();
  require('../main/connectivity/airpods').register();
  require('../main/connectivity/kdeconnect').register();
  require('../main/session/appmenu').register({});
  require('../main/hardware/audio').register(require('electron').ipcMain);
  require('../main/apps/defaultapps').register({ mode: 'windowed' });
  require('../main/apps/android').register();
  require('../main/hardware/drives').register();
  require('../main/hardware/power').register();
  require('../main/hardware/openrgb').register();
  require('../main/hardware/keyboard').register();
  require('../main/session/appthemes').register({ mode: 'windowed' });
  require('../main/session/clipboard').register({});
  require('../main/hardware/printing').register();
  require('../main/connectivity/vpn').register();
  require('../main/connectivity/mirror').register();
  require('../main/session/idle').registerIpc();
  require('../main/session/autostart').register({});
  require('../main/hardware/battery').register();
  require('../main/login/fingerprint').register();
  require('../main/apps/games').register();
  require('../main/apps/journal').register();
  require('../main/apps/archive').register();
  require('../main/apps/ocr').register();
  require('../main/apps/console').register();
  require('../main/apps/shortcuts').register();
  require('../main/core/lumen').register();
  require('../main/hardware/sensors').register();
  require('../main/apps/asciiwall').register();
  require('../main/connectivity/homeassistant').register();
  require('../main/addons/addons').register();
  require('../main/apps/adminfs').register();
  require('../main/apps/medialib').register();
  require('../main/apps/finder').register();
  require('../main/session/a11y').register({});
  require('../main/apps/backups').register({ mode: 'windowed' });   // (no schedule outside a session)
  require('../main/session/portal').register({});
  require('../main/session/notifications').register({ resolveIcon: require('../main/core/system').resolveIcon });
  require('../main/session/tray').register({ resolveIcon: require('../main/core/system').resolveIcon });
  win.webContents.on('console-message', (e) => { const m = e.message ?? e; if (/error|LiquidDesktop/i.test(String(m))) console.log('[console]', m); });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { mode: 'windowed' } });
  for (const s of steps) {
    // { reload: true }: start the desktop again (after a step changed settings it reads only at start, like Setup)
    if (s.reload) await new Promise((r) => { win.webContents.once('did-finish-load', r); win.webContents.reload(); });
    if (s.js) { try { const r = await win.webContents.executeJavaScript(s.js); if (r !== undefined) console.log('[js]', JSON.stringify(r)); } catch (e) { console.log('[js error]', e.message); } }
    await new Promise((r) => setTimeout(r, s.wait ?? 600));
    if (s.shot) { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, s.shot + '.png'), img.toPNG()); console.log('saved', s.shot); }
  }
  app.exit(0);
});
