# LiquidDesktop

A Liquid Glass desktop environment for Linux, written in plain JavaScript and run by Electron.
It borrows the macOS 26 look (translucent menu bar, glass Dock, Control Center, Spotlight, widgets) but every
icon, wallpaper and line of code is its own.

## Run it

```sh
npm install
npm start            # the desktop inside a normal window, for testing
```

| Command | What it does |
|---|---|
| `npm start` | Windowed test mode. Power actions only quit or restart LiquidDesktop, never your computer. |
| `npm run dev` | Same, with DevTools open. |
| `npm run nested` | The real **desktop session** (its Wayland compositor, the window manager, native Linux apps) in a window, on any desktop: Wayland or X11, including inside LiquidDesktop itself, on your GPU. Inside LiquidDesktop it uses a separate test profile, so your settings aren't touched. `-- 1280x800` for another size, `-- --dual` for two monitors, `-- --fresh` for a first-login test profile, `-- --my-profile` for your own settings, `-- --soft` for software rendering. |
| `npm run nested:dual` | The nested session with **two monitors** (each its own window), to try multi-monitor support: `npm run nested:dual -- 1440x900 1024x768`. Close the second window to unplug it. |
| `npm run test:wayland` | Starts the whole session **headless** (no screen needed: over SSH, in CI), takes screenshots into `wl-test/` and checks the log for errors. `-- --app xterm` starts Linux apps, `-- --open settings` built-in ones; `tools/wl-test.sh --help` for the rest. |
| `npm run build:compositor` | Builds the session's compositor ([compositor/](compositor/)) for running from this folder. |
| `npm run local-install` | Installs **this folder as it is now** (uncommitted changes included) as your real LiquidDesktop, instead of the version on GitHub — on Arch it builds the `liquid-desktop-git` package from it. Takes install.sh options (`-- --minimal`, `-- --dry-run`). |
| `npm run web` | Browser preview at http://localhost:5173 (files, terminal and hardware are mocked). |
| `npm run install-session` | Adds “LiquidDesktop” to your login screen (a Wayland session). |
| `npm run shots` | Renders the desktop offscreen and saves screenshots to `shots/`. |
| `npm run shots:site` | Takes the website's screenshots (desktop, apps, Control Center, Launchpad, Spotlight, Settings, Mission Control) from a fresh profile, past the Setup Assistant, into `shots/` — or `SHOTS_DIR=../Lumen-Website/public/shots npm run shots:site` to put them straight into the website. |

> Running from VS Code's terminal? The scripts strip `ELECTRON_RUN_AS_NODE`, which VS Code sets and which
> otherwise stops Electron from starting.

## Install

One line — it fetches the installer from GitHub, detects your distro, and does the rest:

```sh
curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh
```

| Distro | What the installer does |
|---|---|
| Arch, Manjaro, EndeavourOS, CachyOS, Garuda | builds the `liquid-desktop-git` package from [packaging/arch/PKGBUILD](packaging/arch/PKGBUILD) — with **yay** or **paru** if you have one, otherwise `makepkg` |
| Debian, Ubuntu, Mint, Pop!_OS | installs dependencies with `apt`, then LiquidDesktop to `/opt/liquid-desktop` |
| Fedora | `dnf`, then `/opt/liquid-desktop` |
| openSUSE | `zypper`, then `/opt/liquid-desktop` |
| Gentoo (glibc; OpenRC or systemd) | `emerge` (compiles, so it takes a while; packages needing a keyword or USE change are skipped with a warning), then `/opt/liquid-desktop` |

LiquidDesktop is a **Wayland session** with its own compositor ([compositor/](compositor/), wlroots + SceneFX). The Arch package builds it; on other distros the installer builds it into `/usr/local/lib/liquid-desktop/liquid-compositor`, installing what that build needs, and fetches and builds wlroots 0.20 and SceneFX 0.5 into it when the distro doesn't have them. Updates (`liquid-desktop-update`, or Settings) rebuild it only when its source changed.

