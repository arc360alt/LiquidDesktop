// On Lumen OS, when this start-up runs from a system snapshot (picked in the start-up menu, or Lumen's automatic
// recovery after an update that wouldn't start): a banner at the top of the screen says so, with Restore (keep this
// system) and Restart (go back to the normal one). After an automatic recovery a notification also says why, once per
// start-up. The facts come from main/core/lumen.js (Lumen writes them in /run/lumen; its docs/snapshots.md).
// Runs once per session: the main screen's shell, or the testing window (shell/sessionextras.js).
import { h } from '../core/util.js';
import { api } from '../core/sys.js';
import { store } from '../core/store.js';
import { alertDialog, confirmDialog } from './menus.js';

const date = (t) => (t ? new Date(t).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }) : null);

export async function startLumenBanner({ notify } = {}) {
  if (!api.lumen) return;
  const st = await api.lumen.bootState().catch(() => null);
  if (!st) return;
  if (st.recovered && st.bootId && store.get('lumenRecoveredBoot') !== st.bootId) {
    store.set('lumenRecoveredBoot', st.bootId);
    notify?.({ app: 'settings', title: 'Lumen went back to before the update', body: 'The computer didn’t start after the last update, so Lumen started the system from just before it. Your files are as you left them.', timeout: 0 });
  }
  if (st.snapshot != null) show(st);
}

function show(st) {
  document.querySelector('#lumen-banner')?.remove();
  const when = date(st.date);
  const text = h('div.lb-text',
    h('b', when ? `You’re using the system from ${when}.` : 'You’re using the system from a snapshot.'),
    h('span', st.recovered ? ' The last update didn’t start, so Lumen went back. Restore it to keep it, or restart to try the updated system again.' : ' Restore it to keep it, or restart to go back. Changes you make now aren’t kept.'));
  const bar = h('div#lumen-banner.glass.panel', h('span.lb-ic', { html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9a8 8 0 1 1-.6 6"/><path d="M4 4v5h5"/><path d="M12 8v4l3 2"/></svg>' }),
    text,
    h('button.btn', { onclick: () => restore(st) }, 'Restore…'),
    h('button.btn', { onclick: () => restart(st) }, 'Restart'),
    h('button.lb-x', { title: 'Hide until the next start-up', onclick: () => bar.remove() }, '✕'));
  document.body.append(bar);
}

async function restore(st) {
  const when = date(st.date);
  if (!(await confirmDialog('Keep this system?', `The system is restored from snapshot #${st.snapshot}${when ? ` (${when})` : ''} and used from now on, after a restart. The system you had is kept as a snapshot too, so this can be undone. Your home folder isn’t changed.`, 'Restore'))) return;
  try {
    await api.lumen.rollback(st.snapshot);
    document.querySelector('#lumen-banner')?.remove();
    const r = await alertDialog({ title: 'Restart to finish', message: 'The system is restored. Restart to start up from it.', buttons: [{ label: 'Later', value: 'later' }, { label: 'Restart', value: 'restart', primary: true }] });
    if (r.button === 'restart') api.lumen.restart({}).catch((e) => alertDialog({ title: 'The computer couldn’t restart', message: e.message }));
  } catch (e) { alertDialog({ title: 'The snapshot couldn’t be restored', message: e.message }); }
}

async function restart(st) {
  if (!(await confirmDialog('Restart now?', st.recovered ? 'The computer starts the updated system again. If it still doesn’t start, Lumen goes back by itself.' : 'The computer starts the normal system. Nothing you changed in this snapshot is kept.', 'Restart'))) return;
  // (after a recovery Lumen is told first to start the normal system, or it would start the recovery again)
  api.lumen.restart({ normal: true }).catch((e) => alertDialog({ title: 'The computer couldn’t restart', message: e.message }));
}
