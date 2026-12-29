#!/bin/sh
# LiquidDesktop installer.
#
#   curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh
#
# Detects your distro and installs LiquidDesktop with its dependencies so "LiquidDesktop" appears on
# your login screen:
#   • Arch, Manjaro, EndeavourOS, CachyOS, Garuda… → builds the liquid-desktop-git package
#     (with yay or paru if you have one, otherwise makepkg)
#   • Debian, Ubuntu, Mint, Pop!_OS…               → apt  + install to /opt/liquid-desktop
#   • Fedora, Nobara…                               → dnf  + install to /opt/liquid-desktop
#   • openSUSE                                      → zypper + install to /opt/liquid-desktop
#   • Gentoo (OpenRC or systemd, glibc)              → emerge + install to /opt/liquid-desktop
# LiquidDesktop is a Wayland session with its own compositor (compositor/, liquid-compositor). The Arch package
# builds it; elsewhere it's built into /usr/local/lib/liquid-desktop/liquid-compositor (with wlroots and SceneFX
# fetched and built in when the distro doesn't have them). Updating rebuilds it only when its source changed.
#
# Options (after `sh -s --` when piping, e.g. `curl … | sh -s -- --uninstall`):
#   --update      update an existing install to the latest version (same as installing again)
#   --uninstall   remove LiquidDesktop
#   --minimal     skip the optional Control Center helpers (Wi-Fi, volume, brightness, Bluetooth, media)
#   --no-glass    (no longer used: the session needs its compositor; kept so old commands still work)
#   --dry-run     only print what would be done
# Environment: LIQUID_REPO (git URL), LIQUID_BRANCH (default: main), LIQUID_DISTRO (force arch|debian|fedora|suse|gentoo)
# Everything runs inside main(), so when this script is piped from curl the shell reads all of it
# before running anything (no half-run installs, no "failure writing output" from curl).
main() {
set -e

REPO="${LIQUID_REPO:-https://github.com/arc360alt/LiquidDesktop.git}"
BRANCH="${LIQUID_BRANCH:-main}"
PREFIX=/opt/liquid-desktop
GLASS_DIR=/usr/local/lib/liquid-desktop
ACTION=install MINIMAL="${LIQUID_MINIMAL:-}" DRY=""
for a in "$@"; do
  case "$a" in
    --uninstall|uninstall) ACTION=uninstall ;;
    --update|update|--upgrade) ACTION=update ;;
    --minimal) MINIMAL=1 ;;
    --no-glass) ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,27p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "liquid-desktop installer: ignoring unknown option $a" >&2 ;;
  esac
done

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m==>\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m==>\033[0m %s\n' "$*" >&2; exit 1; }
run()  { if [ -n "$DRY" ]; then printf '    $ %s\n' "$*"; else "$@"; fi; }
have() { command -v "$1" >/dev/null 2>&1; }

[ "$(id -u)" -eq 0 ] && die "Run this as your normal user, not root — it asks for sudo when it needs it."
have sudo || die "sudo is required. Install it and add your user to the wheel/sudo group first."

# ---------------------------------------------------------------- detect the distro
[ -r /etc/os-release ] || die "Can't detect your Linux distribution (/etc/os-release is missing)."
. /etc/os-release
FAMILY=""
for id in $ID $ID_LIKE; do
  case "$id" in
    arch|archlinux|manjaro|endeavouros|cachyos|garuda|artix) FAMILY=arch; break ;;
    debian|ubuntu|linuxmint|pop|elementary|zorin|kali|raspbian) FAMILY=debian; break ;;
    fedora|rhel|centos|nobara|ultramarine) FAMILY=fedora; break ;;
    opensuse*|suse|sles) FAMILY=suse; break ;;
    gentoo|funtoo|calculate|pentoo|redcore) FAMILY=gentoo; break ;;
  esac
