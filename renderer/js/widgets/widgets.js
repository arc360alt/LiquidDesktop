// Widgets — used on the desktop and in Notification Center.
import { h, bus } from '../core/util.js';
import { appData, store } from '../core/store.js';
import { api } from '../core/sys.js';
import { getWeather, describe } from '../data/weatherdata.js';
import { customWidgets, renderCustom } from './customwidget.js';
import { sym, folderIcon, docIcon, IMAGE_EXT } from '../core/icons.js';
import { fileUrl } from '../core/util.js';
import { wm } from '../wm/wm.js';
import { readTemps, fmtTemp, level, COLOR, SHORT, mainParts, gaugeSvg, describePart, THERMO, unitItems } from '../data/temps.js';
import { mainPhone, onPhone, phoneReady, phoneState, deviceIcon, signalBars, batteryRing, PHONE_ICONS, phoneAct, has, phoneFor, canText, phoneContacts, contactFor, displayName, avatar, shortTime, isUnread } from '../devices/phone.js';
import { HA_WIDGETS, HA_SIZE_GROUPS } from './hawidgets.js';
import { mainPods, onPods, podIcon, podParts, podRing, podLevel, MODES, POD_ICONS } from '../devices/airpods.js';

const timers = new WeakMap();
const every = (el, ms, fn) => { fn(); const t = setInterval(() => { if (!el.isConnected) return clearInterval(t); fn(); }, ms); };

