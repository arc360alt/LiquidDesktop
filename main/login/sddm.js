// Login screen settings: which display manager runs, which SDDM theme is really in effect (and which file
// decides it), whether the LiquidDesktop theme can load, recent greeter errors, and fixing all of that.
// SDDM reads /usr/lib/sddm/sddm.conf.d/*, then /etc/sddm.conf.d/* (alphabetically), then /etc/sddm.conf;
// the last value wins. KDE's newer Plasma Login Manager has no themes, so it is detected and can be swapped.
// Works with systemd and with OpenRC (Gentoo, Artix…), where the login manager is Gentoo's "display-manager"
// service and /etc/conf.d/display-manager says which one it starts.
const { ipcMain, nativeImage } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sudoStatus, checkSudo, sudoScript } = require('../apps/appstore');

const OURS = 'liquid-desktop';
const OUR_CONF = '/etc/sddm.conf.d/zz-liquid-desktop.conf';
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 8000, env: { ...process.env, LC_ALL: 'C' } }, (err, out, e) => res({ ok: !err, out: String(out || ''), err: String(e || '') })));
const exists = (f) => { try { fs.accessSync(f); return true; } catch { return false; } };
const has = (bin) => (process.env.PATH || '/usr/bin').split(':').some((d) => exists(path.join(d, bin)));
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const DM_NAMES = { sddm: 'SDDM', plasmalogin: 'Plasma Login Manager', gdm: 'GDM', lightdm: 'LightDM', lxdm: 'LXDM', ly: 'Ly', greetd: 'greetd', xdm: 'XDM' };
// OpenRC rather than systemd (checked by what's running, not what's installed: Gentoo can have both)
const openrc = () => !exists('/run/systemd/system') && (exists('/run/openrc') || has('rc-update'));
const DM_CONF = '/etc/conf.d/display-manager';
function displayManager() {
  let unit = '';
  if (!openrc()) {
    try { unit = path.basename(fs.realpathSync('/etc/systemd/system/display-manager.service')).replace(/\.service$/, ''); } catch { /* none enabled */ }
  } else if (exists('/etc/runlevels/default/display-manager')) {
    // DISPLAYMANAGER="sddm" (empty or unset: xdm)
    let conf = '';
    try { conf = fs.readFileSync(DM_CONF, 'utf8'); } catch { /* none */ }
    unit = ((conf.match(/^\s*DISPLAYMANAGER\s*=\s*["']?([^"'\s#]*)/m) || [])[1] || 'xdm').toLowerCase();
  } else {
    // a login manager with a service of its own (some overlays have one for greetd or ly)
    unit = Object.keys(DM_NAMES).find((id) => exists(`/etc/runlevels/default/${id}`)) || '';
  }
  return { id: unit || null, name: DM_NAMES[unit] || unit || 'None' };
}

// Root commands that make `id` the login manager from the next start, in place of `prev`.
function enableDm(id, prev) {
  if (!openrc()) {
    return [...(prev && prev !== id ? [`systemctl disable ${q(prev + '.service')} || true`] : []), `systemctl enable --force ${q(id + '.service')}`];
  }
  return [
    // (a previous one with a service of its own would fight over the screen)
    ...(prev && prev !== id ? [`[ -e /etc/runlevels/default/${prev} ] && rc-update del ${q(prev)} default || true`] : []),
    `[ -e /etc/init.d/display-manager ] || { echo 'The display-manager service is missing: install gui-libs/display-manager-init.'; exit 1; }`,
    `touch ${DM_CONF}`,
    `if grep -q '^[[:space:]]*DISPLAYMANAGER=' ${DM_CONF}; then sed -i 's/^[[:space:]]*DISPLAYMANAGER=.*/DISPLAYMANAGER="${id}"/' ${DM_CONF}; else echo 'DISPLAYMANAGER="${id}"' >> ${DM_CONF}; fi`,
    'rc-update add display-manager default',
  ];
}

// The package manager's install command for some of our package names (null: none we know).
const GENTOO = { sddm: 'x11-misc/sddm', 'qt6-declarative': 'dev-qt/qtdeclarative:6', 'qt6-svg': 'dev-qt/qtsvg:6', greetd: 'gui-libs/greetd', 'display-manager-init': 'gui-libs/display-manager-init' };
function installCmd(pkgs) {
  if (!pkgs.length) return null;
  if (has('pacman')) return `pacman -S --needed --noconfirm ${pkgs.join(' ')}`;
  if (has('emerge')) return `emerge --ask=n --noreplace --quiet-build=y ${pkgs.map((p) => GENTOO[p] || p).join(' ')}`;
  if (has('apt-get')) return `apt-get install -y ${pkgs.join(' ')}`;
  if (has('dnf')) return `dnf install -y ${pkgs.join(' ')}`;
  if (has('zypper')) return `zypper --non-interactive install ${pkgs.join(' ')}`;
  return null;
}

function configFiles() {
  const list = (d) => { try { return fs.readdirSync(d).filter((f) => f.endsWith('.conf')).sort().map((f) => path.join(d, f)); } catch { return []; } };
  return [...list('/usr/lib/sddm/sddm.conf.d'), ...list('/etc/sddm.conf.d'), ...(exists('/etc/sddm.conf') ? ['/etc/sddm.conf'] : [])];
}
// [Theme] Current / ThemeDir from every file, in reading order
function themeSettings() {
  let current = null, source = null, themeDir = '/usr/share/sddm/themes';
  const setters = [];
  for (const f of configFiles()) {
    let sec = '';
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const raw of text.split('\n')) {
      const l = raw.trim();
      if (!l || l.startsWith('#') || l.startsWith(';')) continue;
      const m = /^\[(.+)\]$/.exec(l);
      if (m) { sec = m[1]; continue; }
      if (sec !== 'Theme') continue;
      const kv = /^(\w+)\s*=\s*(.*)$/.exec(l);
      if (!kv) continue;
      if (kv[1] === 'Current') { current = kv[2]; source = f; setters.push({ file: f, value: kv[2] }); }
      if (kv[1] === 'ThemeDir' && kv[2]) themeDir = kv[2];
    }
  }
  return { current, source, themeDir, setters };
}

function themes(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((id) => {
    const meta = path.join(dir, id, 'metadata.desktop');
    if (!exists(meta)) return null;
    const t = fs.readFileSync(meta, 'utf8');
    const get = (k) => (t.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim() || '';
    let preview = null;
    const shot = get('Screenshot');
    if (shot) {
      try { const img = nativeImage.createFromPath(path.join(dir, id, shot)); if (!img.isEmpty()) preview = img.resize({ width: 320 }).toDataURL(); } catch { /* no preview */ }
    }
    return { id, name: get('Name') || id, description: get('Description'), qt: get('QtVersion') || '5', preview };
  }).filter(Boolean).sort((a, b) => (b.id === OURS) - (a.id === OURS) || a.name.localeCompare(b.name));
}

async function recentErrors() {
  const r = await run('journalctl', ['-b', '-u', 'sddm', '-n', '300', '--no-pager', '-o', 'cat']);
  if (!r.ok) return null;   // no permission to read the system log
  return r.out.split('\n').filter((l) => /qml|error|fail|could not|cannot|theme/i.test(l) && !/pam_unix|session (opened|closed)/i.test(l)).slice(-8);
}

// Qt pieces the LiquidDesktop theme uses
function themeNeeds() {
  const missing = [];
  if (!has('sddm-greeter-qt6')) missing.push({ what: 'the Qt 6 version of SDDM’s greeter', pkg: 'sddm' });
  // (Qt's folder: /usr/lib/qt6 on Arch, /usr/lib64/qt6 on Gentoo and Fedora, per-architecture on Debian)
  const qt = ['/usr/lib/qt6', '/usr/lib64/qt6', ...(() => { try { return fs.readdirSync('/usr/lib').filter((d) => d.includes('-linux-')).map((d) => `/usr/lib/${d}/qt6`); } catch { return []; } })()];
  const inQt = (f) => qt.some((d) => exists(path.join(d, f)));
  if (!inQt('qml/QtQuick/Effects/qmldir')) missing.push({ what: 'Qt Quick effects', pkg: 'qt6-declarative' });
  if (!inQt('plugins/imageformats/libqsvg.so')) missing.push({ what: 'SVG icons for Qt 6', pkg: 'qt6-svg' });
  return missing;
}

// LiquidDesktop's own (web) login screen runs under greetd: is that what's set up?
const GREETD_CONF = '/etc/greetd/config.toml';
const webGreeterActive = (dm) => { if (dm.id !== 'greetd') return false; try { return /liquid-desktop-greeter/.test(fs.readFileSync(GREETD_CONF, 'utf8')); } catch { return false; } };

async function status({ full = false } = {}) {
  const dm = displayManager();
  if (!full && webGreeterActive(dm)) {
    // nothing about SDDM themes applies; the screen is LiquidDesktop's own
    return { dm, web: true, webAvailable: true, sddmInstalled: has('sddm'), current: null, source: null, setters: [], themeDir: '', themes: [], ours: OURS, ourInstalled: false,
      problems: [], errors: [], usingOurs: true, pacman: has('pacman') };
  }
  const sddmInstalled = has('sddm');
  const ts = themeSettings();
  const list = themes(ts.themeDir);
  // not installed yet: offer the copy that ships with LiquidDesktop
  if (!list.some((t) => t.id === OURS)) {
    const local = themes(path.join(__dirname, '..', '..', 'packaging', 'sddm')).find((t) => t.id === OURS);
    if (local) list.unshift({ ...local, notInstalled: true });
  }
  const ourInstalled = exists(path.join(ts.themeDir, OURS, 'Main.qml'));
  const problems = [];
  if (dm.id !== 'sddm') {
    problems.push({ id: 'dm', level: 'error', text: dm.id
      ? `Your login screen is drawn by ${dm.name}, which doesn’t use SDDM themes${dm.id === 'plasmalogin' ? ' (it always shows Plasma’s own login screen)' : ''}. Switching the login manager to SDDM fixes this; it takes effect when you restart.`
      : 'No login manager is enabled, so there’s no graphical login screen. Turning on SDDM fixes this; it takes effect when you restart.', fix: 'switch' });
  }
  if (!ourInstalled) problems.push({ id: 'missing', level: 'error', text: 'The LiquidDesktop login theme isn’t installed.', fix: 'install' });
  const effective = ts.current || '(SDDM’s built-in theme)';
  if (sddmInstalled && ts.current !== OURS) {
    problems.push({ id: 'current', level: 'warn', text: ts.source ? `${ts.source} selects “${effective}” and is read last, so it wins.` : 'No login theme is selected, so SDDM uses its plain built-in one.', fix: 'apply' });
  }
  const needs = themeNeeds();
  if (sddmInstalled && needs.length) problems.push({ id: 'deps', level: 'error', text: `Missing ${needs.map((n) => n.what).join(', ')}: the theme can’t load without it, and SDDM falls back to its plain one.`, fix: 'deps', pkgs: [...new Set(needs.map((n) => n.pkg))] });
  return { dm, sddmInstalled, current: ts.current, source: ts.source, setters: ts.setters, themeDir: ts.themeDir, themes: list, ours: OURS, ourInstalled,
    problems, errors: dm.id === 'sddm' ? await recentErrors() : [], usingOurs: dm.id === 'sddm' && ts.current === OURS && ourInstalled && !needs.length, pacman: has('pacman'), web: false, webAvailable: exists(path.join(__dirname, 'greeter.js')) };
}

// Build one root script for everything that needs fixing, so there is a single password prompt.
async function apply({ theme = OURS, switchDm = false, install = false, deps = [], web = false } = {}) {
  const st = await status({ full: true });
  if (web) return useWebGreeter(st);
  const lines = ['set -e'];
  const switching = switchDm || webGreeterActive(st.dm);
  const pkgs = [...new Set([...(switchDm && !st.sddmInstalled ? ['sddm'] : []), ...deps, ...(switchDm && (has('pacman') || has('emerge')) ? ['qt6-svg', 'qt6-declarative'] : []),
    ...(switching && openrc() && !exists('/etc/init.d/display-manager') ? ['display-manager-init'] : [])])];
  if (pkgs.length) { const cmd = installCmd(pkgs); if (!cmd) throw new Error(`Install ${pkgs.join(', ')} with your package manager first.`); lines.push(cmd); }
  if (install || !st.ourInstalled) {
    const src = [path.join(__dirname, '..', '..', 'packaging', 'sddm', OURS), path.join(__dirname, '..', '..', 'sddm-theme', OURS)].find((d) => exists(path.join(d, 'Main.qml')));
    if (!src) throw new Error('The theme files aren’t part of this install. Update LiquidDesktop and try again.');
    lines.push(`mkdir -p ${q(st.themeDir)}`, `rm -rf ${q(path.join(st.themeDir, OURS))}`, `cp -r ${q(src)} ${q(path.join(st.themeDir, OURS))}`, `chmod -R a+rX ${q(path.join(st.themeDir, OURS))}`);
  }
  // our drop-in, plus every other file that names a theme (so KDE's settings page shows the same one)
  lines.push('mkdir -p /etc/sddm.conf.d', `printf '%s\\n' '# Written by LiquidDesktop (Settings › Lock Screen › Login Screen).' '[Theme]' ${q('Current=' + theme)} > ${OUR_CONF}`);
  for (const s of st.setters) {
    if (s.file === OUR_CONF || s.file.startsWith('/usr/')) continue;
    lines.push(`sed -i ${q(`/^\\[Theme\\]/,/^\\[/ s/^\\(\\s*Current\\s*=\\).*/\\1${theme.replace(/[/&]/g, '\\$&')}/`)} ${q(s.file)}`);
  }
  if (switching) lines.push(...enableDm('sddm', st.dm.id));
  const r = await sudoScript(lines.join('\n'));
  if (!r.ok) throw new Error(r.out.split('\n').slice(-4).join('\n') || 'It didn’t work.');
  return status();
}

// LiquidDesktop's own compositor, when it's installed (install.sh builds it): the login screen then runs in its
// greeter mode (liquid-desktop-greeter --compositor), else in cage
const ownCompositor = () => [path.join(__dirname, '..', '..', 'compositor', 'build', 'liquid-compositor'), '/usr/local/lib/liquid-desktop/liquid-compositor',
  '/usr/lib/liquid-desktop/liquid-compositor'].some(exists) || has('liquid-compositor');

// Switch the login manager to greetd running LiquidDesktop's own login screen (in our compositor, else cage). The
// old greetd config, if any, is kept; the previous login manager is only disabled, so going back is one click (Use SDDM).
async function useWebGreeter(st) {
  const own = ownCompositor();
  if (!own && !has('cage') && has('emerge')) throw new Error('The login screen needs LiquidDesktop’s compositor, which isn’t installed. Run the LiquidDesktop installer again to build it, then try again.');
  const want = [...(has('greetd') ? [] : ['greetd']), ...(own || has('cage') ? [] : ['cage']), ...(has('xinit') || has('emerge') ? [] : ['xinit']),
    ...(openrc() && !exists('/etc/init.d/display-manager') ? ['display-manager-init'] : [])];
  const XINIT = { pacman: 'xorg-xinit', dnf: 'xorg-x11-xinit' };
  const pmName = ['pacman', 'emerge', 'apt-get', 'dnf', 'zypper'].find(has);
  const cmd = installCmd(want.map((p) => (p === 'xinit' && XINIT[pmName]) || p));
  if (want.length && !cmd) throw new Error(`Install ${want.join(', ')} with your package manager first.`);
  const conf = path.join(__dirname, '..', '..', 'packaging', 'greetd-config.toml');
  const greeterBin = ['/usr/bin/liquid-desktop-greeter', '/usr/local/bin/liquid-desktop-greeter'].find(exists) || path.join(__dirname, '..', '..', 'session', 'liquid-desktop-greeter');
  if (!exists(conf)) throw new Error('The login screen files aren’t part of this install. Update LiquidDesktop and try again.');
  // (OpenRC keeps a text login on the first consoles, tty1 included: the login screen goes on 7, as other login managers do there)
  const edits = [`s#/usr/bin/liquid-desktop-greeter#${greeterBin.replace(/#/g, '')}#`, ...(own ? ['s#--cage#--compositor#'] : []), ...(openrc() ? ['s#^vt = 1#vt = 7#'] : [])];
  const lines = ['set -e', ...(cmd ? [cmd] : []),
    'mkdir -p /etc/greetd',
    `if [ -e ${GREETD_CONF} ] && ! grep -q liquid-desktop-greeter ${GREETD_CONF} && [ ! -e ${GREETD_CONF}.liquid-backup ]; then cp ${GREETD_CONF} ${GREETD_CONF}.liquid-backup; fi`,
    `sed ${edits.map((e) => `-e ${q(e)}`).join(' ')} ${q(conf)} > ${GREETD_CONF}`,
    'getent passwd greeter >/dev/null || useradd -r -M -s "$(command -v nologin || echo /sbin/nologin)" -G video greeter',
    'mkdir -p /var/cache/liquid-desktop-greeter && chown greeter:greeter /var/cache/liquid-desktop-greeter && chmod 750 /var/cache/liquid-desktop-greeter',
    // the greeter shows people's pictures from AccountsService's icon folder
    'chmod a+rx /var/lib/AccountsService /var/lib/AccountsService/icons 2>/dev/null || true',
  ];
  lines.push(...enableDm('greetd', st.dm.id));
  const r = await sudoScript(lines.join('\n'));
  if (!r.ok) throw new Error(r.out.split('\n').slice(-4).join('\n') || 'It didn’t work.');
  return status();
}

function register() {
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => { try { return await fn(...a); } catch (err) { return { __error: String(err.message || err) }; } });
  h('sddm:status', status);
  h('sddm:apply', apply);
  h('sddm:sudoStatus', sudoStatus);
  h('sddm:sudoCheck', checkSudo);
}

module.exports = { register, status };