Run it as your normal user (it asks for sudo). Options go after `sh -s --`:

```sh
curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --uninstall   # remove it
curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --minimal     # skip Control Center helpers
curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --dry-run     # just show what it would do
```

Running the same one-liner again updates LiquidDesktop. On Arch you can also build by hand:
`git clone https://github.com/arc360alt/LiquidDesktop && cd LiquidDesktop && yay -Bi packaging/arch`.

Then log out and choose **LiquidDesktop** on your login screen. (No login screen yet? `sudo pacman -S sddm && sudo systemctl enable sddm`, or log in on a text console and run `liquid-desktop-session` — the installer prints both.) It also installs:

| Command | |
|---|---|
| `liquid-desktop` | the desktop in a window (also in your app menu as “LiquidDesktop (Window)”) |
| `liquid-desktop-nested` | the full session in a window, for testing |
| `liquid-desktop-session` | what the login screen runs |
| `liquid-desktop-keymap LAYOUT [VARIANT] [OPTIONS]` | changes the running session’s keyboard layout at once (as Settings › Keyboard does), e.g. `liquid-desktop-keymap de nodeadkeys` |

Optional extras for Control Center: `networkmanager`, `wireplumber`, `brightnessctl`, `bluez-utils`, `playerctl`.
On other distros, `session/install-session.sh` adds the session entry for a checkout in place.

## Updating

Any of these get the latest version from GitHub:

- **Settings › General › Software Update** → *Update Now* (it runs in a Terminal window so you can enter your password). LiquidDesktop also checks once a day and sends a notification when an update is available.
- In a terminal: `liquid-desktop-update`
- Or the one-liner: `curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --update`

Then log out and back in (or restart LiquidDesktop) to use the new version.

## Addons

The **Addons** app adds features written in JavaScript, from the Addons store or a file. Addons run sandboxed:
- They can't reach your files, the system or the internet by themselves, only the `ld` API, for what they asked
  for when you installed them.
- Network access is limited to the addresses an addon lists, and LiquidDesktop enforces that.
- Before you install one, you see its permissions. If it uses the internet, you also see every address and its
  full code. Anything suspicious is shown with the lines it's on.
- Addons that freeze or flood requests are stopped.

Writing addons: [docs/ADDONS.md](docs/ADDONS.md). The store's server, with Docker and Cloudflare Tunnel:
[ext-server/](ext-server/README.md).

## Default settings for distributions and administrators

A distribution or an administrator can change LiquidDesktop's default settings for every user with one file:

```
/etc/xdg/liquid-desktop/defaults.json
```

It's a JSON object of setting names and values, for example:

```json
{ "terminalFont": "0xProto Nerd Font" }
```