export const WIDGETS = {
  clock: { name: 'Clock', cat: 'clock', size: 's', build(el) {
    const s = h('div.w-clock');
    const svgNS = '<svg viewBox="0 0 100 100" width="132" height="132"><circle cx="50" cy="50" r="47" fill="rgba(255,255,255,.92)"/>' +
      Array.from({ length: 12 }, (_, i) => `<text x="${50 + 36 * Math.sin((i + 1) * Math.PI / 6)}" y="${54 + -36 * Math.cos((i + 1) * Math.PI / 6)}" text-anchor="middle" font-size="10" font-weight="600" font-family="Inter Variable" fill="#1c1c1e">${i + 1}</text>`).join('') +
      '<line id="hh" x1="50" y1="50" x2="50" y2="28" stroke="#1c1c1e" stroke-width="3.6" stroke-linecap="round"/><line id="mm" x1="50" y1="50" x2="50" y2="17" stroke="#1c1c1e" stroke-width="2.6" stroke-linecap="round"/>' +
      '<line id="ss" x1="50" y1="58" x2="50" y2="14" stroke="#ff9f0a" stroke-width="1.2" stroke-linecap="round"/><circle cx="50" cy="50" r="2.6" fill="#ff9f0a"/></svg>';
    s.innerHTML = svgNS;
    el.append(s);
    every(el, 1000, () => {
      const d = new Date(), sec = d.getSeconds(), m = d.getMinutes() + sec / 60, hr = (d.getHours() % 12) + m / 60;
      s.querySelector('#hh').setAttribute('transform', `rotate(${hr * 30} 50 50)`);
      s.querySelector('#mm').setAttribute('transform', `rotate(${m * 6} 50 50)`);
      s.querySelector('#ss').setAttribute('transform', `rotate(${sec * 6} 50 50)`);
    });
  } },
  calendar: { name: 'Calendar', cat: 'clock', size: 's', build(el) {
    const pad = h('div.w-pad');
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('calendar'));
    every(el, 60_000, () => {
      const d = new Date(), y = d.getFullYear(), m = d.getMonth();
      const first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
      const grid = h('div.w-cal-grid', ...'SMTWTFS'.split('').map((c) => h('span.dow', c)));
      for (let i = 0; i < first; i++) grid.append(h('span.other', new Date(y, m, i - first + 1).getDate()));
      for (let i = 1; i <= days; i++) grid.append(h('span' + (i === d.getDate() ? '.today' : ''), i));
      pad.innerHTML = '';
      pad.append(h('div.w-cal-head', d.toLocaleDateString('en', { month: 'long' })), grid);
    });
  } },
  weather: { name: 'Weather', cat: 'weather', size: 's', build(el) {
    el.classList.add('w-weather');
    const pad = h('div.w-pad', h('div', { style: { opacity: 0.7, fontSize: '12px' } }, 'Loading…'));
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('weather'));
    every(el, 15 * 60_000, async () => {
      try {
        const w = await getWeather();
        const c = w.current, d = describe(c.weather_code, c.is_day);
        el.classList.toggle('night', !c.is_day);
        el.classList.toggle('cloudy', ['cloud', 'rain', 'fog', 'storm', 'snow'].includes(d.kind));
        pad.innerHTML = '';
        pad.append(
          h('div', { style: { fontSize: '13px', fontWeight: 600 } }, w.city.name, ' ➤'),
          h('div.w-big', Math.round(c.temperature_2m) + '°'),
          h('div.spacer'),
          h('div', { style: { width: '22px', height: '22px' }, html: d.icon }),
          h('div', { style: { fontSize: '12px', fontWeight: 600 } }, d.label),
          h('div', { style: { fontSize: '12px', fontWeight: 500 } }, `H:${Math.round(w.daily.temperature_2m_max[0])}° L:${Math.round(w.daily.temperature_2m_min[0])}°`));
      } catch {
        pad.innerHTML = '';
        pad.append(h('div', { style: { fontSize: '13px', fontWeight: 600 } }, 'Weather'), h('div.spacer'), h('div', { style: { fontSize: '12px', opacity: 0.8 } }, 'Offline — weather unavailable'));
      }
    });
  } },
  system: { name: 'System', cat: 'system', size: 's', build(el) {
    const pad = h('div.w-pad', { style: { justifyContent: 'space-between' } });
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('monitor'));
    const ring = (label, color) => {
      const wrap = h('div.w-ring');
      wrap.innerHTML = `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="none" stroke="rgba(128,128,128,.25)" stroke-width="4"/><circle class="v" cx="18" cy="18" r="15" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-dasharray="94.2" stroke-dashoffset="94.2" style="transition:stroke-dashoffset .6s"/></svg><b>0%</b><span>${label}</span>`;
      wrap.set = (v) => { wrap.querySelector('.v').style.strokeDashoffset = 94.2 * (1 - v / 100); wrap.querySelector('b').textContent = Math.round(v) + '%'; };
      return wrap;
    };
    const cpu = ring('CPU', '#30d158'), mem = ring('Memory', '#0a84ff'), bat = ring('Battery', '#ffd60a');
    pad.append(h('div', { style: { fontSize: '13px', fontWeight: 600 } }, 'System'), h('div', { style: { display: 'flex', justifyContent: 'space-between' } }, cpu, mem), h('div.up', { style: { fontSize: '11px', opacity: 0.65 } }));
    every(el, 2500, async () => {
      try {
        const s = await api.sys.stats();
        cpu.set(s.cpu); mem.set(100 * (1 - s.memFree / s.memTotal));
        const u = Math.floor(s.uptime / 3600), um = Math.floor((s.uptime % 3600) / 60);
        pad.querySelector('.up').textContent = (s.battery ? `Battery ${s.battery.percent}% · ` : '') + `Up ${u}h ${um}m`;
      } catch { /* backend unavailable */ }
    });
  } },
  notes: { name: 'Quick Note', cat: 'productivity', size: 's', build(el) {
    el.classList.add('w-notes');
    const ta = h('textarea', { placeholder: 'Jot something down…', value: appData.get('quicknote', '') });
    ta.addEventListener('input', () => appData.set('quicknote', ta.value));
    ta.addEventListener('mousedown', (e) => e.stopPropagation());
    el.append(h('div.w-pad', h('div', { style: { fontSize: '13px', fontWeight: 700, color: '#ff9f0a' } }, 'Quick Note'), ta));
  } },
  upcoming: { name: 'Up Next', cat: 'clock', size: 'm', build(el) {
    const pad = h('div.w-pad');
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('calendar'));
    // the next three things: events (Calendar) and reminders with a date, over the next two weeks
    const draw = async () => {
      const C = await import('../data/calendardata.js'), R = await import('../data/reminders.js');
      const d = new Date(), now = d.getTime(), today = C.dayKey(d), cal = C.loadCalendar();
      const hide = new Set(store.get('calHidden') || []);
      const list = C.occurrences(today, C.addDays(today, 14), cal).filter((o) => !hide.has(o.ev.cal) && o.end.getTime() > now)
        .map((o) => ({ t: o.start.getTime(), title: o.ev.title || 'Event', color: C.calOf(cal, o.ev.cal).color, when: o.ev.allDay ? 'All day' : o.start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), day: o.key, ev: o.ev.id }));
      if (store.get('calShowReminders') !== false) {
        const rd = R.loadReminders();
        for (const it of rd.items) if (!it.done && it.due && it.due >= today && it.due <= C.addDays(today, 14)) {
          list.push({ t: R.dueAt(it), title: it.title || 'Reminder', color: rd.lists.find((l) => l.id === it.list)?.color || '#0a84ff', when: it.time ? R.fmtTime(it.time) : 'Reminder', day: it.due, rm: it.id });
        }
      }
      const next = list.sort((a, b) => a.t - b.t).slice(0, 3);
      const dayName = (k) => (k === today ? 'Today' : k === C.addDays(today, 1) ? 'Tomorrow' : C.parseDay(k).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
      pad.replaceChildren(h('div', { style: { display: 'flex', gap: '14px', height: '100%' } },
        h('div', { style: { width: '90px' } }, h('div.w-cal-head', d.toLocaleDateString([], { weekday: 'long' })), h('div.w-big', { style: { fontSize: '44px' } }, d.getDate())),
        h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', minWidth: 0 } },
          next.length ? next.map((x) => {
            const row = h('div.w-upnext', { style: { '--c': x.color } }, h('b', x.title), h('small', `${dayName(x.day)} · ${x.when}`));
            row.addEventListener('dblclick', (e) => { e.stopPropagation(); x.rm ? wm.activate('reminders', { item: x.rm }) : wm.activate('calendar', { event: x.ev, day: x.day }); });
            return row;
          }) : h('div', { style: { opacity: 0.6, marginTop: '10px' } }, 'Nothing coming up'))));
    };
    every(el, 60_000, draw);
    // (as soon as something changes, here or in another window)
    const offs = [bus.on('calendar', () => (el.isConnected ? draw() : offs.forEach((f) => f()))), bus.on('reminders', () => (el.isConnected ? draw() : offs.forEach((f) => f())))];
  } },
};

