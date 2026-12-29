// Game Mode: what happens while a game is full screen and in front, like the Mac's.
//
//   - the monitor it's on runs at a variable refresh rate (VRR / FreeSync / G-Sync) if it can, and the game may
//     tear rather than wait for the screen if it asks to (compositor/output.c; Settings › Games decides both);
//   - the Gaming Focus comes on, so notifications wait (the shell does that: session:gameMode);
//   - the power mode goes to Performance, and back to what it was afterwards (power-profiles-daemon, if there is one).
//
// A window counts as a game if it says so (the content-type protocol: SDL 2.30+, Proton, gamescope), if it's a Steam
// game (its class is steam_app_N), or if the app's desktop entry is in the Game category.
//
// It can also be turned on by hand (Control Center's Game Mode control): then the Focus and the power mode stay on
// until it's turned off again, and any window that's full screen in front gets the display's variable refresh rate,
// game or not (for games that don't say what they are).
const fs = require('fs');

let cfg = { enabled: true, vrr: true, tearing: false, focus: true, performance: true };
let wm = null, toShell = () => {};
let active = null;            // the managed window Game Mode is on for
let manual = false;           // turned on by hand (Control Center)
let effects = false;          // the Focus and the power mode are on (for a game in front, or by hand)
let skip = null;              // turned off by hand while this game was in front: not again until you leave it
let savedProfile = null;      // the power mode before Game Mode
let checking = 0;
const verdicts = new Map();   // window id → true / false (asked once per window)

// desktop entries in the Game category, by file name and StartupWMClass (lower case), read once and refreshed now and then
let gameClasses = null, readAt = 0;
function gameEntries() {
  if (gameClasses && Date.now() - readAt < 60000) return gameClasses;
  const set = new Set();
  try {
    const { APP_DIRS } = require('../core/system');
    for (const dir of APP_DIRS) {
      let names = [];
      try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.desktop')); } catch { continue; }
      for (const n of names) {
        let text = '';
        try { text = fs.readFileSync(require('path').join(dir, n), 'utf8'); } catch { continue; }
        const main = text.split(/^\[(?!Desktop Entry\])/m)[0];
        const cats = /^Categories=(.*)$/m.exec(main)?.[1] || '';
        if (!/(^|;)Game(;|$)/.test(cats)) continue;
        set.add(n.replace(/\.desktop$/, '').toLowerCase());
        const wc = /^StartupWMClass=(.*)$/m.exec(main)?.[1];
        if (wc) set.add(wc.trim().toLowerCase());
      }
    }
  } catch { /* no app folders */ }
  gameClasses = set; readAt = Date.now();
  return set;
}

async function isGame(w) {
  if (verdicts.has(w.id)) return verdicts.get(w.id);
  const cls = (w.wmClass || []).filter(Boolean).map((c) => String(c).toLowerCase());
  let yes = cls.some((c) => /^steam_app_\d+$/.test(c) || c === 'gamescope');
  if (!yes) { const g = gameEntries(); yes = cls.some((c) => g.has(c) || [...g].some((e) => e.endsWith('.' + c))); }
  if (!yes) yes = await wm.saysGame(w);
  // (a "no" isn't kept: the game may say what it is only after its first frame)
  if (yes) verdicts.set(w.id, true);
  return yes;
}

async function setPower(on) {
  if (on && !cfg.performance) return;
  const power = require('../hardware/power');
  try {
    const st = await power.state();
    if (!st.available || !st.profiles.includes('performance')) return;
    if (on && st.active !== 'performance') { savedProfile = st.active; await power.set('performance'); }
    else if (!on && savedProfile) { await power.set(savedProfile); savedProfile = null; }
  } catch (e) { console.error('[gamemode] power mode:', e.message); }
}

const state = () => ({ on: manual || !!active, manual, active: !!active, title: active?.title || null });
// the parts that aren't about one window (the power mode, the Focus, the notice): on while a game is in front or
// while it's on by hand
function sync() {
  const want = manual || !!active;
  if (want === effects) { toShell('session:gameModeState', state()); return; }
  effects = want;
  setPower(want);
  // (manual: you turned it on yourself, so there's no notice to tell you)
  toShell('session:gameMode', { on: want, title: active?.title || null, focus: cfg.focus, manual: want && manual && !active });
  toShell('session:gameModeState', state());
}
function enter(w) {
  active = w;
  wm.setGameMode(w, cfg);
  sync();
  console.log('[gamemode] on for', JSON.stringify(w.title));
}
function leave() {
  if (!active) return;
  active = null;
  wm.setGameMode(null);
  sync();
  console.log('[gamemode] off');
}

// after every change of windows: is the window in front a game, full screen?
async function check() {
  const n = ++checking;
  const w = wm.focused;
  const want = (cfg.enabled || manual) && w && w.fullscreen && !w.minimized && !wm.locked ? w : null;
  if (!want || want.id !== skip) skip = null;
  if (!want || skip) { if (active) leave(); return; }
  if (active === want) return;
  const game = manual || await isGame(want);
  if (n !== checking) return;   // something changed meanwhile
  if (!game) { if (active) leave(); return; }
  if (active) leave();
  enter(want);
}

function register({ wm: theWm, toShell: send }) {
  wm = theWm; toShell = send;
  const { ipcMain } = require('electron');
  wm.on('changed', () => { check().catch((e) => console.error('[gamemode]', e)); });
  ipcMain.on('wm:setGameMode', (_e, o) => {
    cfg = { enabled: o?.enabled !== false, vrr: o?.vrr !== false, tearing: !!o?.tearing, focus: o?.focus !== false, performance: o?.performance !== false };
    if (active) { if (!cfg.enabled) leave(); else wm.setGameMode(active, cfg); } else check().catch(() => {});
  });
  ipcMain.handle('wm:gameModeState', () => state());
  // Control Center's Game Mode control
  ipcMain.handle('wm:setGameModeManual', async (_e, on) => {
    manual = !!on;
    console.log('[gamemode] by hand:', manual ? 'on' : 'off');
    // off: off now, even for the game in front (it comes on by itself again the next time you go back to a game)
    if (manual) skip = null;
    else if (active) { skip = active.id; leave(); }
    sync();
    await check().catch(() => {});
    return state();
  });
}

module.exports = { register };