- **Where:** `liquid-desktop/defaults.json` in each folder of `$XDG_CONFIG_DIRS` (normally just `/etc/xdg`). When more than one folder has a usable file, the first one is used and the others are ignored.
- **What:** setting names are the keys of `defaults` in [renderer/js/core/store.js](renderer/js/core/store.js). Names LiquidDesktop doesn't know, and values of the wrong kind (a number where a font name goes, say), are ignored.
- **Precedence:** built-in defaults → this file → each user's own settings. Whatever a user changes in Settings keeps winning; *Reset all settings* goes back to the built-in defaults with this file on top.
- **No file means normal behaviour:** if the file is missing, unreadable, not valid JSON or not a JSON object, LiquidDesktop silently uses its built-in defaults. LiquidDesktop never creates, changes or removes this file (its package and installer don't ship one).
- A font named here that isn't installed works like a user's choice of one: the Terminal falls back to its usual fonts, and Settings › Terminal shows it as "not installed".

Changes apply to windows opened afterwards; log out and back in to see them everywhere.

## Blur for other apps

In a LiquidDesktop session, an app that draws its own translucent, rounded window (a frameless, transparent Electron
window, say) can ask for the blur LiquidDesktop's own windows have, in its desktop entry:

```ini
StartupWMClass=my-app
X-LiquidDesktop-Blur=true
X-LiquidDesktop-CornerRadius=22
```

- **Which windows:** an entry matches a window when its file name (without `.desktop`) or its `StartupWMClass` is the
  window's Wayland app_id or X11 WM_CLASS (case ignored). Entries are read from the usual applications folders, yours
  first, when a window opens and when an app is installed or removed.
- **What it gets:** the desktop behind the window blurred, and a shadow, both following its corners:
  `X-LiquidDesktop-CornerRadius` is the radius of the corners the app draws (default 22). In full screen: no corners
  and no shadow. Apps that ask should draw no shadow of their own.
- **Knowing whether there's blur:** everything the session starts has `LIQUID_WINDOW_BLUR=1` when the compositor
  blurs. It isn't set (or is empty, for apps D-Bus starts) in software rendering, where nothing is blurred: use it to
  pick how see-through to be.

## What's in it

**Shell**
- Transparent menu bar whose text color follows the wallpaper, with app menus, a system menu, battery, network and clock.
- Dock with magnification, bounce on launch, running dots, minimized windows, a Trash that takes dropped files, drag to reorder, and drag off to remove.
- Control Center: Wi-Fi with a network list and join, Bluetooth, Airplane Mode, Focus, Now Playing (MPRIS via `playerctl`), and brightness and volume sliders that drive the real hardware. Also Night Shift, Dark Mode, screenshots and lock.
- Spotlight with Apps / Files / Actions filters, an inline calculator, settings panes and web search.
- Apps grid (Launchpad) showing the built-in apps plus every installed `.desktop` app, with category filters.
- Notification banners and a Notification Center that holds widgets.
- Desktop widgets (clock, calendar, weather, system stats, quick note, up next) that you can drag, add and remove.
- Lock screen that checks your real account password through `unix_chkpwd`.
- Desktop icons from `~/Desktop`, rubber-band selection, desktop context menu, and drop-to-move.

**Window manager**
- Liquid Glass windows: traffic lights, floating glass sidebars and toolbar capsules.
- Resize from all 8 edges.
- Drag a window to an edge to tile it (halves, quarters, fill). Hovering the green button opens a tile menu, and `Alt+Shift+Arrows` tiles from the keyboard.
- Minimize into the Dock, full screen, and a Show Desktop that pushes windows aside.
- Spaces (multiple desktops) and Mission Control, where you can drag a window onto another desktop.
- Alt+Tab app switcher and hot corners.

**Liquid Glass.** Every glass surface uses backdrop blur and saturation with a specular rim. On top of that, each
surface gets its own SVG displacement lens, generated for its exact size, so the backdrop really bends at the edges
like a lens. Settings › Appearance has Clear/Tinted glass, refraction on/off, Reduce Transparency, accent colors,
and the four macOS 26 icon styles (Default, Dark, Clear, Tinted).

**Apps:**
- **Browser:** tabs, favorites (add, edit, reorder), history, a password manager that saves and autofills logins (encrypted with your system keyring), downloads, find in page and settings (search engine, home page, zoom, clearing data). It also runs **Chrome extensions**: open one in the Chrome Web Store and press *Add to Browser*, or load an unpacked folder. Extension popups open from the toolbar. Extensions that need Chrome-only APIs may only partly work.
- **App Store:** a macOS-style store for **Flathub** and **Arch Linux** apps. It has Discover (a featured carousel and shelves), Play, Create, Work, Develop, Categories, search across both sources, app pages with screenshots and release notes, one-click Get / Open / Uninstall with progress, and an Updates page (Flatpak updates, plus a full `pacman -Syu` for Arch). Flatpaks install per-user, so they don't need a password. Arch packages ask for your password once and keep it in memory for 10 minutes. It's never saved to disk.
- **Terminal:** a real PTY with xterm.js. Settings › Terminal sets the shell, login shell, font, size, cursor style and scrollback.
- **Files, Notes, Text Editor, Calculator, Preview, Calendar, Weather (Open-Meteo), Activity Monitor (live graph, quit and force quit), System Settings, About.**
- **Displays:** resolution, refresh rate, rotation, position and on/off for each monitor, with a 15-second "keep these settings?" safety revert. It uses xrandr in the session (remembered across logins) or hyprctl under Hyprland.
- **Cursors:** the default is macOS Tahoe's cursors from [MacOS Cursors for Windows](https://github.com/dazham/MacOS-Cursors-on-Windows) (MIT, collected by **dazham**; the Tahoe set drawn by **Jimmyxd2**, ko-fi.com/jimmyxd2), converted to a Linux cursor theme by `tools/win2xcursor.js` and shipped in `session/cursors/macOS-Tahoe`, so nothing is downloaded. Cursors it doesn't have (copy, alias, zoom, grab) come from LiquidDesktop's own `LiquidCursor` set (`node tools/gen-cursors.js`). [MacOS Tahoe Cursor](https://github.com/witt-bit/MacOS-Tahoe-Cursor) by **MOYASH** (CC BY-NC-ND, so it can't be bundled) is still available with `npm run cursors:moyash`. Any installed cursor theme can be picked in Settings › Mouse & Trackpad.
Preview, Calendar, Weather (Open-Meteo), Activity Monitor (live graph, quit and force quit), System Settings, and About.