/* ---------------------------------------------- more widgets for the built-in apps */
const label = (t, color) => h('div.w-label', { style: color ? { color } : null }, t);
Object.assign(WIDGETS, {
  date: { name: 'Date', cat: 'clock', size: 's', build(el) {
    const pad = h('div.w-pad.w-date');
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('calendar'));
    every(el, 60_000, () => {
      const d = new Date();
      pad.innerHTML = '';
      pad.append(h('div.w-date-dow', d.toLocaleDateString([], { weekday: 'long' }).toUpperCase()), h('div.w-date-num', d.getDate()), h('div.w-date-mon', d.toLocaleDateString([], { month: 'long', year: 'numeric' })));
    });
  } },
  worldclock: { name: 'World Clock', cat: 'clock', size: 'm', build(el) {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const zones = [[here.split('/').pop().replace(/_/g, ' '), here], ['New York', 'America/New_York'], ['London', 'Europe/London'], ['Tokyo', 'Asia/Tokyo']]
      .filter((z, i, a) => a.findIndex((x) => x[1] === z[1]) === i).slice(0, 4);
    const row = h('div.w-world');
    el.append(h('div.w-pad', label('World Clock'), row));
    every(el, 15_000, () => {
      row.innerHTML = '';
      for (const [name, tz] of zones) {
        const d = new Date(), t = d.toLocaleTimeString([], { timeZone: tz, hour: 'numeric', minute: '2-digit' });
        const hr = +d.toLocaleString('en-US', { timeZone: tz, hour: 'numeric', hour12: false }) % 24;
        row.append(h('div.w-wc' + (hr >= 7 && hr < 19 ? '' : '.night'), h('b', t.replace(/\s?[AP]M$/i, '')), h('small', /PM$/i.test(t) ? 'PM' : /AM$/i.test(t) ? 'AM' : ''), h('span', name)));
      }
    });
  } },
  forecast: { name: 'Forecast', cat: 'weather', size: 'm', build(el) {
    el.classList.add('w-weather');
    const pad = h('div.w-pad', h('div', { style: { opacity: 0.7, fontSize: '12px' } }, 'Loading…'));
    el.append(pad);
    el.addEventListener('dblclick', () => wm.activate('weather'));
    every(el, 15 * 60_000, async () => {
      try {
        const w = await getWeather(), c = w.current, d = describe(c.weather_code, c.is_day);
        el.classList.toggle('night', !c.is_day);
        el.classList.toggle('cloudy', ['cloud', 'rain', 'fog', 'storm', 'snow'].includes(d.kind));
        const now = Date.now(), times = w.hourly.time.map((t) => new Date(t).getTime());
        const i0 = Math.max(0, times.findIndex((t) => t > now) - 1);
        const hours = h('div.w-fc');
        for (let i = i0; i < i0 + 6 && i < times.length; i++) {
          const dd = describe(w.hourly.weather_code[i], w.hourly.is_day[i]);
          hours.append(h('div', h('small', i === i0 ? 'Now' : new Date(times[i]).toLocaleTimeString([], { hour: 'numeric' })), h('i', { html: dd.icon }), h('b', Math.round(w.hourly.temperature_2m[i]) + '°')));
        }
        pad.innerHTML = '';
        pad.append(h('div.w-fc-top', h('div', h('div', { style: { fontSize: '13px', fontWeight: 600 } }, w.city.name), h('div.w-big', { style: { fontSize: '32px' } }, Math.round(c.temperature_2m) + '°')),
          h('div', { style: { textAlign: 'right', fontSize: '12px', fontWeight: 600 } }, h('div', { style: { width: '22px', height: '22px', marginLeft: 'auto' }, html: d.icon }), d.label, h('div', `H:${Math.round(w.daily.temperature_2m_max[0])}° L:${Math.round(w.daily.temperature_2m_min[0])}°`))), hours);
      } catch { pad.innerHTML = ''; pad.append(label('Forecast'), h('div', { style: { fontSize: '12px', opacity: 0.8 } }, 'Offline — weather unavailable')); }
    });
  } },
  battery: { name: 'Battery', cat: 'system', size: 's', build(el) {
    const pad = h('div.w-pad', { style: { alignItems: 'center', justifyContent: 'center', gap: '6px' } });
    el.append(pad);
    let comp = null;
    // this computer's battery; your phone's below it (or instead of it, on a computer without one)
    const draw = () => {
      const d = mainPhone(), pb = d?.reachable ? d.battery : null;
      pad.innerHTML = '';
      const main = comp || pb;
      if (!main) { pad.append(label('Battery'), h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '30px' } }, 'No battery')); return; }
      pad.append(batteryRing(main, comp ? '' : deviceIcon(d)), h('b', { style: { fontSize: '20px' } }, main.percent + '%'),
        h('small', { style: { opacity: 0.7 } }, !comp ? d.name : main.charging ? 'Charging' : 'On battery'));
      if (comp && pb) pad.append(h('div.w-batt-phone', { title: `${d.name} — ${pb.percent}%${pb.charging ? ' (charging)' : ''}` }, h('span', { html: pb.charging ? sym.bolt : deviceIcon(d) }), pb.percent + '%'));
    };
    every(el, 20_000, async () => { const s = await api.sys.status().catch(() => null); comp = s?.battery?.percent != null ? s.battery : null; draw(); });
    onPhone(el, draw);
  } },
  // Battery, Medium: this computer and every device that reports a battery (mice, keyboards, controllers, headsets)
  batteries: { name: 'Batteries', cat: 'system', size: 'm', build(el) {
    const pad = h('div.w-pad.w-batts');
    el.append(pad);
    const ICON = { computer: sym.battery, mouse: sym.hand, keyboard: sym.keyboard, headset: sym.speaker, headphones: sym.speaker, 'gaming-input': sym.controls, phone: PHONE_ICONS.phone, tablet: PHONE_ICONS.tablet };
    let last = '';
    // a phone's battery changes come from KDE Connect: look again then (only when the phone's numbers changed)
    onPhone(el, (st) => { const k = JSON.stringify(st.devices.map((d) => d.battery)); if (k !== last) { last = k; refresh(); } });
    // AirPods' batteries come from main/connectivity/airpods.js: look again when they change
    let lastPods = '';
    onPods(el, (l) => { const k = JSON.stringify(l.map((p) => [p.connected, p.battery])); if (k !== lastPods) { lastPods = k; refresh(); } });
    const refresh = () => load();
    const load = async () => {
      const list = await api.sys.batteries?.().catch(() => []) || [];
      pad.innerHTML = '';
      pad.append(label('Batteries'));
      if (!list.length) { pad.append(h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '30px' } }, 'No batteries found')); return; }
      const row = h('div.w-batts-row');
      // (AirPods are three batteries: with a phone and a computer too, there's room for four)
      for (const b of list.slice(0, 4)) {
        const col = b.charging ? '#30d158' : b.percent <= 20 ? '#ff453a' : '#30d158';
        row.append(h('div.w-batts-item', { title: `${b.name} — ${b.percent}%${b.charging ? ' (charging)' : ''}` },
          h('div.w-batt', { html: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="none" stroke="rgba(128,128,128,.25)" stroke-width="3.5"/><circle cx="18" cy="18" r="15" fill="none" stroke="${col}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="94.25" stroke-dashoffset="${(94.25 * (1 - b.percent / 100)).toFixed(1)}" transform="rotate(-90 18 18)"/></svg>` },
            h('span', { html: b.charging ? sym.bolt : b.kind?.startsWith('airpods-') ? podIcon({ look: b.look }, { left: 'left', right: 'right', case: 'case' }[b.kind.slice(8)]) : ICON[b.kind] || sym.battery })),
          h('b', b.percent + '%'), h('small', b.name)));
      }
      pad.append(row);
    };
    every(el, 30_000, load);
  } },
  // AirPods: each AirPod's and the case's battery around their picture (and the listening mode, at the bigger size)
  airpods: { name: 'AirPods', cat: 'system', size: 's', build: (el) => podsWidget(el, 's') },
  airpodsm: { name: 'AirPods', cat: 'system', size: 'm', build: (el) => podsWidget(el, 'm') },
  activity: { name: 'Activity', cat: 'system', size: 'm', build(el) {
    const cv = h('canvas.w-graph');
    const vals = h('div.w-act-vals');
    el.append(h('div.w-pad', h('div.w-act-top', label('Activity'), vals), cv));
    el.addEventListener('dblclick', () => wm.activate('monitor'));
    const hist = [];
    every(el, 2000, async () => {
      const s = await api.sys.stats().catch(() => null);
      if (!s) return;
      const mem = 100 * (1 - s.memFree / s.memTotal);
      hist.push([s.cpu, mem]); if (hist.length > 40) hist.shift();
      vals.innerHTML = '';
      vals.append(h('span', { style: { color: '#30d158' } }, `CPU ${Math.round(s.cpu)}%`), h('span', { style: { color: '#0a84ff' } }, `Memory ${Math.round(mem)}%`));
      const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
      if (!W) return;
      cv.width = W * dpr; cv.height = H * dpr;
      const g = cv.getContext('2d'); g.scale(dpr, dpr);
      for (const [k, col] of [[1, '#0a84ff'], [0, '#30d158']]) {
        g.beginPath();
        hist.forEach((v, i) => { const x = W - (hist.length - 1 - i) * (W / 39), y = H - (v[k] / 100) * (H - 2) - 1; i ? g.lineTo(x, y) : g.moveTo(x, y); });
        g.strokeStyle = col; g.lineWidth = 1.8; g.stroke();
        g.lineTo(W, H); g.lineTo(W - (hist.length - 1) * (W / 39), H); g.closePath(); g.fillStyle = col + '30'; g.fill();
      }
    });
  } },
  nowplaying: { name: 'Now Playing', cat: 'media', size: 'm', build(el) {
    const pad = h('div.w-pad.w-np');
    el.append(pad);
    let shown = null;
    every(el, 3000, async () => {
      const m = await api.sys.media().catch(() => null);
      const key = JSON.stringify(m && [m.title, m.artist, m.player, m.status, m.art]);
      if (key === shown) return;   // unchanged: don't rebuild (the artwork would flash)
      shown = key;
      pad.innerHTML = '';
      if (!m || !m.title) { pad.append(label('Now Playing'), h('div', { style: { opacity: 0.7, fontSize: '12px', marginTop: '10px' } }, 'Nothing is playing')); return; }
      const artOk = /^(file:|https?:|data:image\/)/.test(m.art || '');
      const noArt = () => h('div.w-np-noart', { html: sym.music });
      const art = artOk ? h('img', { src: m.art, draggable: false, onerror: (e) => e.target.replaceWith(noArt()) }) : noArt();
      const btn = (ic, cmd) => h('button', { html: ic, onclick: (e) => { e.stopPropagation(); api.sys.mediaCmd(cmd); } });
      pad.append(h('div.w-np-row', h('div.w-np-art', art), h('div.w-np-t', h('b', m.title), h('span', m.artist || m.player || ''),
        h('div.w-np-btns', btn(sym.prev, 'previous'), btn(m.status === 'Playing' ? sym.pause : sym.play, 'play-pause'), btn(sym.next, 'next')))));
    });
  } },
  photo: { name: 'Photo', cat: 'media', size: 's', build(el) {
    el.classList.add('w-photo');
    let pics = [], i = 0;
    el.addEventListener('dblclick', () => pics[i] && wm.open('preview', { path: pics[i] }));
    every(el, 60_000, async () => {
      if (!pics.length) {
        const places = await api.fs.places().catch(() => null);
        const list = places ? await api.fs.list(places.pictures).catch(() => []) : [];
        pics = list.filter((f) => !f.isDir && IMAGE_EXT.has(f.ext) && f.ext !== 'svg').map((f) => f.path).sort(() => Math.random() - 0.5);
      }
      el.innerHTML = '';
      if (!pics.length) { el.append(h('div.w-pad', label('Photo'), h('div', { style: { opacity: 0.7, fontSize: '12px', marginTop: '10px' } }, 'Add pictures to your Pictures folder.'))); return; }
      i = (i + 1) % pics.length;
      // a small thumbnail from the main process (full photos are many megapixels)
      const src = await api.fs.thumb?.(pics[i], 400).catch(() => null);
      if (src) el.append(h('div.w-photo-in', h('img', { src, draggable: false, decoding: 'async' })));
    });
  } },
  downloads: { name: 'Recent Downloads', cat: 'productivity', size: 'm', build(el) {
    const list = h('div.w-files');
    el.append(h('div.w-pad', label('Recent Downloads'), list));
    every(el, 30_000, async () => {
      const places = await api.fs.places().catch(() => null);
      const files = places ? (await api.fs.list(places.downloads).catch(() => [])).filter((f) => !f.hidden).sort((a, b) => b.mtime - a.mtime).slice(0, 4) : [];
      list.innerHTML = '';
      if (!files.length) list.append(h('div', { style: { opacity: 0.7, fontSize: '12px' } }, 'No downloads yet'));
      for (const f of files) {
        const it = h('div.w-file', h('div.w-file-ic', { html: f.isDir ? folderIcon(f.name) : docIcon(f.ext) }), h('span', f.name));
        it.addEventListener('dblclick', (e) => { e.stopPropagation(); api.fs.open(f.path); });
        list.append(it);
      }
    });
  } },
});