done
[ -n "$LIQUID_DISTRO" ] && FAMILY="$LIQUID_DISTRO"   # override, e.g. for testing: arch | debian | fedora | suse | gentoo
[ -n "$FAMILY" ] || die "Sorry, ${PRETTY_NAME:-this distro} isn't supported by the installer yet. See the README to install by hand."
# Electron (from npm) is built for glibc: a musl system (Gentoo's or Void's musl profiles, Alpine) can't run it
if [ "$ACTION" != uninstall ] && ldd --version 2>&1 | grep -qi musl; then
  die "This system uses musl, and Electron, which LiquidDesktop runs on, needs glibc. Use a glibc system (or profile)."
fi
say "Detected ${PRETTY_NAME:-$ID} ($FAMILY)${DRY:+ — dry run, nothing will be changed}"
[ "$ACTION" = update ] && say "Updating LiquidDesktop to the latest version…"

AUR_HELPER=""
EMERGE_OPTS="--ask=n --noreplace --quiet-build=y"   # (--ask=n: even when EMERGE_DEFAULT_OPTS has --ask)
for h in yay paru; do have "$h" && { AUR_HELPER="$h"; break; }; done

# ---------------------------------------------------------------- uninstall
if [ "$ACTION" = uninstall ]; then
  if [ "$FAMILY" = arch ] && pacman -Q liquid-desktop-git >/dev/null 2>&1; then
    say "Removing the liquid-desktop-git package…"
    run sudo pacman -Rns --noconfirm liquid-desktop-git
  fi
  if [ -d "$PREFIX" ]; then
    say "Removing $PREFIX…"
    run sudo rm -rf "$PREFIX"
    run sudo rm -f /usr/local/bin/liquid-desktop /usr/local/bin/liquid-desktop-session /usr/local/bin/liquid-desktop-nested /usr/local/bin/liquid-desktop-update \
      /usr/share/wayland-sessions/liquid-desktop.desktop /usr/share/xsessions/liquid-desktop.desktop /usr/share/applications/liquid-desktop.desktop
    run sudo rm -rf /usr/share/sddm/themes/liquid-desktop /etc/sddm.conf.d/zz-liquid-desktop.conf /usr/share/xdg-desktop-portal/portals/liquiddesktop.portal \
      /usr/share/applications/liquid-desktop-files.desktop /usr/local/bin/liquid-desktop-open /usr/local/bin/liquid-desktop-keymap
  fi
  if [ -d "$GLASS_DIR" ]; then
    say "Removing the compositor ($GLASS_DIR)…"
    run sudo rm -rf "$GLASS_DIR"
  fi
  say "LiquidDesktop has been removed. (Your settings stay in ~/.config/LiquidDesktop.)"
  exit 0
fi

WORK="$(mktemp -d)"
KEEP=""
trap 'rm -rf "$WORK"; [ -n "$KEEP" ] && kill "$KEEP" 2>/dev/null' EXIT
# Gentoo compiles for hours, longer than sudo remembers the password: ask once now and keep it fresh until the end,
# so a build doesn't stop at a password prompt in the middle (or past it, without anyone there)
if [ "$FAMILY" = gentoo ] && [ -z "$DRY" ]; then
  sudo -v || die "sudo didn't accept the password."
  ( while kill -0 $$ 2>/dev/null; do sudo -n -v 2>/dev/null; sleep 60; done ) &
  KEEP=$!
fi
fetch() {
  say "Downloading LiquidDesktop ($BRANCH) from $REPO…"
  run git clone --depth 1 --branch "$BRANCH" "$REPO" "$WORK/LiquidDesktop"
}