## Keyboard

Alt stands in for ⌘. Super works too where your compositor passes it through.

| | |
|---|---|
| Alt+Space | Spotlight |
| Alt+Tab | Switch apps |
| F3 / Ctrl+↑ | Mission Control |
| F4 | Apps |
| F11 | Show Desktop |
| Ctrl+← / → | Switch desktop |
| Alt+Shift+← → ↑ ↓ | Tile window |
| Alt+N / W / M / H / Q | New, close, minimize, hide window / quit app |
| Alt+Shift+3 / PrtSc | Screenshot (saved to ~/Pictures/Screenshots) |
| Ctrl+Alt+Q | Lock screen |
| Ctrl+Shift+F | Toggle full screen of the test window |

## How it fits together

```
main/                  Electron main process (Node)
  main.js              entry point: window setup (--windowed / --session), registers everything below
  core/                system.js (files, .desktop apps, Wi-Fi, sound, brightness, processes, terminals) and
                       small shared helpers
  preload/             the bridges each kind of page gets (preload.js exposes the system as window.sys)
  helpers/             programs started as their own process: the Terminal's PTY bridge, the AirPods bridge,
                       Files' admin helper, Time Machine's copier
  session/             the desktop session: window manager (wm.js), the compositor connection, session, glass,
                       idle/lock, tray, notifications, polkit, file dialogs, global menus, clipboard, recording
  login/               login screen (greetd greeter, SDDM theme), fingerprint unlock
  hardware/            sound devices, battery & power, displays, input, sensors, drives, RGB, printers
  connectivity/        Bluetooth, AirPods, phone (KDE Connect), Phone Mirroring, VPN, Home Assistant
  apps/                back ends of single apps: App Store, Browser, Android, Games, Time Machine, Console…
  addons/              running and checking addons
renderer/              the web UI (one app, loaded as several layers: see renderer/js/core/layer.js)
  index.html …         pages: the desktop/shell/app windows, native windows' title bars, login, addon host
  css/                 design tokens + glass material (base), shell, windows & apps, Liquid Glass controls
  js/
    main.js            boot, per layer
    core/              util, settings store, system access (sys.js), layer, status, icons, theme
    shell/             menu bar, Dock, Control Center, notifications, Spotlight & Apps, menus, desktop, setup…
    wm/                window manager, session bridge, tiling, glass panels, native windows' title bar
    widgets/           desktop & Notification Center widgets, custom widgets
    data/              data several apps share: calendar, reminders, clock, weather, Screen Time…
    devices/           Bluetooth/sound devices, phone, AirPods, Home Assistant
    addons/            addon host and the addons' menu bar items & widgets
    wallpaper/         procedural and animated ASCII wallpapers
    apps/              one file per built-in app (apps/index.js lists them); settings/ is Settings and its panes
compositor/            liquid-compositor: the session's Wayland compositor (C, wlroots + SceneFX), runs Xwayland
session/               Wayland session launcher, display-manager entry, cursors
packaging/             Arch package, login screen themes, desktop entries, portal
tools/                 screenshot harnesses, browser preview server, nested and headless test sessions
```