/* ---------------------------------------------- your phone (KDE Connect) */
// shown until a phone is paired: what to do about it
const noPhone = (pad, st) => pad.append(label('Phone'), h('div.w-ph-empty', h('span', { html: PHONE_ICONS.phone }),
  h('small', !st.running ? (st.installed ? 'Turn on Phone in Settings' : 'Install KDE Connect in Settings › Phone') : 'Pair your phone in Settings › Phone')));
const openPhoneSettings = () => wm.open('settings', { pane: 'phone' });
Object.assign(WIDGETS, {
  phone: { name: 'Phone', cat: 'phone', size: 's', build(el) {
    el.classList.add('w-phone');
    const pad = h('div.w-pad');
    el.append(pad);
    el.addEventListener('dblclick', openPhoneSettings);
    const draw = () => {
      const st = phoneState(), d = mainPhone(st);
      pad.innerHTML = '';
      if (!d) return noPhone(pad, st);
      const b = d.reachable ? d.battery : null;
      pad.append(h('div.w-ph-top', h('span.w-ph-ic' + (d.reachable ? '.on' : ''), { html: deviceIcon(d) }), d.reachable && d.signal ? signalBars(d.signal) : null),
        h('div.spacer'),
        h('div.w-big.w-ph-pct', b ? b.percent + '%' : '—'),
        h('div.w-ph-bar', h('i', { style: { width: (b?.percent || 0) + '%', background: b && b.percent <= 20 && !b.charging ? '#ff453a' : '#30d158' } })),
        h('div.w-ph-name', b?.charging ? '⚡︎ ' : '', d.name, h('small', d.reachable ? '' : ' · Not connected')));
    };
    phoneReady().then(draw);
    onPhone(el, draw);
  } },
  phonemedium: { name: 'Phone', cat: 'phone', size: 'm', build(el) {
    el.classList.add('w-phone');
    const pad = h('div.w-pad.w-ph-m');
    el.append(pad);
    el.addEventListener('dblclick', openPhoneSettings);
    let key = '';
    const draw = () => {
      const st = phoneState(), d = mainPhone(st);
      // drawn again only when something shown changed (the media position ticks don't count)
      const k = JSON.stringify(d && [d.name, d.reachable, d.battery, d.signal, d.media && [d.media.title, d.media.artist, d.media.playing, !!d.media.art], d.plugins.length]) + st.running;
      if (k === key) return;
      key = k;
      pad.innerHTML = '';
      if (!d) return noPhone(pad, st);
      const b = d.reachable ? d.battery : null, m = d.reachable ? d.media : null;
      const btn = (icon, title, enabled, fn) => h('button.w-ph-btn', { title, disabled: !enabled, html: icon, onclick: (e) => { e.stopPropagation(); fn(); } });
      const left = h('div.w-ph-left', batteryRing(b, deviceIcon(d)),
        h('b.w-ph-mname', d.name), h('small.w-ph-msub', !d.reachable ? 'Not connected' : b ? `${b.percent}%${b.charging ? ' · Charging' : ''}` : 'Connected'));
      const right = h('div.w-ph-right',
        h('div.w-ph-row', d.reachable && d.signal ? signalBars(d.signal) : h('span'),
          h('div.w-ph-btns', btn(PHONE_ICONS.ring, 'Find My Phone', d.reachable && has(d, 'findmyphone'), () => phoneAct(d, 'ring')),
            btn(PHONE_ICONS.clipboard, 'Send Clipboard', d.reachable && has(d, 'clipboard'), () => phoneAct(d, 'clipboard')))),
        m && (m.title || m.players?.length)
          ? h('div.w-ph-media', h('div.w-ph-art', m.art ? h('img', { src: m.art, draggable: false }) : h('span', { html: sym.music })),
            h('div.w-ph-mt', h('b', m.title || 'Not Playing'), h('small', m.artist || m.player || ''),
              h('div.w-np-btns', btn(sym.prev, 'Previous', true, () => phoneAct(d, 'media', 'Previous')), btn(m.playing ? sym.pause : sym.play, 'Play/Pause', true, () => phoneAct(d, 'media', 'PlayPause')), btn(sym.next, 'Next', true, () => phoneAct(d, 'media', 'Next')))))
          : h('div.w-ph-idle', h('small', d.reachable ? (d.notifications?.length ? `${d.notifications.length} notification${d.notifications.length > 1 ? 's' : ''}` : 'Nothing playing') : 'Open KDE Connect on the phone to connect')));
      pad.append(left, right);
    };
    phoneReady().then(draw);
    onPhone(el, draw);
  } },
  phonenotifs: { name: 'Phone Notifications', cat: 'phone', size: 'm', build(el) {
    el.classList.add('w-phone');
    const list = h('div.w-ph-notifs');
    const head = h('div.w-ph-nhead', label('Phone'), h('small'));
    el.append(h('div.w-pad', head, list));
    el.addEventListener('dblclick', openPhoneSettings);
    const draw = () => {
      const st = phoneState(), d = mainPhone(st);
      list.innerHTML = '';
      head.querySelector('small').textContent = d ? d.name : '';
      if (!d) { list.append(h('small.muted', !st.running ? 'Set up your phone in Settings › Phone' : 'Pair your phone in Settings › Phone')); return; }
      const ns = d.reachable ? d.notifications || [] : [];
      if (!ns.length) { list.append(h('div.w-ph-nempty', h('span', { html: sym.bell }), h('small', d.reachable ? 'No notifications' : 'Not connected'))); return; }
      const max = el.classList.contains('l') ? 6 : 2;
      for (const n of ns.slice(0, max)) {
        list.append(h('div.w-ph-n', n.icon ? h('img', { src: n.icon, draggable: false }) : h('span.w-ph-nic', { html: sym.bell }),
          h('div.w-ph-nt', h('b', n.title || n.app), h('small', n.text)),
          n.dismissable ? h('button.w-ph-x', { title: 'Dismiss', html: sym.close, onclick: (e) => { e.stopPropagation(); phoneAct(d, 'dismiss', n.id); e.currentTarget.parentNode.remove(); } }) : null));
      }
      if (ns.length > max) list.append(h('small.muted.w-ph-more', `${ns.length - max} more`));
    };
    phoneReady().then(draw);
    onPhone(el, draw);
  } },
  // the latest text conversations (Messages): who, what, when; click one to open it
  messagesw: { name: 'Messages', cat: 'phone', size: 'm', build(el) {
    el.classList.add('w-phone');
    const list = h('div.w-msgs');
    el.append(h('div.w-pad', h('div.w-ph-nhead', label('Messages', '#30d158'), h('small')), list));
    const draw = async () => {
      const d = phoneFor(canText);
      if (!d || !phoneState().running) { list.replaceChildren(h('small.muted', 'Set up your phone in Settings › Phone')); return; }
      el.querySelector('.w-ph-nhead small').textContent = d.name;
      await phoneContacts(d);
      const threads = await api.kdc.conversations(d.id).catch(() => []) || [];
      const max = el.classList.contains('l') ? 6 : 3;
      list.replaceChildren(...(threads.length ? threads.slice(0, max).map((t) => {
        const c = t.addresses.length === 1 ? contactFor(d, t.addresses[0]) : null;
        const name = t.addresses.map((a) => displayName(d, a)).join(', ');
        const row = h('div.w-msg' + (isUnread(d, t) ? '.unread' : ''), avatar(c?.name || name, c?.photo, 30, t.addresses.length > 1),
          h('div.w-msg-t', h('div', h('b', name), h('time', shortTime(t.last.date))), h('small', (t.last.type === 2 ? 'You: ' : '') + (t.last.body || 'Attachment'))));
        row.addEventListener('click', (e) => { e.stopPropagation(); wm.activate('messages', { thread: t.thread }); });
        return row;
      }) : [h('small.muted', d.reachable ? 'No conversations yet' : `${d.name} isn’t connected`)]));
    };
    el.addEventListener('dblclick', () => wm.activate('messages'));
    phoneReady().then(draw);
    api.kdc?.onSms?.(() => { if (el.isConnected) draw(); });
    let was = null;
    onPhone(el, () => { const d = phoneFor(canText); const k = d && d.id + d.reachable; if (k !== was) { was = k; draw(); } });
  } },
});
/* ---------------------------------------------- Reminders and Screen Time */
function remindersWidget(el, size) {
  el.classList.add('w-rem');
  const pad = h('div.w-pad');
  el.append(pad);
  el.addEventListener('dblclick', () => wm.activate('reminders', { view: 'today' }));
  const max = size === 's' ? 3 : size === 'm' ? 4 : 10;
  const draw = async () => {
    const R = await import('../data/reminders.js');
    const d = R.loadReminders();
    let items = R.sortItems(d.items.filter(R.SMART.today.test)), title = 'Today', color = R.SMART.today.color;
    // nothing due: what's coming up, else everything open
    if (!items.length) { items = R.sortItems(d.items.filter(R.SMART.scheduled.test)); title = 'Scheduled'; color = R.SMART.scheduled.color; }
    if (!items.length) { items = R.sortItems(d.items.filter(R.SMART.all.test)); title = d.lists[0]?.name || 'Reminders'; color = d.lists[0]?.color || color; }
    const colorOf = (it) => d.lists.find((l) => l.id === it.list)?.color || color;
    const rows = items.slice(0, max).map((it) => h('div.w-rem-item',
      h('button.w-rem-check', { style: { '--c': colorOf(it) }, title: 'Mark as Completed', onmousedown: (e) => e.stopPropagation(),
        onclick: (e) => { e.stopPropagation(); e.currentTarget.classList.add('done'); setTimeout(() => { R.toggleDone(it.id); draw(); }, 350); } }),
      h('div.w-rem-t', h('span', it.title), size !== 's' && it.due ? h('small' + (R.isOverdue(it) ? '.late' : ''), R.dueText(it)) : null)));
    pad.replaceChildren(
      h('div.w-rem-head', h('span.w-rem-title', { style: { color } }, title), h('b', { style: { color } }, items.length)),
      h('div.w-rem-list' + (size === 'm' ? '.two' : ''), ...rows, !items.length ? h('div.w-rem-none', 'No Reminders') : null,
        items.length > max ? h('div.w-rem-more', `+${items.length - max} more`) : null));
  };
  draw();
  const off = bus.on('reminders', () => { if (!el.isConnected) return off(); draw(); });
  every(el, 60_000, draw);   // "Today" moves on at midnight; overdue turns red
}
function screenTimeWidget(el, size) {
  el.classList.add('w-st');
  const pad = h('div.w-pad');
  el.append(pad);
  el.addEventListener('dblclick', () => import('../shell/shell.js').then(({ shell }) => shell.openSettings('screentime')));
  every(el, 60_000, async () => {
    const ST = await import('../data/screentime.js');
    const { appIcon } = await import('../core/icons.js');
    const st = ST.loadScreenTime(), rec = st.days[ST.dayKey()] || { apps: {}, hours: Array(24).fill(0) };
    const ranked = Object.entries(rec.apps).sort((a, b) => b[1] - a[1]);
    const total = ranked.reduce((a, [, s]) => a + s, 0);
    const apps = ranked.slice(0, size === 's' ? 3 : 4).map(([id, s]) => { const a = ST.appFor(id, st.names); return h('div.w-st-app', appIcon(a, 'w-st-ic'), h('span', a.name), h('small', ST.fmtDur(s, true))); });
    const maxH = Math.max(1800, ...rec.hours);
    const chart = size === 's' ? null : h('div.w-st-chart', ...rec.hours.map((s, i) => h('i' + (i === new Date().getHours() ? '.now' : ''), { style: { height: Math.max(s ? 3 : 0, (s / maxH) * 100) + '%' } })));
    pad.replaceChildren(h('div.w-st-head', h('span', 'Screen Time'), h('small', 'Today')), h('div.w-st-total', ST.fmtDur(total)),
      size === 's' ? h('div.w-st-apps', ...apps) : h('div.w-st-row', chart, h('div.w-st-apps', ...apps)),
      ...(!ranked.length ? [h('small.w-st-none', ST.stEnabled() ? 'No apps used yet today' : 'Screen Time is off')] : []));
  });
}
/* --------------------------------------------------------------- temperature */
// Small: the processor's gauge, with the graphics card and the hottest drive under it. Medium: a gauge for each of
// the processor, graphics card, storage and memory. Double-click: Activity Monitor.
function tempWidget(el, size) {
  const pad = h('div.w-pad.w-tp.' + size);
  const head = h('div.w-tp-head', h('span.w-tp-ic', { html: THERMO }), label(size === 's' ? 'Temperature' : 'Temperatures'), h('div.spacer'));
  const extra = h('small.w-tp-extra');
  head.append(extra);
  const body = h('div.w-tp-body');
  pad.append(head, body);
  el.append(pad);
  el.addEventListener('dblclick', () => wm.activate('monitor'));
  const cells = new Map();   // id → its gauge (updated in place, so the arc moves smoothly)
  const cell = (d, px) => {
    let c = cells.get(d.id);
    if (!c) {
      c = { el: h('div.w-tp-cell'), g: h('div.w-tp-gauge'), v: h('b'), n: h('small') };
      c.g.append(h('div.w-tp-svg'), c.v);
      c.el.append(c.g, c.n);
      cells.set(d.id, c);
    }
    c.g.style.width = c.g.style.height = px + 'px';
    c.g.firstChild.innerHTML = gaugeSvg(d, px);
    c.v.textContent = d.asleep ? 'Off' : fmtTemp(d.temp);
    c.v.style.color = d.asleep ? '' : level(d) === 'ok' ? '' : COLOR[level(d)];
    c.n.textContent = SHORT[d.kind] || d.name;
    c.el.title = describePart(d);
    return c.el;
  };
  let empty = false;
  const draw = async () => {
    const r = await readTemps();
    const parts = mainParts(r);
    if (!parts.length) {
      if (!empty) body.replaceChildren(h('div.w-tp-none', r ? 'No temperature sensors found' : 'Temperatures aren’t available'));
      empty = true; return;
    }
    empty = false;
    if (size === 's') {
      const [main, ...rest] = parts;
      const big = cell(main, 94);
      big.classList.add('big');
      const chips = rest.slice(0, 2).map((d) => h('span.w-tp-chip', { title: describePart(d) }, h('i', { style: { background: d.asleep ? 'rgba(128,128,128,.5)' : COLOR[level(d)] } }), SHORT[d.kind], h('b', d.asleep ? 'Off' : fmtTemp(d.temp))));
      body.replaceChildren(big, h('div.w-tp-chips', ...chips));
    } else {
      body.replaceChildren(h('div.w-tp-row', ...parts.slice(0, 4).map((d) => cell(d, 64))));
    }
    // the fans, when the computer reports them (medium only: there's room)
    const fan = size === 'm' && r.fans.find((f) => f.rpm > 0 || f.percent > 0);
    extra.textContent = fan ? (fan.rpm != null ? `Fan ${Math.round(fan.rpm)} rpm` : `Fan ${fan.percent}%`) : '';
  };
  every(el, 3000, draw);
  // the unit changed (here or anywhere else): show it now
  const off = store.on('change:tempUnit', () => { if (!el.isConnected) return off?.(); draw(); });
}

