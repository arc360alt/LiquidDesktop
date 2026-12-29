// Programs started by LiquidDesktop get only their own input/output, not LiquidDesktop's open files.
//
// Electron's main process holds ~100 descriptors that aren't close-on-exec: Chromium's connections to its GPU,
// network and page processes, shared memory, caches. Node's child_process passes them all to every program it
// starts. A program that keeps running (nmcli monitor, the sleep inhibitor, kdeconnectd, the apps you open) then
// holds the other ends of those connections, so when LiquidDesktop quits or restarts, its GPU, network and page
// processes never notice and live on — hundreds of MB each, every restart (and a stray sleep inhibitor too).
//
// Every spawn (spawn, execFile, exec, fork — they all end in ChildProcess.prototype.spawn) is started through
// bash, which closes everything but the descriptors the child is meant to have, then execs the program in its own
// place (same pid, same argv[0]). A program that doesn't exist is left to fail as before (the 'error' event).
// LIQUID_KEEP_FDS=1 turns this off. direct(fn) starts what fn spawns as Node would, without bash: for a short-lived
// helper whose result must not depend on the shell (the lock screen's password check).
// /bin/bash isn't always GNU bash (FreeTNU's is its own shell, tsh, which once lacked `exec -a`, and then every
// program started this way failed with exit 127), so the snippet is tried once first: if `exec -a` fails, programs
// are started without setting their argv[0]; if even that fails, Node starts them itself.
const fs = require('fs');
const path = require('path');
const { ChildProcess, spawnSync } = require('child_process');

const BASH = ['/usr/bin/bash', '/bin/bash'].find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });
// $1 = first descriptor to close, $2 = program, $3 = its argv[0], then its arguments
const CLOSE = 'k=$1 f=$2 a=$3; shift 3; for d in /proc/$$/fd/*; do n=${d##*/}; '
  + '[ "$n" -ge "$k" ] 2>/dev/null && eval "exec $n>&-"; done 2>/dev/null; ';
const SNIPPETS = [CLOSE + 'exec -a "$a" "$f" "$@"', CLOSE + 'exec "$f" "$@"'];

// The first snippet this shell runs correctly: it must exec the program it's given (the shell itself, told to
// exit 42) with its arguments. null if none works. (spawnSync's arguments, unlike ChildProcess.prototype.spawn's,
// don't start with argv[0].)
function workingSnippet() {
  for (const snippet of SNIPPETS) {
    try {
      const r = spawnSync(BASH, ['-c', snippet, 'liquid-exec', '3', BASH, 'liquid-probe', '-c', 'exit 42'],
        { stdio: 'ignore', timeout: 3000 });
      if (r.status === 42) return snippet;
    } catch { /* try the next */ }
  }
  return null;
}

const runnable = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };
function found(file, envPairs) {
  if (file.includes('/')) return runnable(file);
  const pair = (envPairs || []).find((e) => e.startsWith('PATH='));
  const dirs = (pair ? pair.slice(5) : process.env.PATH || '/usr/bin:/bin').split(':');
  return dirs.some((d) => d && runnable(path.join(d, file)));
}

let installed = false, bypass = 0;
/** Run fn (which spawns synchronously, as spawn/execFile do) with programs started directly, not through bash. */
function direct(fn) { bypass++; try { return fn(); } finally { bypass--; } }
function install() {
  if (installed || !BASH || process.platform !== 'linux' || process.env.LIQUID_KEEP_FDS === '1') return;
  installed = true;
  const snippet = workingSnippet();
  if (!snippet) { console.warn(`[cleanspawn] ${BASH} can’t run the start-up snippet: programs are started directly`); return; }
  if (snippet !== SNIPPETS[0]) console.warn(`[cleanspawn] ${BASH} has no \`exec -a\`: programs are started without their own argv[0]`);
  const orig = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    try {
      if (!bypass && options && typeof options.file === 'string' && Array.isArray(options.args) && found(options.file, options.envPairs)) {
        // keep the child's own stdio slots (0–2, plus any extra pipes or fork()'s IPC channel)
        const keep = Math.max(3, Array.isArray(options.stdio) ? options.stdio.length : 3);
        const argv0 = options.args[0] ?? options.file;
        options = { ...options, file: BASH, args: ['liquid-exec', '-c', snippet, 'liquid-exec', String(keep), options.file, argv0, ...options.args.slice(1)] };
      }
    } catch { /* leave it as it was */ }
    return orig.call(this, options);
  };
}

module.exports = { install, direct };