Built-in apps call `registerApp({ id, name, size, open(win, args), menus })`. Anything an app needs from the
system goes through `api` in `renderer/js/core/sys.js`.

## Running as your real desktop

`npm run install-session` adds “LiquidDesktop” to your login screen (a Wayland session); try it first with
`npm run nested`.

In a session, the web UI is still the whole interface. The screen is drawn by LiquidDesktop's own Wayland
compositor ([compositor/](compositor/), C on wlroots and SceneFX), which does the mechanics: drawing, input,
monitors, Xwayland for X11 apps. Every decision stays in JavaScript: a window manager in Electron's main process
([main/session/wm.js](main/session/wm.js)) tells it over a socket where each window goes, and turns the web UI
into a real desktop:

- **Layers.** The same web app is loaded as a *desktop* layer (wallpaper, widgets, icons) at the bottom and
  a transparent *shell* layer (menu bar, Dock, popovers) on top. Only the shell's interactive parts take
  clicks; everything else passes through.
- **Every Linux app gets the macOS chrome.** Apps that ask for server-side decorations (most X11 apps, Qt,
  many Wayland apps) get a title bar (traffic lights, title, tiling menu) drawn by
  [renderer/frame.html](renderer/frame.html), which the compositor attaches on top of them. Apps that draw
  their own title bar (GTK header bars) are left as they are.
- **Built-in apps are real windows** (`?layer=app`), stacked, focused and tiled like any other.
- **Blur.** The shell reports its glass surfaces to the window manager, and the compositor blurs what's behind
  each (SceneFX), with matching rounded corners: a real blur of other apps' windows, on the GPU. It also draws
  window shadows and rounded corners. With Settings › Appearance › Glass refraction on, the edge of the glass
  bends what's behind it like a lens (a shader added to SceneFX:
  [compositor/subprojects/packagefiles](compositor/subprojects/packagefiles); `LIQUID_GLASS_REFRACTION=0.5`
  makes it weaker, `2` stronger).
- **Global menus.** An app's own menus (File, Edit, View…) appear in the menu bar: X11 apps through the AppMenu
  registrar, native Wayland apps through the compositor (KDE's appmenu protocol for Qt/KDE apps, gtk_shell1 for
  GTK apps, which then hide their in-window menu bar). Settings › Menu Bar turns it off.
- **Android apps** (Waydroid) connect straight to the compositor, which shows each as a window of its own.
- **Window management:** click-to-focus, drag/resize (title bar, edges, or Alt+drag anywhere),
  edge tiling with a preview, maximize/full screen, minimize to the Dock, Spaces, Mission Control with live
  thumbnails, Alt+Tab, and global shortcuts. xdg-shell, layer-shell and (through Xwayland) EWMH/ICCCM are
  supported, so ordinary apps behave.

Known limits (0.2):
- Mirroring displays isn't supported in the session yet (a mirrored layout is extended instead).
- Notifications from Linux apps (D-Bus `org.freedesktop.Notifications`) are not shown yet.
- Edit-menu commands in the menu bar reach built-in apps only; native apps use their own menus/shortcuts.