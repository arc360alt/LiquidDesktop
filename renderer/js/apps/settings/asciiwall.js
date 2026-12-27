// Settings › Wallpaper › Animated: the asciianimations project's scenes as wallpapers (asciiwall/), with a still of
// each drawn by the same engine, and when they play and how they look. The list is the project's own, so new scenes
// on the website show up here by themselves (main/apps/asciiwall.js looks for a newer version every few hours).
import { h } from '../../core/util.js';
import { store } from '../../core/store.js';
import { api } from '../../core/sys.js';

// stills of each scene (made once per version of the project), and what the worker said about the project
const thumbs = new Map();   // `${sha}|${id}` → object URL
let info = null, infoSha = null;

function withWorker(base, msg, onMsg) {
  const w = new Worker(new URL('../../wallpaper/ascii/worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => onMsg(e.data, w);
  w.postMessage({ base, ...msg });
  return w;
}

/** The project's list of scenes, palettes and character sets (read by a worker; kept for this version). */
async function loadInfo(st) {
  if (info && infoSha === st.sha) return info;
  return new Promise((resolve) => {
    const w = withWorker(st.url, { type: 'init' }, (m) => {
      if (m.type === 'scenes') { info = m; infoSha = st.sha; w.terminate(); resolve(m); }
      if (m.type === 'error') { w.terminate(); resolve(null); }
    });
  });
}

export async function asciiWallpaperGroups({ row, toggle, rerender, select }) {
  let st = await api.ascii?.status().catch(() => null);
  const head = h('div.group-title.wall-lib-title', 'Animated');
  if (!api.ascii) return [];
  const statusLine = h('small.muted.asc-status');
  const check = h('button.btn', { onclick: async () => {
    check.disabled = true; statusLine.textContent = 'Looking for new wallpapers…';
    st = await api.ascii.sync({ force: true }).catch(() => st);
    check.disabled = false; rerender();
  } }, 'Check for New Wallpapers');
  head.append(check);
  const body = h('div.group.asc-body');
  if (!st?.url) {
    // first time: download the project
    body.append(h('div.asc-empty', h('b', 'Animated ASCII wallpapers'), h('p.muted', 'Glowing ASCII-art scenes — auroras, oceans, galaxies, rain on a city — from the Glyphscape project. They’re downloaded once (about 100 KB) and kept up to date.'),
      h('button.btn.primary', { onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Downloading…'; st = await api.ascii.sync({ force: true }).catch(() => null); rerender(); } }, 'Get Animated Wallpapers'),
      st?.error ? h('p.asc-err', `Couldn’t download them: ${st.error}`) : null));
    return [head, body];
  }
  const when = st.updated ? new Date(st.updated).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  statusLine.textContent = `From Glyphscape · version ${st.sha.slice(0, 7)}${when ? ` · updated ${when}` : ''}${st.error ? ` · couldn’t check for new ones (${st.error})` : ''}`;

  const data = await loadInfo(st);
  if (!data) { body.append(h('p.asc-err', 'These wallpapers couldn’t be loaded.')); return [head, body]; }
  const current = store.get('asciiWallpaper') || '';
  let cat = store.get('asciiCat') || 'All';
  const cats = ['All', ...data.categories.filter((c) => data.list.some((s) => s.category === c))];
  const tabs = h('div.wg-tabs.asc-tabs', ...cats.map((c) => h('button' + (c === cat ? '.on' : ''), { onclick: () => { store.set('asciiCat', c); rerender(); } }, c)));
  const grid = h('div.wall-grid.labels.asc-grid');
  const want = [];
  for (const s of data.list.filter((x) => cat === 'All' || x.category === cat)) {
    const k = `${st.sha}|${s.id}|${JSON.stringify((store.get('asciiLooks') || {})[s.id] || {})}`;   // (redrawn when you change its look)
    const t = h('div.wall-thumb.asc-thumb' + (current === s.id ? '.sel' : ''), { title: s.description, 'data-id': s.id, onclick: () => { store.set('asciiWallpaper', s.id); rerender(); } }, h('span', s.name));
    if (thumbs.has(k)) t.style.backgroundImage = `url("${thumbs.get(k)}")`; else want.push(s.id);
    grid.append(t);
  }
  // stills, drawn in a worker a few at a time (not again once made)
  if (want.length) {
    const w = withWorker(st.url, { type: 'thumbs', ids: want, w: 320, h: 200, look: {}, looks: store.get('asciiLooks') || {} }, (m, wk) => {
      if (m.type === 'thumb') {
        const url = URL.createObjectURL(m.blob);
        thumbs.set(`${st.sha}|${m.id}|${JSON.stringify((store.get('asciiLooks') || {})[m.id] || {})}`, url);
        const el = grid.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
        if (el) el.style.backgroundImage = `url("${url}")`;
        if (m.id === want[want.length - 1]) wk.terminate();
      }
      if (m.type === 'error') wk.terminate();
    });
    // stop drawing them if the pane is left before they're done
    const stopWhenGone = setInterval(() => { if (!grid.isConnected) { w.terminate(); clearInterval(stopWhenGone); } }, 1000);
  }
  body.append(h('div.asc-top', tabs, statusLine), grid);
  const out = [head, body];

  // the chosen one: when it plays, and its look
  const scene = data.list.find((s) => s.id === current);
  if (scene) {
    // your changes to this scene (kept per scene, like the website), over its own look
    const looks = () => store.get('asciiLooks') || {};
    const look = looks()[scene.id] || {};
    const base = { ...(data.defaults || {}), ...(data.sceneDefaults?.[scene.id] || {}) };
    const eff = { ...base, ...look };
    const setLook = (patch, redraw) => {
      const all = looks(), mine = { ...(all[scene.id] || {}), ...patch };
      for (const k of Object.keys(mine)) if (mine[k] == null || mine[k] === '') delete mine[k];
      store.set('asciiLooks', { ...all, [scene.id]: mine });
      if (redraw) rerender();
    };
    const sel = (opts, value, onchange) => h('select.field.square', { style: { height: '26px', minWidth: '200px' }, onchange: (e) => onchange(e.target.value) },
      ...opts.map(([v, l]) => h('option', { value: v, selected: String(value) === String(v) }, l)));
    // a slider of the website's; double-click it to go back to the scene's own value
    const slider = (key, min, max, step, fmt) => {
      const value = eff[key] ?? min;
      const out2 = h('span.asc-val' + (look[key] != null ? '.changed' : ''), fmt(value));
      const input = h('input', { type: 'range', min, max, step, value, title: 'Double-click for the scene’s own',
        oninput: (e) => { out2.textContent = fmt(+e.target.value); }, onchange: (e) => { out2.classList.add('changed'); setLook({ [key]: +e.target.value }); },
        ondblclick: () => setLook({ [key]: null }, true) });
      return h('div.asc-slider', input, out2);
    };
    // text: saved as you type (a moment after you stop)
    let typing = 0;
    const text = (key, placeholder, max) => h('input.field.asc-text', { value: eff[key] ?? '', placeholder, maxLength: max, spellcheck: false,
      oninput: (e) => { clearTimeout(typing); const v = e.target.value; typing = setTimeout(() => setLook({ [key]: v.trim() ? v : null }), 350); } });
    const sw = (key) => h('label.toggle', h('input', { type: 'checkbox', checked: !!eff[key], onchange: (e) => setLook({ [key]: e.target.checked }) }), h('span'));
    const controls = data.controls?.[scene.id] || [];
    const usesWord = eff.charset === 'word';
    out.push(
      h('div.group-title', `${scene.name} — Playback`),
      h('div.group',
        row('Play the animation', sel([['visible', 'When the desktop can be seen'], ['always', 'Always'], ['never', 'Never (show a still)']], store.get('asciiPlay') || 'visible', (v) => store.set('asciiPlay', v)),
          'With the first choice it pauses while a window fills the screen, so nothing is drawn that you can’t see.'),
        row('Pause on battery power', h('label.toggle', h('input', { type: 'checkbox', checked: store.get('asciiBattery') !== false, onchange: (e) => store.set('asciiBattery', e.target.checked) }), h('span'))),
        row('Frame rate', sel([[15, '15 frames a second'], [24, '24 frames a second'], [30, '30 frames a second'], [60, '60 frames a second']], store.get('asciiFps') || 30, (v) => store.set('asciiFps', +v)), 'Lower uses less power.'),
        row('Paused while the screen is locked', h('span.muted', 'Always'))),
      // this scene's own settings (the website shows these only for the scenes that have them)
      ...(controls.includes('shape') || scene.id === 'message' ? [
        h('div.group-title', `${scene.name} — Scene`),
        h('div.group',
          scene.id === 'message' ? row('Marquee text', text('message', 'stay curious', 200), 'The words that scroll across the screen.') : null,
          controls.includes('shape') && data.shapes?.length ? row('Shape', sel(data.shapes.map((x) => [x.id, x.name]), eff.shape, (v) => setLook({ shape: v }))) : null,
          controls.includes('shape') && data.shapeStyles?.length ? row('Drawn as', h('div.segmented.asc-seg', ...data.shapeStyles.map((x) => h('button' + (eff.shapeStyle === x.id ? '.on' : ''), { onclick: () => setLook({ shapeStyle: x.id }, true) }, x.name)))) : null)] : []),
      h('div.group-title', `${scene.name} — Look`),
      h('div.group',
        row('Characters', sel(data.charsets.map((c) => [c.id, c.name]), eff.charset, (v) => setLook({ charset: v }, true))),
        usesWord ? row('Repeating word', text('word', 'ascii', 60), 'The text the picture is drawn with, repeated across the screen.') : null,
        row('Colors', sel(data.palettes.map((p) => [p.id, p.id === 'source' ? 'The scene’s own colors' : p.name]), eff.palette, (v) => setLook({ palette: v }))),
        row('Character size', slider('fontSize', 5, 28, 1, (v) => `${v} px`)),
        row('Speed', slider('speed', 0, 3, 0.05, (v) => `${(+v).toFixed(2)}×`)),
        row('Glow', slider('bloom', 0, 2, 0.05, (v) => (+v).toFixed(2))),
        row('Sparkle', slider('sparkle', 0, 1, 0.05, (v) => (+v).toFixed(2))),
        row('Brightness', slider('gain', 0.4, 2.5, 0.05, (v) => (+v).toFixed(2))),
        row('Contrast', slider('contrast', 0.4, 2.5, 0.05, (v) => (+v).toFixed(2))),
        row('Saturation', slider('saturation', 0, 2, 0.05, (v) => (+v).toFixed(2))),
        row('Dark cutoff', slider('threshold', 0, 0.5, 0.01, (v) => (+v).toFixed(2)), 'Parts darker than this are left empty.'),
        row('Bold characters', sw('bold')),
        h('div.row', h('div.label', 'Reset', h('small', 'This scene back to how it comes (double-click a slider to reset just that one)')), h('button.btn', { onclick: () => { const all = looks(); delete all[scene.id]; store.set('asciiLooks', { ...all }); rerender(); } }, 'Reset Look'))),
      h('div.group-title', 'All Animated Wallpapers'),
      h('div.group',
        row('Background', h('input.asc-color', { type: 'color', value: store.get('asciiBackground') || '#02040a', onchange: (e) => store.set('asciiBackground', e.target.value) }), 'The color behind the characters.'),
        row('Vignette', h('label.toggle', h('input', { type: 'checkbox', checked: store.get('asciiVignette') !== false, onchange: (e) => store.set('asciiVignette', e.target.checked) }), h('span')), 'Darker corners, like the website.'),
        row('Scanlines', toggle('asciiScanlines'), 'Thin lines like an old screen.')));
  }
  void select;
  return out;
}
