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
# On every family it also builds LiquidDesktop's Liquid Glass compositor (picom with tools/picom/liquid-glass.patch)
# into /usr/local/lib/liquid-desktop/picom. If that build fails, the desktop still works with the distro's picom
# (plain blur instead of the refracting glass). Updating rebuilds it only when the patch changed.
#
# Options (after `sh -s --` when piping, e.g. `curl … | sh -s -- --uninstall`):
#   --update      update an existing install to the latest version (same as installing again)
#   --uninstall   remove LiquidDesktop
#   --minimal     skip the optional Control Center helpers (Wi-Fi, volume, brightness, Bluetooth, media)
#   --no-glass    don't build the Liquid Glass compositor (use the distro's picom)
#   --dry-run     only print what would be done
# Environment: LIQUID_REPO (git URL), LIQUID_BRANCH (default: main), LIQUID_DISTRO (force arch|debian|fedora|suse)
# Everything runs inside main(), so when this script is piped from curl the shell reads all of it
# before running anything (no half-run installs, no "failure writing output" from curl).
main() {
set -e

REPO="${LIQUID_REPO:-https://github.com/arc360alt/LiquidDesktop.git}"
BRANCH="${LIQUID_BRANCH:-main}"
PREFIX=/opt/liquid-desktop
GLASS_DIR=/usr/local/lib/liquid-desktop
ACTION=install MINIMAL="${LIQUID_MINIMAL:-}" NOGLASS="${LIQUID_NO_GLASS:-}" DRY=""
for a in "$@"; do
  case "$a" in
    --uninstall|uninstall) ACTION=uninstall ;;
    --update|update|--upgrade) ACTION=update ;;
    --minimal) MINIMAL=1 ;;
    --no-glass) NOGLASS=1 ;;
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
  esac
done
[ -n "$LIQUID_DISTRO" ] && FAMILY="$LIQUID_DISTRO"   # override, e.g. for testing: arch | debian | fedora | suse
[ -n "$FAMILY" ] || die "Sorry, ${PRETTY_NAME:-this distro} isn't supported by the installer yet. See the README to install by hand."
say "Detected ${PRETTY_NAME:-$ID} ($FAMILY)${DRY:+ — dry run, nothing will be changed}"
[ "$ACTION" = update ] && say "Updating LiquidDesktop to the latest version…"

AUR_HELPER=""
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
      /usr/share/xsessions/liquid-desktop.desktop /usr/share/applications/liquid-desktop.desktop
    run sudo rm -rf /usr/share/sddm/themes/liquid-desktop /etc/sddm.conf.d/zz-liquid-desktop.conf /usr/share/xdg-desktop-portal/portals/liquiddesktop.portal \
      /usr/share/applications/liquid-desktop-files.desktop /usr/local/bin/liquid-desktop-open
  fi
  if [ -d "$GLASS_DIR" ]; then
    say "Removing the Liquid Glass compositor ($GLASS_DIR)…"
    run sudo rm -rf "$GLASS_DIR"
  fi
  say "LiquidDesktop has been removed. (Your settings stay in ~/.config/LiquidDesktop.)"
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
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
    run sudo pacman -S --needed --noconfirm --asdeps networkmanager wireplumber brightnessctl bluez-utils playerctl upower xorg-xwayland mesa-utils flatpak pacman-contrib archlinux-appstream-data xorg-xinput kvantum sassc udisks2 || true
    # power modes (Settings › Battery); on its own, since it conflicts with tlp and that mustn't stop the rest
    run sudo pacman -S --needed --noconfirm --asdeps power-profiles-daemon || true
  fi
  BIN=/usr/bin
}

