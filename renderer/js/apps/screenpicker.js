// “Share Screen”: what an app may share when it asks for the screen (a browser tab’s screen share, a video call, OBS).
// The desktop portal asks through main/session/screencast.js, which opens this; it shows a live picture of each
// display and each open window, and sends back the one you choose (or nothing, if you cancel or close it).
import { h, $$ } from '../core/util.js';
import { registerApp, registry } from '../wm/wm.js';
import { sym } from '../core/icons.js';
import { api } from '../core/sys.js';

registerApp({
  id: 'screenpicker', name: 'Share Screen', hidden: true, size: [760, 520], minSize: [560, 380], overlayContent: true, hideTitle: true, className: 'sp-win',
  async open(win, args = {}) {
    let done = false, tab = 'monitors', sel = null, src = { monitors: [], windows: [] };
    const finish = (choice) => {
      if (done) return;
      done = true;
      api.screenpicker?.done(args.req, choice || '').catch(() => {});
      win.close();
    };
    win.on('close', () => { if (!done) { done = true; api.screenpicker?.done(args.req, '').catch(() => {}); } });

    const grid = h('div.spk-grid');
    const share = h('button.btn.primary', { disabled: true, onclick: () => sel && finish(sel) }, 'Share');
    const seg = h('div.segmented.spk-seg',
      h('button', { 'data-t': 'monitors', onclick: () => setTab('monitors') }, 'Entire Screen'),
      h('button', { 'data-t': 'windows', onclick: () => setTab('windows') }, 'Window'));
    const head = h('div.spk-head', h('div.spk-icon', { html: sym.display }),
      h('div', h('b', 'Choose what to share'), h('small.muted', 'The app that asked will see what’s on the screen or in the window you pick, until it stops sharing.')));
    const foot = h('div.spk-foot', seg, h('div.spacer'), h('button.btn', { onclick: () => finish('') }, 'Cancel'), share);
    win.body.append(h('div.spk', head, grid, foot));
    win.dragRegion(head);

    // a window's app, for its label: our own apps by name, others by their window class
    const appName = (w) => (w.kind === 'app' ? registry.get(w.appId)?.name : null)
      || String(w.wmClass?.[1] || w.wmClass?.[0] || '').replace(/[-_.]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || 'Window';

    const tile = (s, label, sub) => {
      const pic = h('div.spk-pic', s.thumb ? { style: { backgroundImage: `url("${s.thumb}")` } } : null, s.thumb ? null : h('span', { html: sym.display }));
      const el = h('button.spk-tile' + (sel === s.key ? '.sel' : ''), { 'data-key': s.key, onclick: () => { sel = s.key; share.disabled = false; mark(); }, ondblclick: () => finish(s.key) },
        pic, h('div.spk-label', h('b', label), sub ? h('small', sub) : null));
      return el;
    };
    const mark = () => { for (const t of $$('.spk-tile', grid)) t.classList.toggle('sel', t.dataset.key === sel); };
    const draw = () => {
      for (const b of $$('button', seg)) b.classList.toggle('on', b.dataset.t === tab);
      grid.replaceChildren(...(tab === 'monitors'
        ? src.monitors.map((m) => tile(m, m.label, `${m.w} × ${m.h}${m.primary ? ' · main display' : ''}`))
        : src.windows.length ? src.windows.map((w) => tile(w, w.title || appName(w), appName(w)))
          : [h('div.spk-empty.muted', 'No windows that can be shared on their own are open.')]));
    };
    const setTab = (t) => { tab = t; draw(); };

    // the pictures change while you choose (live), without the tiles moving
    const update = (fresh) => {
      if (!fresh) return;
      src = fresh;
      for (const t of $$('.spk-tile', grid)) {
        const s = [...src.monitors, ...src.windows].find((x) => x.key === t.dataset.key);
        if (s?.thumb) t.querySelector('.spk-pic').style.backgroundImage = `url("${s.thumb}")`;
      }
    };
    const live = async () => {
      if (done) return;
      const fresh = await api.screenpicker?.refresh(args.req).catch(() => undefined);
      // the request is over (the app that asked gave up, or it timed out): nothing to answer any more
      if (fresh === null) { done = true; win.close(); return; }
      update(fresh);
      if (!done) setTimeout(live, 1500);
    };

    src = (await api.screenpicker?.sources(args.req).catch(() => null)) || src;
    // one display and nothing else: it's chosen already, Share is one click
    if (src.monitors.length === 1) { sel = src.monitors[0].key; share.disabled = false; }
    draw();
    setTimeout(live, 1500);
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape') finish('');
      else if (e.key === 'Enter' && sel) finish(sel);
    });
  },
});
