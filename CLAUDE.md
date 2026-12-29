# LiquidDesktop

A Linux desktop environment that looks and behaves like macOS 26 (Tahoe) with Liquid Glass, written in JavaScript
on Electron. It runs either as a test window on any desktop, or as a real Wayland session: its own compositor
(`compositor/`, C on wlroots + SceneFX) draws the screen, and Electron's main process is the window manager. MIT licensed. Version and scripts are in `package.json`. User docs are in `README.md`.

No build step, bundler, TypeScript, framework or linter for the JavaScript: the code that runs is the code in the
repo. The one compiled part is the compositor (`compositor/`, meson; `tools/build-compositor.sh`).
- **Main process** (`main/`): CommonJS (`require`).
- **Web UI** (`renderer/`): native ES modules with explicit `.js` extensions on every import.
- **Dependencies**: deliberately tiny (`dbus-next`, xterm, the Inter font). Don't add npm packages unless
  there's no reasonable alternative; system tools (nmcli, wpctl, bluetoothctl, upower, playerctl…) are called
  instead, and Python 3 is used where Node can't do something (PTYs, Bluetooth sockets).

## Running and testing

```sh
npm install
npm start              # the whole desktop in one window (layer "full")
npm run dev            # same, with DevTools
npm run nested         # a real session in a window (on Wayland or X11): the compositor, window manager and layers
npm run test:wayland   # the whole session headless, with screenshots (tools/wl-test.sh; --app, --open, --dual)
```

There are no unit tests. Check changes by running the app, mostly offscreen with the screenshot harness:

```sh
SHOT_PROFILE=$(mktemp -d) env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron tools/shot.js <outdir> steps.json
```

How `tools/shot.js` works:
- **Steps** are `[{ "js": "...", "wait": ms, "shot": "name" }, { "reload": true }]`, run in the page. See
  `tools/site-shots.json` for real examples.
- **Skipping the Setup Assistant**: a fresh profile starts there. The first step should set `setupDone`,
  `welcomed`, `lastUpdateCheck` and `softwareNoticeOff` in the store, then `{ "reload": true }`.
- **Reaching modules**: step code imports them by path from `renderer/index.html`, e.g.
  `await import('./js/core/store.js')`, `import('./js/wm/wm.js')` (then `wm.open('settings', { pane: 'airpods' })`),
  `import('./js/shell/shell.js')` (then `shell.toggleControlCenter()`).
- **Its own module list**: it registers main-process modules itself. A new `main/` module that the UI calls must
  be added to `main/main.js` **and** to `tools/shot.js`, or the harness won't have it.
- **Errors**: it prints page console lines that contain "error".

Pretend hardware, for features the machine doesn't have:
- `LIQUID_FAKE_AIRPODS=1` gives a simulated AirPods Pro 3.
- `LIQUID_FAKE_MONITORS` gives several monitors.
- `tools/fake-phone.sh` starts a fake KDE Connect phone.
- `tools/fake-bin/` holds stand-ins for system commands.

Other useful flags: `LIQUID_SOFTWARE_RENDERING=1` (no GPU: solid glass), `LIQUID_DEBUG`, `LIQUID_WM_DEBUG`.
`LIQUID_FAKE_MONITORS` works in the session too: the compositor makes the monitors (headless outputs, or windows
when nested).

Syntax-check renderer modules with `node --check` on a copy renamed to `.mjs`, and main ones with `node --check` directly.

## How it fits together

**Layers.** One web app (`renderer/index.html`) is loaded several times with `?layer=`:
- `full`: everything in one window (`npm start`).
- `desktop`: wallpaper, widgets, icons; the bottom of a session.
- `shell`: menu bar, Dock, popovers, transparent and on top. One per monitor; extra monitors get
  `?secondary=1` and run only a menu bar.
- `app`: one built-in app in its own real window.