Object.assign(WIDGETS, {
  temperature: { name: 'Temperature', cat: 'system', size: 's', menu: unitItems, build: (el) => tempWidget(el, 's') },
  temperaturem: { name: 'Temperatures', cat: 'system', size: 'm', menu: unitItems, build: (el) => tempWidget(el, 'm') },
  reminders: { name: 'Reminders', cat: 'productivity', size: 's', build: (el) => remindersWidget(el, 's') },
  remindersm: { name: 'Reminders', cat: 'productivity', size: 'm', build: (el) => remindersWidget(el, 'm') },
  remindersl: { name: 'Reminders', cat: 'productivity', size: 'l', hidden: true, build: (el) => remindersWidget(el, 'l') },
  screentime: { name: 'Screen Time', cat: 'system', size: 's', build: (el) => screenTimeWidget(el, 's') },
  screentimem: { name: 'Screen Time', cat: 'system', size: 'm', build: (el) => screenTimeWidget(el, 'm') },
});
// Home Assistant (hawidgets.js): Home Controls, Home Sensors
Object.assign(WIDGETS, HA_WIDGETS);
WIDGETS.messageswl = { ...WIDGETS.messagesw, size: 'l', hidden: true };
WIDGETS.phonenotifsl = { ...WIDGETS.phonenotifs, size: 'l', hidden: true };

