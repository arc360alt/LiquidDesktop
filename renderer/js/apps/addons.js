// Addons: find, install and manage addons (main/addons.js runs them, sandboxed), and publish your own to the store.
// Before anything is installed it's reviewed here: its permissions always; if it uses the internet, every address
// it can reach and its full code, which you have to confirm you've looked at; anything suspicious the scanner found
// (main/addonscan.js), with the lines it's on.
import { h } from '../util.js';
import { registerApp } from '../wm.js';
import { api } from '../sys.js';
import { confirmDialog, alertDialog } from '../menus.js';
import { ADDON_ICON } from '../addonsui.js';

const iconImg = (svg, cls = 'ad-icon') => (svg ? h('img.' + cls, { src: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg))), alt: '' }) : h('span.' + cls + '.ad-icon-default', { html: ADDON_ICON }));
const SEV = { high: 'Serious', medium: 'Worth a look', low: 'Minor' };

/** The code, with line numbers (and the lines a finding is about marked). */
function codeView(code, mark = new Set()) {
  const pre = h('div.ad-code');
  code.split('\n').forEach((t, i) => pre.append(h('div' + (mark.has(i + 1) ? '.mark' : ''), h('i', String(i + 1)), h('span', t || ' '))));
  return pre;
}

/** Review before installing. Resolves true to install. */
function review(win, r) {
  return new Promise((resolve) => {
    const { addon, scan } = r;
    const net = scan.network, high = scan.findings.some((f) => f.severity === 'high');
    const marked = new Set(scan.findings.flatMap((f) => f.lines.map((l) => l.n)));
    const needsCheck = net.any || high;
    const check = h('input', { type: 'checkbox' });
    const go = h('button.btn.primary' + (high ? '.danger' : ''), { disabled: needsCheck }, r.update ? `Update to ${addon.version}` : high ? 'Install Anyway' : 'Install');
    check.addEventListener('change', () => { go.disabled = !check.checked; });
    const done = (v) => { sheet.remove(); resolve(v); };
    const parts = [
      h('div.ad-rv-head', iconImg(addon.icon, 'ad-icon-big'), h('div', h('h2', addon.name), h('div.muted', `Version ${addon.version}${addon.author ? ' · by ' + addon.author : ''}${r.update ? ` · replaces ${r.update}` : ''}`), addon.description ? h('p', addon.description) : null)),
      h('h3', 'It can'),
      h('ul.ad-perms', ...(r.permissions.length ? r.permissions.map(([p, text]) => h('li', h('b', p), ' — ', text)) : [h('li', 'Nothing beyond running and keeping its own data')])),
    ];
    if (scan.findings.length) {
      parts.push(h('h3.ad-warn-title', high ? '⚠ Possible danger' : 'Things worth checking'),
        ...scan.findings.map((f) => h('div.ad-finding.' + f.severity, h('div.ad-f-head', h('span.ad-sev', SEV[f.severity]), h('b', f.title)), h('p', f.why),
          f.lines.length ? h('div.ad-lines', ...f.lines.map((l) => h('div', h('i', 'line ' + l.n), h('code', l.text)))) : null)));
    }
    if (net.any) {
      const list = [...new Set([...net.declared, ...net.inCode])];
      parts.push(h('h3.ad-warn-title', '🌐 This addon uses the internet'),
        h('p', 'It can only connect to the addresses its author listed — LiquidDesktop blocks everything else. Still, make sure you know where your data goes, and read its code below: anything it can read (see “It can”) could be sent to these addresses.'),
        h('div.ad-urls', ...(list.length ? list.map((u) => h('div', h('code', u), net.declared.includes(u) ? h('span.ad-tag', 'may connect') : h('span.ad-tag.dim', 'in the code'))) : [h('div', h('i', 'It uses the network API, but no address appears in its code — be careful.'))])));
    }
    if (net.any || scan.findings.length) {
      parts.push(h('h3', `Its code (${addon.code.split('\n').length} lines)`), codeView(addon.code, marked));
    }
    if (needsCheck) parts.push(h('label.ad-confirm', check, net.any ? ' I’ve read its code and I trust where it connects' : ' I understand the risk and want to install it'));
    const sheet = h('div.ad-sheet', h('div.ad-sheet-in', ...parts, h('div.ad-sheet-btns', h('button.btn', { onclick: () => done(false) }, 'Cancel'), go)));
    go.addEventListener('click', () => done(true));
    win.body.append(sheet);
  });
}

async function installFlow(win, getInspected, after) {
  let r;
  try { r = await getInspected(); } catch (e) { alertDialog({ title: 'This addon can’t be installed', message: e.message }); return; }
  if (!(await review(win, r))) return;
  try { await api.addons.install(r.ticket); after?.(); } catch (e) { alertDialog({ title: 'Installing failed', message: e.message }); }
}

