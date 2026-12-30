// System Settings.
import { h, $$, fmtSize, fileUrl } from '../../core/util.js';
import { registerApp, wm } from '../../wm/wm.js';
import { sym, appIcon, appIconSVG, logoBadge, tintOn, tintColor, mix } from '../../core/icons.js';
import { store, dockHideMode } from '../../core/store.js';
import { api, isNative } from '../../core/sys.js';
import { WALLPAPERS, wallpaperUrl } from '../../wallpaper/wallpapers.js';
import { theme, isNightTime } from '../../core/theme.js';
import { status } from '../../core/status.js';
import { prompt, confirmDialog, alertDialog } from '../../shell/menus.js';
import { bus } from '../../core/util.js';
import { isSession } from '../../core/layer.js';
import { DEV_ICONS, btIcon, onBluetooth, onPairingCode } from '../../devices/devices.js';
import { POD_ICONS, podsList, onPods, mainPods, podIcon } from '../../devices/airpods.js';
import { PHONE_ICONS, phoneState, refreshPhone, onPhone, deviceIcon, signalBars, phoneAct, sendFiles, browsePhone, pairText } from '../../devices/phone.js';

const ACCENTS = [['Multicolor', '#0a84ff'], ['Blue', '#007aff'], ['Purple', '#af52de'], ['Pink', '#ff2d55'], ['Red', '#ff3b30'], ['Orange', '#ff9500'], ['Yellow', '#ffcc00'], ['Green', '#34c759'], ['Graphite', '#8e8e93']];