function podsWidget(el, size) {
  const pad = h('div.w-pad.w-pods.w-pods-' + size);
  el.append(pad);
  el.addEventListener('dblclick', () => import('../shell/shell.js').then((m) => m.shell.openSettings('airpods')));
  let key = '';
  const draw = () => {
    const p = mainPods(), parts = podParts(p);
    const k = JSON.stringify(p && [p.name, p.look, parts, p.mode, p.connected]);
    if (k === key) return;
    key = k;
    pad.replaceChildren();
    if (!p) {
      pad.append(label('AirPods'), h('div.w-pods-none', h('span', { html: POD_ICONS.pro }), h('small', 'Not Connected')));
      return;
    }
    const m = MODES.find((x) => x.v === p.mode);
    if (size === 's') {
      // the AirPods together (the emptier one) and the case, like the iPhone's Batteries widget
      const buds = parts.filter((x) => x.key !== 'case'), cs = parts.find((x) => x.key === 'case');
      const pair = buds.length ? { key: buds.length > 1 ? 'pair' : buds[0].key, level: podLevel(p), charging: buds.every((x) => x.charging) } : null;
      pad.append(h('div.w-pods-name', p.name),
        h('div.w-pods-rings', ...(pair ? [h('div.w-pods-item', podRing({ ...p }, pair.key === 'pair' ? { ...pair, key: 'single' } : pair, 56), h('b', pair.level + '%'))] : []),
          ...(cs ? [h('div.w-pods-item', podRing(p, cs, 56), h('b', cs.level + '%'))] : [])),
        ...(parts.length ? [] : [h('small.w-pods-wait', 'Connected')]));
    } else {
      pad.append(h('div.w-pods-top', h('div.w-pods-name', p.name), ...(m ? [h('div.w-pods-mode', h('span', { html: m.icon }), m.name)] : [])),
        h('div.w-pods-rings', ...parts.map((x) => h('div.w-pods-item', podRing(p, x, 60), h('b', x.level + '%'), h('small', x.key === 'single' ? '' : x.key === 'case' ? 'Case' : x.key === 'left' ? 'Left' : 'Right')))),
        ...(parts.length ? [] : [h('small.w-pods-wait', 'Connected')]));
    }
  };
  onPods(el, draw);
  draw();
}

