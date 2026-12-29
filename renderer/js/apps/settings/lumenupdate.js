// Settings › General › Software Update on Lumen OS: every update the computer gets, in one place — Lumen and
// LiquidDesktop (installed together: Arch updates its packages all at once), Flatpak apps and firmware (each can be
// chosen on its own). The list and the installing are Lumen's `lumen-update` (main/core/lumen.js; the contract is
// Lumen's docs/updates.md). Elsewhere, Settings shows LiquidDesktop's own updates instead (index.js).
import { h, fmtSize } from '../../core/util.js';
import { api } from '../../core/sys.js';
import { logoBadge } from '../../core/icons.js';
import { wm } from '../../wm/wm.js';
import { confirmDialog, alertDialog } from '../../shell/menus.js';

const ago = (iso) => {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  return new Date(t).toLocaleDateString([], { day: 'numeric', month: 'long' });
};
const size = (b) => (Number.isFinite(b) && b > 0 ? fmtSize(b) : null);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const SECTION = { flatpak: 'Apps', firmware: 'Firmware' };

/** The Software Update group for Lumen: an element that fills itself in. */
export function lumenUpdateGroup(first) {
  const group = h('div.group.lu');
  let data = first, picked = null, busy = false, open = false;

  // what's ticked: 'base' (Lumen and LiquidDesktop, all or nothing) and each Flatpak app and firmware by id
  const resetPicks = () => { picked = new Set(['base', ...data.updates.filter((u) => u.kind === 'flatpak' || u.kind === 'firmware').map((u) => u.id)]); };
  const base = () => data.updates.filter((u) => u.kind === 'system' || u.kind === 'desktop');
  const others = () => data.updates.filter((u) => u.kind !== 'system' && u.kind !== 'desktop');
  const chosenIds = () => {
    const all = data.updates;
    const ids = all.filter((u) => ((u.kind === 'system' || u.kind === 'desktop') ? picked.has('base') : picked.has(u.id))).map((u) => u.id);
    // everything ticked: no list (lumen-update installs all it found, the same thing, and anything it adds meanwhile)
    return ids.length === all.length ? null : ids;
  };
  const tick = (key, on, fn) => h('label.toggle', { title: on ? 'Will be installed' : 'Won’t be installed' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => fn(e.target.checked) }), h('span'));

  async function check(refresh) {
    busy = true; draw();
    try { data = await api.lumen.updateCheck(refresh); resetPicks(); }
    catch (e) { data = { ...(data || { updates: [] }), failed: e.message }; }
    busy = false;
    if (data.running && !data.running.done) return showJob(data.running);
    draw();
  }

  function head(statusText, sub, actions) {
    return h('div.row', h('div', { html: logoBadge(), style: { width: '36px', height: '36px', flex: 'none' } }),
      h('div.label', 'Lumen', h('small', statusText), sub ? h('small.muted', sub) : null),
      h('div', { style: { display: 'flex', gap: '8px' } }, ...actions.filter(Boolean)));
  }

  function draw() {
    if (!data || busy) { group.replaceChildren(head('Checking for updates…', null, [])); return; }
    if (data.failed && !data.updates?.length) {
      group.replaceChildren(head('Couldn’t check for updates', data.failed, [h('button.btn', { onclick: () => check(true) }, 'Try Again')]));
      return;
    }
    const ups = data.updates || [];
    const checked = data.checked ? `Checked ${ago(data.checked)}` : null;
    const restart = data.reboot_required ? h('button.btn', { onclick: () => restartNow() }, 'Restart…') : null;
    if (!ups.length) {
      group.replaceChildren(head(data.reboot_required ? 'Restart to finish installing the last updates' : 'Your computer is up to date', checked,
        [restart, h('button.btn', { onclick: () => check(true) }, 'Check Now')]), ...errorRows());
      return;
    }
    const sec = ups.filter((u) => u.security).length;
    const total = ups.reduce((n, u) => n + (u.size || 0), 0);
    const none = !picked.size;
    const status = `${plural(ups.length, 'update')} available${sec ? ` · ${plural(sec, 'security fix', 'security fixes')}` : ''}${size(total) ? ` · ${size(total)}` : ''}`;
    const rows = [head(status, checked, [h('button.btn', { onclick: () => check(true) }, 'Check Now'),
      h('button.btn.primary', { disabled: none, onclick: install }, 'Update Now')])];
    // Lumen and LiquidDesktop: one choice
    const b = base();
    if (b.length) {
      const desk = b.find((u) => u.kind === 'desktop');
      const bits = [plural(b.length, 'package'), size(b.reduce((n, u) => n + (u.size || 0), 0)), b.some((u) => u.security) ? 'includes security fixes' : null, b.some((u) => u.reboot) ? 'needs a restart' : null].filter(Boolean);
      rows.push(h('div.row.lu-item',
        h('div.label', desk ? 'Lumen and LiquidDesktop' : 'Lumen', h('small', bits.join(' · ')),
          h('a.lu-more', { href: '#', onclick: (e) => { e.preventDefault(); open = !open; draw(); } }, open ? 'Hide details' : 'Show details')),
        tick('base', picked.has('base'), (on) => { on ? picked.add('base') : picked.delete('base'); draw(); })));
      if (open) rows.push(h('div.lu-list', ...b.slice(0, 60).map((u) => h('div.lu-pkg', h('span', u.name, u.security ? h('em.lu-badge', 'Security') : null),
        h('small.muted', [u.from, u.to].filter(Boolean).join(' → ')))), b.length > 60 ? h('small.muted', `and ${b.length - 60} more`) : null,
        data.notes_url ? h('a.lu-more', { href: '#', onclick: (e) => { e.preventDefault(); wm.open('browser', { url: data.notes_url }); } }, 'What’s new in Lumen') : null));
    }
    // Flatpak apps and firmware: each its own choice
    let last = null;
    for (const u of others()) {
      if (u.kind !== last) { rows.push(h('div.lu-sec', SECTION[u.kind] || u.kind)); last = u.kind; }
      const bits = [[u.from, u.to].filter(Boolean).join(' → '), size(u.size), u.security ? 'security fix' : null, u.reboot ? 'needs a restart' : null].filter(Boolean);
      rows.push(h('div.row.lu-item', h('div.label', u.name, h('small', bits.join(' · '))),
        tick(u.id, picked.has(u.id), (on) => { on ? picked.add(u.id) : picked.delete(u.id); draw(); })));
    }
    group.replaceChildren(...rows, ...errorRows());
  }
  const errorRows = () => (data.errors || []).map((e) => h('div.row.lu-err', h('small.muted', e.message || String(e))));

  /* ------------------------------------------------ installing */
  async function install() {
    let job;
    try { job = await api.lumen.updateApply(chosenIds()); } catch (e) { alertDialog({ title: 'The update couldn’t start', message: e.message }); return; }
    showJob(job);
  }
  let bar = null, msg = null, phase = null;
  function showJob(j) {
    if (j.done) return finished(j);
    if (!bar) {
      bar = h('i'); msg = h('small.muted.lu-msg'); phase = h('small');
      group.replaceChildren(h('div.row', h('div', { html: logoBadge(), style: { width: '36px', height: '36px', flex: 'none' } }),
        h('div.label', 'Updating…', phase, h('div.lu-bar', bar), msg)));
    }
    bar.style.width = `${Math.max(2, j.percent || 0)}%`;
    msg.textContent = j.message || '';
    // (no Cancel while installing: stopping pacman half-way is what Lumen's resume service is for)
    phase.textContent = { starting: 'Starting…', snapshot: 'Taking a snapshot of the system, so this can be undone', download: 'Downloading', install: 'Installing — don’t turn off your computer', firmware: 'Updating firmware — don’t turn off your computer', cleanup: 'Finishing' }[j.phase] || '';
  }
  function finished(j) {
    bar = null;
    const d = j.done;
    if (d.ok) {
      group.replaceChildren(head(d.reboot_required ? 'Updated. Restart to finish.' : 'Updated', d.snapshot != null ? `A snapshot from before the update was kept (#${d.snapshot}): Time Machine can restore it.` : null,
        [d.reboot_required ? h('button.btn.primary', { onclick: () => restartNow(true) }, 'Restart') : null, h('button.btn', { onclick: () => check(false) }, 'Done')]));
      return;
    }
    const why = j.errors?.length ? j.errors[j.errors.length - 1] : 'Something went wrong.';
    group.replaceChildren(head('The update wasn’t finished', why, [
      d.snapshot != null ? h('button.btn', { onclick: () => restore(d.snapshot) }, 'Restore Snapshot…') : null,
      h('button.btn', { onclick: () => check(true) }, 'Try Again')]));
  }
  async function restore(n) {
    if (!(await confirmDialog('Go back to before the update?', `The system is restored from the snapshot taken just before it (#${n}), after a restart. Your files in your home folder aren’t changed.`, 'Restore'))) return;
    try {
      await api.lumen.rollback(n);
      const r = await alertDialog({ title: 'Restart to finish', message: 'The system is restored. Restart to start up from it.', buttons: [{ label: 'Later', value: 'later' }, { label: 'Restart', value: 'restart', primary: true }] });
      if (r.button === 'restart') restartNow(true);
    } catch (e) { alertDialog({ title: 'The snapshot couldn’t be restored', message: e.message }); }
  }
  async function restartNow(asked) {
    if (!asked && !(await confirmDialog('Restart now?', 'Save your work first: apps are closed when the computer restarts.', 'Restart'))) return;
    api.lumen.restart({}).catch((e) => alertDialog({ title: 'The computer couldn’t restart', message: e.message }));
  }

  api.lumen.onUpdateProgress?.((j) => { if (group.isConnected && j) showJob(j); });
  if (data?.running && !data.running.done) showJob(data.running);
  else { if (data) resetPicks(); draw(); }
  return group;
}
