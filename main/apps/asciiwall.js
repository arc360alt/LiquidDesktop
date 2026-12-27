// Animated ASCII wallpapers, from the asciianimations project (github.com/arc360alt/asciianimations, the "Glyphscape"
// website). Its scenes are used exactly as published: the project's source is downloaded, its TypeScript types are
// stripped (Node's own stripTypeScriptTypes — no build tools), and the scene and engine modules are kept in the cache
// for the wallpaper's worker to import. A newer version of the project (new scenes, changes) is picked up by itself.
//   ~/.cache/LiquidDesktop/ascii-wallpapers/<commit>/engine/*.js, scenes/*.js, defaults.js, manifest.json
// The scenes run in a Web Worker on the desktop (renderer/js/wallpaper/ascii/), which has no access to your files or to
// LiquidDesktop's system functions — only to drawing.
const { ipcMain } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { run, broadcast, handler, cacheDir } = require('../core/common');

const REPO = 'arc360alt/asciianimations', BRANCH = 'main';
const ROOT = () => cacheDir('ascii-wallpapers');
const CHECK_EVERY = 6 * 3600e3;   // look for a newer version every 6 hours (GitHub allows 60 unsigned requests an hour)
const UA = { 'User-Agent': 'LiquidDesktop-wallpapers', Accept: 'application/vnd.github.sha' };

let syncing = null;
const stateFile = () => path.join(ROOT(), 'state.json');
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; } };
const writeState = (s) => { fs.mkdirSync(ROOT(), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); };

/** What's ready to use: { sha, url (file:// of the folder), checked, error } — or { sha: null } before the first download. */
function status() {
  const s = readState();
  const dir = s.sha ? path.join(ROOT(), s.sha) : null;
  const ok = dir && fs.existsSync(path.join(dir, 'scenes', 'index.js'));
  return { sha: ok ? s.sha : null, url: ok ? pathToFileURL(dir).href + '/' : null, checked: s.checked || 0, error: s.error || null, updated: s.updated || 0 };
}

// "from '../engine/util'" → "from '../engine/util.js'" (the browser needs the file's real name)
const fixImports = (code) => code.replace(/(\bfrom\s*|\bimport\s*)(['"])(\.{1,2}\/[^'"]+?)\2/g, (m, kw, q, spec) => (/\.(m?js|json)$/.test(spec) ? m : `${kw}${q}${spec.replace(/\.tsx?$/, '')}.js${q}`));
function strip(code, file) {
  const { stripTypeScriptTypes } = require('node:module');
  // (Node calls stripTypeScriptTypes experimental and says so on every call: not worth a line in the log each time)
  const warn = process.emitWarning;
  process.emitWarning = (w, ...a) => { if (!/stripTypeScriptTypes/.test(String(w?.message || w))) warn.call(process, w, ...a); };
  try { return fixImports(stripTypeScriptTypes(code, { mode: 'strip' })); } catch (e) { throw new Error(`${file}: ${e.message}`); } finally { process.emitWarning = warn; }
}
// the website's default look and display settings live in settings.ts next to React code: just those two objects
function defaultsModule(settingsTs) {
  const take = (name) => {
    const m = new RegExp(`export const ${name}\\s*:[^=]*=\\s*(\\{[\\s\\S]*?\\n\\});`).exec(settingsTs || '');
    if (!m) return 'null';
    try { return strip(`const x = ${m[1]};`, 'settings.ts').replace(/^const x = /, '').replace(/;\s*$/, ''); } catch { return 'null'; }
  };
  return `// From the project's src/settings.ts (its default look and display settings)\nexport const DEFAULT_LOOK = ${take('DEFAULT_LOOK')};\nexport const DEFAULT_DISPLAY = ${take('DEFAULT_DISPLAY')};\n`;
}

/** Download and prepare one version of the project. */
async function build(sha) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ld-ascii-'));
  try {
    const res = await fetch(`https://codeload.github.com/${REPO}/tar.gz/${sha}`, { headers: { 'User-Agent': UA['User-Agent'] } });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const tgz = path.join(tmp, 'src.tar.gz');
    await fsp.writeFile(tgz, Buffer.from(await res.arrayBuffer()));
    const x = await run('tar', ['-xzf', tgz, '-C', tmp, '--wildcards', '*/src/engine/*', '*/src/scenes/*', '*/src/settings.ts'], { timeout: 60000 });
    if (!x.ok) throw new Error('The download couldn’t be unpacked: ' + x.err.trim());
    const top = (await fsp.readdir(tmp)).find((n) => n !== 'src.tar.gz');
    const src = path.join(tmp, top, 'src');
    const out = path.join(ROOT(), sha + '.part');
    await fsp.rm(out, { recursive: true, force: true });
    for (const sub of ['engine', 'scenes']) {
      await fsp.mkdir(path.join(out, sub), { recursive: true });
      for (const f of await fsp.readdir(path.join(src, sub))) {
        if (!/\.ts$/.test(f) || f.endsWith('.d.ts')) continue;
        const code = await fsp.readFile(path.join(src, sub, f), 'utf8');
        await fsp.writeFile(path.join(out, sub, f.replace(/\.ts$/, '.js')), strip(code, `${sub}/${f}`));
      }
    }
    if (!fs.existsSync(path.join(out, 'scenes', 'index.js'))) throw new Error('This version of the project has no scenes/index.ts.');
    await fsp.writeFile(path.join(out, 'defaults.js'), defaultsModule(await fsp.readFile(path.join(src, 'settings.ts'), 'utf8').catch(() => '')));
    await fsp.writeFile(path.join(out, 'manifest.json'), JSON.stringify({ repo: REPO, sha, built: Date.now() }));
    const final = path.join(ROOT(), sha);
    await fsp.rm(final, { recursive: true, force: true });
    await fsp.rename(out, final);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** Is there a newer version? Download it if so. force: look now even if we looked recently. */
async function sync({ force = false } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const s = readState();
    const have = status();
    if (!force && have.sha && Date.now() - (s.checked || 0) < CHECK_EVERY) return have;
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, { headers: UA });
      if (!r.ok) throw new Error(r.status === 403 ? 'GitHub is limiting requests — try again in a while' : `GitHub answered ${r.status}`);
      const sha = (await r.text()).trim().slice(0, 40);
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub sent an unexpected answer');
      const updated = sha !== have.sha;
      if (updated || !have.sha) await build(sha);
      writeState({ sha, checked: Date.now(), updated: updated ? Date.now() : s.updated || Date.now(), error: null });
      // the older versions aren't needed any more
      for (const n of await fsp.readdir(ROOT()).catch(() => [])) if (/^[0-9a-f]{40}(\.part)?$/.test(n) && n !== sha) await fsp.rm(path.join(ROOT(), n), { recursive: true, force: true }).catch(() => {});
      if (updated) try { broadcast('ascii:updated', status()); } catch { /* no windows yet */ }
    } catch (e) {
      // offline, or GitHub unreachable: keep using what's there
      writeState({ ...s, checked: Date.now(), error: e.message });
    }
    return status();
  })().finally(() => { syncing = null; });
  return syncing;
}

function register() {
  const h = handler(ipcMain);
  h('ascii:status', status);
  h('ascii:sync', (o) => sync(o || {}));
  // look for a newer version a little after starting, then every few hours
  setTimeout(() => sync().catch(() => {}), 20_000);
  setInterval(() => sync().catch(() => {}), CHECK_EVERY).unref?.();
}
module.exports = { register, sync, status };