export const CATEGORIES = [['all', 'All Widgets'], ['clock', 'Clock & Calendar'], ['weather', 'Weather'], ['system', 'System'], ['productivity', 'Productivity'], ['media', 'Media'], ['phone', 'Phone'], ['home', 'Home'], ['addons', 'Addons'], ['mine', 'My Widgets']];
export const SIZE_PX = { s: [164, 164], m: [340, 164], l: [340, 340] };
// Widgets that are one widget at two sizes: the gallery shows the small one; right-click › Size switches
export const SIZE_GROUPS = [{ s: 'battery', m: 'batteries' }, { s: 'airpods', m: 'airpodsm' }, { s: 'weather', m: 'forecast' }, { s: 'clock', m: 'worldclock' }, { s: 'calendar', m: 'upcoming' }, { s: 'system', m: 'activity' }, { s: 'phone', m: 'phonemedium' }, { m: 'phonenotifs', l: 'phonenotifsl' }, { m: 'messagesw', l: 'messageswl' }, { s: 'reminders', m: 'remindersm', l: 'remindersl' }, { s: 'screentime', m: 'screentimem' }, { s: 'temperature', m: 'temperaturem' }, ...HA_SIZE_GROUPS];
export const sizeGroup = (type) => SIZE_GROUPS.find((g) => g.s === type || g.m === type || g.l === type);
/** A widget the galleries leave out: the bigger size of one shown at its smallest (or a hidden one). */
export const isOtherSize = (type) => { const g = sizeGroup(type); return !!WIDGETS[type]?.hidden || (!!g && type !== (g.s || g.m)); };
/** Right-click › Size items for a widget of this type (none when it comes in one size). setType(newType) switches. */
export function sizeItems(type, setType) {
  const g = sizeGroup(type);
  if (!g) return [];
  return [{ header: 'Size' }, ...[['s', 'Small'], ['m', 'Medium'], ['l', 'Large']].filter(([k]) => g[k]).map(([k, l]) => ({ label: l, checked: g[k] === type, action: () => { if (g[k] !== type) setType(g[k]); } })), '-'];
}

/** A widget's own right-click items (before Remove…), ending in a separator; none for most widgets. */
/** A widget's own right-click items. key: this copy of it ('desk:<id>', 'nc:<n>'), for widgets with settings of their own. */
export function widgetItems(type, key) {
  const items = WIDGETS[type]?.menu?.(key) || [];
  return items.length ? [...items, '-'] : [];
}
/** A widget's definition: built-in, or a custom one ("custom:<id>"). */
export function widgetDef(type) {
  if (typeof type === 'string' && type.startsWith('custom:')) {
    const spec = customWidgets()[type.slice(7)];
    return spec ? { name: spec.name, cat: 'mine', size: spec.size, custom: spec } : null;
  }
  return WIDGETS[type] || null;
}
export function buildWidget(type, key) {
  const def = widgetDef(type);
  const el = h('div.widget.glass.sheen.' + (def?.size || 's'));
  if (def?.custom) renderCustom(el, def.custom);
  else def?.build(el, key);
  return el;
}
