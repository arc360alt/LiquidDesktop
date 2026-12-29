// Shortcuts' back end: the "Run Shell Script" action. The script gets the previous action's result on its standard
// input (and as $1), and what it prints is its own result, passed on to the next action, like the Mac's.
const { ipcMain } = require('electron');
const os = require('os');
const { run, handler } = require('../core/common');

function register() {
  const h = handler(ipcMain);
  h('shortcuts:shell', async (script, input = '', shellName = 'sh') => {
    const sh = ['sh', 'bash', 'zsh', 'python3'].includes(shellName) ? shellName : 'sh';
    const args = sh === 'python3' ? ['-c', String(script), String(input)] : ['-c', String(script), 'shortcut', String(input)];
    const r = await run(sh, args, { timeout: 60000, input: String(input), cwd: os.homedir() });
    return { ok: r.ok, code: r.code, out: r.out.replace(/\n$/, ''), err: r.err.trim().slice(-2000) };
  });
}

module.exports = { register };