# ---------------------------------------------------------------- other distros: /opt install
install_generic() {
  case "$FAMILY" in
    debian)
      say "Installing dependencies with apt…"
      run sudo apt-get update
      run sudo apt-get install -y git nodejs npm picom python3 xdg-utils xserver-xorg-core x11-xserver-utils xsettingsd \
        libnss3 libgtk-3-0 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2
      # the ALSA library was renamed on newer Ubuntu/Debian
      run sudo apt-get install -y libasound2t64 2>/dev/null || run sudo apt-get install -y libasound2
      [ -z "$MINIMAL" ] && { run sudo apt-get install -y network-manager wireplumber brightnessctl bluez playerctl upower mesa-utils flatpak udisks2 || true; }
      ;;
    fedora)
      say "Installing dependencies with dnf…"
      run sudo dnf install -y git nodejs npm picom python3 xdg-utils xorg-x11-server-Xorg xrdb xsettingsd nss gtk3 mesa-libgbm alsa-lib libXScrnSaver libXtst
      [ -z "$MINIMAL" ] && { run sudo dnf install -y NetworkManager wireplumber brightnessctl bluez playerctl upower glx-utils flatpak udisks2 || true; }
      ;;
    suse)
      say "Installing dependencies with zypper…"
      run sudo zypper --non-interactive install git nodejs npm picom python3 xdg-utils xorg-x11-server mozilla-nss gtk3-tools libgtk-3-0 libgbm1 alsa
      [ -z "$MINIMAL" ] && { run sudo zypper --non-interactive install NetworkManager wireplumber brightnessctl bluez playerctl upower Mesa-demo-x flatpak udisks2 || true; }
      ;;
  esac
  fetch
  say "Installing JavaScript dependencies and Electron (this takes a minute)…"
  if [ -z "$DRY" ]; then (cd "$WORK/LiquidDesktop" && npm ci --no-audit --no-fund); else printf '    $ (cd %s && npm ci)\n' "$WORK/LiquidDesktop"; fi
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
  say "Adding LiquidDesktop to the login screen…"
  if [ -z "$DRY" ]; then
    sed "s#/usr/bin/#/usr/local/bin/#g" "$WORK/LiquidDesktop/packaging/liquid-desktop.xsession.desktop" > "$WORK/xsession.desktop"
    sudo install -Dm644 "$WORK/xsession.desktop" /usr/share/xsessions/liquid-desktop.desktop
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
    printf '    $ sudo install … /usr/share/xsessions/liquid-desktop.desktop\n'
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
  esac
  [ -n "$DRY" ] && { printf '    $ %s %s\n' "$PM" "$*"; return 0; }
  $PM "$@" && return 0
  warn "Some packages weren't found; installing the rest one by one…"
  for p in "$@"; do $PM "$p" >/dev/null 2>&1 || warn "  couldn't install $p"; done
}