# ---------------------------------------------------------------- Arch family: a real package
install_arch() {
  say "Installing build tools…"
  run sudo pacman -S --needed --noconfirm git base-devel
  fetch
  if [ -n "$AUR_HELPER" ]; then
    say "Building and installing the package with $AUR_HELPER…"
    run env LIQUID_REPO="$REPO#branch=$BRANCH" "$AUR_HELPER" -Bi --noconfirm "$WORK/LiquidDesktop/packaging/arch"
  else
    say "Building and installing the package with makepkg (no yay/paru found)…"
    [ -n "$DRY" ] && printf '    $ cd %s\n' "$WORK/LiquidDesktop/packaging/arch"
    [ -z "$DRY" ] && cd "$WORK/LiquidDesktop/packaging/arch"
    run env LIQUID_REPO="$REPO#branch=$BRANCH" makepkg -si --noconfirm --needed
  fi
  if [ -z "$MINIMAL" ]; then
    say "Installing Control Center helpers…"
    run sudo pacman -S --needed --noconfirm --asdeps networkmanager wireplumber brightnessctl bluez-utils playerctl upower xorg-xwayland xdg-desktop-portal-wlr mesa-utils flatpak pacman-contrib archlinux-appstream-data xorg-xinput kvantum sassc udisks2 || true
    # power modes (Settings › Battery); on its own, since it conflicts with tlp and that mustn't stop the rest
    run sudo pacman -S --needed --noconfirm --asdeps power-profiles-daemon || true
  fi
  BIN=/usr/bin
}

# npm, for `npm ci` only (LiquidDesktop runs on Electron's own Node.js, so none is needed afterwards). With none
# installed (Gentoo: building net-libs/nodejs takes hours), a ready-made Node.js LTS from nodejs.org, checked
# against its published SHA-256, is used from the temporary folder and goes with it.
NODE_LINE=22
node_for_npm() {
  have npm && return 0
  case "$(uname -m)" in x86_64) NA=x64 ;; aarch64) NA=arm64 ;; *) die "npm is needed to install LiquidDesktop: install Node.js with npm, then run this again." ;; esac
  BASE="https://nodejs.org/dist/latest-v$NODE_LINE.x"
  say "Getting a ready-made Node.js $NODE_LINE for npm (used only while installing)…"
  [ -n "$DRY" ] && { printf '    $ fetch %s/node-v%s.*-linux-%s.tar.gz (SHA-256 checked) into %s\n' "$BASE" "$NODE_LINE" "$NA" "$WORK/node"; return 0; }
  get() { if have curl; then curl -fsSL "$1" -o "$2"; elif have wget; then wget -qO "$2" "$1"; else return 1; fi; }
  get "$BASE/SHASUMS256.txt" "$WORK/node-sums" || die "Couldn't download Node.js from nodejs.org (curl or wget is needed). Or install net-libs/nodejs with npm and run this again."
  LINE="$(grep " node-v[0-9.]*-linux-$NA.tar.gz\$" "$WORK/node-sums" | head -n 1)"
  FILE="${LINE##* }"
  [ -n "$FILE" ] || die "Couldn't find Node.js for $NA on nodejs.org."
  get "$BASE/$FILE" "$WORK/$FILE" || die "Couldn't download $FILE from nodejs.org."
  (cd "$WORK" && echo "$LINE" | sha256sum -c - >/dev/null 2>&1) || die "The Node.js download didn't match its checksum; try again."
  mkdir -p "$WORK/node" && tar -xzf "$WORK/$FILE" -C "$WORK/node" --strip-components=1
  PATH="$WORK/node/bin:$PATH"; export PATH
  have npm || die "The downloaded Node.js didn't work."
}