Native Linux apps get a title bar from `renderer/frame.html`. `renderer/js/core/layer.js` says which layer you're
in. Code that must run once per session (alerts, AirPods actions…) runs in the main screen's shell or in `full`,
never in every layer: see the `isMain` pattern in `renderer/js/addons/addonsui.js` and the boot functions in
`renderer/js/main.js`.

**The session.** `session/liquid-desktop-session` starts `liquid-compositor`, which starts LiquidDesktop inside it
(`session/liquid-desktop-session-inner`, restarted after a crash). The compositor does the mechanics (drawing,
input, outputs, Xwayland, Waydroid's windows in `compositor/android.c`, where Wayland apps publish their menus in `compositor/appmenu.c`); every decision stays in
`main/session/wm.js`. They talk over `$LIQUID_WM_SOCKET`: one text command per line out (text as hex), JSON lines
back (`{ev}` events, `{re: seq}` replies). `compositor/ipc.c` lists the commands; `main/session/compositor.js` is the
connection, shared with displays, input devices, idle, the clipboard, screenshots (`compositor.get()`). Our own
Electron windows are recognised by a title token (`wm.keyOf(bw)`), and their coordinates are logical (Electron
DIPs = layout coordinates). Tools use the read-only `$LIQUID_TOOL_SOCKET` (`tools/wlshot.js`): a new connection
to the WM socket would take over from LiquidDesktop.

Testing the session: `tools/wl-test.sh` runs it headless and screenshots it; `LIQUID_COMPOSITOR=` picks a
compositor build, `LIQUID_SKIP_SETUP=1` / `LIQUID_TEST_OPEN=settings,files` skip the Setup Assistant and open
apps. In a test session the tools socket also takes `testclick X Y 1|0|2` (down, up, move: send move, down, up),
`testgesture swipe|pinch FINGERS DX DY SCALE STEPS` and `nightshift K`. The compositor's own log is `~/.cache/liquid-desktop/compositor.log` (`--debug` or `LIQUID_WM_DEBUG`).
Electron windows of ours must be `transparent: true, hasShadow: false`, or Chromium adds a margin outside the page.

**Glass and blur in a session.** The shell page is transparent, so a CSS `backdrop-filter` there has nothing to
blur. Instead, `renderer/js/wm/shellshape.js` reports glass rectangles to the window manager
(`main/session/wm.js`), which sends them to the compositor (`blur`), and SceneFX blurs behind them. Rectangles marked
as glass also refract at their rim: a shader patched into SceneFX
(`compositor/subprojects/packagefiles/scenefx-liquid-glass.patch`, applied by the meson wrap and by the PKGBUILD;
`LIQUID_GLASS_REFRACTION` scales it, `-Dsystem_scenefx=true` builds without it).

A new shell popover needs these things:
- a `.glass` class or a backdrop-filter rule;
- adding to the `INTERACTIVE` (takes clicks) and usually `MODAL` lists in `shellshape.js`, or it isn't clickable.

Reusing `.cc` (Control Center's container) gets all of this for free. App windows get the compositor's blur behind
the whole window, and their visible transparency comes from CSS tint variables. Other apps can ask for the same blur
in their desktop entry (`X-LiquidDesktop-Blur=true`, `X-LiquidDesktop-CornerRadius=N`: `BlurApps` in
`main/session/wm.js`); the compositor exports `LIQUID_WINDOW_BLUR=1` to the session when it blurs.

Chromium gotcha: `backdrop-filter` must list `blur()` **before** any `url(#svg)` filter, or the blur silently disappears.

**Talking to the system.** The renderer never touches Node. `main/preload/preload.js` exposes `window.sys`
(wrapped as `api` in `renderer/js/core/sys.js`, which also has a fallback for the browser preview).

To add a back-end call:
1. In a `main/` module, register `ipcMain.handle('ns:name', …)`.
2. Add `'ns:name'` to the `names` list in `preload.js`. It becomes `api.ns.name()` automatically.
3. For events from main, add `api.ns.onX = (fn) => ipcRenderer.on(...)` in `preload.js`.
4. Return `{ __error: message }` to make the renderer's promise reject with that message.

**Settings.** `renderer/js/core/store.js`: `store.get(key)`, `store.set(key, v)`, `store.on('change:key', fn)`.
It is persisted in localStorage and synced across layers. **Every new setting needs a default in the `defaults`
object**, or it's dropped. Distributions can override defaults through `/etc/xdg/liquid-desktop/defaults.json`.

**Built-in apps.** Each app is one file in `renderer/js/apps/` calling `registerApp({ id, name, size,
open(win, args), … })` (optional: `menus`, `minSize`, `keywords`, `className`…; copy a similar app), and **must be listed in `renderer/js/apps/index.js`** (`APP_MODULES`). Settings is
`apps/settings/index.js`, with larger panes split into `apps/settings/<pane>.js`, loaded on demand through the
`render` map in `index.js`. Settings' sidebar is the `PANES` list.

## Where things are

```
main/                     Electron main process (CommonJS). main.js is the entry point and registers every module.
  core/                   system.js (files, apps, Wi-Fi, sound, brightness, processes, terminals), shared helpers
  preload/                preload scripts: preload.js (window.sys), webview, greeter, addon host, extension SW
  helpers/                separate processes: ptybridge.py (Terminal), aap-bridge.py (AirPods), admin helper, backups
  session/                the Wayland session: wm.js (window manager), compositor.js (the compositor connection),
                          session.js, backdrop, idle/lock, tray, notifications daemon, polkit agent, file-dialog
                          portal, global menus (X11 + Wayland apps; GTK menu models), clipboard, recorder (wf-recorder)
  login/                  greetd greeter, SDDM theme management, fingerprint (fprintd)
  hardware/               audio, battery, power profiles, displays, input, sensors, drives, OpenRGB, printing (CUPS)
  connectivity/           bluetooth (BlueZ D-Bus), airpods (AAP protocol), kdeconnect, mirror, vpn, homeassistant
  apps/                   back ends of single apps: appstore, browser, android (Waydroid), games, backups, console…
  addons/                 running addons (sandboxed) and checking them before install
renderer/                 the web UI. Pages: index.html, frame.html, apphost.html, greeter.html, addonhost.html
  css/                    base.css (design tokens, glass material, transparency system), shell.css, window.css,
                          controls.css (Tahoe Liquid Glass controls, loaded last), cursors.css, greeter.css
  js/main.js              boot, per layer
  js/core/                util (h() DOM helper, bus), store, sys, layer, status, icons, theme, catalog
  js/shell/               menubar + menubaritems, dock, controlcenter + ccwidgets, notifications, overlays
                          (Spotlight, Launchpad, switcher, HUDs), menus/alerts, desktop, setup, screenshot…
  js/wm/                  wm.js (windows, Spaces, snapping), sessionwm.js (bridge to main/session/wm.js), tiling,
                          shellshape, glasspanels, glassrim, frame.js
  js/widgets/             desktop/Notification Center widgets (WIDGETS registry), custom .ldwidget widgets
  js/data/                data several apps share: calendar, reminders, clock, weather, Screen Time, temperatures
  js/devices/             Bluetooth/sound device helpers, phone (KDE Connect), airpods, Home Assistant
  js/addons/, js/wallpaper/   addon host and UI; procedural and animated ASCII wallpapers
  js/apps/                the built-in apps (index.js lists them); settings/ is Settings
compositor/               liquid-compositor (C, meson, wlroots 0.20 + SceneFX 0.5; subprojects/ fetches them when
                          missing): drawing, input, outputs, Xwayland, Waydroid windows (android.c), ipc.c
session/                  session launcher scripts (liquid-desktop-session…), cursor themes
packaging/                Arch PKGBUILD, SDDM/greetd login themes, .desktop entries, xdg portal file
tools/                    shot.js (screenshot harness), serve.mjs (browser preview), nested*.sh (session in a
                          window), wl-test.sh + wlshot.js (headless session, screenshots), build-compositor.sh,
                          ldaddon.py (addon builder), generators, fake devices
ext-server/               the Addons store's server (Python standard library + SQLite, Docker)
docs/                     ADDONS.md (writing addons) and an example addon
web/                      landing page of the browser demo (published by .github/workflows to gh-pages)
install.sh                the installer/updater users run (curl | sh): per distro (arch, debian, fedora, suse, gentoo),
                          also builds the compositor. local-install.sh installs from this checkout.
```

`tools/` stays flat on purpose: installed systems have symlinks into it (e.g. `/usr/local/bin/liquid-desktop-nested`
→ `tools/nested.sh`, and in the Arch package). `nested-x11.sh`, `xephyr-test.sh` and `nested-dual.sh` now only
forward to `nested.sh`; they're kept for existing commands. Don't move or rename files there, or in `session/`, without
updating `install.sh`, `packaging/arch/PKGBUILD` and `session/install-session.sh`, and thinking about existing installs.

## Conventions

- **Design target is macOS 26 Tahoe, not Big Sur.** Controls are glass:
  - see-through, blurred, with a 1px gradient rim and a soft lift shadow;
  - capsules and circles, large corner radii;
  - pressing makes glass swell and brighten.
  Reuse the variables and classes in `controls.css` (`--ctl-glass`, `--ctl-rim`, `--ctl-thumb`, `.tb-group`/`.tb-btn`,
  `.btn`, `.segmented`, `.field`) rather than inventing new styles.
- **Both themes and accessibility.** Check light and dark mode, and keep the Reduce Transparency / Increase
  Contrast / software-rendering fallbacks working (`:root[data-reduce-transparency='true']` etc. in `base.css`).
- **Transparency system.** Materials have base alphas `--X-a0`. A universal rule in `base.css` derives the live
  values from the Glass and Window transparency sliders (`--tint-up/dn`, `--wtint-up/dn`, set by `theme.js`).
  Set `--X-a0`, not the derived variable.
- **DOM.** It's built with `h('tag.class#id', props, ...children)` from `core/util.js`; it skips `null`/`false`
  children. Native `el.append()`/`replaceChildren()` do **not**: they print "null", so filter first.
- **Comments.** Files start with a comment saying what the file is for, in plain language. Comments explain *why*
  and what the user sees, like the existing ones. Match the surrounding style. User-facing text uses typographic
  quotes and apostrophes (’ “ ” …) and macOS wording (Settings, Control Center, menu bar).
- **Paths.** Use relative imports with explicit extensions (renderer) and `path.join(__dirname, …)` for files the
  main process loads or spawns (preloads, pages, helpers). Comments refer to files by repo path (`main/session/wm.js`).
- **Optional system tools.** Missing ones must degrade gracefully: check with `which()`, catch errors, show
  "unavailable" rather than throwing. The desktop runs on many distros and in a nested window.
- **Licensing.** The project is MIT. Don't copy code from GPL projects (e.g. LibrePods, macOS-theme projects).
  Implementing from documented protocol facts is fine; credit the reference in a comment.

## Working rules

- Commit or push only when the user asks.
- Don't `pkill -f` broadly: it can kill the user's running desktop session. Target exact PIDs or names.
- Root-level notes (`TODO.md`, `thingstoadd.md`, `g.txt`) are the user's own; read them for context, but don't
  rewrite them unless asked. `TODO.md` lists open issues and fixed ones.
- After moving or renaming files, verify that every relative `import`/`require`/`__dirname` path still resolves,
  and load the app with `tools/shot.js`. Session-only modules (`main/session/*`, `main/login/*`) aren't loaded by
  `npm start`, so require them with Electron stubbed to catch missing modules.
