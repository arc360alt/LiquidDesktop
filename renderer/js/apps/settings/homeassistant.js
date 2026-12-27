// Settings › Home Assistant: connect to your Home Assistant (its address and a long-lived access token), see what
// it has, and put its controls where you want them. The connection lives in main/connectivity/homeassistant.js; the widgets,
// Control Center controls and menu bar items are hawidgets.js.
import { h } from '../../core/util.js';
import { api } from '../../core/sys.js';
import { store } from '../../core/store.js';
import { haWatch, haStart, haStatus, haAll, domainOf, controllable, numeric } from '../../devices/homeassistant.js';

let watching = false;

export async function homeAssistantPane({ row, hero, rerender, confirmDialog }) {
  const out = [hero('homeassistant', 'Home Assistant', 'Control your lights, switches and other devices, and see your sensors, from the menu bar, Control Center and desktop widgets.')];
  if (!api.ha) { out.push(h('div.group', row('Home Assistant', h('span.muted', 'Only in the LiquidDesktop app or session')))); return out; }
  await haStart();
  // redraw this pane as the connection changes (once per Settings window)
  if (!watching) { watching = true; let last = ''; haWatch(() => { const k = JSON.stringify([haStatus().state, haStatus().error]); if (k !== last) { last = k; rerender(); } }); }
  const st = await api.ha.status().catch(() => haStatus());

  const url = h('input.field', { value: st.url || '', placeholder: 'http://homeassistant.local:8123', spellcheck: false, style: { width: '260px' } });
  const token = h('input.field', { type: 'password', placeholder: st.configured ? 'Saved — paste a new one to replace it' : 'Paste your access token', spellcheck: false, style: { width: '260px' } });
  const msg = h('small.muted.ha-set-msg');
  const connect = h('button.btn.primary', { onclick: async () => {
    if (!url.value.trim()) { msg.textContent = 'Enter your Home Assistant’s address first.'; return; }
    if (!token.value.trim() && !st.configured) { msg.textContent = 'Paste an access token too (see below how to make one).'; return; }
    connect.disabled = true; msg.textContent = 'Connecting…';
    try {
      const t = await api.ha.test({ url: url.value, token: token.value.trim() || undefined });
      await api.ha.configure({ url: url.value, token: token.value.trim() || undefined, on: true });
      msg.textContent = `Connected to Home Assistant ${t.version || ''}`.trim();
      token.value = '';
    } catch (e) { msg.textContent = e.message; }
    connect.disabled = false;
  } }, st.configured ? 'Save & Reconnect' : 'Connect');

  const STATE = { connected: 'Connected', connecting: 'Connecting…', error: 'Can’t connect', off: st.configured ? 'Turned off' : 'Not set up' };
  const dot = h('i.ha-dot.' + (st.state || 'off'));
  out.push(h('div.group-title', 'Connection'),
    h('div.group',
      row('Status', h('span.ha-set-state', dot, STATE[st.state] || st.state, st.version ? h('small.muted', ` · Home Assistant ${st.version}`) : null), st.state === 'error' ? st.error : st.state === 'connected' ? `${st.count} entities` : null),
      row('Address', url, 'Where you open Home Assistant in a browser, e.g. http://homeassistant.local:8123 or http://192.168.1.20:8123'),
      row('Access token', token, 'In Home Assistant: your profile (bottom left) › Security › Long-lived access tokens › Create token. It’s stored only on this computer, encrypted when the system keyring allows.'),
      h('div.row', h('div.label', msg), h('div', { style: { display: 'flex', gap: '8px' } },
        st.configured ? h('button.btn', { onclick: () => api.ha.configure({ on: !st.on }).then(rerender) }, st.on ? 'Turn Off' : 'Turn On') : null,
        st.configured ? h('button.btn', { onclick: async () => { if (await confirmDialog('Forget this Home Assistant?', 'Its address and access token are removed from this computer. Your widgets keep their choices.', 'Forget')) { await api.ha.configure({ url: '' }); rerender(); } } }, 'Forget') : null,
        connect))));

  if (st.state === 'connected') {
    const all = haAll(), by = (f) => all.filter(f).length;
    const n = (d) => by((e) => domainOf(e.entity_id) === d);
    out.push(h('div.group-title', 'What Home Assistant Has'),
      h('div.group',
        row('Lights', h('span.muted', String(n('light')))),
        row('Switches & plugs', h('span.muted', String(n('switch') + n('input_boolean')))),
        row('Other controls', h('span.muted', String(by(controllable) - n('light') - n('switch') - n('input_boolean'))), 'Fans, covers, locks, scenes, scripts…'),
        row('Sensors with readings', h('span.muted', String(by(numeric))), 'Shown as gauges')));
  }

  // where its controls go
  const shown = () => { try { return store.get('menubarItems') || null; } catch { return null; } };
  const inBar = (shown() || []).some((x) => String(x).split('#')[0] === 'homeassistant');
  out.push(h('div.group-title', 'Show Home Assistant'),
    h('div.group',
      row('Menu bar', inBar ? h('span.muted', 'Added') : h('button.btn', { onclick: async () => {
        const { menubarOrder, withItem } = await import('../../shell/menubaritems.js');
        store.set('menubarItems', withItem(menubarOrder(), 'homeassistant')); rerender();
      } }, 'Add to Menu Bar'), 'Its menu switches your devices. Add Home Sensor items (Edit Menu Bar) to show readings in the bar.'),
      row('Control Center', h('span.muted', 'Edit Controls › Add'), 'Home Device (a switch or light; wide for a brightness slider) and Home Sensor (a gauge).'),
      row('Desktop & Notification Center', h('span.muted', 'Edit Widgets › Home'), 'Home Controls and Home Sensors. Right-click one › Choose Devices… to pick what it shows.')));
  return out;
}