# ---------------------------------------------------------------- other distros: /opt install
install_generic() {
  case "$FAMILY" in
    debian)
      say "Installing dependencies with apt…"
      run sudo apt-get update
      run sudo apt-get install -y git nodejs npm python3 xdg-utils xwayland xsettingsd xdg-desktop-portal xdg-desktop-portal-wlr \
        libnss3 libgtk-3-0 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2
      # the ALSA library was renamed on newer Ubuntu/Debian
      run sudo apt-get install -y libasound2t64 2>/dev/null || run sudo apt-get install -y libasound2
      [ -z "$MINIMAL" ] && { run sudo apt-get install -y network-manager wireplumber brightnessctl bluez playerctl upower mesa-utils flatpak udisks2 || true; }
      ;;
    fedora)
      say "Installing dependencies with dnf…"
      run sudo dnf install -y git nodejs npm python3 xdg-utils xorg-x11-server-Xwayland xsettingsd xdg-desktop-portal xdg-desktop-portal-wlr nss gtk3 mesa-libgbm alsa-lib libXScrnSaver libXtst
      [ -z "$MINIMAL" ] && { run sudo dnf install -y NetworkManager wireplumber brightnessctl bluez playerctl upower glx-utils flatpak udisks2 || true; }
      ;;
    suse)
      say "Installing dependencies with zypper…"
      run sudo zypper --non-interactive install git nodejs npm python3 xdg-utils xwayland xdg-desktop-portal xdg-desktop-portal-wlr mozilla-nss gtk3-tools libgtk-3-0 libgbm1 alsa
      [ -z "$MINIMAL" ] && { run sudo zypper --non-interactive install NetworkManager wireplumber brightnessctl bluez playerctl upower Mesa-demo-x flatpak udisks2 || true; }
      ;;
    gentoo)
      # (everything is built from source, so this can take a while; the tree isn't synced here, `emerge --sync` is
      # yours to run. A package that needs a keyword or USE change is skipped with a warning: pkg_install)
      say "Installing dependencies with emerge (packages are compiled: this can take a while)…"
      # (no net-libs/nodejs: Node.js is only needed to download Electron, which has its own, and building it takes
      # hours; node_for_npm fetches a ready-made one for that if npm isn't here already)
      pkg_install dev-vcs/git dev-lang/python app-arch/tar x11-misc/xdg-utils x11-base/xwayland x11-misc/xsettingsd \
        sys-apps/xdg-desktop-portal gui-libs/xdg-desktop-portal-wlr dev-libs/nss x11-libs/gtk+:3 media-libs/mesa media-libs/alsa-lib \
        x11-libs/libXScrnSaver x11-libs/libXtst x11-libs/libdrm app-accessibility/at-spi2-core
      [ -z "$MINIMAL" ] && { pkg_install net-misc/networkmanager media-video/wireplumber app-misc/brightnessctl net-wireless/bluez \
        media-sound/playerctl sys-power/upower x11-apps/mesa-progs sys-apps/flatpak sys-fs/udisks || true; }
      ;;
  esac
  # screen recording (Super+Shift+R, Control Center › Record) needs it, so it isn't optional; on its own, so a
  # release without the package only loses recording, not the rest of the install
  say "Installing wf-recorder (screen recording)…"
  case "$FAMILY" in
    debian) run sudo apt-get install -y wf-recorder || warn "wf-recorder isn't available here: screen recording won't work until it's installed." ;;
    fedora) run sudo dnf install -y wf-recorder || warn "wf-recorder isn't available here: screen recording won't work until it's installed." ;;
    suse)   run sudo zypper --non-interactive install wf-recorder || warn "wf-recorder isn't available here: screen recording won't work until it's installed." ;;
    # (only in ~arch on Gentoo for now: skipped, with how to allow it, rather than changing /etc/portage here)
    gentoo) pkg_install gui-apps/wf-recorder
            [ -n "$DRY" ] || have wf-recorder || warn "wf-recorder isn't installed, so screen recording won't work. To allow its testing version and install it:
      echo 'gui-apps/wf-recorder ~$(portageq envvar ARCH 2>/dev/null || echo amd64)' | sudo tee /etc/portage/package.accept_keywords/wf-recorder
      sudo emerge --noreplace gui-apps/wf-recorder" ;;
  esac
  fetch
  say "Installing JavaScript dependencies and Electron (this takes a minute)…"
  node_for_npm
  # Electron is a dev dependency and its program is downloaded by its own install script: --include=dev and
  # --ignore-scripts=false whatever npm is set to do (NODE_ENV=production, omit=dev or ignore-scripts=true in an npmrc
  # would leave it out without an error)
  if [ -z "$DRY" ]; then
    (cd "$WORK/LiquidDesktop" && env -u ELECTRON_SKIP_BINARY_DOWNLOAD -u NODE_ENV npm ci --include=dev --ignore-scripts=false --no-audit --no-fund)
    EL="$WORK/LiquidDesktop/node_modules/electron"
    if [ -d "$EL" ] && [ ! -x "$EL/dist/electron" ]; then
      say "Downloading Electron itself (npm didn't)…"
      (cd "$EL" && env -u ELECTRON_SKIP_BINARY_DOWNLOAD node install.js) || true
    fi
    # (checked before anything in $PREFIX is replaced, so a failed download leaves the installed version alone)
    [ -x "$EL/dist/electron" ] && [ -e "$EL/dist/chrome-sandbox" ] || die "Electron didn't download (it comes from github.com; behind a proxy or mirror, set ELECTRON_MIRROR). Nothing was changed in $PREFIX."
  else printf '    $ (cd %s && npm ci --include=dev)\n' "$WORK/LiquidDesktop"; fi
  say "Installing to $PREFIX…"
  run sudo rm -rf "$PREFIX"
  run sudo mkdir -p "$PREFIX"
  run sudo cp -r "$WORK/LiquidDesktop/." "$PREFIX/"
  if [ -z "$DRY" ]; then git -C "$WORK/LiquidDesktop" rev-parse HEAD | sudo tee "$PREFIX/.liquid-version" >/dev/null; fi
  run sudo rm -rf "$PREFIX/.git"
  # Electron's sandbox helper must be owned by root and setuid
  run sudo chown root:root "$PREFIX/node_modules/electron/dist/chrome-sandbox"
  run sudo chmod 4755 "$PREFIX/node_modules/electron/dist/chrome-sandbox"
  run sudo ln -sf "$PREFIX/session/liquid-desktop" /usr/local/bin/liquid-desktop
  run sudo ln -sf "$PREFIX/session/liquid-desktop-session" /usr/local/bin/liquid-desktop-session
  run sudo ln -sf "$PREFIX/tools/nested.sh" /usr/local/bin/liquid-desktop-nested
  run sudo ln -sf "$PREFIX/session/liquid-desktop-update" /usr/local/bin/liquid-desktop-update
  run sudo ln -sf "$PREFIX/session/liquid-desktop-open" /usr/local/bin/liquid-desktop-open
  run sudo ln -sf "$PREFIX/session/liquid-desktop-greeter" /usr/local/bin/liquid-desktop-greeter
  # changes the session's keyboard layout at once (for installers and setup tools)
  run sudo ln -sf "$PREFIX/session/liquid-desktop-keymap" /usr/local/bin/liquid-desktop-keymap
  say "Adding LiquidDesktop to the login screen…"
  if [ -z "$DRY" ]; then
    sed "s#/usr/bin/#/usr/local/bin/#g" "$WORK/LiquidDesktop/packaging/liquid-desktop.wayland-session.desktop" > "$WORK/session.desktop"
    sudo install -Dm644 "$WORK/session.desktop" /usr/share/wayland-sessions/liquid-desktop.desktop
    sudo rm -f /usr/share/xsessions/liquid-desktop.desktop   # the X11 session older versions installed
    sudo install -Dm644 "$WORK/LiquidDesktop/packaging/liquid-desktop.desktop" /usr/share/applications/liquid-desktop.desktop
    # LiquidDesktop's Open / Save dialogs (desktop portal backend) and Files as the folder opener
    sudo install -Dm644 "$WORK/LiquidDesktop/packaging/liquiddesktop.portal" /usr/share/xdg-desktop-portal/portals/liquiddesktop.portal
    sed "s#^Exec=liquid-desktop-open#Exec=/usr/local/bin/liquid-desktop-open#" "$WORK/LiquidDesktop/packaging/liquid-desktop-files.desktop" > "$WORK/files.desktop"
    sudo install -Dm644 "$WORK/files.desktop" /usr/share/applications/liquid-desktop-files.desktop
    # the LiquidDesktop login screen, when the login manager is SDDM
    if [ -d /usr/share/sddm ] || command -v sddm >/dev/null 2>&1; then
      say "Installing the LiquidDesktop login screen (SDDM)…"
      sudo mkdir -p /usr/share/sddm/themes/liquid-desktop
      sudo cp -r "$WORK/LiquidDesktop/packaging/sddm/liquid-desktop/." /usr/share/sddm/themes/liquid-desktop/
      sudo install -Dm644 "$WORK/LiquidDesktop/packaging/sddm/zz-liquid-desktop.conf" /etc/sddm.conf.d/zz-liquid-desktop.conf
    fi
  else
    printf '    $ sudo install … /usr/share/wayland-sessions/liquid-desktop.desktop\n'
  fi
  BIN=/usr/local/bin
}

