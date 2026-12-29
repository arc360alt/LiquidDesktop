// The hand-over from the boot screen (Plymouth) to the login screen or the desktop, without a flash. Lumen OS
// (LIQUID_PLYMOUTH=1, set in greetd's config for the greeter and for auto-login) runs `plymouth deactivate` just
// before the greeter starts: Plymouth lets go of the screen but leaves its picture up. Once our first frame is on
// screen we end it with `plymouth quit --retain-splash`, so its picture stays until ours covers it.
// Lumen ends Plymouth itself a few seconds later anyway, for versions without this (its docs/boot.md).
const { execFile } = require('child_process');

let done = false;
function quitSplash(why) {
  if (done || process.env.LIQUID_PLYMOUTH !== '1') return;
  done = true;
  // (errors don't matter: Plymouth may not be running, or may already have been ended)
  execFile('plymouth', ['quit', '--retain-splash'], { timeout: 10000 }, (e) => {
    console.log('[plymouth] quit after', why, e ? `(${e.code === 'ENOENT' ? 'not installed' : e.message.split('\n')[0]})` : '');
  });
}

/** fn, once a window's next frames have been drawn (two animation frames after it's shown; 2 s at most). */
function afterFrames(win, fn) {
  if (!win || win.isDestroyed()) return;
  let called = false;
  const once = () => { if (!called) { called = true; fn(); } };
  win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))', true)
    .catch(() => {}).then(once);
  setTimeout(once, 2000);
}

/** End the boot screen once a window's next frames have been drawn. */
function quitAfterFrame(win, why) {
  if (done || process.env.LIQUID_PLYMOUTH !== '1') return;
  afterFrames(win, () => setTimeout(() => quitSplash(why), 50));
}

module.exports = { quitSplash, quitAfterFrame, afterFrames };
