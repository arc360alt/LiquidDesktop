// Settings › AirPods (in the sidebar while you have some): like the Mac's page for them — their batteries, the
// listening modes, what pressing and holding does, Conversation Awareness, Personalized Volume, ear detection, the
// microphone — and what the desktop does for them (pause when one comes out, the card when they connect…).
// Their own settings are stored in them (main/connectivity/airpods.js sends each change), so they follow them to your phone.
import { h } from '../../core/util.js';
import { store } from '../../core/store.js';
import { api } from '../../core/sys.js';
import { podsList, mainPods, onPods, podIcon, podParts, podModes, setPod, setting, isOn, podRing, MODES } from '../../devices/airpods.js';
import { menubarOrder, withItem } from '../../shell/menubaritems.js';

const sel = { address: null };

export function airpodsPane(ctx) {
  const { row, toggle, prompt, confirmDialog } = ctx;
  const root = h('div.pods-pane');

  // a setting stored in the AirPods: on (1) / off (2)
  const podToggle = (p, key, after) => h('label.toggle', h('input', { type: 'checkbox', checked: isOn(p, key) || setting(p, key) == null, disabled: !live(p),
    onchange: (e) => { setPod(p, key, e.target.checked ? 1 : 2); after?.(e.target.checked); } }), h('span'));
  const podSeg = (p, key, opts, fallback) => h('div.segmented', ...opts.map(([v, l]) => h('button' + ((setting(p, key) ?? fallback) === v ? '.on' : ''), { disabled: !live(p), onclick: () => setPod(p, key, v) }, l)));
  const podSelect = (p, key, opts, fallback) => h('select.field.square', { disabled: !live(p), style: { height: '26px', minWidth: '150px' }, onchange: (e) => setPod(p, key, +e.target.value) },
    ...opts.map(([v, l]) => h('option', { value: v, selected: (setting(p, key) ?? fallback) === v }, l)));
  const live = (p) => p.connected && p.link === 'open';

  function hero(p) {
    const parts = podParts(p);
    return h('div.pods-hero',
      h('div.pods-hero-art', { html: podIcon(p) }),
      h('h2', p.name),
      h('p.muted', p.connected ? (p.link === 'open' || parts.length ? p.model : p.link === 'connecting' ? `${p.model} · Connecting to its settings…` : `${p.model} · Only the battery can be read (see below)`) : `${p.model} · Not connected`),
      parts.length ? h('div.pods-hero-batts', ...parts.map((x) => h('div.pods-hero-batt', podRing(p, x, 54), h('b', x.level + '%'),
        h('small', x.key === 'single' ? (x.charging ? 'Charging' : '') : (x.key === 'case' ? 'Case' : x.key === 'left' ? 'Left' : 'Right') + (x.charging ? ' · Charging' : ''))))) : null);
  }

  function pressHold(p) {
    // which modes pressing and holding a stem goes through (at least two)
    const mask = setting(p, 'cycle') ?? 0x06;
    const bits = [[0x02, 'Noise Cancellation'], [0x08, 'Adaptive'], [0x04, 'Transparency'], [0x01, 'Off']].filter(([b]) => b !== 0x08 || p.caps.adaptive);
    return bits.map(([b, label]) => row(label, h('label.toggle', h('input', { type: 'checkbox', checked: !!(mask & b), disabled: !live(p), onchange: (e) => {
      const next = e.target.checked ? mask | b : mask & ~b;
      if (bits.filter(([x]) => next & x).length < 2) { e.target.checked = !e.target.checked; return; }   // two at least
      setPod(p, 'cycle', next);
      if (b === 0x01) setPod(p, 'allowOff', e.target.checked ? 1 : 2);   // (Off is only offered when it's allowed)
    } }), h('span'))));
  }

  function body(p) {
    const modes = podModes(p);
    const out = [hero(p)];
    if (p.connected && p.link !== 'open') out.push(h('div.group', row(h('span.muted', p.link === 'connecting'
      ? 'Connecting to their settings…'
      : 'LiquidDesktop couldn’t open the AirPods’ settings channel, so only the battery BlueZ reports is shown. Another app (LibrePods, for example) may be using it, or Python lacks Bluetooth support. It’s tried again every minute.'), null)));
    if (modes.length) {
      out.push(h('div.group-title', 'Noise Control'),
        h('div.group',
          row('Listening mode', h('div.segmented.pods-modes', ...modes.map((m) => h('button' + (p.mode === m.v ? '.on' : ''), { disabled: !live(p), onclick: () => setPod(p, 'mode', m.v) }, h('span', { html: m.icon }), m.short)))),
          ...(p.caps.adaptive ? [row('Adaptive Audio', (() => {
            const s = h('input.slider', { type: 'range', min: 0, max: 100, value: setting(p, 'adaptiveLevel') ?? 50, disabled: !live(p) });
            const paint = () => s.style.setProperty('--v', s.value + '%');
            s.addEventListener('input', paint); s.addEventListener('change', () => setPod(p, 'adaptiveLevel', +s.value)); paint();
            return h('div.pods-range', h('small', 'More noise'), s, h('small', 'Less noise'));
          })(), 'In Adaptive mode: how much of the noise around you is let through.')] : []),
          ...(p.caps.oneBud ? [row('Noise Cancellation with one AirPod', podToggle(p, 'oneBud'), 'Keep noise control on when only one AirPod is in.')] : [])),
        h('div.group-title', 'Press and Hold AirPods'),
        h('div.group', row(h('span.muted', 'Pressing and holding the stem cycles through these:'), null), ...pressHold(p)));
    }
    if (p.caps.case || p.look === 'pro' || p.look === 'buds') {
      out.push(h('div.group-title', 'Controls'),
        h('div.group',
          row('Press speed', podSelect(p, 'pressSpeed', [[0, 'Default'], [1, 'Slower'], [2, 'Slowest']], 0), 'How quickly you have to press twice or three times.'),
          row('Press and hold duration', podSelect(p, 'holdDuration', [[0, 'Default'], [1, 'Shorter'], [2, 'Shortest']], 0)),
          ...(p.caps.swipe ? [row('Volume control', podToggle(p, 'swipe'), 'Swipe up or down on a stem to change the volume.'),
            row('Volume swipe length', podSelect(p, 'swipeInterval', [[0, 'Default'], [1, 'Longer'], [2, 'Longest']], 0))] : [])));
    }
    if (p.caps.adaptive) {
      out.push(h('div.group-title', 'Audio'),
        h('div.group',
          row('Conversation Awareness', podToggle(p, 'conversation'), 'When you start talking, Transparency comes on and the music goes down; when you stop, it goes back up.'),
          row('Lower the music while you talk', toggle('podsDuck'), 'The volume this computer plays at — the part a Mac or iPhone does for Conversation Awareness.'),
          row('Personalized Volume', podToggle(p, 'personalVolume'), 'Adjusts the volume to what’s around you and how you listen.')));
    }
    out.push(h('div.group-title', 'This Computer'),
      h('div.group',
        ...(p.caps.ear ? [row('Automatic Ear Detection', podToggle(p, 'earDetection'), 'Sound goes to the AirPods when they’re in your ears.'),
          row('Pause when you take one out', toggle('podsPauseOnRemove'), 'Pauses the music or video that’s playing.'),
          row('Play again when it’s back in', toggle('podsResume'))] : []),
        row('Show battery when they connect', toggle('podsHud'), 'A card at the top of the screen with each AirPod’s and the case’s battery.'),
        row('Low battery alerts', toggle('podsLowBattery'), 'At 20% and 10%.'),
        row('Show in the menu bar', (() => {
          const on = menubarOrder().includes('airpods');
          return h('label.toggle', h('input', { type: 'checkbox', checked: on, onchange: (e) => {
            const l = menubarOrder();
            store.set('menubarItems', e.target.checked ? withItem(l, 'airpods') : l.filter((x) => x !== 'airpods'));
          } }), h('span'));
        })(), 'While they’re connected.'),
        row('Battery in the menu bar', toggle('podsMenubarPct'))));
    out.push(h('div.group-title', 'More'),
      h('div.group',
        row('Name', h('button.btn', { disabled: !live(p), onclick: async () => {
          const n = await prompt('Rename your AirPods', p.name, { ok: 'Rename' });
          if (n && n.trim() && n.trim() !== p.name) setPod(p, 'name', n.trim());
        } }, p.name)),
        ...(p.caps.case || p.look === 'pro' ? [row('Microphone', podSelect(p, 'mic', [[0, 'Automatic'], [2, 'Always Left AirPod'], [1, 'Always Right AirPod']], 0))] : []),
        ...(p.caps.case && p.look !== 'beats' ? [row('Charging case sounds', podToggle(p, 'caseTone'), 'The case chimes when it starts charging and when Find My plays a sound.')] : []),
        row('Connect automatically', podToggle(p, 'autoConnect'), 'Connect to this computer when you put them in.')),
      h('div.group-title', 'About'),
      h('div.group',
        row('Model', h('span.muted', p.model)),
        ...(p.info?.modelNumber ? [row('Model number', h('span.muted', p.info.modelNumber))] : []),
        ...(p.info?.serial ? [row('Serial number', h('span.muted.selectable', p.info.serial))] : []),
        ...(p.info?.firmware ? [row('Firmware', h('span.muted', p.info.firmware))] : []),
        row('Bluetooth address', h('span.muted', p.address))),
      h('div.pods-actions',
        h('button.btn', { onclick: () => api.pods.connect(p.address, !p.connected) }, p.connected ? 'Disconnect' : 'Connect'),
        h('button.btn.danger', { onclick: async () => {
          if (!(await confirmDialog(`Forget “${p.name}”?`, 'They’ll need to be paired with this computer again before they can connect.', 'Forget Device', { danger: true }))) return;
          await api.bt.forget(p.path).catch(() => {});
        } }, 'Forget This Device…')));
    return out;
  }

  let key = '';
  function draw() {
    const all = podsList();
    const p = all.find((x) => x.address === sel.address) || mainPods() || all[0];
    // (a battery percentage changing doesn't redraw what you're using: only the batteries)
    const k = JSON.stringify(p && { ...p, battery: null, bluezBattery: null, speaking: null, ears: null });
    if (k === key && root.childElementCount) { root.querySelector('.pods-hero')?.replaceWith(hero(p)); return; }
    key = k;
    if (!p) {
      root.replaceChildren(h('div.pods-hero', h('div.pods-hero-art', { html: podIcon(null) }), h('h2', 'AirPods'),
        h('p.muted', 'Connect your AirPods or Beats in Bluetooth settings: open the case near the computer and hold the button on the back until the light flashes white.')),
      h('div.pods-actions', h('button.btn.primary', { onclick: () => import('../../shell/shell.js').then((m) => m.shell.openSettings('bluetooth')) }, 'Bluetooth Settings…')));
      return;
    }
    sel.address = p.address;
    const pick = all.length > 1 ? h('div.segmented.pods-pick', ...all.map((x) => h('button' + (x.address === p.address ? '.on' : ''), { onclick: () => { sel.address = x.address; key = ''; draw(); } }, x.name))) : null;
    root.replaceChildren(...[pick, ...body(p)].filter(Boolean));
  }
  draw();
  onPods(root, draw);
  return [root];
}