const PANES = [
  ['general', 'General', '#8e8e93', sym.gear], ['defaults', 'Default Apps', '#30b0c7', sym.check], ['appearance', 'Appearance', '#1c1c1e', sym.contrast], ['wallpaper', 'Wallpaper', '#32ade6', sym.photo],
  ['dock', 'Desktop & Dock', '#1c1c1e', sym.dock], ['menubar', 'Menu Bar', '#0a84ff', sym.controls], ['display', 'Displays', '#0a84ff', sym.display],
  ['energy', 'Battery', '#34c759', sym.bolt], ['sound', 'Sound', '#ff2d55', sym.speaker], ['network', 'Wi-Fi', '#0a84ff', sym.wifi], ['vpn', 'VPN', '#0a84ff', sym.vpn], ['bluetooth', 'Bluetooth', '#0a84ff', sym.bluetooth],
  ['airpods', 'AirPods', '#8e8e93', POD_ICONS.pro],
  ['phone', 'Phone', '#30d158', PHONE_ICONS.phone],
  ['homeassistant', 'Home Assistant', '#18bcf2', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 10.5V20a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-9.5z"/><circle cx="12" cy="13" r="2"/><path d="M12 15v6M12 13l-3-2.5M12 13l3-2.5"/></svg>'],
  ['notifications', 'Notifications', '#ff3b30', sym.bell], ['focus', 'Focus', '#5e5ce6', sym.moon],
  ['gamemode', 'Game Mode', '#0a84ff', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8h10a4 4 0 0 1 4 4v1.5a3 3 0 0 1-5.4 1.8L14.5 14h-5l-1.1 1.3A3 3 0 0 1 3 13.5V12a4 4 0 0 1 4-4z"/><path d="M8 10.5v3M6.5 12h3"/></svg>'], ['screentime', 'Screen Time', '#5e5ce6', sym.hourglass], ['lock', 'Lock Screen', '#1c1c1e', sym.lock],
  ['accessibility', 'Accessibility', '#0a84ff', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4.6" r="1.9" fill="currentColor" stroke="none"/><path d="M4.5 8.2c2.6.9 5 1.3 7.5 1.3s4.9-.4 7.5-1.3M12 9.5v4.3M12 13.8l-3 6.4M12 13.8l3 6.4"/></svg>'], ['timemachine', 'Time Machine', '#30a46c', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 7.6A8 8 0 1 1 4 12"/><path d="M3.2 6.6 5.6 7.8l.7-2.6"/><path d="M12 8v4.3l2.8 1.7"/></svg>'],
  ['mouse', 'Mouse & Trackpad', '#8e8e93', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 3v6"/></svg>'], ['keyboard', 'Keyboard', '#8e8e93', sym.keyboard], ['printers', 'Printers & Scanners', '#8e8e93', sym.printer], ['terminal', 'Terminal', '#1c1c1e', sym.terminal], ['apps', 'Apps', '#5e5ce6', sym.grid],
  ['android', 'Android', '#30c06b', '<svg class="sym" viewBox="0 0 24 24" fill="currentColor"><path d="M5.5 11a6.5 6.5 0 0 1 13 0z"/><rect x="5.5" y="12" width="13" height="8" rx="2"/><path d="M8.6 5.6 7.2 3.5M15.4 5.6l1.4-2.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="9.4" cy="8.6" r="1" fill="#30c06b"/><circle cx="14.6" cy="8.6" r="1" fill="#30c06b"/></svg>'],
  ['account', 'Users & Accounts', '#0a84ff', sym.user],
  ['developer', 'Developer', '#5e5ce6', sym.terminal],
];

const toggle = (key, after) => h('label.toggle', h('input', { type: 'checkbox', checked: !!store.get(key), onchange: (e) => { store.set(key, e.target.checked); after?.(e.target.checked); } }), h('span'));
const row = (label, control, sub) => h('div.row', h('div.label', label, sub ? h('small', sub) : null), control);

// Developer › App Title Bars: apps that draw their own title bar but still get LiquidDesktop's on top of it (two
// title bars). Each is kept by its window class (WM_CLASS) — store 'noTitlebarApps': [{ cls, name }] — and the
// window manager leaves their windows unframed (main/session/wm.js unframed()).
async function titlebarGroups() {
  const list = () => store.get('noTitlebarApps') || [];
  const save = (l) => { store.set('noTitlebarApps', l); rerender(); };
  const has = (cls) => list().some((a) => a.cls.toLowerCase() === cls.toLowerCase());
  const add = (cls, name) => { cls = String(cls || '').trim(); if (cls && !has(cls)) save([...list(), { cls, name: name || cls }]); };
  // the apps open right now that have LiquidDesktop's title bar (native windows, framed)
  let open = [];
  if (isSession && window.sys?.session) {
    try {
      const st = await window.sys.session.invoke('wm:state');
      const seen = new Set();
      for (const w of st.windows || []) {
        const cls = w.wmClass?.[1] || w.wmClass?.[0];
        if (w.kind !== 'native' || !cls || seen.has(cls.toLowerCase()) || has(cls)) continue;
        seen.add(cls.toLowerCase());
        open.push({ cls, name: `${cls} — ${String(w.title || '').slice(0, 40)}` });
      }
    } catch { open = []; }
  }
  const pick = h('select.field.square', { style: { height: '28px', minWidth: '220px' },
    onchange: (e) => { const o = open.find((x) => x.cls === e.target.value); if (o) add(o.cls, o.cls); } },
    h('option', { value: '', selected: true }, open.length ? 'Add an open app…' : 'No open apps with a title bar'), ...open.map((o) => h('option', { value: o.cls }, o.name)));
  pick.disabled = !open.length;
  const typed = h('input.field', { placeholder: 'Window class, e.g. firefox', spellcheck: false, style: { width: '200px' },
    onkeydown: (e) => { if (e.key === 'Enter') { add(e.target.value); e.target.value = ''; } } });
  const rows = list().map((a) => row(a.name !== a.cls ? `${a.name} (${a.cls})` : a.cls,
    h('button.btn', { onclick: () => save(list().filter((x) => x !== a && x.cls !== a.cls)) }, 'Use Title Bar Again')));
  return [h('div.group-title', 'App Title Bars'),
    h('div.group',
      row('Apps without LiquidDesktop’s title bar', pick, 'For apps that draw their own title bar but get LiquidDesktop’s on top of it too. Takes effect for windows opened from now on — close the app and open it again.'),
      row('Add by window class', typed, 'Press Return to add. An app’s window class is shown in the list above while it’s open.'),
      ...rows)];
}
const select = (key, opts, after) => h('select.field.square', { style: { height: '26px', minWidth: '140px' }, onchange: (e) => { const v = opts.find((o) => String(o[0]) === e.target.value)[0]; store.set(key, v); after?.(v); } },
  ...opts.map(([v, l]) => h('option', { value: v, selected: store.get(key) === v }, l)));
const seg = (key, opts, after) => {
  const el = h('div.segmented');
  const draw = () => { el.innerHTML = ''; for (const [v, l] of opts) el.append(h('button' + (store.get(key) === v ? '.on' : ''), { onclick: () => { store.set(key, v); draw(); after?.(v); } }, l)); };
  draw(); return el;
};
const range = (key, min, max, step = 1, fmt = (v) => v) => {
  const out = h('span.muted', { style: { width: '42px', textAlign: 'right', fontSize: '12px' } }, fmt(store.get(key)));
  const s = h('input.slider', { type: 'range', min, max, step, value: store.get(key) });
  const paint = () => s.style.setProperty('--v', ((s.value - min) / (max - min)) * 100 + '%');
  s.addEventListener('input', () => { paint(); out.textContent = fmt(+s.value); store.set(key, +s.value); });
  paint();
  return h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', width: '230px' } }, s, out);
};
const liveSlider = (value, onInput) => {
  const s = h('input.slider', { type: 'range', min: 0, max: 100, value: value ?? 50 });
  const paint = () => s.style.setProperty('--v', s.value + '%');
  s.addEventListener('input', () => { paint(); onInput(+s.value); });
  paint();
  return h('div', { style: { width: '230px' } }, s);
};
// like macOS: "Battery" on a laptop, "Energy" on a desktop
const paneLabel = (id, label) => (id === 'energy' && !status.s.battery?.percent && status.s.battery?.percent !== 0 ? 'Energy' : label);
// a pane's icon color: its own, or (accent color picked) a shade of the accent — light ones a little lighter, so
// the sidebar keeps some variety, like macOS's tinted icons
const paneColor = (c) => {
  if (!tintOn()) return c;
  const ac = tintColor();
  const l = (x) => { const v = [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)); return (0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]) / 255; };
  return `linear-gradient(180deg, ${mix(ac, '#ffffff', 0.15)}, ${l(c) < 0.25 ? mix(ac, '#000000', 0.25) : ac})`;
};
const hero = (pane, title, text) => {
  const p = PANES.find((x) => x[0] === pane);
  return h('div.set-hero', h('div', { style: { width: '62px', height: '62px', borderRadius: '15px', background: paneColor(p[2]), color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 4px 14px rgba(0,0,0,.2)' }, html: p[3].replace('class="sym"', 'style="width:34px;height:34px"') }), h('h2', title), h('p', text));
};

// the newer panes live in their own files (loaded when opened)
const paneCtx = () => ({ row, toggle, hero, rerender, select, askSudo, prompt, confirmDialog, alertDialog, liveSlider });
const render = {
  screentime: () => import('./screentime.js').then((m) => m.screenTimePane(paneCtx())),
  printers: () => import('./printers.js').then((m) => m.printersPane(paneCtx())),
  vpn: () => import('./vpn.js').then((m) => m.vpnPane(paneCtx())),
  accessibility: () => import('./accessibility.js').then((m) => m.accessibilityPane(paneCtx())),
  timemachine: () => import('./timemachine.js').then((m) => m.timeMachinePane(paneCtx())),
  homeassistant: () => import('./homeassistant.js').then((m) => m.homeAssistantPane(paneCtx())),
  airpods: () => import('./airpods.js').then((m) => m.airpodsPane(paneCtx())),
  focus: () => import('./qol.js').then((m) => m.focusPane(paneCtx())),
  gamemode: () => import('./qol.js').then((m) => m.gameModePane(paneCtx())),
  async general() {
    // (each part it waits for has a few seconds at most: a system service that never answers — a session D-Bus that
    // isn't there, say — leaves its section out rather than the whole pane undrawn)
    const i = await soon(api.sys.info().catch(() => ({})), 5000, {});
    return [
      h('div.about-box', h('div.logo', { html: logoBadge() }), h('h2', 'LiquidDesktop'), h('div.ver', `Version ${i.version || '—'}`)),
      h('div.group', ...[['Name', i.host], ['User', `${i.fullName} (${i.user})`], ['Chip', i.cpu], ['Memory', i.memory ? fmtSize(i.memory) : '—'], ['Graphics', i.gpu || '—'], ['System', i.os], ['Kernel', i.kernel]]
        .map(([k, v]) => row(k, h('span.muted.ellipsis', { style: { maxWidth: '60%' } }, v || '—')))),
      h('div.group-title', 'Software Update'),
      softwareUpdateGroup(),
      ...(await soon(loginItemsGroup().catch(() => []), 4000, [])),
      ...(await soon(dialogsGroup().catch(() => []), 4000, [])),
      h('div.group-title', 'Screenshots'),
      h('div.group',
        row('Take a screenshot', h('span.muted', 'Super+Shift+S (area, window or screen) · Print Screen (whole screen)')),
        row('Save to a folder', toggle('shotSave')),
        row('Folder', h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          h('input.field', { value: store.get('shotDir') || '~/Pictures/Screenshots', style: { width: '220px', height: '28px' }, onchange: (e) => store.set('shotDir', e.target.value.trim()) }))),
        row('Copy to the clipboard', toggle('shotCopy'))),
      h('div.group-title', 'Screen Recordings'),
      h('div.group',
        row('Record the screen', h('span.muted', 'Super+Shift+R, or Record in the screenshot tool · click the timer in the menu bar to stop')),
        row('Folder', h('input.field', { value: store.get('recDir') || '~/Videos/ScreenRecordings', style: { width: '220px', height: '28px' }, onchange: (e) => store.set('recDir', e.target.value.trim()) }))),
      h('div.group-title', 'Session'),
      h('div.group',
        row('Setup Assistant', h('button.btn', { onclick: () => (isSession ? api.session.send('shell:runSetup') : import('../../shell/setup.js').then((m) => m.runSetup())) }, 'Run Again…'), 'Wi-Fi, your name and picture, the look, your phone.'),
        row('Mode', h('span.muted', i.mode === 'session' ? 'Desktop session' : i.mode === 'windowed' ? 'Windowed (testing)' : 'Browser preview')),
        row('Reset all settings', h('button.btn', { onclick: async () => { if (await confirmDialog('Reset all settings?', 'Your Dock, wallpaper, widgets and preferences go back to their defaults. Notes and files are kept.', 'Reset', { danger: true })) store.reset(); } }, 'Reset…')),
        isNative ? row('Developer tools', h('button.btn', { onclick: () => api.shell.devtools() }, 'Open')) : null),
    ];
  },
  async appearance() {
    const card = (v, label, bg, fg) => h('div.theme-card' + (store.get('theme') === v ? '.sel' : ''), { onclick: () => { store.set('theme', v); rerender(); } },
      h('div.pv', { style: { background: bg } }, h('i', { style: { background: fg } })), label);
    const iconCard = (v, label) => {
      const prev = store.get('iconStyle');
      return h('div.theme-card' + (prev === v ? '.sel' : ''), { onclick: () => { store.set('iconStyle', v); rerender(); } },
        h('div.pv', { style: { background: 'linear-gradient(135deg,#7cc7ff,#8a4dff)', padding: '6px' }, html: appIconSVG('files', v) }), label);
    };
    return [
      hero('appearance', 'Appearance', 'Choose how LiquidDesktop looks — light, dark or automatic with the time of day, and how much glass you see.'),
      h('div.group',
        row('Appearance', h('div.theme-cards', card('light', 'Light', 'linear-gradient(135deg,#8ec5ff,#3d7fe0)', '#f6f6f8'), card('dark', 'Dark', 'linear-gradient(135deg,#0b1a3f,#06143a)', '#232326'), card('auto', 'Auto', 'linear-gradient(90deg,#8ec5ff 50%,#0b1a3f 50%)', 'linear-gradient(90deg,#f6f6f8 50%,#232326 50%)'))),
        row('Accent color', h('div.accent-row', ...ACCENTS.map(([n, c]) => h('button' + (store.get('accent') === c ? '.sel' : ''), { title: n, style: { background: n === 'Multicolor' ? 'conic-gradient(#ff3b30,#ffcc00,#34c759,#0a84ff,#af52de,#ff3b30)' : c }, onclick: () => { store.set('accent', c); rerender(); } })))),
        row('Tint folders and icons', h('label.toggle', h('input', { type: 'checkbox', checked: store.get('tintIcons') !== false, onchange: (e) => { store.set('tintIcons', e.target.checked); rerender(); } }), h('span')),
          'With an accent color picked, folders and Settings’ icons take it on. Multicolor keeps them in their own colors.'),
        row('Liquid Glass', seg('glass', [['clear', 'Clear'], ['tinted', 'Tinted']]), 'Clear shows more of what’s behind; Tinted is frostier and easier to read.'),
        row('Glass transparency', range('glassTransparency', 0, 100, 5, (v) => (+v === 50 ? 'Default' : v + '%')),
          'How much of what’s behind shows through Control Center, the Dock, menus and widgets.'),
        row('Window transparency', range('windowTransparency', 0, 100, 5, (v) => (+v === 50 ? 'Default' : v + '%')),
          'How much of the desktop shows through app windows and their sidebars.'),
        row('Glass refraction', toggle('refraction'), 'Bend the background at the edges of glass, like a real lens.'),
        row('Reduce transparency', toggle('reduceTransparency'))),
      h('div.group-title', 'Icon & widget style'),
      h('div.group', row('Icons', h('div.icon-style-cards', iconCard('default', 'Default'), iconCard('dark', 'Dark'), iconCard('clear', 'Clear'), iconCard('tinted', 'Tinted'))),
        row('Uniform Linux app icons', toggle('uniformIcons'), 'Place icons of installed Linux apps on a rounded square.')),
      ...(await appThemesGroup()),
    ];
  },
  async wallpaper() {
    const grid = h('div.wall-grid.labels');
    const anim = store.get('asciiWallpaper');   // an animated wallpaper is on (settings-asciiwall.js)
    for (const [id, w] of Object.entries(WALLPAPERS)) {
      const t = h('div.wall-thumb' + (!anim && !store.get('customWallpaper') && store.get('wallpaper') === id ? '.sel' : ''),
        { style: { backgroundImage: `url("${wallpaperUrl(id, 320, 200, theme.dark && store.get('dynamicWallpaper'))}")` }, onclick: () => { store.set('asciiWallpaper', ''); store.set('customWallpaper', ''); store.set('wallpaper', id); rerender(); } }, h('span', w.name));
      grid.append(t);
    }
    const custom = store.get('customWallpaper');
    // your pictures: a library (copies in ~/.local/share/LiquidDesktop/wallpapers), filled in below
    const lib = h('div.wall-grid.wall-lib');
    const PICS = ['*.png', '*.jpg', '*.jpeg', '*.webp', '*.avif', '*.gif', '*.bmp'];
    const addPictures = async () => {
      const home = await api.fs.home();
      let files = null;
      if (api.dialog?.open) files = await api.dialog.open({ title: 'Add Pictures', folder: home + '/Pictures', multiple: true, filters: [{ name: 'Pictures', patterns: PICS }] }).catch(() => null);
      else { const p = await prompt('Add a picture', home + '/Pictures/', { ok: 'Add', message: 'Path to a PNG, JPG or WebP image.' }); files = p ? [p] : null; }
      if (!files?.length) return;
      if (!api.wall?.add) { store.set('customWallpaper', fileUrl(files[0])); rerender(); return; }
      const added = await api.wall.add(files).catch((e) => { alertDialog({ title: 'Couldn’t add those pictures', message: e.message }); return []; });
      if (added.length === 1) { store.set('asciiWallpaper', ''); store.set('customWallpaper', fileUrl(added[0])); }   // one picture: use it right away
      rerender();
    };
    const fillLibrary = async () => {
      const pics = api.wall?.list ? await api.wall.list().catch(() => []) : [];
      lib.replaceChildren();
      for (const p of pics) {
        const url = fileUrl(p.path);
        const t = h('div.wall-thumb' + (!anim && custom === url ? '.sel' : ''), { title: p.name, onclick: () => { store.set('asciiWallpaper', ''); store.set('customWallpaper', url); rerender(); } },
          h('button.wall-del', { title: 'Remove from library', html: sym.close, onclick: async (e) => {
            e.stopPropagation();
            if (!(await confirmDialog(`Remove “${p.name}” from your wallpapers?`, 'The copy in your wallpaper library is deleted. The original picture isn’t touched.', 'Remove'))) return;
            await api.wall.remove(p.path).catch(() => {});
            if (store.get('customWallpaper') === url) store.set('customWallpaper', '');
            rerender();
          } }));
        // small thumbnails, made by the back end (full photos are many megapixels); the file itself if that can't
        api.fs.thumb?.(p.path, 320).then((src) => (t.style.backgroundImage = `url("${src}")`)).catch(() => (t.style.backgroundImage = `url("${url}")`));
        lib.append(t);
      }
      lib.append(h('div.wall-thumb.wall-add', { title: 'Add pictures', onclick: addPictures }, h('span', { html: sym.plus }), h('small', 'Add Pictures…')));
    };
    fillLibrary();
    const animated = await import('./asciiwall.js').then((m) => m.asciiWallpaperGroups(paneCtx())).catch((e) => { console.warn(e); return []; });
    return [
      h('div.group', { style: { padding: '14px', display: 'flex', gap: '14px', alignItems: 'center' } },
        h('div.wall-thumb', { style: { width: '180px', backgroundImage: `url("${custom || wallpaperUrl(store.get('wallpaper'), 320, 200, theme.dark && store.get('dynamicWallpaper'))}")` } }),
        h('div', h('b', anim ? 'Animated wallpaper' : custom ? decodeURIComponent(custom.split('/').pop()) : WALLPAPERS[store.get('wallpaper')]?.name), h('div.muted', { style: { fontSize: '12px', marginTop: '4px' } }, anim ? 'Glowing ASCII art, drawn live — the picture here is shown while it loads' : custom ? 'Your picture' : store.get('dynamicWallpaper') ? 'Dynamic — changes with light and dark mode' : 'Still'))),
      h('div.group', row('Dynamic wallpaper', toggle('dynamicWallpaper'), 'Switch to the night palette in dark mode.')),
      h('div.group-title.wall-lib-title', 'Your pictures', h('button.btn', { onclick: addPictures }, 'Add Pictures…')),
      h('div.group', lib),
      h('div.group-title', 'LiquidDesktop wallpapers'),
      h('div.group', grid),
      ...animated,
    ];
  },
  async account() {
    let a;
    try { a = await api.sys.account(); } catch (e) { return [hero('account', 'Users & Accounts', 'Your account isn’t available here.')]; }
    if (a.avatar) store.set('userAvatar', a.avatar);
    const initials = (a.fullName || a.user).split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
    const pic = h('div.acct-pic', a.avatar ? h('img', { src: a.avatar }) : initials);
    const file = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: async () => {
      const f = file.files[0]; if (!f) return;
      const img = new Image(); img.src = URL.createObjectURL(f); await img.decode().catch(() => {});
      const c = document.createElement('canvas'); c.width = c.height = 256;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
      const url = c.toDataURL('image/png');
      try { await api.sys.setAvatar(url); store.set('userAvatar', url); rerender(); } catch (e) { alertDialog({ title: 'Couldn’t change your picture', message: e.message }); }
    } });
    const name = h('input.field', { value: a.fullName, style: { width: '220px', height: '28px' } });
    const saveName = async () => {
      const v = name.value.trim();
      if (!v || v === a.fullName) return;
      try { await api.sys.setRealName(v); a.fullName = v; import('../../shell/shell.js').then(({ shell }) => { if (shell.info) shell.info.fullName = v; }); rerender(); }
      catch (e) { alertDialog({ title: 'Couldn’t change your name', message: e.message }); name.value = a.fullName; }
    };
    name.addEventListener('change', saveName);
    name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());
    const changePw = async () => {
      const cur = h('input.field', { type: 'password', placeholder: 'Current password' }), n1 = h('input.field', { type: 'password', placeholder: 'New password' }), n2 = h('input.field', { type: 'password', placeholder: 'Verify' });
      const r = await alertDialog({ title: 'Change Password', message: 'Your login password, also used for sudo and the lock screen.', content: h('div', { style: { display: 'grid', gap: '8px', marginTop: '6px' } }, cur, n1, n2),
        buttons: [{ label: 'Cancel', value: 'c' }, { label: 'Change Password', value: 'ok', primary: true }] });
      if (r.button !== 'ok') return;
      if (!n1.value || n1.value !== n2.value) return alertDialog({ title: 'The new passwords don’t match', message: 'Type the same new password twice.' });
      const res = await api.sys.changePassword(cur.value, n1.value).catch((e) => ({ ok: false, error: e.message }));
      alertDialog(res.ok ? { title: 'Password changed', message: 'Use your new password the next time you log in or unlock.' } : { title: 'Password not changed', message: res.error });
    };
    return [
      h('div.acct-head', h('div.acct-pic-wrap', pic, h('button.acct-edit', { onclick: () => file.click() }, 'Edit')), file,
        h('div', h('h2', a.fullName), h('div.muted', a.admin ? 'Admin' : 'Standard user'))),
      h('div.group',
        row('Full name', name, a.accountsService ? 'Shown on the login screen, lock screen and menu bar' : 'Needs AccountsService'),
        row('Account name', h('span.muted', a.user)),
        row('Home folder', h('span.muted', a.home)),
        row('Login shell', h('span.muted', a.shell || '—')),
        row('Groups', h('span.muted', { style: { maxWidth: '300px', textAlign: 'right' } }, a.groups.join(', ')))),
      h('div.group',
        row('Password', h('button.btn', { onclick: changePw }, 'Change…')),
        row('Picture', h('div', { style: { display: 'flex', gap: '8px' } }, h('button.btn', { onclick: () => file.click() }, 'Choose…'),
          a.avatar ? h('button.btn', { onclick: () => alertDialog({ title: 'Picture', message: 'Your picture is saved as ~/.face and given to AccountsService, so the login screen shows it too.' }) }, 'Info') : null))),
    ];
  },
  dock() {
    const corners = [['none', '—'], ['mission', 'Mission Control'], ['desktop', 'Show Desktop'], ['launchpad', 'Apps'], ['notifications', 'Notification Center'], ['spotlight', 'Spotlight'], ['lock', 'Lock Screen']];
    const corner = (k, label) => h('select.field.square', { style: { height: '26px' }, onchange: (e) => store.set('hotCorners', { ...store.get('hotCorners'), [k]: e.target.value }) },
      ...corners.map(([v, l]) => h('option', { value: v, selected: store.get('hotCorners')[k] === v }, l)));
    return [
      hero('dock', 'Desktop & Dock', 'Size and behavior of the Dock, windows, Spaces and hot corners.'),
      h('div.group',
        row('Size', range('dockSize', 36, 80, 1, (v) => v + 'px')),
        row('Magnification', toggle('dockMagnify')),
        row('Magnified size', range('dockMagSize', 48, 128, 1, (v) => v + 'px')),
        row('Automatically hide the Dock', h('select.field.square', { style: { height: '26px', minWidth: '200px' }, onchange: (e) => { store.set('dockHideMode', e.target.value); store.set('dockAutohide', e.target.value === 'always'); } },
          ...[['never', 'Never'], ['always', 'Always'], ['smart', 'When a window is in the way']].map(([v, l]) => h('option', { value: v, selected: dockHideMode() === v }, l))),
          'Smart: the Dock steps aside only while a window overlaps it or is full screen')),
      h('div.group-title', 'Desktop & Windows'),
      h('div.group',
        row('Show files on the desktop', toggle('showDesktopIcons')),
        row('Minimize windows using', select('minimizeEffect', [['genie', 'Genie effect'], ['scale', 'Scale effect']])),
        row('Drag windows to screen edges to tile', toggle('windowTiling'), 'Hold ⌥ Alt while dragging to tile anywhere, wherever this is set.'),
        row('Tiled windows have margins', toggle('tileMargins')),
        row('Clicking a window’s green button', select('zoomAction', [['fill', 'Fills the screen'], ['fill-nodock', 'Fills the screen and hides the Dock'], ['fullscreen', 'Goes full screen (hides menu bar and Dock)']]),
          'Double-clicking a title bar always fills the screen.'),
        row('Desktops (Spaces)', h('span.muted', `${wm.spaceEls.length}  `), 'Add or remove them in Mission Control (F3).'),
        row('Widgets', h('button.btn', { onclick: () => import('../../shell/desktop.js').then((m) => m.editWidgets()) }, 'Edit Widgets…'))),
      h('p.muted', { style: { fontSize: '11.5px', margin: '6px 10px 0', lineHeight: 1.4 } }, 'Videos and games that go full screen themselves always use real full screen. Rest the pointer at the bottom or top edge of the screen to bring back a hidden Dock or menu bar.'),
      h('div.group-title', 'Hot Corners'),
      h('div.group', row('Top left', corner('tl')), row('Top right', corner('tr')), row('Bottom left', corner('bl')), row('Bottom right', corner('br'))),
    ];
  },
  async menubar() {
    const global = api.appmenu?.enabled ? await api.appmenu.enabled().catch(() => null) : null;
    return [
      hero('menubar', 'Menu Bar', 'What the clock and status items show, and where apps keep their menus.'),
      ...(await menubarItemsGroup()),
      h('div.group', row('Menu bar background', h('select.field.square', { style: { height: '26px', minWidth: '200px' }, onchange: (e) => store.set('menubarBackground', e.target.value) },
        ...[['auto', 'When a window touches it'], ['always', 'Always'], ['never', 'Never']].map(([v, l]) => h('option', { value: v, selected: (store.get('menubarBackground') || 'auto') === v }, l))),
        'A frosted background behind the menu bar, so its text stays readable over windows and busy wallpapers.')),
      h('div.group', row('Use a 24-hour clock', toggle('clock24')), row('Show seconds', toggle('showSeconds')), row('Show battery', toggle('showBattery'), 'The battery icon in the menu bar'), row('Show battery percentage', toggle('showBatteryPct'))),
      global == null ? null : h('div.group', row('Show app menus in the menu bar', h('label.toggle', h('input', { type: 'checkbox', checked: global, onchange: async (e) => {
        await api.appmenu.setEnabled(e.target.checked).catch(() => {});
        import('../../shell/shell.js').then(({ shell }) => shell.notify({ app: 'settings', title: 'App menus', body: e.target.checked ? 'Apps you open from now on show their menus in the menu bar.' : 'Apps you open from now on keep their menus in their own windows.' }));
      } }), h('span')), 'Linux apps’ File, Edit, View… menus appear at the top of the screen, like on a Mac. Works with Qt, KDE and Chrome/Electron apps, GNOME-style GTK apps, and other GTK apps when appmenu-gtk-module is installed. Apps that are already open change when they are opened again.')),
    ];
  },
  async display() {
    const b = status.s.brightness;
    let info = { backend: 'none', displays: [] };
    try { info = await api.sys.displays(); } catch { /* backend unavailable */ }
    const ds = info.displays;
    // A working copy of every display's settings: drag the monitors to arrange them, change any of them, then
    // Apply sets the whole layout at once. A fresh copy whenever the real setup changed under us.
    const sig = JSON.stringify(ds.map((d) => [d.name, ...DISP_KEYS.map((k) => d[k])]));
    if (!displayState.drafts || displayState.sig !== sig) { displayState.sig = sig; displayState.drafts = ds.map((d) => ({ ...d })); }
    const drafts = displayState.drafts, orig = (name) => ds.find((d) => d.name === name);
    if (!displayState.sel || !drafts.some((d) => d.name === displayState.sel)) displayState.sel = (drafts.find((d) => d.primary) || drafts[0])?.name;
    const draft = drafts.find((d) => d.name === displayState.sel);
    const enabled = drafts.filter((d) => d.enabled);
    const changed = drafts.some((d) => DISP_KEYS.some((k) => d[k] !== orig(d.name)?.[k]));
    const set = (patch) => { Object.assign(draft, patch); rerender(); };

    // the arrangement: monitors to scale. Click one to edit it; drag it next to another to move it there.
    const arr = h('div.disp-arrange');
    if (enabled.length) {
      // each display's size in the arrangement: logical points (its mode ÷ its scale), like macOS
      const ext = (d) => (d.rotation % 180 ? [d.height, d.width] : [d.width, d.height]).map((v) => v / (d.scale || 1));
      const minX = Math.min(...enabled.map((d) => d.x)), minY = Math.min(...enabled.map((d) => d.y));
      const maxX = Math.max(...enabled.map((d) => d.x + ext(d)[0])), maxY = Math.max(...enabled.map((d) => d.y + ext(d)[1]));
      const k = Math.min(380 / (maxX - minX || 1), 150 / (maxY - minY || 1));
      // room around the layout so a monitor can be dragged to any side of the others
      const padX = 110, padY = 60;
      const box = h('div.disp-canvas', { style: { width: (maxX - minX) * k + padX * 2 + 'px', height: (maxY - minY) * k + padY * 2 + 'px' } });
      for (const d of enabled) {
        const [w, hh] = ext(d);
        const el = h('div.disp-mon' + (d.name === displayState.sel ? '.sel' : ''), { style: { left: padX + (d.x - minX) * k + 'px', top: padY + (d.y - minY) * k + 'px', width: w * k - 4 + 'px', height: hh * k - 4 + 'px' } },
          h('b', d.name), h('small', `${d.width}×${d.height}${(d.scale || 1) !== 1 ? ` · ${Math.round(d.scale * 100)}%` : ''}`), d.primary ? h('i', 'Main') : null);
        el.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          el.setPointerCapture(e.pointerId);
          const sx = e.clientX, sy = e.clientY, l0 = parseFloat(el.style.left), t0 = parseFloat(el.style.top);
          let moved = false;
          const mv = (ev) => {
            if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
            moved = true; el.classList.add('dragging');
            el.style.left = l0 + ev.clientX - sx + 'px'; el.style.top = t0 + ev.clientY - sy + 'px';
          };
          const up = (ev) => {
            el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
            displayState.sel = d.name;
            if (moved) {
              // where it was dropped, in screen pixels, then snapped against the nearest edge of another monitor
              const nx = d.x + (ev.clientX - sx) / k, ny = d.y + (ev.clientY - sy) / k;
              Object.assign(d, snapDisplay(d, nx, ny, enabled.filter((o) => o !== d), ext));
              normalizeDisplays(enabled);
            }
            rerender();
          };
          el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
        });
        box.append(el);
      }
      arr.append(box);
    }
    const disabledList = drafts.filter((d) => !d.enabled);
    const tabs = h('div.segmented', ...drafts.map((d) => h('button' + (d.name === displayState.sel ? '.on' : ''), { onclick: () => { displayState.sel = d.name; rerender(); } }, d.name + (d.enabled ? '' : ' (off)'))));
    const actions = () => h('div.row', h('div.label', changed ? h('small', 'You have unapplied changes.') : null),
      h('button.btn', { disabled: !changed, onclick: () => { displayState.drafts = null; rerender(); } }, 'Revert'),
      h('button.btn.primary', { disabled: !changed || info.backend !== 'wayland', onclick: () => applyDisplays(ds, drafts) }, 'Apply'));

    const out = [hero('display', 'Displays', info.backend === 'wayland' ? 'Drag the displays to arrange them. Changes are remembered for your next login.'
      : 'LiquidDesktop is running in a window, so this is a preview: monitors can be changed when you log into the LiquidDesktop session.')];
    if (ds.length) {
      out.push(h('div.group', { style: { padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' } }, arr, ds.length > 1 ? tabs : null,
        disabledList.length ? h('small.muted', `${disabledList.length} connected display${disabledList.length > 1 ? 's are' : ' is'} turned off — select it above to turn it on.`) : null),
        h('div.group', actions()));
    }
    if (draft) {
      const mode = draft.modes.find((m) => m.width === draft.width && m.height === draft.height) || draft.modes[0];
      const resSel = h('select.field.square', { style: { height: '28px', minWidth: '190px' }, onchange: (e) => { const m = draft.modes[+e.target.value]; set({ width: m.width, height: m.height, refresh: m.rates[0] }); } },
        ...draft.modes.map((m, i) => h('option', { value: i, selected: m === mode }, `${m.width} × ${m.height}${i === 0 ? '  (largest)' : ''}`)));
      const rateSel = h('select.field.square', { style: { height: '28px', minWidth: '190px' }, onchange: (e) => set({ refresh: +e.target.value }) },
        ...(mode?.rates || []).map((r) => h('option', { value: r, selected: Math.abs(r - draft.refresh) < 0.05 }, `${r.toFixed(r % 1 ? 2 : 0)} Hz`)));
      const rotSel = h('select.field.square', { style: { height: '28px', minWidth: '190px' }, onchange: (e) => set({ rotation: +e.target.value }) },
        ...[[0, 'Standard'], [90, '90°'], [180, '180°'], [270, '270°']].map(([v, l]) => h('option', { value: v, selected: draft.rotation === v }, l)));
      out.push(h('div.group-title', `${draft.label !== draft.name ? draft.label + ' — ' : ''}${draft.name}`),
        h('div.group',
          ds.length > 1 ? row('Use this display', h('label.toggle', h('input', { type: 'checkbox', checked: draft.enabled, onchange: (e) => {
            const on = e.target.checked;
            // a display turned on goes to the right of the others
            const right = Math.max(0, ...enabled.filter((o) => o !== draft).map((o) => o.x + (o.rotation % 180 ? o.height : o.width) / (o.scale || 1)));
            set({ enabled: on, ...(on ? { x: right, y: 0, ...(!draft.width ? { width: draft.modes[0].width, height: draft.modes[0].height, refresh: draft.modes[0].rates[0] } : {}) } : { primary: false }) });
          } }), h('span'))) : null,
          draft.enabled ? row('Resolution', resSel) : null,
          // per-display scale (main/hardware/displays.js): the displays beside it move along as it grows or shrinks
          draft.enabled && info.backend === 'wayland' ? row('Scale', h('select.field.square', { style: { height: '28px', minWidth: '190px' }, onchange: (e) => {
            const nv = +e.target.value, ov = draft.scale || 1;
            const w = (d, sc) => (d.rotation % 180 ? d.height : d.width) / sc, hgt = (d, sc) => (d.rotation % 180 ? d.width : d.height) / sc;
            const dw = w(draft, nv) - w(draft, ov), dh = hgt(draft, nv) - hgt(draft, ov);
            for (const o of enabled) if (o !== draft) { if (o.x >= draft.x + w(draft, ov) - 1) o.x += dw; else if (o.y >= draft.y + hgt(draft, ov) - 1) o.y += dh; }
            set({ scale: nv });
          } }, ...[1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((v) => h('option', { value: v, selected: (draft.scale || 1) === v }, `${v * 100}%${v === 1 ? ' (default)' : ''}`))),
            drafts.filter((x) => x.enabled).length > 1 ? 'Each display has its own size: everything is drawn sharp at the scale of the display it’s on.' : 'How big everything is drawn on this display.') : null,
          draft.enabled ? row('Refresh rate', rateSel) : null,
          draft.enabled ? row('Rotation', rotSel) : null,
          draft.enabled && info.backend === 'wayland' && ds.length > 1 ? row('Main display', h('label.toggle', h('input', { type: 'checkbox', checked: draft.primary, onchange: (e) => {
            if (e.target.checked) for (const o of drafts) o.primary = o === draft;
            set({ primary: e.target.checked || !drafts.some((o) => o !== draft && o.primary) });
          } }), h('span')), 'Holds the Dock, desktop icons and widgets') : null,
          actions()));
    }
    // Interface size: LiquidDesktop drawn bigger (crisp, not stretched), and the DPI other apps size their text by
    const ui = isSession && !(info.backend === 'wayland' && ds.length) ? await api.sys.uiScale?.().catch(() => null) : null;
    if (ui) {
      const MIN = 100, MAX = 200;
      const label = h('b', { style: { minWidth: '44px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' } });
      const slider = h('input.slider', { type: 'range', min: MIN, max: MAX, step: 5, value: Math.min(MAX, Math.max(MIN, ui.saved)) });
      const apply = h('div.row', { hidden: true }, h('div.label', h('small', 'Takes effect the next time you log in.')),
        h('button.btn', { onclick: () => { slider.value = ui.saved; paint(); } }, 'Revert'),
        h('button.btn.primary', { onclick: async () => {
          try { await api.sys.setUiScale(+slider.value); } catch (err) { alertDialog({ title: 'The interface size couldn’t be saved', message: err.message }); return; }
          ui.saved = +slider.value; paint();
          if (await confirmDialog('Log out to apply it?', `The interface size is set to ${slider.value}%. It takes effect the next time you log in.`, 'Log Out')) api.sys.power('logout');
        } }, 'Apply…'));
      const paint = () => {
        slider.style.setProperty('--v', ((slider.value - MIN) / (MAX - MIN)) * 100 + '%');
        label.textContent = slider.value + '%';
        apply.hidden = +slider.value === ui.saved;
      };
      slider.addEventListener('input', paint);
      paint();
      out.push(h('div.group-title', 'Interface size'),
        h('div.group',
          row('Scale', h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', width: '290px' } }, h('small.muted', 'A'), slider, h('span', { style: { fontSize: '17px' } }, 'A'), label),
            `How big the menu bar, Dock, windows and text are drawn.${ui.current !== ui.saved ? ` Now ${ui.current}%.` : ''}`),
          apply));
    }
    // plugging in a monitor (main/hardware/displays.js hotplug): extend onto it like a Mac, mirror, or leave it off
    if (info.backend === 'wayland' && api.sys.displayOptions) {
      const dopt = await api.sys.displayOptions().catch(() => ({ connect: 'extend' }));
      out.push(h('div.group-title', 'Connecting displays'),
        h('div.group', row('When a display is connected', h('select.field.square', { style: { height: '26px', minWidth: '160px' }, onchange: (e) => api.sys.displayOptions({ connect: e.target.value }) },
          ...[['extend', 'Extend the desktop'], ['off', 'Do nothing']].map(([v, l]) => h('option', { value: v, selected: dopt.connect === v || (v === 'extend' && dopt.connect === 'mirror') }, l))),
          'A display you’ve arranged here before gets your layout back. Details of every change are kept in ~/.config/LiquidDesktop/displays.log.')));
    }
    out.push(h('div.group-title', 'Brightness & color'),
      h('div.group',
        row('Brightness', b != null ? liveSlider(b, (v) => api.sys.setBrightness(v)) : liveSlider(store.get('softBrightness') ?? 100, (v) => { store.set('softBrightness', v); document.getElementById('desktop') && (document.getElementById('desktop').style.filter = v >= 100 ? '' : `brightness(${0.35 + 0.65 * v / 100})`); }),
          b != null ? 'Controls the backlight with brightnessctl.' : 'No backlight control found — dims the desktop instead.')),
      // schedule and warmth: settings/qol.js
      ...(await import('./qol.js').then((m) => m.nightShiftGroups(paneCtx()))),
      // only the testing window can go full screen; in the real session this would just trap Settings over the desktop
      ...(isSession ? [] : [h('div.group-title', 'Window'),
        h('div.group', row('Full screen (testing window)', h('button.btn', { onclick: () => api.shell.toggleFullscreen() }, 'Toggle')))]));
    return out;
  },
  async sound() {
    const v = status.s.volume;
    let d = null;
    try { d = await api.audio?.devices(); } catch { d = null; }
    if (!d?.available) {
      return [
        hero('sound', 'Sound', v ? 'Output volume of the default audio device (PipeWire / PulseAudio).' : 'No audio control found (needs wpctl or pactl).'),
        h('div.group',
          row('Output volume', liveSlider(v?.level, (x) => { api.sys.setVolume(x); status.patch({ volume: { level: x, muted: false } }); })),
          row('Mute', h('label.toggle', h('input', { type: 'checkbox', checked: !!v?.muted, onchange: (e) => { api.sys.setMute(e.target.checked); status.patch({ volume: { ...v, muted: e.target.checked } }); } }), h('span')))),
      ];
    }
    // one section per direction: the device in use with its volume and mute, then every device to switch to
    const section = (kind, list, title) => {
      const cur = list.find((x) => x.default);
      const vol = cur ? liveSlider(cur.volume, (x) => {
        api.audio.setVolume(kind, cur.name, x);
        if (kind === 'output') status.patch({ volume: { level: x, muted: false } });
        if (cur.muted) { api.audio.setMute(kind, cur.name, false); cur.muted = false; mute.querySelector('input').checked = false; }
      }) : null;
      const mute = h('label.toggle', h('input', { type: 'checkbox', checked: !!cur?.muted, disabled: !cur, onchange: (e) => {
        api.audio.setMute(kind, cur.name, e.target.checked);
        if (kind === 'output') status.patch({ volume: { level: cur.volume, muted: e.target.checked } });
      } }), h('span'));
      const rows = list.map((x) => h('div.row.link.snd-dev' + (x.default ? '.sel' : ''), {
        onclick: async () => { if (x.default) return; await api.audio.setDefault(kind, x.name).catch(() => {}); if (kind === 'output') status.refresh(); rerender(); },
      }, h('span.snd-ic', { html: DEV_ICONS[x.kind] || DEV_ICONS.speaker }), h('div.label', x.label, h('small', x.default ? 'In use' : kindName(x.kind))),
        x.default ? h('span', { html: sym.check, style: { width: '16px', color: 'var(--accent)', display: 'flex' } }) : null));
      return [
        h('div.group-title', title),
        h('div.group',
          cur ? row(kind === 'output' ? 'Output volume' : 'Input volume', vol, cur.label) : row(h('span.muted', 'No devices'), null),
          cur ? row(kind === 'output' ? 'Mute' : 'Mute microphone', mute) : null),
        list.length ? h('div.group', ...rows) : null,
      ];
    };
    const kindName = (k) => ({ headphones: 'Headphones', speaker: 'Speakers', display: 'Display audio (HDMI / DisplayPort)', usb: 'USB', mic: 'Microphone', camera: 'Webcam', bluetooth: 'Bluetooth' }[k] || '');
    return [
      hero('sound', 'Sound', 'Choose where sound plays and which microphone is used, and set their volumes.'),
      ...section('output', d.outputs, 'Output'),
      ...section('input', d.inputs, 'Input'),
    ];
  },
  async network() {
    const w = status.s.wifi;
    const list = h('div.group', row(h('span.muted', 'Scanning…'), null));
    api.sys.wifiList().then((nets) => {
      list.innerHTML = '';
      if (!nets.length) list.append(row(h('span.muted', 'No networks'), null));
      for (const n of nets) list.append(h('div.row.link', { onclick: async () => {
        if (n.active) return;
        let r = await api.sys.wifiConnect(n.ssid);
        if (r && !r.ok && n.secure) { const pw = await prompt(`Enter the password for “${n.ssid}”`, '', { type: 'password', ok: 'Join' }); if (pw) r = await api.sys.wifiConnect(n.ssid, pw); }
        status.refresh(); setTimeout(rerender, 800);
      } }, h('span', { html: sym.wifi, style: { width: '18px', opacity: n.signal / 100 + 0.3, color: 'var(--accent)' } }), h('div.label', n.ssid, n.active ? h('small', 'Connected') : null), n.secure ? h('span', { html: sym.lock, style: { width: '14px', opacity: 0.5 } }) : null, h('span.muted', n.signal + '%')));
    }).catch(() => { list.innerHTML = ''; list.append(row(h('span.muted', 'NetworkManager (nmcli) not available'), null)); });
    return [
      hero('network', 'Wi-Fi', w?.ssid ? `Connected to ${w.ssid}` : w?.wired ? 'Connected via Ethernet' : 'Not connected'),
      h('div.group', row('Wi-Fi', h('label.toggle', h('input', { type: 'checkbox', checked: !!w?.enabled, onchange: async (e) => { await api.sys.wifiPower(e.target.checked); status.refresh(); setTimeout(rerender, 1500); } }), h('span')))),
      h('div.group-title', 'Networks'), list,
    ];
  },
  async android() {
    if (!api.android?.status) return [hero('android', 'Android', 'Android apps can only be set up in the LiquidDesktop session.')];
    const st = await api.android.status().catch(() => null);
    if (!st) return [hero('android', 'Android', 'Android’s status couldn’t be read.')];
    return androidPane(st);
  },
  async energy() {
    const b = status.s.battery;
    const laptop = b && b.percent != null;
    const title = laptop ? 'Battery' : 'Energy';
    let st = null;
    try { st = await api.power?.state(); } catch { st = null; }
    const out = [hero('energy', title, laptop ? 'Battery level and how your computer balances speed against battery life.' : 'How your computer balances speed against power use.')];
    if (laptop) {
      out.push(h('div.group', row('Battery level', h('div.en-batt', h('div.en-batt-bar', h('i', { style: { width: b.percent + '%', background: b.percent < 20 ? '#ff3b30' : '#34c759' } })), h('b', b.percent + '%')),
        b.charging ? 'Charging' : b.status || 'On battery')));
    }
    // battery health, charge limit, Low Power Mode (main/hardware/battery.js)
    const bs = laptop && api.battery ? await api.battery.status().catch(() => null) : null;
    if (bs?.health) {
      const hl = bs.health;
      out.push(h('div.group-title', 'Battery Health'), h('div.group',
        row('Condition', h('span' + (hl.condition === 'Normal' ? '.muted' : ''), { style: hl.condition === 'Normal' ? null : { color: '#ff9f0a', fontWeight: 600 } }, hl.condition || '—'),
          hl.condition === 'Normal' ? 'The battery is working normally.' : 'It holds noticeably less than when new; a replacement would bring back the battery life.'),
        hl.capacity != null ? row('Maximum capacity', h('span.muted', hl.capacity + '%'), 'How much the battery holds now, compared with when it was new.') : null,
        hl.cycles != null ? row('Charge cycles', h('span.muted', String(hl.cycles))) : null,
        bs.limit ? row('Limit charging', h('select.field.square', { style: { height: '26px', minWidth: '170px' }, onchange: async (e) => {
          const v = +e.target.value;
          if (!(await askSudo('Changing the charge limit needs your password.'))) { e.target.value = bs.limit.current; return; }
          try { await api.battery.setLimit(v); } catch (er) { e.target.value = bs.limit.current; alertDialog({ title: 'Charge limit', message: er.message }); }
        } }, ...bs.limit.choices.map((c) => h('option', { value: c, selected: bs.limit.current === c }, c === 0 ? 'Off (charge to 100%)' : bs.limit.fixed ? 'On' : `Stop at ${c}%`))),
          `Not sitting at 100% while plugged in makes the battery last more years.${bs.limit.fixed ? ' This laptop stops at its own limit (usually 60–80%).' : ''}`) : null));
      if (st?.available && st.profiles.includes('power-saver')) out.push(h('div.group-title', 'Low Power Mode'), h('div.group', row('Low Power Mode', h('select.field.square', { style: { height: '26px', minWidth: '170px' }, onchange: (e) => api.battery.setLowPower(e.target.value).catch((er) => alertDialog({ title: 'Low Power Mode', message: er.message })) },
        ...[['never', 'Never'], ['always', 'Always'], ['battery', 'Only on Battery']].map(([v, l]) => h('option', { value: v, selected: bs.lowPower === v }, l))),
        'Uses the Power Saver mode below: slower, quieter, and the battery lasts longer. Also in Control Center.')));
    }
    out.push(h('div.group-title', 'Power Mode'));
    if (!st?.available) {
      out.push(h('div.group', row('Power modes aren’t available', null, 'They need power-profiles-daemon, the service GNOME and KDE use: sudo pacman -S power-profiles-daemon, then log out and back in.')));
      return out;
    }
    const MODES = [
      ['power-saver', 'Power Saver', 'Slower, quieter and cooler; makes the battery last longest.', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20c0-8 5-14 15-15-1 10-7 15-15 15z"/><path d="M5 20l7-7"/></svg>'],
      ['balanced', 'Balanced', 'Speed when you need it, saving power the rest of the time. Recommended.', '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3v18M5 7h14M7 7l-3 7a3 3 0 0 0 6 0zM17 7l-3 7a3 3 0 0 0 6 0z"/></svg>'],
      ['performance', 'Performance', 'Full speed all the time; uses more power and runs warmer.', sym.bolt],
    ].filter(([id]) => st.profiles.includes(id));
    const cards = h('div.en-modes');
    const draw = (active) => {
      cards.replaceChildren(...MODES.map(([id, name, text, icon]) => h('button.en-mode' + (id === active ? '.on' : ''), { onclick: async () => {
        if (id === active) return;
        draw(id);   // right away; the daemon confirms below
        try { const r = await api.power.set(id); draw(r.active); } catch (e) { draw(active); alertDialog({ title: 'The power mode couldn’t be changed', message: e.message }); }
      } }, h('span.en-ic', { html: icon }), h('b', name), h('small', text))));
    };
    draw(st.active);
    out.push(h('div.group', { style: { padding: '12px' } }, cards));
    const why = { 'lap-detected': 'the computer is on your lap', 'high-operating-temperature': 'it’s running hot' };
    if (st.degraded && st.active === 'performance') out.push(h('p.en-note.muted', `Performance is limited right now because ${why[st.degraded] || st.degraded}.`));
    if (st.inhibited) out.push(h('p.en-note.muted', `Performance mode isn’t available right now (${st.inhibited}).`));
    return out;
  },
  async developer() {
    const out = [hero('developer', 'Developer', 'Settings for testing and troubleshooting LiquidDesktop.')];
    if (isNative) out.push(h('div.group', row('Developer tools', h('button.btn', { onclick: () => api.shell.devtools() }, 'Open'), 'Chromium’s inspector for the desktop’s web UI')));
    out.push(...await titlebarGroups());
    let r = null;
    try { r = await api.sys.rendering?.(); } catch { r = null; }
    if (!r) return out;
    const NAMES = { auto: 'Automatic', hardware: 'Hardware', software: 'Software' };
    const now = r.software ? 'Software' : 'Hardware';
    const sel = h('select.field.square', { style: { height: '28px', minWidth: '160px' }, onchange: async (e) => {
      const c = e.target.value;
      try { await api.sys.setRendering(c); } catch (err) { alertDialog({ title: 'The rendering choice couldn’t be saved', message: err.message }); return; }
      rerender();
      if (await confirmDialog('Log out to apply it?', `Rendering is set to ${NAMES[c]}. It takes effect the next time you log in.`, 'Log Out')) api.sys.power('logout');
    } }, ...['auto', 'hardware', 'software'].map((c) => h('option', { value: c, selected: r.choice === c }, NAMES[c])));
    const explain = {
      auto: r.systemSoftware ? 'Uses the system’s setting: software rendering is set system-wide (no GPU driver was found for the screen).' : 'Uses your graphics card, or software rendering when no working GPU driver is found.',
      hardware: 'Always uses your graphics card, even if the system set software rendering. If the driver doesn’t work, the screen may stay blank: switch back from a text console (Ctrl+Alt+F3) by deleting ~/.config/LiquidDesktop/rendering.',
      software: 'Always draws without the GPU (llvmpipe). Slower, and blur and glass effects are off.',
    }[r.choice];
    const pending = (r.choice === 'hardware' && r.software) || (r.choice === 'software' && !r.software);
    out.push(h('div.group-title', 'Rendering'),
      h('div.group',
        row('Rendering', sel, explain),
        // the card's name ("AMD Radeon RX 7600"); the driver details are in the tooltip
        row('Now using', h('span.muted', { style: { textAlign: 'right' }, title: r.renderer || '' }, `${now}${r.renderer ? ' · ' + r.renderer.replace(/\s*\(.*\)\s*$/, '') : ''}`),
          pending ? `Your choice takes effect at your next login.` : r.rendererSoftware && !r.software ? 'OpenGL is software (llvmpipe), but LiquidDesktop isn’t in software mode.' : null),
        r.lumenGraphics ? row('System-wide setting', h('code.dev-cmd', 'sudo lumen-graphics auto|hardware|software'), 'Lumen’s setting for every user, in /etc/environment. The choice above overrides it for you.') : null));
    // Performance: how fast the UI actually draws, next to what the screen can show
    const fps = h('span.muted', '…');
    let frames = 0, t0 = performance.now();
    const tick = (t) => {
      if (!fps.isConnected && t - t0 > 2000) return;   // the pane was closed
      frames++;
      if (t - t0 >= 1000) { if (fps.isConnected) fps.textContent = `${Math.round((frames * 1000) / (t - t0))} fps`; frames = 0; t0 = t; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    out.push(h('div.group-title', 'Performance'),
      h('div.group',
        row('Screen refresh rate', h('span.muted', r.refresh?.length ? r.refresh.map((hz) => hz + ' Hz').join(', ') : 'Unknown')),
        row('Drawing now', fps, 'How often LiquidDesktop draws this window. It should match the screen’s refresh rate.'),
        r.picomArgs ? row('Compositor options', h('code.dev-cmd', r.picomArgs)) : null));
    return out;
  },
  async defaults() {
    let d = null;
    try { d = await api.defaults?.list(); } catch { d = null; }
    if (!d) return [hero('defaults', 'Default Apps', 'Default apps can only be chosen in the LiquidDesktop app or session.')];
    const choices = { ...d.choices };
    const rows = Object.entries(d.categories).map(([cat, c]) => {
      const apps = d.apps[cat] || [];
      const sel = h('select.field.square', { style: { height: '28px', minWidth: '220px' }, onchange: async (e) => {
        if (e.target.value) choices[cat] = e.target.value; else delete choices[cat];
        await api.defaults.apply(choices).catch(() => {});
      } },
      h('option', { value: '' }, `${c.builtinName} (built in)`),
      ...apps.map((a) => h('option', { value: a.id, selected: choices[cat] === a.id }, a.name)));
      return row(c.label, sel, apps.length ? null : 'No other installed app opens these');
    });
    return [
      hero('defaults', 'Default Apps', 'Choose which apps open links, folders, pictures, videos, music and documents — here and in your other apps.'),
      h('div.group', ...rows),
    ];
  },
  async bluetooth() {
    if (api.bt?.state) {
      const st = await api.bt.state().catch(() => null);
      if (st?.available) return bluetoothPane(st);
    }
    const b = status.s.bluetooth;
    return [
      hero('bluetooth', 'Bluetooth', b ? 'Turn Bluetooth on or off. Pair devices with your system’s Bluetooth tool.' : 'No Bluetooth controller found (bluetoothctl).'),
      h('div.group', row('Bluetooth', h('label.toggle', h('input', { type: 'checkbox', disabled: !b, checked: !!b?.powered, onchange: async (e) => { await api.sys.bluetoothPower(e.target.checked); status.refresh(); } }), h('span')))),
    ];
  },
  async phone() {
    if (!api.kdc?.state) return [hero('phone', 'Phone', 'Your phone can only be connected when LiquidDesktop runs on your computer (not in a browser).')];
    await refreshPhone();
    return phonePane();
  },
  notifications() {
    return [
      hero('notifications', 'Notifications', 'Banners appear in the top-right corner and collect in Notification Center (click the clock).'),
      h('div.group', row('Do Not Disturb', toggle('dnd'), 'Silence banners. They still collect in Notification Center.'),
        row('Send a test notification', h('button.btn', { onclick: () => import('../../shell/shell.js').then(({ shell }) => shell.notify({ app: 'settings', title: 'Hello from LiquidDesktop', body: 'Notifications look like this. Click to dismiss.' })) }, 'Send'))),
    ];
  },
  async lock() {
    const out = [
      hero('lock', 'Lock Screen', 'Lock with ⌃⌘Q / Ctrl+Alt+Q, from the system menu, or a hot corner.'),
      h('div.group', row('Require password to unlock', toggle('requirePassword'), isNative ? 'Checked against your Linux account password.' : 'Unavailable in the browser preview.'),
        row('Lock now', h('button.btn', { onclick: () => import('../../shell/shell.js').then(({ shell }) => shell.lock()) }, 'Lock Screen'))),
      // display sleep, auto-lock, idle sleep, lid; fingerprint unlock
      ...(await import('./lockextra.js').then((m) => m.powerGroups(paneCtx())).catch(() => [])),
      ...(await import('./lockextra.js').then((m) => m.fingerprintGroups?.(paneCtx()) || []).catch(() => [])),
    ];
    if (!api.sddm?.status) return out;
    // ---- the login screen (display manager / SDDM theme)
    let st;
    try { st = await api.sddm.status(); } catch (e) { return [...out, h('div.group-title', 'Login Screen'), h('div.group', row('Couldn’t read the login screen settings', h('span.muted', e.message)))]; }
    const sudo = async () => {
      if (!(await api.sddm.sudoStatus()).needed) return true;
      for (let i = 0; i < 3; i++) {
        const pw = await prompt('Enter your password', '', { type: 'password', ok: 'Authenticate', message: 'Changing the login screen needs administrator rights (sudo).' });
        if (pw == null) return false;
        if (await api.sddm.sudoCheck(pw)) return true;
        await alertDialog({ title: 'Incorrect password', message: 'Try again.' });
      }
      return false;
    };
    const apply = async (opts, label) => {
      if (!(await sudo())) return;
      busy.hidden = false; busy.textContent = label || 'Applying…';
      try {
        const r = await api.sddm.apply(opts);
        const left = r.problems.filter((p) => p.level === 'error');
        alertDialog(left.length ? { title: 'Almost there', message: left.map((p) => p.text).join('\n\n') }
          : { title: 'Login screen updated', message: opts.web ? 'LiquidDesktop’s login screen is set up. Restart your computer to see it.' : opts.switchDm ? 'SDDM is now your login manager. Restart your computer to see the new login screen.' : 'You’ll see it the next time you log in.' });
      } catch (e) { alertDialog({ title: 'Couldn’t change the login screen', message: e.message }); }
      rerender();
    };
    const busy = h('div.muted', { hidden: true, style: { padding: '8px 14px' } });
    const fixAll = () => {
      const p = Object.fromEntries(st.problems.map((x) => [x.id, x]));
      return apply({ theme: st.ours, switchDm: !!p.dm, install: !!p.missing, deps: p.deps?.pkgs || [] }, 'Fixing the login screen…');
    };
    const ok = !st.problems.length;
    const icon = (lvl) => h('span', { style: { width: '18px', flex: 'none', color: lvl === 'error' ? '#ff453a' : lvl === 'warn' ? '#ff9f0a' : '#30d158', fontWeight: 700 } }, lvl === 'ok' ? '✓' : '!');
    // which login screen: LiquidDesktop's own (web, under greetd) or an SDDM theme
    const kind = h('div.group',
      st.web
        ? h('div.row', icon('ok'), h('div.label', 'You’re using LiquidDesktop’s own login screen', h('small', 'The same look as the lock screen, with real blur. It runs under greetd.')),
          h('button.btn', { onclick: () => apply({ theme: st.ours, switchDm: true, install: true }, 'Switching to SDDM…') }, 'Use an SDDM Theme Instead'))
        : st.webAvailable ? h('div.row', h('div.label', 'LiquidDesktop’s own login screen', h('small', 'Built like the rest of the desktop: the lock screen’s look with real blur, your picture, sessions and power buttons. Installs greetd if needed; takes effect when you restart.')),
          h('button.btn.primary', { onclick: async () => { if (await confirmDialog('Use LiquidDesktop’s own login screen?', `Your login manager (${st.dm.name}) will be replaced by greetd running LiquidDesktop’s login screen, from the next restart. You can switch back here at any time.`, 'Use It')) apply({ web: true }, 'Setting up the login screen…'); } }, 'Use It')) : null);
    out.push(h('div.group-title', 'Login Screen'), kind);
    if (st.web) {
      out.push(h('div.group', row('Ask for my password again after logging in', h('select.field.square', { style: { height: '26px', minWidth: '210px' }, onchange: (e) => store.set('bootLogin', e.target.value) },
        ...[['auto', 'Not after the LiquidDesktop login'], ['always', 'Always'], ['never', 'Never']].map(([v, l]) => h('option', { value: v, selected: (store.get('bootLogin') || 'auto') === v }, l))), 'You log in through the LiquidDesktop login screen, so LiquidDesktop won’t ask again.')));
      return out;
    }
    out.push(h('div.group-title', 'SDDM'),
      h('div.group',
        row('Login manager', h('span.muted', st.dm.name)),
        row('Login screen theme', h('span.muted', st.current ? (st.themes.find((t) => t.id === st.current)?.name || st.current) : 'SDDM default'), st.source ? `Set in ${st.source}` : ''),
        ok ? h('div.row', icon('ok'), h('div.label', 'The LiquidDesktop login screen is set up correctly.'))
          : h('div', ...st.problems.map((p) => h('div.row', icon(p.level), h('div.label', h('small', { style: { fontSize: '12.5px', opacity: 1 } }, p.text))))),
        busy,
        !ok ? h('div.row', h('div.label', h('small', 'One administrator password covers every fix below.')), h('button.btn.primary', { onclick: fixAll }, 'Fix Problems')) : null,
        row('Ask for my password again after logging in', h('select.field.square', { style: { height: '26px', minWidth: '210px' }, onchange: (e) => store.set('bootLogin', e.target.value) },
          ...[['auto', 'Not after the LiquidDesktop login'], ['always', 'Always'], ['never', 'Never']].map(([v, l]) => h('option', { value: v, selected: (store.get('bootLogin') || 'auto') === v }, l))),
          st.usingOurs ? 'You log in through the LiquidDesktop login screen, so LiquidDesktop won’t ask again.' : 'LiquidDesktop shows its own login screen when it starts unless you came in through its login screen')),
      st.errors?.length ? h('div.group-title', 'Recent login screen messages') : null,
      st.errors?.length ? h('div.group', h('pre', { style: { margin: 0, padding: '10px 14px', fontSize: '11px', whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto' } }, st.errors.join('\n'))) : null);
    // gallery of installed SDDM themes
    if (st.themes.length) {
      out.push(h('div.group-title', 'Login Screen Themes'),
        h('div.sddm-grid', ...st.themes.map((t) => h('div.sddm-card' + (t.id === st.current ? '.sel' : ''), {
          title: t.description || t.name,
          onclick: () => (t.id === st.current && !t.notInstalled ? null : apply({ theme: t.id, install: !!t.notInstalled, switchDm: st.dm.id !== 'sddm', deps: t.id === st.ours ? (st.problems.find((p) => p.id === 'deps')?.pkgs || []) : [] }, `Switching to ${t.name}…`)),
        }, t.preview ? h('img', { src: t.preview }) : h('div.sddm-nopv', t.name[0]), h('span', t.name + (t.notInstalled ? ' — click to install' : ''))))));
    }
    return out;
  },
  async mouse() {
    let info = { backend: 'none', devices: [], config: { all: {}, devices: {} }, defaults: {} };
    try { info = await api.sys.inputDevices(); } catch { /* backend unavailable */ }
    const cfg = { all: { ...info.defaults, ...(info.config.all || {}) }, devices: { ...(info.config.devices || {}) } };
    const devs = info.devices;
    if (mouseState.sel && mouseState.sel !== '*' && !devs.some((d) => d.key === mouseState.sel)) mouseState.sel = '*';
    const sel = mouseState.sel || '*';
    const dev = devs.find((d) => d.key === sel);
    const cur = sel === '*' ? cfg.all : { ...cfg.all, ...(cfg.devices[sel] || {}) };
    const save = debounceApply(cfg);
    const setVal = (k, v) => {
      if (sel === '*') { cfg.all[k] = v; for (const o of Object.values(cfg.devices)) delete o[k]; }   // "All devices" wins over per-device tweaks
      else (cfg.devices[sel] ||= {})[k] = v;
      save();
    };
    const tog = (k) => h('label.toggle', h('input', { type: 'checkbox', checked: !!cur[k], onchange: (e) => setVal(k, e.target.checked) }), h('span'));
    const slide = (k, min, max, step, left, right) => {
      const s = h('input.slider', { type: 'range', min, max, step, value: cur[k] ?? 0 });
      const paint = () => s.style.setProperty('--v', ((s.value - min) / (max - min)) * 100 + '%');
      s.addEventListener('input', () => { paint(); setVal(k, Number(s.value)); });
      paint();
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', width: '260px' } }, h('small.muted', left), s, h('small.muted', right));
    };
    const hasTouchpad = dev ? dev.type === 'touchpad' : info.backend !== 'wayland' || devs.some((d) => d.type === 'touchpad');
    const isMouseOnly = dev && dev.type !== 'touchpad';
    const devIcon = (t) => (t === 'touchpad' ? '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 15h18M12 15v4"/></svg>'
      : '<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 3v6"/></svg>');
    const backendNote = info.backend === 'wayland' ? 'Settings apply to every connected mouse and trackpad, and to ones you plug in later.'
      : 'LiquidDesktop is running in a window, so these settings are saved and take effect the next time you log into the LiquidDesktop session.';

    // cursor themes
    const themes = await api.sys.cursorThemes().catch(() => []);
    const curTheme = store.get('cursorTheme') || 'macOS-Tahoe';
    const grid = h('div.cursor-grid', ...themes.map((t) => {
      const card = h('div.cursor-card' + (t.id === curTheme ? '.sel' : ''), h('div.cursor-pv', ...t.preview.map((src) => h('img', { src }))), h('span', t.name));
      card.addEventListener('click', async () => {
        store.set('cursorTheme', t.id);
        const r = await api.sys.cursorApply(t.id, store.get('cursorSize') || 48).catch(() => null);
        rerender();
        if (r?.scope === 'session') import('../../shell/shell.js').then(({ shell }) => shell.notify({ app: 'settings', title: `Cursor: ${t.name}`, body: 'New windows use it right away; apps that were already open may need a restart.' }));
      });
      return card;
    }));
    const size = h('input.slider', { type: 'range', min: 16, max: 64, step: 8, value: store.get('cursorSize') || 48 });
    const paintSize = () => size.style.setProperty('--v', ((size.value - 16) / 48) * 100 + '%');
    paintSize();
    size.addEventListener('input', paintSize);
    size.addEventListener('change', () => { store.set('cursorSize', Number(size.value)); api.sys.cursorApply(store.get('cursorTheme') || 'macOS-Tahoe', Number(size.value)).catch(() => {}); });

    return [
      hero('mouse', 'Mouse & Trackpad', backendNote),
      devs.length ? h('div.group-title', 'Devices') : null,
      devs.length ? h('div.group',
        h('div.row.link' + (sel === '*' ? '.dev-sel' : ''), { onclick: () => { mouseState.sel = '*'; rerender(); } }, h('span', { html: devIcon('mouse'), style: { width: '18px', display: 'flex' } }), h('div.label', h('b', 'All devices'), h('small', `${devs.length} connected`)), sel === '*' ? h('span', { html: sym.check, style: { width: '16px', color: 'var(--accent)' } }) : null),
        ...devs.map((d) => h('div.row.link' + (sel === d.key ? '.dev-sel' : ''), { onclick: () => { mouseState.sel = d.key; rerender(); } },
          h('span', { html: devIcon(d.type), style: { width: '18px', display: 'flex' } }), h('div.label', d.name, h('small', (d.type === 'touchpad' ? 'Trackpad' : 'Mouse') + (cfg.devices[d.key] && Object.keys(cfg.devices[d.key]).length ? ' · custom settings' : ''))),
          sel === d.key ? h('span', { html: sym.check, style: { width: '16px', color: 'var(--accent)' } }) : null))) : null,
      info.backend !== 'none' ? h('div.group-title', sel === '*' ? 'Pointer — all devices' : `Pointer — ${dev?.name || sel}`) : null,
      info.backend !== 'none' ? h('div.group',
        row('Tracking speed', slide('speed', -1, 1, 0.05, 'Slow', 'Fast')),
        row('Pointer acceleration', tog('accel'), 'Moves farther when you move faster'),
        row('Scrolling speed', slide('scroll', 0.25, 3, 0.05, 'Slow', 'Fast')),
        !(dev && dev.type === 'touchpad') ? row('Natural scrolling', tog('natural'), 'Content follows your fingers (mouse wheel)') : null,
        row('Swap left and right buttons', tog('leftHanded')),
        isMouseOnly || sel === '*' ? row('Middle-click by pressing both buttons', tog('middleEmu')) : null,
        sel !== '*' && Object.keys(cfg.devices[sel] || {}).length ? h('div.row', h('div.label', h('small', 'This device has its own settings.')), h('button.btn', { onclick: () => { delete cfg.devices[sel]; api.sys.inputApply(cfg).then(rerender); } }, 'Use “All devices” settings')) : null) : null,
      info.backend !== 'none' && hasTouchpad ? h('div.group-title', 'Trackpad') : null,
      info.backend !== 'none' && hasTouchpad ? h('div.group',
        row('Tap to click', tog('tap')),
        row('Natural scrolling', tog('touchNatural'), 'Content follows your fingers'),
        row('Ignore the trackpad while typing', tog('dwt'))) : null,
      // three- and four-finger swipes and pinches (compositor/gestures.c)
      ...(hasTouchpad || sel === '*' ? (await import('./qol.js').then((m) => m.gestureGroups(paneCtx()))) : []),
      h('div.group-title', 'Pointer'),
      h('div.group', grid, row('Cursor size', h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', width: '260px' } }, h('small.muted', 'Small'), size, h('small.muted', 'Large')))),
      h('p.muted', { style: { fontSize: '11.5px', margin: '6px 10px 0' } }, isNative && shellMode() === 'session'
        ? 'The cursor applies to the whole session; apps that were already open may need to be restarted.'
        : 'In a window, the cursor applies inside LiquidDesktop. In the LiquidDesktop session it applies to every app.'),
    ];
  },
  async keyboard() {
    // Input Source: the keyboard layout (main/hardware/keyboard.js). In the session it changes at once, for every app.
    const [kb, kbLayouts] = api.kbd ? await Promise.all([api.kbd.get().catch(() => null), api.kbd.layouts().catch(() => [])]) : [null, []];
    let kbGroup = [];
    if (kb) {
      const known = kbLayouts.find((l) => l.id === kb.layout);
      // (a layout xkeyboard-config's list doesn't name — several at once, "us,ru" — is still shown, as it is)
      const list = known ? kbLayouts : [{ id: kb.layout, name: kb.layout, variants: [] }, ...kbLayouts];
      const variants = known?.variants || [];
      const fieldStyle = { height: '26px', minWidth: '220px', maxWidth: '260px' };
      const apply = async (next) => {
        try {
          const r = await api.kbd.set({ ...kb, ...next });
          if (r.scope === 'next-login') alertDialog({ title: 'Keyboard layout saved', message: 'LiquidDesktop is running in a window: the layout takes effect the next time you log into the LiquidDesktop session.' });
        } catch (e) { alertDialog({ title: 'The layout couldn’t be changed', message: String(e.message || e) }); rerender(); }
        // (done: main/hardware/keyboard.js tells every window, and this pane redraws with the new layout)
      };
      const layoutSel = h('select.field.square', { style: fieldStyle, onchange: (e) => apply({ layout: e.target.value, variant: '' }) },
        ...list.map((l) => h('option', { value: l.id, selected: l.id === kb.layout }, l.name)));
      const variantSel = h('select.field.square', { style: fieldStyle, disabled: !variants.length, onchange: (e) => apply({ variant: e.target.value }) },
        h('option', { value: '', selected: !kb.variant }, 'Standard'),
        ...variants.map((v) => h('option', { value: v.id, selected: v.id === kb.variant }, v.name)));
      const opts = h('input.field.square', { value: kb.options || '', placeholder: 'None (e.g. caps:escape)', style: { width: '220px' }, spellcheck: false });
      opts.addEventListener('change', () => apply({ options: opts.value.trim() }));
      kbGroup = [h('div.group-title', 'Input Source'), h('div.group',
        row('Layout', layoutSel, kb.chosen ? null : 'The system’s layout, until you choose one'),
        row('Variant', variantSel),
        row('Options', opts, 'XKB options, separated by commas: Caps Lock as Escape, a key to switch layouts…'),
        row('Try it', h('input.field.square', { placeholder: 'Type here to try your keyboard', style: { width: '220px' }, spellcheck: false })))];
    }
    // Clipboard History (main/session/clipboard.js)
    const co = api.cliph ? await api.cliph.options().catch(() => null) : null;
    const clipGroup = co ? [h('div.group-title', 'Clipboard History'), h('div.group',
      row('Keep a history of what you copy', h('label.toggle', h('input', { type: 'checkbox', checked: co.enabled, onchange: (e) => api.cliph.options({ enabled: e.target.checked }) }), h('span')),
        'Super+V shows it; pick an item to paste it. Passwords from password managers are never kept.'),
      row('Remember', h('select.field.square', { style: { height: '26px', minWidth: '140px' }, onchange: (e) => api.cliph.options({ max: +e.target.value }) },
        ...[25, 50, 100, 200, 500].map((n) => h('option', { value: n, selected: co.max === n }, `${n} items`)))),
      row('Clear history', h('div', { style: { display: 'flex', gap: '6px' } },
        h('button.btn', { onclick: async () => { await api.cliph.clear(true); alertDialog({ title: 'Clipboard history cleared', message: 'Pinned items were kept.' }); } }, 'Clear'),
        h('button.btn', { onclick: async () => { if (await confirmDialog('Clear everything, pinned items too?', 'This can’t be undone.', 'Clear All', { danger: true })) api.cliph.clear(false); } }, 'Clear All…'))))] : [];
    const sc = [
      ['Clipboard History', 'Super+V'], ['Emoji & Symbols', 'Ctrl+Super+Space  ·  Super+.'],
      ['Spotlight', 'Alt+Space  ·  Super+Space'], ['Switch apps', 'Alt+Tab'], ['Cycle windows of an app', 'Alt+`'], ['Mission Control', 'F3  ·  Ctrl+↑'], ['Apps (Launchpad)', 'F4'],
      ['Show Desktop', 'F11'], ['Switch Desktop', 'Ctrl+← / Ctrl+→'], ['Tile window', 'Alt+Shift+← → ↑ ↓'], ['New window', 'Alt+N'], ['Close window', 'Alt+W'],
      ['Minimize', 'Alt+M'], ['Hide app', 'Alt+H'], ['Quit app', 'Alt+Q'], ['Settings', 'Alt+,'], ['Screenshot', 'Alt+Shift+3  ·  PrtSc'], ['Lock Screen', 'Ctrl+Alt+Q'],
      ['Full screen (testing window)', 'Ctrl+Shift+F'], ['Developer tools', 'Ctrl+Shift+I'],
    ];
    return [hero('keyboard', 'Keyboard', 'Your keyboard’s layout, Clipboard History and shortcuts. Alt stands in for ⌘ (Super works too, when your compositor lets it through).'),
      ...kbGroup,
      ...clipGroup,
      h('div.group-title', 'Shortcuts'),
      h('div.group', ...sc.map(([a, k]) => row(a, h('span.kbd', k))))];
  },
  async terminal() {
    const [sh, fonts] = await Promise.all([api.sys.shells().catch(() => ({ shells: [], default: '/bin/bash' })), api.sys.monoFonts().catch(() => [])]);
    const shellOpts = [['', `Login shell (${sh.default})`], ...sh.shells.map((s) => [s, s])];
    const fontOpts = [['', 'Automatic'], ...fonts.map((f) => [f, f])];
    // the chosen font isn't installed (a system default that names one, say): shown as chosen all the same
    const chosenFont = store.get('terminalFont');
    if (chosenFont && !fonts.includes(chosenFont)) fontOpts.push([chosenFont, `${chosenFont} (not installed)`]);
    const cwd = h('input.field.square', { value: store.get('terminalCwd') || '', placeholder: 'Home folder', style: { width: '220px' } });
    cwd.addEventListener('change', () => store.set('terminalCwd', cwd.value.trim()));
    return [
      hero('terminal', 'Terminal', 'How new Terminal windows start and look. Font and cursor changes apply to open windows right away.'),
      h('div.group-title', 'Shell'),
      h('div.group',
        row('Shell', select('terminalShell', shellOpts), 'Takes effect in new windows'),
        row('Run as a login shell', toggle('terminalLogin'), 'Reads ~/.bash_profile, ~/.zprofile… like a terminal login'),
        row('Start in', cwd)),
      h('div.group-title', 'Appearance'),
      h('div.group',
        row('Profile', seg('terminalTheme', [['glass', 'Glass'], ['dark', 'Dark'], ['light', 'Light']])),
        row('Font', select('terminalFont', fontOpts)),
        row('Font size', range('terminalFontSize', 8, 28, 1, (v) => v + ' pt')),
        row('Cursor', seg('terminalCursor', [['bar', 'Bar'], ['block', 'Block'], ['underline', 'Underline']])),
        row('Blinking cursor', toggle('terminalBlink')),
        row('Paste with the middle mouse button', toggle('terminalMiddlePaste'), 'Off by default, so a three-finger tap or middle click doesn’t paste by accident'),
        row('Scrollback', select('terminalScrollback', [[1000, '1,000 lines'], [5000, '5,000 lines'], [10000, '10,000 lines'], [50000, '50,000 lines']]))),
      h('div.group', row('Open a Terminal', h('button.btn', { onclick: () => wm.open('terminal') }, 'New Window'))),
    ];
  },
  async browser() {
    const sel = (key, def, opts) => h('select.field.square', { style: { height: '26px', minWidth: '170px' }, onchange: (e) => store.set(key, typeof def === 'number' ? Number(e.target.value) : e.target.value) },
      ...opts.map(([v, l]) => h('option', { value: v, selected: String(store.get(key) ?? def) === String(v) }, l)));
    const home = h('input.field.square', { value: ['', 'start'].includes(store.get('browserHome') || '') ? '' : store.get('browserHome'), placeholder: 'Start Page', style: { width: '210px' } });
    home.addEventListener('change', () => store.set('browserHome', home.value.trim()));
    const page = (name, label, sub) => h('div.row.link', { onclick: () => openBrowserPage(name) }, h('div.label', label, sub ? h('small', sub) : null), h('span.muted', '›'));
    return [
      appHero('browser', 'Browser', 'Search, new tabs, passwords and privacy.'),
      h('div.group-title', 'General'),
      h('div.group',
        row('Search engine', sel('browserSearch', 'duckduckgo', [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing'], ['brave', 'Brave Search'], ['startpage', 'Startpage'], ['ecosia', 'Ecosia']])),
        row('New tabs open with', home, 'Leave empty for the Start Page'),
        row('Show favorites on the Start Page', toggle('browserShowFavs')),
        row('Default page zoom', sel('browserZoom', 0, [[-2, '67%'], [-1, '80%'], [0, '100%'], [1, '120%'], [2, '144%']]))),
      h('div.group-title', 'Passwords'),
      h('div.group', row('Offer to save passwords', toggle('browserOfferPasswords')), row('Fill in saved passwords automatically', toggle('browserAutofill')), page('passwords', 'Manage Passwords…')),
      h('div.group-title', 'More'),
      h('div.group', page('history', 'History…'), page('extensions', 'Extensions…', 'Add Chrome extensions from the Chrome Web Store'), page('downloads', 'Downloads…')),
    ];
  },
  files() {
    return [
      appHero('files', 'Files', 'How folders open and what they show.'),
      h('div.group',
        row('Show hidden files', toggle('filesShowHidden'), 'Files and folders whose names start with a dot'),
        row('Open folders as', select('filesView', [['icons', 'Icons'], ['list', 'List']])),
        row('Sort by', select('filesSort', [['name', 'Name'], ['mtime', 'Date Modified'], ['size', 'Size'], ['ext', 'Kind']])),
        row('Keep folders on top', toggle('filesFoldersFirst'))),
    ];
  },
  appstore() {
    return [
      appHero('appstore', 'App Store', 'Where apps come from and how they are installed.'),
      h('div.group',
        row('Install Flathub apps for', select('storeFlatpakScope', [['auto', 'Automatic'], ['user', 'Just me (no password)'], ['system', 'Everyone (asks for your password)']]),
          'Automatic uses the Flathub set up for the whole system if there is one, like the flatpak command does.'),
        row('Show Arch Linux apps and packages', toggle('storeShowArch'))),
    ];
  },
  async weather() {
    const { CARDS, SCHEMES, cardOrder } = await import('../weather.js');
    const order = cardOrder();
    const names = Object.fromEntries(CARDS);
    const saveOrder = (list) => { store.set('svCards', list); rerender(); };
    const cards = h('div.group', ...order.map((c, i) => h('div.row',
      h('label.toggle', h('input', { type: 'checkbox', checked: c.on, onchange: (e) => saveOrder(order.map((x) => (x.id === c.id ? { ...x, on: e.target.checked } : x))) }), h('span')),
      h('div.label', names[c.id]),
      h('div', { style: { display: 'flex', gap: '4px' } },
        h('button.btn', { disabled: i === 0, title: 'Move up', onclick: () => { const l = [...order]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; saveOrder(l); } }, '↑'),
        h('button.btn', { disabled: i === order.length - 1, title: 'Move down', onclick: () => { const l = [...order]; [l[i + 1], l[i]] = [l[i], l[i + 1]]; saveOrder(l); } }, '↓')))));
    return [
      appHero('weather', 'Weather', 'Units, location, the radar map and the cards of the Weather app (and the desktop widget).'),
      h('div.group',
        row('Temperature', select('weatherUnits', [['auto', 'Automatic'], ['c', 'Celsius (°C)'], ['f', 'Fahrenheit (°F)']])),
        row('Location', h('span.muted', store.get('weatherCity')?.name || 'Automatic'), 'Search in the Weather app, or right-click the map.'),
        row('Use my time zone’s city', h('button.btn', { onclick: () => { store.set('weatherCity', null); rerender(); } }, 'Reset')),
        row('Weather panel', select('svPanelSide', [['left', 'On the left'], ['right', 'On the right']]))),
      h('div.group-title', 'Radar & Map'),
      h('div.group',
        row('Radar colors', select('svScheme', SCHEMES.map(([v, l]) => [v, l]))),
        row('Map style', select('svBaseMap', [['muted', 'Muted'], ['streets', 'Streets']])),
        row('Satellite imagery', toggle('svSatellite')),
        row('Smooth radar', toggle('svSmooth')),
        row('Snow colors', toggle('svSnow'), 'Shows snow in its own colors'),
        row('Advisory zones on the map', toggle('svAdvisories'), 'Outlines watches and advisories as well as warnings (US, from the National Weather Service)')),
      h('div.group-title', 'Cards'),
      cards,
      h('div.muted', { style: { fontSize: '11.5px', margin: '6px 4px 18px' } }, 'Weather by Open-Meteo · Alerts by the NWS · Radar by LibreWXR · Search by OpenStreetMap Nominatim · based on StormView by arc360alt.'),
    ];
  },
  texteditor() {
    return [
      appHero('texteditor', 'Text Editor', 'How text files are shown.'),
      h('div.group',
        row('Wrap long lines', toggle('textWrap')),
        row('Font size', range('textFontSize', 9, 24, 1, (v) => v + ' pt')),
        row('Tab width', select('textTabSize', [[2, '2 spaces'], [4, '4 spaces'], [8, '8 spaces']]))),
    ];
  },
  async apps() {
    // Launcher Folders: more places with app shortcuts (.desktop files), e.g. games from Flatpak Steam
    let lf = null;
    try { lf = await api.apps.folders?.(); } catch { lf = null; }
    const folderGroup = !lf ? [] : (() => {
      const save = async (list) => { try { await api.apps.setFolders(list); } catch (e) { alertDialog({ title: 'The folders couldn’t be saved', message: e.message }); } rerender(); };
      const add = async () => {
        let picked = null;
        try { picked = await api.dialog.open({ title: 'Add a Folder of App Shortcuts', directory: true }); } catch { picked = null; }
        const dir = Array.isArray(picked) ? picked[0] : picked;
        if (dir) save([...lf.folders, dir]);
      };
      const tilde = (p) => p.replace(/^\/home\/[^/]+/, '~');
      return [h('div.group-title', 'Launcher Folders'),
        h('div.group',
          ...lf.found.map((d) => row(tilde(d), h('span.muted', 'Found automatically'), 'Steam games from Steam installed with Flatpak')),
          ...lf.folders.map((d) => row(tilde(d), h('button.btn', { onclick: () => save(lf.folders.filter((x) => x !== d)) }, 'Remove'))),
          row('Add Folder…', h('button.btn', { onclick: add }, 'Choose…'), 'The Launcher and Spotlight also list the .desktop files in folders you add here.'))];
    })();
    return [
      hero('apps', 'Apps', 'Defaults for built-in apps.'),
      ...folderGroup,
      h('div.group-title', 'Terminal'),
      h('div.group', h('div.row.link', { onclick: () => wm.open('settings', { pane: 'terminal' }) }, h('div.label', 'Terminal settings…', h('small', 'Shell, font, cursor, colors')), h('span.muted', '›'))),
      h('div.group-title', 'Weather'),
      h('div.group', row('Location', h('span.muted', store.get('weatherCity')?.name || 'Automatic'), 'Search for a city in the Weather app to change it.')),
    ];
  },
};

const redraws = new Set();
const appHero = (appId, title, text) => h('div.set-hero', h('div', { html: appIconSVG(appId), style: { width: '64px', height: '64px' } }), h('h2', title), h('p', text));
function openBrowserPage(name) {
  const existing = wm.appWindows('browser')[0];
  if (existing && existing.emit) { existing.emit('reopen', { url: 'liquid://' + name }); existing.focus(); }
  else wm.open('browser', { url: 'liquid://' + name });
}
// the per-app Settings window opened from an app's menu (App ▸ Settings…)
export const APP_SETTINGS = { terminal: 'Terminal', browser: 'Browser', files: 'Files', appstore: 'App Store', weather: 'Weather', texteditor: 'Text Editor' };
export function openAppSettings(pane) {
  const existing = wm.windows.find((w) => (w.app?.id === 'appsettings' || w.appId === 'appsettings') && (w.state?.pane === pane || w.title === `${APP_SETTINGS[pane]} Settings`));
  if (existing) return existing.focus();
  wm.open('appsettings', { pane });
}
let rerender = () => redraws.forEach((f) => f());
// the keyboard layout changed somewhere else (liquid-desktop-keymap, another Settings window): Keyboard shows it
api.kbd?.onChanged?.(() => rerender());

// Settings › General › File Dialogs: whether apps' Open / Save, Open With and "Show in Folder" reach LiquidDesktop
async function dialogsGroup() {
  if (!api.dialogs?.status) return [];
  let st;
  try { st = await api.dialogs.status(); } catch { return []; }
  if (!st.session) return [h('div.group-title', 'File Dialogs'), h('div.group', h('div.row', h('div.label', h('small', 'Apps’ Open / Save and Open With dialogs become LiquidDesktop’s in the LiquidDesktop session.'))))];
  const bad = st.checks.filter((c) => !c.ok);
  const mark = (ok) => h('span', { style: { width: '18px', flex: 'none', fontWeight: 700, color: ok ? '#30d158' : '#ff9f0a' } }, ok ? '✓' : '!');
  const busy = h('div.row', { hidden: true }, h('div.label', h('small', 'Working…')));
  const sudo = async () => {
    if (!(await api.sddm.sudoStatus()).needed) return true;
    for (let i = 0; i < 3; i++) {
      const pw = await prompt('Enter your password', '', { type: 'password', ok: 'Authenticate', message: 'Installing the dialog files needs administrator rights (sudo).' });
      if (pw == null) return false;
      if (await api.sddm.sudoCheck(pw)) return true;
      await alertDialog({ title: 'Incorrect password', message: 'Try again.' });
    }
    return false;
  };
  const fix = async () => {
    const needsRoot = st.checks.some((c) => !c.ok && (c.id === 'portalFile' || c.id === 'folders'));
    if (needsRoot && !(await sudo())) return;
    let stopOther = false;
    if (st.fmOwner) stopOther = await confirmDialog(`Close ${st.fmOwner.name}?`, `${st.fmOwner.name} is holding the “file manager” role, so apps’ “Show in Folder” opens it instead of Files. Close it so Files can take over? Any of its windows will close.`, 'Close It');
    busy.hidden = false;
    try {
      const r = await api.dialogs.fix({ stopOther });
      const left = r.status.checks.filter((c) => !c.ok);
      alertDialog(left.length ? { title: 'Almost there', message: left.map((c) => c.bad).join('\n') + '\n\nLogging out and back in usually finishes it.' }
        : { title: 'File dialogs fixed', message: 'Apps you open from now on use LiquidDesktop’s dialogs. Apps that were already open need to be reopened.' });
    } catch (e) { alertDialog({ title: 'Couldn’t fix the dialogs', message: e.message }); }
    rerender();
  };
  return [
    h('div.group-title', 'File Dialogs'),
    h('div.group',
      ...st.checks.map((c) => h('div.row', mark(c.ok), h('div.label', h('small', { style: { fontSize: '12.5px', opacity: 1 } }, c.ok ? c.text : c.bad)))),
      busy,
      h('div.row', h('div.label', h('small', bad.length ? 'Fixing may ask for your password once.' : 'Try it: opens an Open dialog the way a browser asks for one.')),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('button.btn', { onclick: () => api.dialogs.test().catch((e) => alertDialog({ title: 'The test didn’t open a dialog', message: e.message })) }, 'Test'),
          bad.length ? h('button.btn.primary', { onclick: fix }, 'Fix') : null))),
  ];
}

// Settings › Appearance › App Themes: the GTK and Qt (Kvantum) themes of Linux apps in the session
async function appThemesGroup() {
  if (!api.apptheme?.status) return [];
  let st;
  try { st = await api.apptheme.status(); } catch { return []; }
  const pick = (key, list, extra) => h('select.field.square', { style: { height: '26px', minWidth: '210px' }, onchange: async (e) => { await api.apptheme.set({ [key]: e.target.value }); rerender(); } },
    h('option', { value: 'auto', selected: st.cfg[key] === 'auto' }, 'Automatic (MacTahoe)'), ...(extra || []),
    ...list.map((n) => h('option', { value: n, selected: st.cfg[key] === n }, n)));
  const install = async (btn) => {
    btn.disabled = true; btn.textContent = 'Installing…';
    const r = await api.apptheme.install().catch((e) => ({ ok: false, out: e.message }));
    if (!r.ok) alertDialog({ title: 'Couldn’t install the MacTahoe themes', message: r.out || 'Check your internet connection and try again.' });
    rerender();
  };
  const note = st.mode !== 'session' ? 'Applied in the LiquidDesktop session (not in this testing window).'
    : `Now: GTK ${st.active.gtk || 'default'} · Qt ${st.active.qt ? st.active.qt + (st.kvantum ? '' : ' (Kvantum isn’t installed)') : 'default'}. Apps opened from now on use it; GTK apps switch right away.`;
  return [
    h('div.group-title', 'App Themes'),
    h('div.group',
      row('GTK apps', pick('gtk', st.gtk, [h('option', { value: 'none', selected: st.cfg.gtk === 'none' }, 'Don’t change')]), 'Firefox, GIMP, Files apps and other GTK 3 apps'),
      row('GTK 4 / libadwaita apps', h('label.toggle', h('input', { type: 'checkbox', checked: !!st.cfg.libadwaita, onchange: async (e) => { await api.apptheme.set({ libadwaita: e.target.checked }); rerender(); } }), h('span')),
        'Uses MacTahoe’s libadwaita version (with a MacTahoe GTK theme). It lives in ~/.config/gtk-4.0, so your other desktops’ GTK 4 apps get it too; switching this off puts back what was there. Apps change when reopened.'),
      row('Qt apps (Kvantum)', pick('qt', st.qt, [h('option', { value: 'none', selected: st.cfg.qt === 'none' }, 'Don’t change')]), st.kvantum ? 'OBS, Prism Launcher, VLC, KDE apps and other Qt apps' : 'Needs Kvantum (the “kvantum” package) to style Qt apps'),
      row('MacTahoe themes', (() => { const b = h('button.btn', { onclick: () => install(b) }, st.installing ? 'Installing…' : st.macTahoe ? 'Reinstall' : 'Install'); b.disabled = st.installing; return b; })(),
        st.macTahoe ? 'Installed in your home folder (by vinceliuice: MacTahoe GTK, MIT · MacTahoe Kvantum, LGPL-3.0)' : 'Downloads the MacTahoe GTK and Kvantum themes into your home folder'),
      h('div.row', h('div.label', h('small', note)))),
  ];
}

// Settings › General › Software Update
export function runUpdate(command) {
  // runs in a Terminal window, so you can see progress and type your password if it's needed
  wm.open('terminal', { command: `LIQUID_UPDATE_PAUSE=1 ${command}` });
}
/** p's answer, or dflt after ms if it hasn't come. */
const soon = (p, ms, dflt) => Promise.race([p, new Promise((r) => setTimeout(() => r(dflt), ms))]);

function softwareUpdateGroup() {
  // on Lumen, Lumen's updater lists everything the computer gets (settings/lumenupdate.js)
  if (api.lumen) {
    // (elsewhere it answers "not available" at once, without running anything)
    const slot = h('div', h('div.group', row('Checking for updates…', null)));
    api.lumen.updateCheck(false)
      .then((u) => (u?.available ? import('./lumenupdate.js').then((m) => m.lumenUpdateGroup(u)) : softwareUpdateGroupPlain()))
      // (Lumen's updater is there but failed: its group says so, with Try Again)
      .catch((e) => import('./lumenupdate.js').then((m) => m.lumenUpdateGroup({ updates: [], failed: e.message })))
      .then((g) => slot.replaceChildren(g));
    return slot;
  }
  return softwareUpdateGroupPlain();
}
function softwareUpdateGroupPlain() {
  const status = h('div.label', 'LiquidDesktop', h('small', 'Checking for updates…'));
  const action = h('div', { style: { display: 'flex', gap: '8px' } });
  const changes = h('div');
  const group = h('div.group', h('div.row', h('div', { html: logoBadge(), style: { width: '36px', height: '36px', flex: 'none' } }), status, action), changes);
  const check = async () => {
    action.innerHTML = '';
    status.lastChild.textContent = 'Checking for updates…';
    try {
      const u = await api.sys.updateCheck();
      store.set('lastUpdateCheck', Date.now());
      const ver = `Version ${u.version}${u.current ? ` (${u.current})` : ''}`;
      if (u.upToDate) status.lastChild.textContent = `${ver} — up to date`;
      else if (!u.current) status.lastChild.textContent = `${ver} — latest is ${u.latest}: ${u.message}`;
      else status.lastChild.textContent = `${ver} — ${u.behind ?? 'new'} update${u.behind === 1 ? '' : 's'} available`;
      if (!u.upToDate) action.append(h('button.btn.primary', { onclick: () => runUpdate(u.command) }, u.current ? 'Update Now' : 'Install Latest'));
      action.append(h('button.btn', { onclick: check }, 'Check Again'));
      changes.innerHTML = '';
      if (!u.upToDate && u.changes?.length) changes.append(...u.changes.map((c) => h('div.row', h('div.label', h('small', '• ' + c)))));
    } catch (err) {
      status.lastChild.textContent = `Couldn’t check for updates (${err.message})`;
      action.append(h('button.btn', { onclick: check }, 'Try Again'));
    }
  };
  setTimeout(check, 50);
  return group;
}
/* ------------------------------------------------------------------ Menu Bar items (menubaritems.js) */
async function menubarItemsGroup() {
  const { ITEMS, menubarOrder, itemDef, itemName, addId, withItem } = await import('../../shell/menubaritems.js');
  const shown = menubarOrder();
  const set = (list) => { store.set('menubarItems', list); rerender(); };
  const move = (id, d) => { const l = [...shown]; const i = l.indexOf(id), j = i + d; if (j < 0 || j >= l.length || itemDef(l[j]).fixed) return; [l[i], l[j]] = [l[j], l[i]]; set(l); };
  // an item shown, or (More Items) one that can be added — again, for one that can be added more than once
  const rowFor = (id, on) => {
    const it = itemDef(id);
    return h('div.row.mbi-row', h('span.mbi-ic', { html: it.icon || sym.grid }), h('div.label', on ? itemName(id) : it.name, (on && it.detail?.(id)) || it.about ? h('small', (on && it.detail?.(id)) || it.about) : null),
      on && !it.fixed ? h('div.mbi-move', h('button.tb-btn', { title: 'Move left', html: sym.chevronLeft, onclick: () => move(id, -1) }), h('button.tb-btn', { title: 'Move right', html: sym.chevronRight, onclick: () => move(id, 1) })) : null,
      it.fixed ? h('span.muted', { style: { fontSize: '11.5px' } }, 'Always shown')
        : !on && shown.includes(id) ? h('button.btn', { onclick: () => set(withItem(shown, addId(id, shown))) }, 'Add Another')
        : h('label.toggle', h('input', { type: 'checkbox', checked: on, onchange: (e) => {
          if (!e.target.checked && id.startsWith('temperature')) import('../../data/temps.js').then((t) => t.setGaugeSensor(id, null));
          set(e.target.checked ? withItem(shown, id) : shown.filter((x) => x !== id));
        } }), h('span')));
  };
  const edit = () => (isSession ? api.session.send('shell:editMenubar') : import('../../shell/menubar.js').then((m) => m.openMenubarEditor()));
  return [h('div.group-title', 'Menu Bar Items'),
    h('div.group', ...shown.map((id) => rowFor(id, true)),
      row(h('small.muted', 'Or right-click the menu bar › Edit Menu Bar… and drag them into place.'), h('div', { style: { display: 'flex', gap: '6px' } },
        h('button.btn', { onclick: () => set(null) }, 'Reset'), h('button.btn', { onclick: edit }, 'Edit Menu Bar…')))),
    h('div.group-title', 'More Items'),
    h('div.group', ...Object.keys(ITEMS).filter((id) => addId(id, shown)).map((id) => rowFor(id, false)))];
}

/* ------------------------------------------------------------------ Login Items (main/session/autostart.js) */
async function loginItemsGroup() {
  if (!api.autostart) return [];
  const items = await api.autostart.list().catch(() => null);
  if (!items) return [];
  const { catalog } = await import('../../core/catalog.js');
  const iconFor = (it) => {
    const app = catalog.native.find((a) => a.file && a.file.endsWith('/' + it.id));
    if (app) return appIcon(app, 'li-ic');
    return it.icon ? h('img.li-ic', { src: 'file://' + it.icon, alt: '' }) : h('span.li-ic.li-none', { html: sym.grid });
  };
  const fail = (e) => alertDialog({ title: 'Login Items', message: e.message });
  const rows = items.map((it) => row(h('div.li-row', iconFor(it), h('div', h('span', it.name), h('small', it.managed || it.note || (it.installed ? (it.user ? 'Added by you' : 'Added by the system') : 'Not installed — it won’t open')))),
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
      it.user && !it.system ? h('button.tb-btn', { title: 'Remove', html: sym.minus, onclick: async () => { try { await api.autostart.remove(it.id); rerender(); } catch (e) { fail(e); } } }) : null,
      it.managed ? h('span.muted', { style: { fontSize: '11.5px' } }, 'Built in') : h('label.toggle', h('input', { type: 'checkbox', checked: it.enabled, onchange: async (e) => { try { await api.autostart.set(it.id, e.target.checked); } catch (er) { fail(er); e.target.checked = !e.target.checked; } } }), h('span')))));
  const addApp = async () => {
    const apps = catalog.native.filter((a) => a.file && !items.some((it) => it.id === a.file.split('/').pop() && it.enabled));
    const search = h('input.field.square', { placeholder: 'Search apps', style: { width: '100%', height: '28px', marginBottom: '6px' } });
    const list = h('div.li-pick');
    let picked = null;
    const draw = () => {
      const q = search.value.toLowerCase();
      list.replaceChildren(...apps.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 80).map((a) => {
        const el = h('div.li-opt' + (picked === a ? '.sel' : ''), { onclick: () => { picked = a; draw(); }, ondblclick: () => { picked = a; ok(); } }, appIcon(a, 'li-ic'), h('span', a.name));
        return el;
      }));
    };
    search.addEventListener('input', draw);
    draw();
    let ok = () => {};
    const res = alertDialog({ title: 'Open at Login', message: 'Choose an app to open when you log in.', content: h('div', { style: { width: '100%' } }, search, list),
      buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Add', value: 'ok', primary: true }] });
    ok = () => list.closest('.alert')?.querySelector('.btn.primary')?.click();
    const r = await res;
    if (r.button !== 'ok' || !picked) return;
    try { await api.autostart.add(picked.file); rerender(); } catch (e) { fail(e); }
  };
  return [h('div.group-title', 'Login Items'),
    h('div.group', ...rows, !rows.length ? row(h('span.muted', 'Nothing opens at login'), null) : null,
      row(h('small.muted', 'Apps that open when you log in, and apps’ own “start on login” items.'), h('button.btn', { onclick: addApp }, 'Add App…')))];
}

/* ------------------------------------------------------------------ Android (Waydroid) */
// administrator rights for the root parts (installing, the container service…): asks for the password once
async function askSudo(why) {
  if (!(await api.sddm.sudoStatus()).needed) return true;
  for (let i = 0; i < 3; i++) {
    const pw = await prompt('Enter your password', '', { type: 'password', ok: 'Authenticate', message: why });
    if (pw == null) return false;
    if (await api.sddm.sudoCheck(pw)) return true;
    await alertDialog({ title: 'Incorrect password', message: 'Try again.' });
  }
  return false;
}
// one listener per page for Android's events; each pane registers while it's shown
const androidListeners = new Set();
let androidHooked = false;
function onAndroid(fn) {
  if (!androidHooked && api.android?.onProgress) {
    androidHooked = true;
    api.android.onProgress((m) => androidListeners.forEach((f) => f('progress', m)));
    api.android.onChanged(() => androidListeners.forEach((f) => f('changed')));
  }
  androidListeners.add(fn);
  return () => androidListeners.delete(fn);
}

function androidPane(first) {
  const root = h('div.android-pane');
  let st = first, prog = null, gapps = true, playId = null;
  const refresh = async () => { try { st = await api.android.status(); } catch { /* keep */ } draw(); };
  const fail = (title, e) => alertDialog({ title, message: e?.message || String(e || 'Something went wrong.') });
  const act = async (fn, title) => { try { await fn(); } catch (e) { fail(title, e); } await refresh(); };
  const mark = (ok, warn) => h('span.and-mark' + (ok ? '.ok' : warn ? '.warn' : '.bad'), ok ? '✓' : '!');

  async function install() {
    if (!(await askSudo('Installing Android needs administrator rights (sudo).'))) return;
    prog = { line: 'Starting…', percent: 0 }; draw();
    const r = await api.android.install({ gapps }).catch((e) => ({ ok: false, error: e.message }));
    prog = null;
    if (!r.ok) fail('Android couldn’t be installed', r.error);
    await refresh();
  }
  async function uninstall() {
    const ok = await confirmDialog('Uninstall Android?', 'Waydroid, Android and every Android app and its data are deleted from this computer. This can’t be undone.', 'Uninstall', { danger: true });
    if (!ok || !(await askSudo('Uninstalling Android needs administrator rights (sudo).'))) return;
    prog = { line: 'Stopping Android…', percent: 0 }; draw();
    const r = await api.android.uninstall().catch((e) => ({ ok: false, error: e.message }));
    prog = null;
    if (!r.ok) fail('Android couldn’t be uninstalled', r.error);
    await refresh();
  }

  function draw() {
    if (!root.isConnected && root.childElementCount) return;
    const ready = st.installed && st.initialized;
    const kids = [hero('android', 'Android', ready ? 'Android apps run right on your desktop, in windows like any other app.'
      : 'Run Android apps on LiquidDesktop with Waydroid. It installs everything for you, including Google Play if you want it.')];
    if (prog || st.busy) {
      const p = prog || { line: 'Working…' };
      kids.push(h('div.group', h('div.row.and-prog', h('div.label', p.line || 'Working…', h('div.and-bar', h('i', { style: { width: (p.percent ?? 0) + '%' } }))), h('span.spinner'))));
      root.replaceChildren(...kids);
      return;
    }
    if (!ready) {
      kids.push(h('div.group-title', 'Before you start'),
        h('div.group',
          h('div.row', mark(st.binder), h('div.label', 'Android support in the Linux kernel', h('small', st.binder ? 'Available' : 'Missing: the installer tries to load it. If that fails, use the linux-zen kernel.'))),
          h('div.row', mark(!st.nvidia, true), h('div.label', 'Graphics', h('small', st.nvidia ? 'NVIDIA graphics aren’t supported by Waydroid. Android may be very slow or not start.' : 'Supported'))),
          h('div.row', mark(true), h('div.label', 'Download', h('small', 'About 1 GB. Needs your password. Your system should be up to date first.')))),
        h('div.group',
          row('Include Google Play', h('label.toggle', h('input', { type: 'checkbox', checked: gapps, onchange: (e) => { gapps = e.target.checked; } }), h('span')), 'The Play Store and Google services. You can get Play certified afterwards.'),
          h('div.row', h('div.label'), h('button.btn.primary', { onclick: install }, st.installed ? 'Finish Setting Up Android' : 'Install Android'))));
    } else {
      const state = st.restartNeeded ? 'Restart your computer to finish updating Linux: Android can’t start until then.' : !st.on ? 'Off' : st.session ? 'Running' : st.window ? 'Starting…' : st.container ? 'Ready' : 'Stopped';
      kids.push(
        h('div.group',
          row('Android', h('label.toggle', h('input', { type: 'checkbox', checked: st.on, onchange: async (e) => {
            const on = e.target.checked;
            if (!(await askSudo(`Turning Android ${on ? 'on' : 'off'} needs administrator rights (sudo).`))) { e.target.checked = !on; return; }
            act(() => api.android.setOn(on), `Android couldn’t be turned ${on ? 'on' : 'off'}`);
          } }), h('span')), 'When it’s off nothing of Android runs, and its apps leave the launcher.'),
          h('div.row', h('div.label', 'Status', h('small', state)),
            h('button.btn', { disabled: !st.on || st.window, onclick: () => act(() => api.android.open(), 'Android couldn’t open') }, 'Open Android'),
            h('button.btn', { disabled: !st.session && !st.window, onclick: () => act(() => api.android.stop(), 'Android couldn’t be stopped') }, 'Stop'),
            h('button.btn', { title: 'Close Android and restart its container, for when it’s stuck', disabled: !st.on, onclick: async () => {
              if (!(await askSudo('Restarting Android’s container needs administrator rights (sudo).'))) return;
              act(() => api.android.forceQuit(), 'Android couldn’t be force quit');
            } }, 'Force Quit'))),
        h('div.group',
          row('Separate windows', h('label.toggle', h('input', { type: 'checkbox', checked: st.multiWindow, onchange: async (e) => {
            const on = e.target.checked;
            if (!(await askSudo('Changing how Android shows its apps needs administrator rights (sudo).'))) { e.target.checked = !on; return; }
            act(() => api.android.setMultiWindow(on), 'The setting couldn’t be changed');
          } }), h('span')), st.multiWindow ? 'Every Android app opens in its own window, with its own icon in the Dock.' : 'All of Android is shown in one window, like a phone screen.')));
      // Android's own title bar, drawn over the top of every app: removed inside Android (needs Android running)
      if (st.multiWindow) {
        const capRow = row('Hide Android’s title bars', h('label.toggle', h('input', { type: 'checkbox', checked: !!st.captionsHidden, onchange: async (e) => {
          const hide = e.target.checked;
          if (st.session && !(await confirmDialog('Restart Android?', 'Android restarts to apply this, so your open Android apps will close.', 'Restart Android'))) { e.target.checked = !hide; return; }
          if (!(await askSudo('Changing Android’s title bars needs administrator rights (sudo).'))) { e.target.checked = !hide; return; }
          act(() => api.android.hideCaptions(hide), 'Android’s title bars couldn’t be changed');
        } }), h('span')), st.captionsHidden ? 'Android apps use their whole window. Back is in the View menu.'
          : 'Android draws its own title bar over the top of every app, hiding part of it. Turn this on to remove it.');
        kids.push(h('div.group', capRow));
      }
      // ARM apps: most mobile games are built only for phone processors; a translation layer runs them on a PC
      const best = st.cpu === 'intel' ? 'libhoudini' : 'libndk';
      const armSel = h('select.field.square', { style: { height: '28px', minWidth: '200px' } },
        h('option', { value: '', selected: !st.arm }, 'Off'),
        h('option', { value: 'libndk', selected: st.arm === 'libndk' }, `libndk (Google)${best === 'libndk' ? ' · best for your CPU' : ''}`),
        h('option', { value: 'libhoudini', selected: st.arm === 'libhoudini' }, `libhoudini (Intel)${best === 'libhoudini' ? ' · best for your CPU' : ''}`));
      const armApply = async () => {
        const kind = armSel.value || null;
        if (kind === (st.arm || null)) return;
        if (!(await askSudo('Changing ARM app support needs administrator rights (sudo).'))) return;
        prog = { line: 'Starting…', percent: 0 }; draw();
        const r = await api.android.setArm(kind).catch((e) => ({ ok: false, error: e.message }));
        prog = null;
        if (r && r.ok === false) fail('ARM app support couldn’t be changed', r.error);
        await refresh();
      };
      kids.push(h('div.group-title', 'ARM apps'),
        h('div.group',
          row('Translation layer', armSel, st.arm
            ? `On (${st.arm}): apps built only for phone processors install and run, a little slower than on a phone.`
            : 'Most mobile games are built only for phone (ARM) processors, so the Play Store hides them here. A translation layer lets them install and run.'),
          h('div.row', h('div.label', h('small', 'Downloads about 100–300 MB with waydroid_script and restarts Android. Some games still refuse to run in Waydroid (anti-cheat).')),
            h('button.btn.primary', { onclick: armApply }, 'Apply'))));
      if (st.gapps) {
        kids.push(h('div.group-title', 'Google Play certification'),
          h('div.group',
            h('div.row', h('div.label', 'Device ID', h('small', playId ? 'Register this ID with Google, then restart Android.' : 'Google Play needs this device registered before it signs you in. Open the Play Store once first.')),
              playId ? h('b.and-id', playId) : null,
              playId ? h('button.btn', { onclick: () => api.clip.write(playId) }, 'Copy') : null,
              h('button.btn', { disabled: !st.session, title: st.session ? '' : 'Open Android first', onclick: async () => {
                if (!(await askSudo('Reading Android’s device ID needs administrator rights (sudo).'))) return;
                try { playId = await api.android.playId(); draw(); } catch (e) { fail('Couldn’t get the device ID', e); }
              } }, playId ? 'Get Again' : 'Get Device ID')),
            h('div.row', h('div.label', 'Register with Google', h('small', '1. Copy the device ID.  2. Sign in on Google’s page and register it.  3. Wait a few minutes, then Stop and open Android again.')),
              h('button.btn', { onclick: () => wm.open('browser', { url: 'https://www.google.com/android/uncertified' }) }, 'Open Google’s Page…'))));
      }
      kids.push(h('div.group-title', 'Remove'),
        h('div.group', h('div.row', h('div.label', 'Uninstall Android', h('small', 'Deletes Waydroid, Android, and every Android app and its data.')),
          h('button.btn.danger', { onclick: uninstall }, 'Uninstall…'))));
    }
    root.replaceChildren(...kids);
  }
  draw();
  const off = onAndroid((type, m) => {
    if (!root.isConnected) { off(); return; }
    if (type === 'progress') { if (m.done) return; prog = { ...(prog || {}), ...m, percent: m.percent ?? prog?.percent }; draw(); }
    else refresh();
  });
  // the status changes on its own while Android starts or stops: look again now and then while the pane is open
  const poll = setInterval(() => { if (!root.isConnected) { clearInterval(poll); off(); return; } if (!prog) refresh(); }, 4000);
  return [root];
}

/* ------------------------------------------------------------------ Bluetooth */
// Lives as long as the pane is shown: redraws itself when BlueZ reports a change, and looks for
// nearby devices while it's open (scanning stops when you leave the pane).
function bluetoothPane(first) {
  const root = h('div.bt-pane');
  let st = first, busy = new Set(), scanning = false;
  const errors = new Map();
  const refresh = async () => { try { st = await api.bt.state(); } catch { /* keep the last one */ } draw(); };
  const act = async (d, fn) => {
    busy.add(d.path); errors.delete(d.path); draw();
    const r = await fn().catch((e) => ({ ok: false, error: e.message }));
    busy.delete(d.path);
    if (r && r.ok === false) errors.set(d.path, r.error);
    await refresh();
  };
  const scan = (on) => { if (scanning === on || !st.powered) return; scanning = on; api.bt.scan(on).catch(() => {}); };

  function devRow(d) {
    const working = busy.has(d.path);
    const sub = errors.get(d.path) || (working ? (d.paired ? (d.connected ? 'Disconnecting…' : 'Connecting…') : 'Pairing…')
      : d.paired ? (d.connected ? 'Connected' : 'Not Connected') + (d.battery != null ? ` · Battery ${d.battery}%` : '') : '');
    const btn = d.paired
      ? h('button.btn', { disabled: working, onclick: () => act(d, () => api.bt.connect(d.path, !d.connected)) }, d.connected ? 'Disconnect' : 'Connect')
      : h('button.btn', { disabled: working, onclick: () => act(d, () => api.bt.pair(d.path)) }, 'Connect');
    // AirPods and Beats: their own page (listening modes, batteries…)
    const isPods = podsList().some((p) => p.address === d.address);
    const podsBtn = isPods ? h('button.btn', { onclick: () => import('../../shell/shell.js').then((m) => m.shell.openSettings('airpods')) }, 'Settings…') : null;
    const more = d.paired ? h('button.btn.icon-btn', { title: 'Options', html: sym.ellipsis, onclick: async () => {
      if (await confirmDialog(`Forget “${d.name}”?`, 'It will need to be paired again before it can connect to this computer.', 'Forget Device', { danger: true })) act(d, () => api.bt.forget(d.path));
    } }) : null;
    return h('div.row.bt-dev', h('span.snd-ic' + (d.connected ? '.on' : ''), { html: btIcon(d.icon) }),
      h('div.label', d.name, sub ? h('small' + (errors.has(d.path) ? '.bt-err' : ''), sub) : null), working ? h('span.spinner') : null, podsBtn, btn, more);
  }
  function draw() {
    if (!root.isConnected && root.childElementCount) return;
    const mine = st.devices.filter((d) => d.paired), near = st.devices.filter((d) => !d.paired);
    root.replaceChildren(
      hero('bluetooth', 'Bluetooth', st.powered ? `This computer appears to nearby devices as “${st.name}”.` : 'Turn Bluetooth on to connect headphones, keyboards, mice and more.'),
      h('div.group', row('Bluetooth', h('label.toggle', h('input', { type: 'checkbox', checked: st.powered, onchange: async (e) => {
        await api.bt.power(e.target.checked).catch(() => {}); scanning = false; status.refresh(); await refresh(); if (e.target.checked) scan(true);
      } }), h('span')))),
      ...(st.powered ? [
        h('div.group-title', 'My Devices'),
        h('div.group', ...(mine.length ? mine.map(devRow) : [row(h('span.muted', 'No devices yet. Ones you connect to show up here.'), null)])),
        h('div.group-title.bt-near', 'Nearby Devices', h('span.spinner.small')),
        h('div.group', ...(near.length ? near.map(devRow) : [row(h('span.muted', 'Looking for devices… Make sure yours is in pairing mode.'), null)])),
      ] : []));
  }
  draw();
  onBluetooth(root, refresh);
  // a device that shows a code (keyboards: type it there; others: check it matches)
  const offCode = onPairingCode((c) => {
    $$('.bt-code', root).forEach((x) => x.remove());
    if (!c || !root.isConnected) return;
    const d = st.devices.find((x) => x.path === c.path);
    root.insertBefore(h('div.group.bt-code', h('div.row', h('div.label', c.confirm ? `Pairing with ${d?.name || 'the device'}: check that it shows this code` : `Type this code on ${d?.name || 'the device'}, then press Return`,
      h('b.bt-code-num', c.code)))), root.children[2] || null);
  });
  // start looking now; stop once the pane is gone
  setTimeout(() => scan(true), 300);
  const watch = setInterval(() => { if (root.isConnected) return; clearInterval(watch); offCode(); scan(false); }, 1500);
  return [root];
}

// Phone (KDE Connect): your devices, pairing, what each one shares. Redraws itself whenever KDE Connect reports
// a change (a phone connecting, its battery, a pairing request) for as long as the pane is shown.
const phoneSel = { id: undefined };   // undefined: the first paired device is opened
function phonePane() {
  const root = h('div.ph-pane');
  const busy = new Set();
  const notify = (n) => import('../../shell/shell.js').then((m) => m.shell.notify(n));
  const run = async (d, what, arg) => { busy.add(d.id + what); draw(); await phoneAct(d, what, arg, notify); busy.delete(d.id + what); draw(); };
  const install = () => wm.open('terminal', { command: 'LIQUID_UPDATE_PAUSE=1 sh -c \'if command -v pacman >/dev/null; then sudo pacman -S --needed kdeconnect; elif command -v apt-get >/dev/null; then sudo apt-get install kdeconnect; elif command -v dnf >/dev/null; then sudo dnf install kdeconnect; elif command -v zypper >/dev/null; then sudo zypper install kdeconnect-kde; else echo "Install KDE Connect with your package manager."; fi\'' });
  const intro = 'See your phone’s battery, notifications and music here, make it ring when it’s lost, and send files and your clipboard back and forth. Install KDE Connect on the phone (Google Play, F-Droid or the App Store) and keep both on the same Wi-Fi.';

  function devRow(d) {
    const sub = [pairText(d), d.battery ? `Battery ${d.battery.percent}%${d.battery.charging ? ' (charging)' : ''}` : null].filter(Boolean).join(' · ');
    const working = busy.has(d.id + 'pair') || d.requested;
    const btn = d.paired ? null
      : d.requestedByPeer ? null
        : h('button.btn', { disabled: working || !d.reachable, onclick: (e) => { e.stopPropagation(); run(d, 'pair'); } }, working ? 'Waiting…' : 'Pair');
    const el = h('div.row.bt-dev.ph-dev' + (d.paired ? '.link' : '') + (phoneSel.id === d.id ? '.sel' : ''),
      h('span.snd-ic' + (d.reachable && d.paired ? '.on' : ''), { html: deviceIcon(d) }),
      h('div.label', d.name, h('small', sub)), d.paired && d.signal ? signalBars(d.signal) : null, working ? h('span.spinner') : null, btn,
      d.paired ? h('span.muted.ph-chev', phoneSel.id === d.id ? '⌄' : '›') : null);
    if (d.paired) el.addEventListener('click', () => { phoneSel.id = phoneSel.id === d.id ? null : d.id; draw(); });
    return el;
  }
  function detail(d) {
    const on = (p) => d.plugins.includes(p);
    const act = (icon, label, what, enabled, fn) => h('button.ph-act', { disabled: !enabled || !d.reachable || busy.has(d.id + what), onclick: fn || (() => run(d, what)) }, h('span', { html: icon }), label);
    const actions = h('div.ph-acts',
      act(PHONE_ICONS.ring, 'Find', 'ring', on('findmyphone')),
      act(PHONE_ICONS.ping, 'Ping', 'ping', on('ping')),
      act(PHONE_ICONS.send, 'Send Files…', 'share', on('share'), () => sendFiles(d, notify)),
      act(PHONE_ICONS.clipboard, 'Send Clipboard', 'clipboard', on('clipboard')),
      act(PHONE_ICONS.folder, 'Browse Files', 'browse', on('sftp'), () => browsePhone(d, notify, (path) => wm.open('files', { path }))));
    const st = phoneState();
    const features = (st.features || []).filter(([id]) => d.supported.includes(id) || d.plugins.includes(id)).map(([id, label, text]) =>
      row(label, h('label.toggle', h('input', { type: 'checkbox', checked: d.plugins.includes(id), disabled: !d.reachable, onchange: (e) => run(d, 'feature', { id, on: e.target.checked }) }), h('span')), text));
    return [
      h('div.group.ph-detail', actions,
        !d.reachable ? row(h('span.muted', `${d.name} isn’t connected. Open KDE Connect on it, and check that it’s on the same network as this computer.`), null) : null),
      features.length ? h('div.group-title', 'Shared with This Computer') : null,
      features.length ? h('div.group', ...features) : null,
      h('div.group', row(h('span', 'Encryption key'), h('code.ph-key', d.verificationKey || '—'), 'Both devices show the same key when they’re paired with each other.'),
        row('', h('button.btn.danger', { onclick: async () => {
          if (await confirmDialog(`Unpair “${d.name}”?`, 'It stops sharing with this computer until you pair it again.', 'Unpair', { danger: true })) { phoneSel.id = null; run(d, 'unpair'); }
        } }, 'Unpair…'))),
    ];
  }
  function draw() {
    if (!root.isConnected && root.childElementCount) return;
    const st = phoneState();
    if (!st.running) {
      root.replaceChildren(hero('phone', 'Phone', intro), h('div.group', st.installed
        ? row('Use Phone', h('label.toggle', h('input', { type: 'checkbox', checked: false, onchange: () => api.kdc.setEnabled(true).then(() => setTimeout(refreshPhone, 1500)) }), h('span')), 'Starts KDE Connect’s background service (no window opens).')
        : row('KDE Connect isn’t installed', h('button.btn.primary', { onclick: install }, 'Install…'), 'LiquidDesktop uses KDE Connect’s background service to talk to your phone. Its own windows are never shown.')));
      return;
    }
    const mine = st.devices.filter((d) => d.paired), asking = st.devices.filter((d) => d.requestedByPeer && !d.paired), near = st.devices.filter((d) => !d.paired && d.reachable && !d.requestedByPeer);
    if (phoneSel.id === undefined && mine.length) phoneSel.id = mine[0].id;
    const sel = mine.find((d) => d.id === phoneSel.id);
    const nameField = h('input.field', { value: st.name || '', style: { width: '200px' }, onchange: (e) => e.target.value.trim() && api.kdc.rename(e.target.value.trim()) });
    root.replaceChildren(
      hero('phone', 'Phone', intro),
      h('div.group',
        row('Use Phone', h('label.toggle', h('input', { type: 'checkbox', checked: true, onchange: async (e) => {
          if (!(await confirmDialog('Turn off Phone?', 'KDE Connect’s background service stops, and your devices stop sharing with this computer until you turn it on again.', 'Turn Off'))) { e.target.checked = true; return; }
          await api.kdc.setEnabled(false); setTimeout(refreshPhone, 1000);
        } }), h('span'))),
        row('This computer’s name', nameField, 'What your phone calls this computer.'),
        // where files sent from the phone go (KDE Connect's download folder for every paired device)
        row('Save received files in', h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
          h('span.muted', { style: { fontSize: '12px', maxWidth: '170px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl' }, title: st.receiveDir }, (st.receiveDir || '').replace(/^\/home\/[^/]+/, '~')),
          h('button.btn', { onclick: () => wm.open('files', { path: st.receiveDir }) }, 'Show'),
          h('button.btn', { onclick: async () => {
            const picked = await api.dialog?.open({ title: 'Save Received Files In', directory: true, folder: st.receiveDir }).catch(() => null);
            if (picked?.[0]) { await api.kdc.setReceiveDir(picked[0]); refreshPhone(); }
          } }, 'Change…')), 'Files you send from the phone (Send files, or Share › KDE Connect) are saved here.')),
      ...(asking.length ? [h('div.group-title', 'Pairing Requests'), h('div.group', ...asking.map((d) => h('div.row.bt-dev', h('span.snd-ic.on', { html: deviceIcon(d) }),
        h('div.label', `${d.name} wants to pair`, h('small', `Check that the phone shows the key ${d.verificationKey}`)),
        h('button.btn', { onclick: () => run(d, 'reject') }, 'Decline'), h('button.btn.primary', { onclick: () => run(d, 'accept') }, 'Accept'))))] : []),
      h('div.group-title', 'My Devices'),
      h('div.group', ...(mine.length ? mine.flatMap((d) => [devRow(d)]) : [row(h('span.muted', 'No devices yet. Open KDE Connect on your phone and pair it with this computer below.'), null)])),
      ...(sel ? [h('div.group-title', sel.name), ...detail(sel)] : []),
      h('div.group-title.bt-near', 'Available Devices', h('button.btn.small.ph-again', { onclick: () => api.kdc.refresh() }, 'Look Again')),
      h('div.group', ...(near.length ? near.map(devRow) : [row(h('span.muted', 'Looking for devices… Open KDE Connect on your phone, on the same Wi-Fi as this computer.'), null)])),
      ...(near.some((d) => d.requested) ? [h('p.muted.ph-hint', `Accept the request on your phone. It shows the key ${near.find((d) => d.requested).verificationKey}.`)] : []));
  }
  draw();
  onPhone(root, draw);
  return [root];
}

const displayState = { sel: null, drafts: null, sig: '' };
const DISP_KEYS = ['width', 'height', 'refresh', 'rotation', 'x', 'y', 'enabled', 'primary', 'scale'];
// A dragged monitor lands touching the nearest side of another one (never overlapping), lined up with its
// edge or center when it's close to that.
function snapDisplay(d, nx, ny, others, ext) {
  if (!others.length) return { x: 0, y: 0 };
  const [w, hh] = ext(d);
  let best = null;
  for (const o of others) {
    const [ow, oh] = ext(o);
    const alignY = (y) => { for (const t of [o.y, o.y + oh - hh, o.y + (oh - hh) / 2]) if (Math.abs(y - t) < hh * 0.12) return t; return Math.min(Math.max(y, o.y - hh + 1), o.y + oh - 1); };
    const alignX = (x) => { for (const t of [o.x, o.x + ow - w, o.x + (ow - w) / 2]) if (Math.abs(x - t) < w * 0.12) return t; return Math.min(Math.max(x, o.x - w + 1), o.x + ow - 1); };
    for (const c of [{ x: o.x + ow, y: alignY(ny) }, { x: o.x - w, y: alignY(ny) }, { x: alignX(nx), y: o.y - hh }, { x: alignX(nx), y: o.y + oh }]) {
      const overlaps = others.some((p) => { const [pw, ph] = ext(p); return c.x < p.x + pw && c.x + w > p.x && c.y < p.y + ph && c.y + hh > p.y; });
      if (overlaps) continue;
      const dist = Math.hypot(c.x - nx, c.y - ny);
      if (!best || dist < best.dist) best = { ...c, dist };
    }
  }
  return best ? { x: Math.round(best.x * 100) / 100, y: Math.round(best.y * 100) / 100 } : { x: d.x, y: d.y };   // hundredths: logical points × the scale must land on the pixel
}
// the layout starts at 0,0 (what xrandr expects)
function normalizeDisplays(list) {
  const minX = Math.min(...list.map((d) => d.x)), minY = Math.min(...list.map((d) => d.y));
  for (const d of list) { d.x -= minX; d.y -= minY; }
}
const mouseState = { sel: '*' };
const shellMode = () => document.documentElement.dataset.mode;
// mouse settings apply as you drag, but the system is only asked once things settle
let applyTimer;
const debounceApply = (cfg) => () => { clearTimeout(applyTimer); applyTimer = setTimeout(() => api.sys.inputApply(cfg).catch(() => {}), 180); };

// apply the whole layout, then ask to keep it — it reverts by itself after 15 seconds (in case a screen went blank)
async function applyDisplays(before, after) {
  const r = await api.sys.setDisplays(after.map((d) => ({ ...d }))).catch((e) => ({ ok: false, err: e.message }));
  if (r && r.ok === false) { alertDialog({ title: 'Couldn’t change the displays', message: r.err || 'The display rejected that setting.' }); return; }
  if (r?.unchanged) { displayState.drafts = null; rerender(); return; }
  // let the screens settle (a mode set takes a moment) before the question goes up, so it's drawn on the new setup
  await new Promise((res) => setTimeout(res, 900));
  let n = 15, settled = false;
  const p = alertDialog({ title: 'Keep these display settings?', message: `Reverting in ${n} seconds.`, buttons: [{ label: 'Revert', value: 'revert' }, { label: 'Keep Changes', value: 'keep', primary: true }] });
  const t = setInterval(() => { n--; const m = document.querySelector('.global-alert-layer .alert p'); if (m) m.textContent = `Reverting in ${n} seconds.`; if (n <= 0 && !settled) document.querySelector('.global-alert-layer .btn:not(.primary)')?.click(); }, 1000);
  const res = await p;
  settled = true; clearInterval(t);
  if (res.button !== 'keep' && !r?.unchanged) await api.sys.setDisplays(before.map((d) => ({ ...d }))).catch(() => {});
  // a new overall scale: the displays already look right; LiquidDesktop and apps redraw at it after logging in again
  else if (r?.relogin && await confirmDialog('Log out to finish?', `Everything is drawn at ${Math.round(r.scale * 100)}% from the next login. Until then, text and windows may look ${r.scale > 1 ? 'small' : 'large'} on some displays.`, 'Log Out')) api.sys.power('logout');
  displayState.drafts = null;
  setTimeout(rerender, 400);
}

registerApp({
  id: 'settings', name: 'System Settings', size: [780, 620], minSize: [620, 420], singleton: true, overlayContent: true, hideTitle: true,
  keywords: ['preferences', 'control panel', 'config', 'options'],
  open(win, args) {
    const sb = h('div.sidebar', { style: { width: '230px' } });
    win.dragRegion(sb);
    const pane = h('div.settings-pane');
    const title = h('div.win-title', { style: { fontSize: '15px' } });
    win.toolbar.style.marginLeft = '160px';
    win.toolbar.append(h('div.tb-group', h('button.tb-btn', { html: sym.back, onclick: () => hist.length > 1 && (hist.pop(), show(hist.pop())) })), title);
    const search = h('input.field', { placeholder: 'Search', style: { height: '30px', width: '100%' } });
    sb.append(h('div.search-field', { html: sym.search, style: { width: '100%', marginBottom: '8px' } }, search));
    const userRow = h('div.sb-item', { style: { height: '50px', marginBottom: '6px' } });
    const drawUser = (i) => {
      userRow.innerHTML = '';
      const av = store.get('userAvatar');
      userRow.append(h('div.acct-mini', av ? h('img', { src: av }) : (i.fullName || 'U')[0]), h('div', h('b', i.fullName), h('div.muted', { style: { fontSize: '11px' } }, 'Users & Accounts')));
    };
    userRow.addEventListener('click', () => show('account'));
    api.sys.info().then((i) => { drawUser(i); store.on('change:userAvatar', () => drawUser(i)); }).catch(() => {});
    sb.append(userRow);
    const items = h('div');
    sb.append(items);
    const drawSidebar = () => {
      const q = search.value.toLowerCase();
      items.innerHTML = '';
      for (const [id, label0, color, icon0] of PANES) {
        // AirPods: in the sidebar while you have some (named after them, as on the Mac)
        const pods = id === 'airpods' ? mainPods() || podsList()[0] : null;
        if (id === 'airpods' && !pods && current !== 'airpods') continue;
        const label = pods ? pods.name : paneLabel(id, label0), icon = pods ? podIcon(pods) : icon0;
        if (q && !label.toLowerCase().includes(q)) continue;
        const el = h('div.sb-item', { 'data-pane': id, onclick: () => show(id) }, h('div.ic.sq', { style: { background: paneColor(color) }, html: icon }), label);
        items.append(el);
      }
      $$('.sb-item', items).forEach((el) => el.classList.toggle('sel', el.dataset.pane === current));
    };
    search.addEventListener('input', drawSidebar);
    // AirPods connecting or going (or renamed): the sidebar's AirPods entry
    let podsKey = '';
    onPods(items, (l) => { const k = JSON.stringify(l.map((p) => [p.address, p.name])); if (k !== podsKey) { podsKey = k; drawSidebar(); } });
    // the sidebar's icons follow the accent color
    const offTint = store.on('change', (k) => { if (k === 'accent' || k === 'tintIcons') drawSidebar(); });
    win.on('close', offTint);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') items.querySelector('.sb-item')?.click(); });
    let current = null;
    const hist = [];
    const show = async (id) => {
      current = id; hist.push(id);
      drawSidebar();
      const pods = id === 'airpods' ? mainPods() || podsList()[0] : null;
      const label = pods ? pods.name : paneLabel(id, PANES.find((p) => p[0] === id)?.[1]);
      title.textContent = label; win.setTitle(label);
      // a pane that takes a moment says so, rather than leaving the last one up under the new title; one that fails
      // says why
      const wait = setTimeout(() => { if (current === id) pane.replaceChildren(h('div.inner', h('div.group', h('div.row', h('div.label', h('small.muted', 'Loading…')))))); }, 400);
      let kids;
      try { kids = await render[id](); } catch (e) {
        console.error(`[settings] the ${id} pane couldn’t be drawn:`, e);
        kids = [h('div.group', h('div.row', h('div.label', `${label} couldn’t be shown`, h('small.muted', e?.message || String(e)))))];
      }
      clearTimeout(wait);
      if (current !== id) return;
      pane.innerHTML = '';
      pane.append(h('div.inner', ...kids.filter(Boolean)));
    };
    const redraw = () => { if (win.el.isConnected && current) { const top = pane.scrollTop; show(current).then(() => (pane.scrollTop = top)); hist.pop(); } };
    redraws.add(redraw);
    win.on('close', () => redraws.delete(redraw));
    win.body.append(sb, h('div.main-pane', pane));
    win.on('reopen', (a) => a?.pane && show(a.pane));
    const off = bus.on('status', () => { if (['sound', 'display', 'bluetooth'].includes(current) && !pane.matches(':active')) {} });
    win.on('close', off);
    show(args.pane || 'appearance');
  },
});

registerApp({
  id: 'appsettings', name: 'Settings', icon: 'settings', hidden: true, size: [600, 620], minSize: [460, 360], overlayContent: true, titleCenter: true,
  open(win, args) {
    const pane = APP_SETTINGS[args.pane] ? args.pane : 'terminal';
    win.state = { pane };
    win.setTitle(`${APP_SETTINGS[pane]} Settings`);
    const body = h('div.settings-pane', { style: { paddingTop: '60px' } });
    win.body.append(h('div.main-pane', body));
    const draw = async () => { if (!win.el.isConnected) return; const top = body.scrollTop; const kids = await render[pane](); body.innerHTML = ''; body.append(h('div.inner', ...kids.filter(Boolean))); body.scrollTop = top; };
    redraws.add(draw);
    win.on('close', () => redraws.delete(draw));
    draw();
  },
});