# ---------------------------------------------------------------- the Liquid Glass compositor
# Install a list of packages; when the whole list fails (one name unknown on this release), try them one by one
# so a single missing package doesn't take the rest with it.
pkg_install() {
  case "$FAMILY" in
    arch)   PM="sudo pacman -S --needed --noconfirm" ;;
    debian) PM="sudo apt-get install -y" ;;
    fedora) PM="sudo dnf install -y" ;;
    suse)   PM="sudo zypper --non-interactive install" ;;
    # (--noreplace: what's installed already isn't rebuilt; kept in @world, so depclean doesn't take the
    # compositor's libraries away)
    gentoo) PM="sudo emerge $EMERGE_OPTS" ;;
  esac
  [ -n "$DRY" ] && { printf '    $ %s %s\n' "$PM" "$*"; return 0; }
  [ "$FAMILY" = gentoo ] && { emerge_list "$@"; return 0; }
  $PM "$@" && return 0
  warn "Some packages weren't found; installing the rest one by one…"
  for p in "$@"; do say "  $p…"; $PM "$p" || warn "  couldn't install $p"; done
}

# Gentoo: retrying package by package means a dependency calculation (and maybe hours of compiling) each time, so
# instead the ones emerge can't install as things are (unknown here, masked, or only in ~arch) are found first and
# named, and the rest go in one emerge that carries on past a package that fails to build (--keep-going).
emerge_list() {
  OK="" SKIP=""
  for p in "$@"; do
    # (no portageq, which comes with Portage itself: no way to tell, so emerge is given everything)
    if ! have portageq || [ -n "$(portageq best_visible / "$p" 2>/dev/null)" ]; then OK="$OK $p"; else SKIP="$SKIP $p"; fi
  done
  [ -n "$SKIP" ] && warn "Skipping what emerge can't install as things are (unknown, masked or ~arch only):$SKIP"
  [ -n "$OK" ] || return 0
  # shellcheck disable=SC2086
  sudo emerge $EMERGE_OPTS --keep-going=y $OK || warn "Some packages didn't install (emerge's messages above say why); carrying on with the rest."
}

