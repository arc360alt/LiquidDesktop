// Addons: find, install and manage addons (main/addons/addons.js runs them, sandboxed), publish your own to the store, report
// ones that misbehave, and — for the store's admins — handle reports, review uploads, and manage addons and accounts.
// Before anything is installed it's reviewed here: its permissions always; if it uses the internet, every address
// it can reach and its full code, which you have to confirm you've looked at; anything suspicious the scanner found
// (main/addons/addonscan.js), with the lines it's on.
import { h } from '../core/util.js';
import { registerApp } from '../wm/wm.js';
import { api } from '../core/sys.js';
import { confirmDialog, alertDialog } from '../shell/menus.js';
import { ADDON_ICON } from '../addons/addonsui.js';
import { markdown } from '../core/markdown.js';

const FLAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>';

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

const when = (t) => (t ? new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const ROLE = { owner: 'Head admin', admin: 'Admin', user: 'Member', server: 'Server' };
const md = (text) => markdown(text, { onLink: (url) => api.addons.openLink(url).catch(() => {}) });

/** A sheet over the window; returns { el, close }. */
function sheet(win, ...kids) {
  const el = h('div.ad-sheet', h('div.ad-sheet-in', ...kids));
  el.addEventListener('mousedown', (e) => { if (e.target === el) el.remove(); });
  win.body.append(el);
  return { el, close: () => el.remove() };
}

registerApp({
  id: 'addons', name: 'Addons', size: [940, 660], minSize: [660, 460], singleton: true,
  keywords: ['extensions', 'plugins', 'add-ons', 'store'],
  about: 'Add features to LiquidDesktop with addons — safely sandboxed.',
  open(win) {
    if (!api.addons) { win.body.append(h('div.ad-empty', 'Addons work in the LiquidDesktop app or session.')); return; }
    let tab = 'discover', query = '', role = 'user', adminTab = 'reports', reportsShown = 'open';
    const side = h('div.ad-side'), main = h('div.ad-main');
    win.body.append(h('div.ad-root', side, main));
    const tabs = () => [['discover', 'Discover'], ['installed', 'Installed'], ['developer', 'Developer'], ...(['admin', 'owner'].includes(role) ? [['admin', 'Admin']] : []), ['settings', 'Settings']];
    const drawSide = () => side.replaceChildren(h('div.ad-side-title', h('span', { html: ADDON_ICON }), 'Addons'), ...tabs().map(([k, l]) => h('button' + (tab === k ? '.on' : ''), { onclick: () => { tab = k; drawSide(); draw(); } }, l)));
    const draw = () => ({ discover, installed, developer, admin, settings })[tab]();
    const go = (t) => { tab = t; drawSide(); draw(); };
    // the account's role can change on the store (made an admin, say): ask it now and then
    const refreshRole = async () => {
      const me = await api.addons.me().catch(() => null);
      const r = me?.signedIn ? me.role : 'user';
      if (r !== role) { role = r; if (tab === 'admin' && !['admin', 'owner'].includes(role)) tab = 'discover'; drawSide(); }
    };

    /* ---------------------------------------------------------------- Discover */
    const getButton = (a, have, after) => h('button.btn' + (have ? '' : '.primary'), { onclick: (e) => { e.stopPropagation(); installFlow(win, () => api.addons.storeInspect(a.id), after); } },
      have ? (have.version === a.version ? 'Reinstall' : 'Update') : 'Get');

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
      list.replaceChildren(...res.items.map((a) => h('div.ad-card.ad-click', { onclick: () => detail(a.id), title: 'Show details' },
        iconImg(a.icon), h('div.ad-card-txt', h('b', a.title || a.name), h('small.muted', `${a.author || 'Unknown'} · ${a.version} · ${a.downloads || 0} downloads`), h('p', a.description || '')),
        h('div.ad-card-meta', ...(a.network?.length ? [h('span.ad-tag', '🌐 internet')] : []), ...(a.flagged ? [h('span.ad-tag.warn', 'flagged')] : []), getButton(a, mine.get(a.id), discover)))));
    }

    /** One addon's page in the store: its description, what it can do, its versions, and Report. */
    async function detail(id) {
      main.replaceChildren(h('div.muted', 'Loading…'));
      let a;
      try { a = await api.addons.storeGet(id); } catch (e) { main.replaceChildren(h('button.btn.ad-back', { onclick: discover }, '‹ Discover'), h('div.ad-empty', h('p', e.message))); return; }
      const have = (await api.addons.list().catch(() => [])).find((x) => x.id === id);
      const flag = h('button.btn.ad-flag', { title: 'Report this addon to the store’s admins', onclick: () => reportSheet(a) }, h('span', { html: FLAG }), 'Report');
      main.replaceChildren(
        h('button.btn.ad-back', { onclick: discover }, '‹ Discover'),
        h('div.ad-detail-head', iconImg(a.icon, 'ad-icon-big'),
          h('div.ad-card-txt', h('h2', a.title || a.name), h('small.muted', `${a.author || 'Unknown'} · version ${a.version} · ${a.downloads || 0} downloads${a.updated ? ' · updated ' + new Date(a.updated * 1000).toLocaleDateString() : ''}`),
            h('div.ad-btns.ad-tags', ...(a.network?.length ? [h('span.ad-tag', '🌐 uses the internet')] : []), ...(a.flagged ? [h('span.ad-tag.warn', 'flagged by the scanner or by people')] : []))),
          h('div.ad-btns', getButton(a, have, () => detail(id)), flag)),
        h('div.ad-detail',
          h('div.ad-readme', md(a.readme || a.description || '*No description.*')),
          h('div.ad-facts',
            h('b', 'It can'), h('small.muted', a.permissions?.length ? a.permissions.join(', ') : 'Nothing beyond running and keeping its own data'),
            ...(a.network?.length ? [h('b', 'Connects to'), ...a.network.map((u) => h('code', u))] : []),
            h('b', 'Id'), h('code', a.id),
            ...(a.versions?.length ? [h('b', 'Versions'), ...a.versions.slice(0, 8).map((v) => h('small.muted', `${v.version} — ${new Date(v.created * 1000).toLocaleDateString()}`))] : []))));
    }

    /** Report an addon: a reason, sent to the store's admins (needs an account, so reports can't be faked in bulk). */
    async function reportSheet(a) {
      const cfg = await api.addons.config().catch(() => ({}));
      if (!cfg.signedIn) {
        const s = sheet(win, h('h2', 'Sign in to report'), h('p.muted', 'Reports need a store account, so they can’t be sent in bulk by bots. Create one or sign in under Developer.'),
          h('div.ad-sheet-btns', h('button.btn', { onclick: () => s.close() }, 'Cancel'), h('button.btn.primary', { onclick: () => { s.close(); go('developer'); } }, 'Sign In…')));
        return;
      }
      const reason = h('textarea.field.ad-reason', { maxlength: 1000, placeholder: 'What’s wrong with it? (for example: it doesn’t do what it says, it sends data somewhere, it’s offensive…)' });
      const count = h('small.muted', '0 / 1000'), msg = h('small.ad-bad');
      const send = h('button.btn.primary.danger', { disabled: true }, 'Send Report');
      reason.addEventListener('input', () => { count.textContent = `${reason.value.length} / 1000`; send.disabled = reason.value.trim().length < 5; });
      const s = sheet(win, h('div.ad-rv-head', iconImg(a.icon), h('div', h('h2', `Report “${a.title || a.name}”`), h('small.muted', 'The store’s admins will see your reason and your username.'))),
        reason, h('div.ad-btns', count, msg), h('div.ad-sheet-btns', h('button.btn', { onclick: () => s.close() }, 'Cancel'), send));
      send.addEventListener('click', async () => {
        send.disabled = true; msg.textContent = '';
        try {
          await api.addons.report(a.id, reason.value.trim());
          s.el.firstChild.replaceChildren(h('h2', 'Thanks for reporting it'), h('p.muted', 'The store’s admins will look at it.'), h('div.ad-sheet-btns', h('button.btn.primary', { onclick: () => s.close() }, 'Done')));
        } catch (e) { msg.textContent = e.message; send.disabled = false; }
      });
      setTimeout(() => reason.focus(), 30);
    }

    /* ---------------------------------------------------------------- Installed */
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

    /* ---------------------------------------------------------------- Developer: account + publishing */
    async function developer() {
      const cfg = await api.addons.config().catch(() => ({}));
      const out = [h('div.ad-top', h('h2', 'Developer')),
        h('p.muted', 'Write your addon as a normal .js file, then turn it into an .ldaddon with  python3 tools/ldaddon.py build my-addon.js  (it asks for the details; “update” makes a new version). See docs/ADDONS.md for the ld API. Try it with Installed › Install from File… before publishing.')];
      if (!cfg.server) { out.push(h('p', 'Set the Addons store’s address in Settings to publish.')); main.replaceChildren(...out); return; }
      if (!cfg.signedIn) {
        const user = h('input.field', { placeholder: 'Username' }), pass = h('input.field', { type: 'password', placeholder: 'Password (at least 10 characters)' });
        const msg = h('small.muted');
        const act = (op) => async () => { try { await api.addons.account(op, user.value, pass.value); await refreshRole(); developer(); } catch (e) { msg.textContent = e.message; } };
        pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') act('login')(); });
        out.push(h('div.ad-form', h('b', 'Store account'), h('small.muted', 'To publish addons and report them.'), user, pass, h('div.ad-btns', h('button.btn', { onclick: act('register') }, 'Create Account'), h('button.btn.primary', { onclick: act('login') }, 'Sign In')), msg));
        main.replaceChildren(...out); return;
      }

      // publishing: a title and a Markdown description for the store page, and the .ldaddon file
      let mine = [], file = null;   // file: { text, addon: {id, name, version} , name }
      const title = h('input.field', { placeholder: 'Title — shown in the store', maxlength: 80 });
      const desc = h('textarea.field.ad-md', { maxlength: 20000, placeholder: 'Description, in Markdown:\n# Heading\n**bold**, *italic*, `code`\n- a list\n[a link](https://example.com)' });
      const preview = h('div.ad-readme.ad-preview'); preview.hidden = true;
      const segWrite = h('button.on', 'Write'), segPrev = h('button', 'Preview');
      const showPrev = (on) => { preview.hidden = !on; desc.hidden = on; segWrite.classList.toggle('on', !on); segPrev.classList.toggle('on', on); if (on) preview.replaceChildren(md(desc.value || '*Nothing written yet.*')); };
      segWrite.onclick = () => showPrev(false); segPrev.onclick = () => showPrev(true);
      const count = h('small.muted', '0 / 20000');
      desc.addEventListener('input', () => { count.textContent = `${desc.value.length} / 20000`; });
      const fileLabel = h('small.muted', 'No file chosen');
      const hint = h('small.muted');
      const msg = h('div.ad-upload-msg');
      const publish = h('button.btn.primary', { disabled: true }, 'Publish');
      const choose = h('button.btn', { onclick: async () => {
        const f = await api.dialog?.open({ title: 'Choose an Addon File', filters: [{ name: 'LiquidDesktop addon', patterns: ['*.ldaddon', '*.json'] }] }).catch(() => null);
        if (!f?.[0]) return;
        let text, a;
        try { text = await api.fs.read(f[0]); a = JSON.parse(text); } catch { fileLabel.textContent = 'That isn’t an addon file'; file = null; publish.disabled = true; return; }
        if (new Blob([text]).size > 2 * 1024 * 1024) { fileLabel.textContent = 'Addons can be at most 2 MB'; file = null; publish.disabled = true; return; }
        file = { text, addon: a, name: f[0].split('/').pop() };
        fileLabel.textContent = `${file.name} — ${a.name || '?'} ${a.version || ''} (${a.id || 'no id'})`;
        const existing = mine.find((m) => m.id === a.id);
        if (existing) hint.textContent = `This updates “${existing.title || existing.name}” (now ${existing.version}). Leave the title or description empty to keep the current ones.`;
        else { hint.textContent = ''; if (!title.value.trim()) title.value = String(a.name || '').slice(0, 80); }
        publish.disabled = false;
      } }, 'Choose File…');
      publish.addEventListener('click', async () => {
        if (!file) return;
        publish.disabled = true; msg.textContent = 'Uploading…';
        try {
          const r = await api.addons.upload(file.text, title.value.trim(), desc.value.trim());
          msg.replaceChildren(h('b', r.status === 'published' ? 'Published.' : 'Uploaded — waiting for review by the store’s admins.'), ...(r.findings || []).map((x) => h('div.muted', `${SEV[x.severity]}: ${x.title}`)));
          file = null; fileLabel.textContent = 'No file chosen'; hint.textContent = ''; title.value = ''; desc.value = ''; count.textContent = '0 / 20000'; showPrev(false);
          loadMine();
        } catch (e) { msg.textContent = e.message; publish.disabled = false; }
      });
      const mineEl = h('div', h('small.muted', 'Loading your addons…'));
      const loadMine = () => api.addons.mine().then((r) => {
        mine = r.items || [];
        mineEl.replaceChildren(...(mine.length ? mine.map((a) => h('div.ad-row', iconImg(a.icon), h('div.ad-card-txt', h('b', `${a.title || a.name} `, h('small.muted', a.version)),
          h('small.muted', `${{ published: 'Published', pending: 'Waiting for review', rejected: 'Not accepted', removed: 'Removed from the store' }[a.status] || a.status}${a.downloads ? ` · ${a.downloads} downloads` : ''}`)))) : [h('small.muted', 'None yet.')]));
      }).catch((e) => mineEl.replaceChildren(h('small.muted', e.message)));
      out.push(
        h('div.ad-btns', h('span', `Signed in as ${cfg.user}`), ...(['admin', 'owner'].includes(role) ? [h('span.ad-tag', ROLE[role])] : []),
          h('button.btn', { onclick: async () => { await api.addons.account('logout'); await refreshRole(); developer(); } }, 'Sign Out')),
        h('div.ad-publish', h('h3', 'Publish an addon'),
          title,
          h('div.ad-seg', segWrite, segPrev), desc, preview, count,
          h('div.ad-btns', choose, fileLabel), hint,
          h('div.ad-btns', publish)),
        msg, h('h3', 'Your addons'), mineEl);
      main.replaceChildren(...out);
      loadMine();
    }

    /* ---------------------------------------------------------------- Admin (admins and the head admin) */
    const adm = (method, parts, body) => api.addons.admin(method, parts, body);
    const fail = (e) => alertDialog({ title: 'That didn’t work', message: e.message });
    async function act(method, parts, body, confirmText) {
      if (confirmText && !(await confirmDialog(...confirmText))) return false;
      try { await adm(method, parts, body); return true; } catch (e) { fail(e); return false; }
    }

    async function admin() {
      if (!['admin', 'owner'].includes(role)) { go('discover'); return; }
      const subs = [['reports', 'Reports'], ['review', 'Review'], ['addons', 'Addons'], ['accounts', 'Accounts']];
      const body = h('div', h('div.muted', 'Loading…'));
      main.replaceChildren(h('div.ad-top', h('h2', 'Admin'), h('span.ad-tag', ROLE[role])),
        h('div.ad-seg.ad-subtabs', ...subs.map(([k, l]) => h('button' + (adminTab === k ? '.on' : ''), { onclick: () => { adminTab = k; admin(); } }, l))), body);
      try { await ({ reports: adminReports, review: adminReview, addons: adminAddons, accounts: adminAccounts })[adminTab](body); }
      catch (e) { body.replaceChildren(h('div.ad-empty', h('p', e.message))); if (/Not allowed/.test(e.message)) refreshRole(); }
    }

    async function adminReports(body) {
      const r = await adm('GET', ['reports'], { status: reportsShown });
      const seg = h('div.ad-seg', ...[['open', 'Open'], ['resolved', 'Resolved']].map(([k, l]) => h('button' + (reportsShown === k ? '.on' : ''), { onclick: () => { reportsShown = k; admin(); } }, l)));
      const items = r.items || [];
      body.replaceChildren(seg, ...(items.length ? items.map((x) => h('div.ad-report',
        h('div.ad-report-head', h('b.ad-click', { onclick: () => adminAddon(x.addon) }, x.title), h('small.muted', ` ${x.addon}${x.owner ? ' · by ' + x.owner : ''}${x.addonStatus && x.addonStatus !== 'published' ? ' · ' + x.addonStatus : ''}`)),
        h('div.ad-reason', x.reason),
        h('small.muted', `Reported by ${x.reporter || '(deleted account)'} · ${when(x.created)}${x.handledBy ? ` · handled by ${x.handledBy}` : ''}`),
        h('div.ad-btns',
          h('button.btn', { onclick: () => adminAddon(x.addon) }, 'Look at the Addon'),
          ...(x.addonStatus === 'published' ? [h('button.btn.danger', { onclick: async () => { if (await act('POST', ['addons', x.addon, 'remove'], null, [`Remove “${x.title}” from the store?`, 'People who installed it keep it, but nobody can get it any more. Its open reports are closed. You can bring it back from Addons.', 'Remove', { danger: true }])) admin(); } }, 'Remove from Store')] : []),
          reportsShown === 'open'
            ? h('button.btn.primary', { onclick: async () => { if (await act('POST', ['reports', String(x.id), 'resolve'])) admin(); } }, 'Resolve')
            : h('button.btn', { onclick: async () => { if (await act('POST', ['reports', String(x.id), 'reopen'])) admin(); } }, 'Reopen'))))
        : [h('div.ad-empty', h('p.muted', reportsShown === 'open' ? 'No open reports.' : 'No resolved reports yet.'))]));
    }

    async function adminReview(body) {
      const r = await adm('GET', ['pending']);
      const items = r.items || [];
      body.replaceChildren(h('p.muted', 'Uploads the scanner found something serious in, addons reported by several people, and (with AUTO_PUBLISH=0) every upload wait here.'),
        ...(items.length ? items.map((x) => h('div.ad-row', iconImg(x.addon?.icon), h('div.ad-card-txt', h('b', `${x.title || x.addon?.name || x.id} `, h('small.muted', x.version)),
          h('small.muted', `${x.id}${x.owner ? ' · by ' + x.owner : ''} · ${when(x.created)}`),
          h('small' + (x.findings.some((f) => f.severity === 'high') ? '.ad-bad' : '.muted'), x.findings.length ? x.findings.map((f) => f.title).join(' · ') : 'Nothing found by the scanner')),
          h('button.btn', { onclick: () => adminAddon(x.id) }, 'Review…'),
          h('button.btn', { onclick: async () => { if (await act('POST', ['addons', x.id, 'reject'])) admin(); } }, 'Reject'),
          h('button.btn.primary', { onclick: async () => { if (await act('POST', ['addons', x.id, 'approve'], null, [`Publish ${x.title || x.id} ${x.version}?`, 'Make sure you’ve looked at its code first.', 'Publish'])) admin(); } }, 'Approve')))
          : [h('div.ad-empty', h('p.muted', 'Nothing is waiting for review.'))]));
    }

    async function adminAddons(body) {
      const search = h('input.field.ad-search', { placeholder: 'Search by name, id or account', onkeydown: (e) => { if (e.key === 'Enter') load(); } });
      const list = h('div');
      body.replaceChildren(h('div.ad-btns', search), list);
      const STATUS = { published: 'Published', pending: 'Waiting for review', rejected: 'Not accepted', removed: 'Removed' };
      async function load() {
        let r; try { r = await adm('GET', ['addons'], { q: search.value }); } catch (e) { list.replaceChildren(h('p', e.message)); return; }
        list.replaceChildren(...((r.items || []).length ? r.items.map((x) => h('div.ad-row', iconImg(x.icon), h('div.ad-card-txt', h('b', `${x.title} `, h('small.muted', x.version)),
          h('small.muted', `${x.id} · by ${x.owner || '?'} · ${STATUS[x.status] || x.status} · ${x.downloads} downloads`),
          ...(x.reports ? [h('small.ad-bad', `${x.reports} open report${x.reports === 1 ? '' : 's'}`)] : [])),
          h('button.btn', { onclick: () => adminAddon(x.id) }, 'Open…'),
          x.status === 'removed'
            ? h('button.btn', { onclick: async () => { if (await act('POST', ['addons', x.id, 'approve'], null, [`Bring back “${x.title}”?`, 'Its latest version is published again.', 'Bring Back'])) load(); } }, 'Bring Back')
            : h('button.btn', { onclick: async () => { if (await act('POST', ['addons', x.id, 'remove'], null, [`Remove “${x.title}” from the store?`, 'Nobody can get it any more; its id stays reserved for its author. You can bring it back.', 'Remove', { danger: true }])) load(); } }, 'Remove'),
          h('button.btn.danger', { onclick: async () => { if (await act('POST', ['addons', x.id, 'delete'], null, [`Delete “${x.title}” for good?`, 'All its versions and reports are deleted, and its id becomes free. This can’t be undone.', 'Delete', { danger: true }])) load(); } }, 'Delete')))
          : [h('div.ad-empty', h('p.muted', 'No addons.'))]));
      }
      load();
    }

    /** Everything about one addon, for an admin: its page, the scanner's findings, and its full code. */
    async function adminAddon(id) {
      let a; try { a = await adm('GET', ['addons', id]); } catch (e) { fail(e); return; }
      const v = a.latest || {};
      const findings = v.findings || [];
      const marked = new Set(findings.flatMap((f) => (f.lines || []).map((l) => l.n)));
      const s = sheet(win,
        h('div.ad-rv-head', iconImg(a.icon, 'ad-icon-big'), h('div', h('h2', a.title), h('div.muted', `${a.id} · by ${a.owner || '?'} · ${a.status}${v.version ? ` · latest upload ${v.version} (${v.status})` : ''}`))),
        h('h3', 'Store page'), h('div.ad-readme.ad-readme-box', md(a.readme || a.description || '*No description.*')),
        h('h3', 'It can'), h('p.muted', (v.addon?.permissions || a.permissions || []).join(', ') || 'Nothing beyond running and keeping its own data'),
        ...((v.addon?.network || []).length ? [h('h3', 'May connect to'), h('div.ad-urls', ...v.addon.network.map((u) => h('div', h('code', u))))] : []),
        ...(findings.length ? [h('h3.ad-warn-title', 'The scanner found'), ...findings.map((f) => h('div.ad-finding.' + f.severity, h('div.ad-f-head', h('span.ad-sev', SEV[f.severity]), h('b', f.title)),
          (f.lines || []).length ? h('div.ad-lines', ...f.lines.map((l) => h('div', h('i', 'line ' + l.n), h('code', l.text)))) : null))] : []),
        ...(v.addon?.code ? [h('h3', `Code (${v.addon.code.split('\n').length} lines)`), codeView(v.addon.code, marked)] : []),
        h('div.ad-sheet-btns',
          h('button.btn', { onclick: () => s.close() }, 'Close'),
          ...(v.status === 'pending' ? [h('button.btn', { onclick: async () => { if (await act('POST', ['addons', id, 'reject'])) { s.close(); admin(); } } }, 'Reject')] : []),
          ...(a.status !== 'published' || v.status === 'pending' ? [h('button.btn.primary', { onclick: async () => { if (await act('POST', ['addons', id, 'approve'])) { s.close(); admin(); } } }, a.status === 'removed' ? 'Bring Back' : 'Approve')] : []),
          ...(a.status === 'published' ? [h('button.btn.danger', { onclick: async () => { if (await act('POST', ['addons', id, 'remove'], null, [`Remove “${a.title}” from the store?`, 'Nobody can get it any more. You can bring it back.', 'Remove', { danger: true }])) { s.close(); admin(); } } }, 'Remove from Store')] : [])));
    }

    async function adminAccounts(body) {
      const cfg = await api.addons.config().catch(() => ({}));
      const search = h('input.field.ad-search', { placeholder: 'Search accounts', onkeydown: (e) => { if (e.key === 'Enter') load(); } });
      const list = h('div');
      body.replaceChildren(h('div.ad-btns', search), h('p.muted', role === 'owner' ? 'As the head admin you can add and remove admins. Admins can block and delete members’ accounts, but not each other’s.' : 'You can block and delete members’ accounts. Only the head admin adds or removes admins.'), list);
      const RANKS = { user: 0, admin: 1, owner: 2 };
      async function load() {
        let r; try { r = await adm('GET', ['users'], { q: search.value }); } catch (e) { list.replaceChildren(h('p', e.message)); return; }
        list.replaceChildren(...(r.items || []).map((u) => {
          const me = u.username.toLowerCase() === String(cfg.user || '').toLowerCase();
          const canAct = !me && RANKS[u.role] < RANKS[role];
          const btns = [];
          if (role === 'owner' && !me) {
            if (u.role === 'user') btns.push(h('button.btn', { onclick: async () => { if (await act('POST', ['users', u.username, 'role'], { role: 'admin' }, [`Make ${u.username} an admin?`, 'Admins handle reports, review uploads, remove addons and block members.', 'Make Admin'])) load(); } }, 'Make Admin'));
            if (u.role === 'admin') btns.push(h('button.btn', { onclick: async () => { if (await act('POST', ['users', u.username, 'role'], { role: 'user' }, [`Remove ${u.username} as an admin?`, 'They become a regular member.', 'Remove Admin'])) load(); } }, 'Remove Admin'));
            if (!u.banned) btns.push(h('button.btn', { onclick: async () => { if (await act('POST', ['users', u.username, 'role'], { role: 'owner' }, [`Make ${u.username} the head admin?`, 'You become a regular admin, and only they can add or remove admins afterwards.', 'Hand Over', { danger: true }])) { await refreshRole(); admin(); } } }, 'Make Head Admin'));
          }
          if (canAct) {
            btns.push(u.banned
              ? h('button.btn', { onclick: async () => { if (await act('POST', ['users', u.username, 'unban'])) load(); } }, 'Unblock')
              : h('button.btn', { onclick: async () => { if (await act('POST', ['users', u.username, 'ban'], null, [`Block ${u.username}?`, 'They’re signed out and can’t sign in again, and all their addons are removed from the store.', 'Block', { danger: true }])) load(); } }, 'Block'));
            btns.push(h('button.btn.danger', { onclick: async () => { if (await act('POST', ['users', u.username, 'delete'], null, [`Delete ${u.username}’s account?`, 'Their account, all their addons and their reports are deleted for good. This can’t be undone.', 'Delete', { danger: true }])) load(); } }, 'Delete'));
          }
          return h('div.ad-row', h('div.ad-card-txt', h('b', `${u.username} `, ...(u.role !== 'user' ? [h('span.ad-tag', ROLE[u.role])] : []), ...(u.banned ? [h('span.ad-tag.warn', 'blocked')] : []), me ? h('small.muted', ' (you)') : null),
            h('small.muted', `Joined ${new Date(u.created * 1000).toLocaleDateString()} · ${u.addons} addon${u.addons === 1 ? '' : 's'}`)), ...btns);
        }));
      }
      load();
    }

    /* ---------------------------------------------------------------- Settings */
    async function settings() {
      const cfg = await api.addons.config().catch(() => ({}));
      const url = h('input.field', { value: cfg.server || '', placeholder: 'https://addons.neokit.org', style: { width: '320px' } });
      const msg = h('small.muted');
      main.replaceChildren(h('div.ad-top', h('h2', 'Settings')),
        h('div.ad-form', h('b', 'Addons store'), h('p.muted', 'Where Discover finds addons. Changing it signs you out of the store.'), url,
          h('div.ad-btns', h('button.btn.primary', { onclick: async () => { try { await api.addons.setServer(url.value); msg.textContent = 'Saved.'; await refreshRole(); } catch (e) { msg.textContent = e.message; } } }, 'Save'),
            h('button.btn', { onclick: () => { url.value = 'https://addons.neokit.org'; } }, 'Use the Default')), msg),
        h('div.ad-form', h('b', 'How addons are kept safe'),
          h('p.muted', 'Each addon runs on its own, sandboxed: it can’t touch your files, the system or the internet by itself — only what it asked for when you installed it, through LiquidDesktop, which checks every request. Internet access is limited to the addresses it listed. An addon that freezes or misbehaves is stopped, and turned off if it keeps doing it. Settings an addon changed go back when you remove it.')));
    }

    drawSide(); draw();
    refreshRole();
    // (an addon's text from elsewhere — a dropped file, say — goes through the same review)
    win.state = { reload: draw, installText: (text) => installFlow(win, () => api.addons.inspect(text), () => { tab = 'installed'; drawSide(); draw(); }) };
  },
});