install_glass() {
  [ -n "$NOGLASS" ] && { say "Skipping the Liquid Glass compositor (--no-glass)."; return 0; }
  SRC_DIR="$WORK/LiquidDesktop"
  PATCH="$SRC_DIR/tools/picom/liquid-glass.patch"
  if [ -z "$DRY" ] && [ ! -f "$PATCH" ]; then
    warn "This version has no Liquid Glass patch; keeping the distro's picom."
    return 0
  fi
  # rebuild only when the patch, the build script or the machine changed, and the installed one still runs
  # (a distro upgrade can take away a library it was linked against)
  STAMP=""
  [ -z "$DRY" ] && STAMP="$(cat "$PATCH" "$SRC_DIR/tools/build-picom.sh" | sha256sum | cut -d' ' -f1) $(uname -m)"
  if [ -z "$DRY" ] && [ -x "$GLASS_DIR/picom" ] && [ "$(cat "$GLASS_DIR/picom.stamp" 2>/dev/null)" = "$STAMP" ] \
     && "$GLASS_DIR/picom" --version >/dev/null 2>&1; then
    say "The Liquid Glass compositor is up to date."
    return 0
  fi

  say "Installing what building the Liquid Glass compositor needs…"
  case "$FAMILY" in
    arch)   pkg_install git base-devel meson ninja pkgconf libconfig libev uthash pcre2 dbus libepoxy pixman libx11 libxcb \
              xcb-util xcb-util-image xcb-util-renderutil mesa ;;
    debian) pkg_install git build-essential meson ninja-build pkg-config libconfig-dev libev-dev uthash-dev libpcre2-dev \
              libdbus-1-dev libepoxy-dev libpixman-1-dev libx11-dev libx11-xcb-dev libxcb1-dev libxcb-composite0-dev \
              libxcb-damage0-dev libxcb-glx0-dev libxcb-image0-dev libxcb-present-dev libxcb-randr0-dev libxcb-render0-dev \
              libxcb-render-util0-dev libxcb-shape0-dev libxcb-util-dev libxcb-xfixes0-dev libxcb-sync-dev libxext-dev \
              libgl-dev libegl-dev ;;
    fedora) pkg_install git gcc meson ninja-build pkgconf libconfig-devel libev-devel uthash-devel pcre2-devel dbus-devel \
              libepoxy-devel pixman-devel libX11-devel libxcb-devel xcb-util-devel xcb-util-image-devel \
              xcb-util-renderutil-devel mesa-libGL-devel mesa-libEGL-devel ;;
    suse)   pkg_install git gcc meson ninja pkgconf libconfig-devel libev-devel uthash-devel pcre2-devel dbus-1-devel \
              libepoxy-devel libpixman-1-0-devel libX11-devel libxcb-devel xcb-util-devel xcb-util-image-devel \
              xcb-util-renderutil-devel Mesa-libGL-devel Mesa-libEGL-devel ;;
  esac

  say "Building the Liquid Glass compositor (picom + LiquidDesktop's glass pass, about a minute)…"
  if [ -n "$DRY" ]; then
    printf '    $ LIQUID_PICOM_SRC=%s LIQUID_PICOM_DEST=%s sh %s\n' "$WORK/picom" "$WORK/picom-out" "$SRC_DIR/tools/build-picom.sh"
    printf '    $ sudo install -Dm755 %s %s\n' "$WORK/picom-out/picom" "$GLASS_DIR/picom"
    return 0
  fi
  if ! LIQUID_PICOM_SRC="$WORK/picom" LIQUID_PICOM_DEST="$WORK/picom-out" sh "$SRC_DIR/tools/build-picom.sh" >"$WORK/picom-build.log" 2>&1 \
     || ! "$WORK/picom-out/picom" --version >/dev/null 2>&1; then
    cp "$WORK/picom-build.log" "${TMPDIR:-/tmp}/liquid-desktop-picom-build.log" 2>/dev/null || true
    tail -n 15 "$WORK/picom-build.log" | sed 's/^/    /' >&2
    warn "The Liquid Glass compositor didn't build (full log: ${TMPDIR:-/tmp}/liquid-desktop-picom-build.log)."
    warn "LiquidDesktop still works, with the distro's picom (plain blur). Updating later tries again."
    return 0
  fi
  sudo install -Dm755 "$WORK/picom-out/picom" "$GLASS_DIR/picom"
  echo "$STAMP" | sudo tee "$GLASS_DIR/picom.stamp" >/dev/null
  say "Installed the Liquid Glass compositor to $GLASS_DIR/picom."
}

if [ "$FAMILY" = arch ]; then install_arch; else install_generic; fi
install_glass

# ---------------------------------------------------------------- next steps
DM=""
for d in sddm gdm gdm3 lightdm ly lxdm greetd; do
  systemctl is-enabled "$d.service" >/dev/null 2>&1 && { DM="$d"; break; }
done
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
  esac
  echo "      • or start it from a TTY with startx:  echo 'exec $BIN/liquid-desktop-session' > ~/.xinitrc && startx"
fi
echo "    Try it in a window:  liquid-desktop        Full session in a window:  liquid-desktop-nested"
echo "    Remove it later:     curl -fsSL https://raw.githubusercontent.com/arc360alt/LiquidDesktop/main/install.sh | sh -s -- --uninstall"
}

main "$@"