registerApp({
  id: 'addons', name: 'Addons', size: [900, 640], minSize: [640, 440], singleton: true,
  keywords: ['extensions', 'plugins', 'add-ons', 'store'],
  about: 'Add features to LiquidDesktop with addons — safely sandboxed.',
  open(win) {
    if (!api.addons) { win.body.append(h('div.ad-empty', 'Addons work in the LiquidDesktop app or session.')); return; }
    let tab = 'discover', query = '';
    const side = h('div.ad-side'), main = h('div.ad-main');
    win.body.append(h('div.ad-root', side, main));
    const tabs = [['discover', 'Discover'], ['installed', 'Installed'], ['developer', 'Developer'], ['settings', 'Settings']];
    const drawSide = () => side.replaceChildren(h('div.ad-side-title', h('span', { html: ADDON_ICON }), 'Addons'), ...tabs.map(([k, l]) => h('button' + (tab === k ? '.on' : ''), { onclick: () => { tab = k; drawSide(); draw(); } }, l)));
    const draw = () => ({ discover, installed, developer, settings })[tab]();

    async function discover() {
      const cfg = await api.addons.config().catch(() => ({}));
      if (!cfg.server) { main.replaceChildren(h('div.ad-empty', h('h2', 'No Addons store yet'), h('p.muted', 'Set the store’s address in Settings, or install an addon from a file (Installed › Install from File…).'))); return; }
      const search = h('input.field.ad-search', { placeholder: 'Search addons', value: query, onkeydown: (e) => { if (e.key === 'Enter') { query = e.target.value; discover(); } } });
      const list = h('div.ad-grid', h('div.muted', 'Loading…'));
      main.replaceChildren(h('div.ad-top', h('h2', 'Discover'), search), list);
      let res;
      try { res = await api.addons.storeList(query, 0); } catch (e) { list.replaceChildren(h('div.ad-empty', h('p', e.message))); return; }
      const mine = new Map((await api.addons.list().catch(() => [])).map((a) => [a.id, a]));
      if (!res.items?.length) { list.replaceChildren(h('div.muted', query ? 'No addons match.' : 'The store has no addons yet.')); return; }
      list.replaceChildren(...res.items.map((a) => {
        const have = mine.get(a.id);
        const btn = h('button.btn' + (have ? '' : '.primary'), { onclick: () => installFlow(win, () => api.addons.storeInspect(a.id), discover) }, have ? (have.version === a.version ? 'Reinstall' : 'Update') : 'Get');
        return h('div.ad-card', iconImg(a.icon), h('div.ad-card-txt', h('b', a.name), h('small.muted', `${a.author || 'Unknown'} · ${a.version} · ${a.downloads || 0} downloads`), h('p', a.description || '')),
          h('div.ad-card-meta', ...(a.network?.length ? [h('span.ad-tag', '🌐 internet')] : []), ...(a.flagged ? [h('span.ad-tag.warn', 'flagged')] : []), btn));
      }));
    }

    async function installed() {
      const list = await api.addons.list().catch(() => []);
      const fromFile = h('button.btn', { onclick: async () => {
        const f = await api.dialog?.open({ title: 'Install an Addon', filters: [{ name: 'LiquidDesktop addon', patterns: ['*.ldaddon', '*.json'] }] }).catch(() => null);
        if (!f?.[0]) return;
        let text; try { text = await api.fs.read(f[0]); } catch (e) { alertDialog({ title: 'Couldn’t read that file', message: e.message }); return; }
        installFlow(win, () => api.addons.inspect(text), installed);
      } }, 'Install from File…');
      const rows = list.map((a) => {
        const st = { running: 'Running', starting: 'Starting…', stopped: a.enabled ? 'Stopped' : 'Turned off', hung: 'Stopped: not responding', error: 'Stopped: error', crashed: 'Crashed' }[a.status] || a.status;
        return h('div.ad-row', iconImg(a.icon), h('div.ad-card-txt', h('b', `${a.name} `, h('small.muted', a.version)), h('small' + (/hung|error|crashed/.test(a.status) ? '.ad-bad' : '.muted'), a.statusText || st), h('small.muted', a.permissions.length ? 'Can: ' + a.permissions.join(', ') : 'No special permissions')),
          h('label.toggle', h('input', { type: 'checkbox', checked: a.enabled, onchange: async (e) => { await api.addons.setEnabled(a.id, e.target.checked); setTimeout(installed, 400); } }), h('span')),
          h('button.btn', { onclick: async () => {
            const logs = await api.addons.logs(a.id).catch(() => []);
            alertDialog({ title: `${a.name} — log`, content: h('div.ad-log', ...(logs.length ? logs.slice(-80).map((l) => h('div.' + l.level, `${new Date(l.t).toLocaleTimeString()}  ${l.text}`)) : [h('div.muted', 'Nothing logged yet.')])) });
          } }, 'Log'),
          h('button.btn', { onclick: async () => { if (await confirmDialog(`Remove ${a.name}?`, 'It stops, its data is deleted, and settings it changed go back to how they were.', 'Remove', { danger: true })) { await api.addons.remove(a.id); installed(); } } }, 'Remove'));
      });
      main.replaceChildren(h('div.ad-top', h('h2', 'Installed'), fromFile), ...(rows.length ? rows : [h('div.ad-empty', h('p.muted', 'No addons installed yet.'))]));
    }

    async function developer() {
      const cfg = await api.addons.config().catch(() => ({}));
      const out = [h('div.ad-top', h('h2', 'Developer')),
        h('p.muted', 'An addon is one .ldaddon file: a JSON object with its id, name, version, description, permissions, the addresses it may reach (if any) and its JavaScript code. See docs/ADDONS.md for the ld API. Try yours with Installed › Install from File… before publishing.')];
      if (!cfg.server) { out.push(h('p', 'Set the Addons store’s address in Settings to publish.')); main.replaceChildren(...out); return; }
      if (!cfg.signedIn) {
        const user = h('input.field', { placeholder: 'Username' }), pass = h('input.field', { type: 'password', placeholder: 'Password (at least 10 characters)' });
        const msg = h('small.muted');
        const act = (op) => async () => { try { await api.addons.account(op, user.value, pass.value); developer(); } catch (e) { msg.textContent = e.message; } };
        out.push(h('div.ad-form', user, pass, h('div.ad-btns', h('button.btn', { onclick: act('register') }, 'Create Account'), h('button.btn.primary', { onclick: act('login') }, 'Sign In')), msg));
        main.replaceChildren(...out); return;
      }
      const msg = h('div.ad-upload-msg');
      const upload = h('button.btn.primary', { onclick: async () => {
        const f = await api.dialog?.open({ title: 'Publish an Addon', filters: [{ name: 'LiquidDesktop addon', patterns: ['*.ldaddon', '*.json'] }] }).catch(() => null);
        if (!f?.[0]) return;
        msg.textContent = 'Uploading…';
        try {
          const r = await api.addons.upload(await api.fs.read(f[0]));
          msg.replaceChildren(h('b', r.status === 'published' ? 'Published.' : 'Uploaded — waiting for review.'), ...(r.findings || []).map((x) => h('div.muted', `${SEV[x.severity]}: ${x.title}`)));
        } catch (e) { msg.textContent = e.message; }
      } }, 'Publish an Addon…');
      const mine = h('div', h('small.muted', 'Loading your addons…'));
      out.push(h('div.ad-btns', h('span', `Signed in as ${cfg.user}`), h('button.btn', { onclick: async () => { await api.addons.account('logout'); developer(); } }, 'Sign Out'), upload), msg, h('h3', 'Your addons'), mine);
      main.replaceChildren(...out);
      api.addons.mine().then((r) => mine.replaceChildren(...((r.items || []).length ? r.items.map((a) => h('div.ad-row', h('div.ad-card-txt', h('b', `${a.name} ${a.version}`), h('small.muted', `${a.status}${a.downloads ? ` · ${a.downloads} downloads` : ''}`)))) : [h('small.muted', 'None yet.')]))).catch((e) => mine.replaceChildren(h('small.muted', e.message)));
    }

    async function settings() {
      const cfg = await api.addons.config().catch(() => ({}));
      const url = h('input.field', { value: cfg.server || '', placeholder: 'https://addons.example.com', style: { width: '320px' } });
      const msg = h('small.muted');
      main.replaceChildren(h('div.ad-top', h('h2', 'Settings')),
        h('div.ad-form', h('b', 'Addons store'), h('p.muted', 'Where Discover finds addons. Changing it signs you out of the store.'), url,
          h('div.ad-btns', h('button.btn.primary', { onclick: async () => { try { await api.addons.setServer(url.value); msg.textContent = 'Saved.'; } catch (e) { msg.textContent = e.message; } } }, 'Save')), msg),
        h('div.ad-form', h('b', 'How addons are kept safe'),
          h('p.muted', 'Each addon runs on its own, sandboxed: it can’t touch your files, the system or the internet by itself — only what it asked for when you installed it, through LiquidDesktop, which checks every request. Internet access is limited to the addresses it listed. An addon that freezes or misbehaves is stopped, and turned off if it keeps doing it. Settings an addon changed go back when you remove it.')));
    }

    drawSide(); draw();
    // (an addon's text from elsewhere — a dropped file, say — goes through the same review)
    win.state = { reload: draw, installText: (text) => installFlow(win, () => api.addons.inspect(text), () => { tab = 'installed'; drawSide(); draw(); }) };
  },
});
