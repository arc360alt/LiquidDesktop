# Writing LiquidDesktop Addons

An addon is one file, `name.ldaddon`: a JSON object with its details and its JavaScript code. Install it from a file
with **Addons › Installed › Install from File…**, then publish it with **Addons › Developer**.

## Building one: `tools/ldaddon.py`

Write your addon as a normal JavaScript file. The tool asks for its details and writes the `.ldaddon` file for you.
You don't need to write JSON by hand or turn your code into one long line.

```sh
python3 tools/ldaddon.py build my-addon.js     # first time: asks for its details, writes my-addon.ldaddon
python3 tools/ldaddon.py build my-addon.js     # after you change the code: rebuilds, no questions
python3 tools/ldaddon.py update my-addon.js    # a new version: asks how much to raise it (or: update my-addon.js minor)
python3 tools/ldaddon.py edit my-addon.js      # change its name, permissions, addresses…
python3 tools/ldaddon.py unpack old.ldaddon    # an existing .ldaddon → old.js + old.addon.json
python3 tools/ldaddon.py check my-addon.ldaddon
```

**The details file:** your answers are saved in `my-addon.addon.json` next to the code. Keep it with your code and
commit it if you use git. The tool reads it on every build. You can also edit it by hand; `"icon"` can be the path
of an `.svg` file next to it.

**Checks on every build:**
- It applies the same rules as the desktop and the store: id, version, permissions, addresses and the 2 MB limit.
- It suggests permissions from the `ld.*` calls in your code.
- It warns when your code uses a call it has no permission for, or an address that isn't listed.
- It runs the store's scanner, so you see its warnings before uploading.

**Publishing an update:**
1. Run `update`.
2. In Addons › Developer, choose the new `.ldaddon` and Publish.

The same id with a higher version replaces the old one for everyone. Leave the title and description empty to keep
the store page as it is. Python 3.8+, nothing to install.

## The file format

What the tool writes:

```json
{
  "id": "com.example.cpu-meter",
  "name": "CPU Meter",
  "version": "1.0",
  "author": "you",
  "description": "Processor use in the menu bar and on the desktop.",
  "icon": "<svg viewBox='0 0 24 24'>…</svg>",
  "permissions": ["system", "ui"],
  "network": [],
  "code": "…your JavaScript…"
}
```

- **id**: 3–64 lowercase letters, digits, dots or dashes. Unique in the store, and only you can publish new versions.
- **version**: `1.0`, `1.2.3`… Each upload needs a higher number.
- **icon** (optional): an SVG, shown as a picture (scripts in it never run).
- **The whole file is at most 2 MB.**

## Permissions

An addon can only do what it asks for, and people see the list before installing.

| Permission | Gives |
|---|---|
| *(none)* | `ld.storage`, `ld.log`, `ld.on`, `ld.open` |
| `system` | `ld.system.info()`, `stats()`, `battery()`, `sensors()` |
| `weather` | `ld.weather.forecast(lat, lon)`, `ld.weather.find(name)` (Open-Meteo, fetched by LiquidDesktop) |
| `notifications` | `ld.notify(title, body)` |
| `settings` | `ld.settings.get(key)`, `ld.settings.set(key, value)` — LiquidDesktop's own settings only. They're put back when the addon is removed |
| `files` | `ld.files.list(dir)`, `ld.files.read(file)` — read only, inside the home folder, no hidden files, at most 1 MB |
| `clipboard` | `ld.clipboard.read()` |
| `ui` | `ld.menubar.set(…)`, `ld.widget.set(…)` |
| `network` | `ld.net.fetch(url, opts)`, `ld.net.connect(wsUrl)` — **only** to the addresses in `"network"` |

`files` or `clipboard` together with `network` gets a serious warning, because it could send someone's data away.
Use the built-in functions instead of your own server wherever you can.

## Where the code runs

Each addon runs on its own in a sandbox (a Web Worker in a hidden, locked-down window). There's no DOM, no Node.js
and no direct network: `fetch`, `XMLHttpRequest`, `WebSocket` and `importScripts` don't exist. The top level of the
code can use `await`.

- **Limits:** an addon that doesn't respond for 6 seconds (a loop that never yields) is stopped. So is one that sends
  hundreds of requests a second. Calls are limited to 120 per 10 seconds. Three strikes and it's turned off.
- **Scanning:** before installing, the code is scanned. `eval`, `new Function`, obfuscation, long encoded strings,
  attempts at `require` or `process`, and direct network calls are flagged. In the store, uploads with serious
  findings wait for review. Write plain, readable code.

## The `ld` API (every call returns a Promise)

```js
// storage: your addon's own data (at most 1 MB, JSON)
const data = await ld.storage.get();            // {} the first time
await ld.storage.set({ count: 1 });

// system (permission "system")
await ld.system.stats();     // { cpuPercent, load: [1, 5, 15 min], memUsed, memTotal }
await ld.system.battery();   // { present, percent, charging, … } or null
await ld.system.sensors();   // { cpu, gpu, devices: [{ kind, name, temp }], fans }
await ld.system.info();      // { os, cpu, cores, memory, uptime }

// weather (permission "weather")
const [place] = await ld.weather.find('Chicago');            // [{ name, region, lat, lon }]
const w = await ld.weather.forecast(place.lat, place.lon);   // Open-Meteo's answer: current, hourly, daily

// the menu bar and a desktop widget (permission "ui"); plain text only
ld.menubar.set({ text: '42%', tooltip: 'Processor', menu: [{ id: 'refresh', label: 'Refresh' }, '-', { id: 'about', label: 'About' }] });
ld.widget.set({ title: 'CPU', big: '42%', gauge: { value: 42, max: 100, label: 'in use' },
                rows: [['Memory', '7.1 GB']], text: 'optional text', buttons: [{ id: 'reset', label: 'Reset' }], size: 's' /* or 'm' */ });
ld.menubar.clear(); ld.widget.clear();

// events
ld.on('menu:select', ({ id }) => {});       // a menu item was chosen
ld.on('menubar:click', () => {});           // the item was clicked (when it has no menu)
ld.on('widget:click', () => {});
ld.on('widget:button', ({ id }) => {});

// the rest
await ld.notify('Title', 'Body');                       // "notifications"
await ld.settings.get('dockSize');                      // "settings"
await ld.files.read('~/notes.txt');                     // "files"
await ld.open('https://example.com');                   // opens the browser (at most once every 5 s)
const r = await ld.net.fetch('https://api.example.com/v1/data');   // "network" + listed address
r.status; r.text; r.json();
const s = await ld.net.connect('wss://api.example.com/live');      // s.onmessage = (m) => m.data; s.send('…'); s.close()
console.log('shows in Addons › Installed › Log');
```

Timers (`setInterval`, `setTimeout` with a function) work normally. Keep intervals reasonable (a few seconds).

## Example

`docs/example-cpu-meter.ldaddon` shows processor use in the menu bar and on a widget.