install_compositor() {
  # the Arch package builds and installs it itself (/usr/lib/liquid-desktop/liquid-compositor)
  [ "$FAMILY" = arch ] && return 0
  SRC_DIR="$WORK/LiquidDesktop"
  # rebuild only when its source, the build script or the machine changed, and the installed one still runs
  # (a distro upgrade can take away a library it was linked against)
  STAMP=""
  [ -z "$DRY" ] && STAMP="$(find "$SRC_DIR/compositor" "$SRC_DIR/tools/build-compositor.sh" -type f -not -path '*/build/*' | sort | xargs cat | sha256sum | cut -d' ' -f1) $(uname -m)"
  if [ -z "$DRY" ] && [ -x "$GLASS_DIR/liquid-compositor" ] && [ "$(cat "$GLASS_DIR/liquid-compositor.stamp" 2>/dev/null)" = "$STAMP" ] \
     && "$GLASS_DIR/liquid-compositor" --version >/dev/null 2>&1; then
    say "The compositor is up to date."
    return 0
  fi

  say "Installing what building the compositor needs…"
  case "$FAMILY" in
    debian) pkg_install git build-essential meson ninja-build pkg-config cmake libwayland-dev wayland-protocols libxkbcommon-dev \
              libinput-dev libpixman-1-dev libdrm-dev libgbm-dev libegl-dev libgles-dev libvulkan-dev glslang-tools libseat-dev \
              libudev-dev libdisplay-info-dev hwdata libxcb1-dev libxcb-icccm4-dev libxcb-render-util0-dev libxcb-res0-dev \
              libxcb-composite0-dev libxcb-xfixes0-dev libxcb-ewmh-dev xwayland ;;
    fedora) pkg_install git gcc meson ninja-build pkgconf cmake wayland-devel wayland-protocols-devel libxkbcommon-devel libinput-devel \
              pixman-devel libdrm-devel mesa-libgbm-devel mesa-libEGL-devel mesa-libGLES-devel vulkan-loader-devel glslang \
              libseat-devel systemd-devel libdisplay-info-devel hwdata libxcb-devel xcb-util-wm-devel xcb-util-renderutil-devel \
              xorg-x11-server-Xwayland ;;
    suse)   pkg_install git gcc meson ninja pkgconf cmake wayland-devel wayland-protocols-devel libxkbcommon-devel libinput-devel \
              libpixman-1-0-devel libdrm-devel libgbm-devel Mesa-libEGL-devel Mesa-libGLESv2-devel vulkan-devel glslang-devel \
              libseat-devel libudev-devel libdisplay-info-devel hwdata libxcb-devel xcb-util-wm-devel xcb-util-renderutil-devel xwayland ;;
    gentoo) pkg_install dev-vcs/git dev-build/meson dev-build/ninja dev-util/pkgconf dev-build/cmake dev-libs/wayland dev-util/wayland-scanner \
              dev-libs/wayland-protocols x11-libs/libxkbcommon dev-libs/libinput x11-libs/pixman x11-libs/libdrm media-libs/mesa \
              media-libs/vulkan-loader dev-util/vulkan-headers dev-util/glslang sys-auth/seatd virtual/libudev media-libs/libdisplay-info \
              dev-libs/libliftoff sys-apps/hwdata x11-libs/libxcb x11-libs/xcb-util-wm x11-libs/xcb-util-renderutil x11-base/xwayland ;;
  esac

  say "Building the compositor (a few minutes the first time: it may build wlroots and SceneFX too)…"
  if [ -n "$DRY" ]; then
    printf '    $ LIQUID_COMPOSITOR_BUILD=%s LIQUID_COMPOSITOR_DEST=%s sh %s\n' "$WORK/cbuild" "$WORK/cout" "$SRC_DIR/tools/build-compositor.sh"
    printf '    $ sudo install -Dm755 %s %s\n' "$WORK/cout/liquid-compositor" "$GLASS_DIR/liquid-compositor"
    return 0
  fi
  if ! LIQUID_COMPOSITOR_BUILD="$WORK/cbuild" LIQUID_COMPOSITOR_DEST="$WORK/cout" sh "$SRC_DIR/tools/build-compositor.sh" >"$WORK/compositor-build.log" 2>&1 \
     || ! "$WORK/cout/liquid-compositor" --version >/dev/null 2>&1; then
    cp "$WORK/compositor-build.log" "${TMPDIR:-/tmp}/liquid-desktop-compositor-build.log" 2>/dev/null || true
    tail -n 15 "$WORK/compositor-build.log" | sed 's/^/    /' >&2
    if [ -x "$GLASS_DIR/liquid-compositor" ]; then
      warn "The compositor didn't build (full log: ${TMPDIR:-/tmp}/liquid-desktop-compositor-build.log); keeping the one installed before."
      return 0
    fi
    die "The compositor didn't build (full log: ${TMPDIR:-/tmp}/liquid-desktop-compositor-build.log). LiquidDesktop's session needs it; the desktop still runs in a window (liquid-desktop)."
  fi
  sudo install -Dm755 "$WORK/cout/liquid-compositor" "$GLASS_DIR/liquid-compositor"
  echo "$STAMP" | sudo tee "$GLASS_DIR/liquid-compositor.stamp" >/dev/null
  # the picom that X11 versions built isn't used any more
  sudo rm -f "$GLASS_DIR/picom" "$GLASS_DIR/picom.stamp"
  say "Installed the compositor to $GLASS_DIR/liquid-compositor."
}

if [ "$FAMILY" = arch ]; then install_arch; else install_generic; fi
install_compositor

# ---------------------------------------------------------------- next steps
DM=""
for d in sddm gdm gdm3 lightdm ly lxdm greetd; do
  systemctl is-enabled "$d.service" >/dev/null 2>&1 && { DM="$d"; break; }
done
# OpenRC (Gentoo, Artix…): one display-manager service, which one it starts is in /etc/conf.d/display-manager
if [ -z "$DM" ] && have rc-update && rc-update show default 2>/dev/null | grep -qE '^ *(display-manager|greetd) '; then
  DM="$(sed -n 's/^DISPLAYMANAGER="\{0,1\}\([^"]*\)"\{0,1\}/\1/p' /etc/conf.d/display-manager 2>/dev/null)"
  rc-update show default 2>/dev/null | grep -q '^ *greetd ' && DM=greetd
  DM="${DM:-display-manager}"
fi
echo
if [ "$ACTION" = update ]; then
  say "LiquidDesktop is up to date."
  echo "    Log out and back in (or restart LiquidDesktop) to use the new version."
  exit 0
fi
say "LiquidDesktop is installed."
if [ -n "$DM" ]; then
  echo "    Log out, then pick “LiquidDesktop” in the session menu of your login screen ($DM)."
else
  echo "    No login screen (display manager) is enabled. Either:"
  case "$FAMILY" in
    arch)   echo "      • sudo pacman -S sddm && sudo systemctl enable sddm   — then reboot and pick LiquidDesktop" ;;
    debian) echo "      • sudo apt install sddm && sudo systemctl enable sddm — then reboot and pick LiquidDesktop" ;;
    fedora) echo "      • sudo dnf install sddm && sudo systemctl enable sddm — then reboot and pick LiquidDesktop" ;;
    suse)   echo "      • sudo zypper install sddm && sudo systemctl enable sddm — then reboot and pick LiquidDesktop" ;;
    gentoo) if have systemctl && [ -d /run/systemd/system ]; then
              echo "      • sudo emerge x11-misc/sddm && sudo systemctl enable sddm — then reboot and pick LiquidDesktop"
            else
              echo "      • sudo emerge x11-misc/sddm gui-libs/display-manager-init, set DISPLAYMANAGER=\"sddm\" in /etc/conf.d/display-manager,"
              echo "        then sudo rc-update add display-manager default — reboot and pick LiquidDesktop"
            fi ;;
  esac
  echo "      • or start it from a TTY: log in on the console and run  $BIN/liquid-desktop-session"
fi
echo "    Try it in a window:  liquid-desktop        Full session in a window:  liquid-desktop-nested"
echo "    Remove it later:     curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --uninstall"
}

main "$@"
