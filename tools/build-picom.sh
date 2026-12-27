#!/bin/sh
# Builds picom with LiquidDesktop's Liquid Glass pass (tools/picom/liquid-glass.patch) and puts it where the
# session looks for it: ~/.local/share/liquid-desktop/bin/picom. The system's picom stays as it is (the session
# goes back to it if this one doesn't start).
#
# What the patch does: picom's dual_kawase blur ends with an upsample pass drawn straight onto the screen. For
# LiquidDesktop's glass blur windows ("LiquidBlur r<radius> glass", main/session/wm.js) that pass bends the backdrop through
# a rounded glass edge (Snell's law, a little apart per colour), lets it through clearer at the edge, and lights
# the rim. It's part of the frame picom draws anyway: live, at the screen's refresh rate.
#
#   tools/build-picom.sh            fetch picom v13, patch, build, install
#   tools/build-picom.sh --deps     only print the command that installs what building needs
#   tools/build-picom.sh --remove   go back to the system's picom
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=v13
# install.sh builds in its own temporary folder and installs system-wide, so both can be moved
SRC="${LIQUID_PICOM_SRC:-${XDG_CACHE_HOME:-$HOME/.cache}/liquid-desktop/picom-$VERSION}"
DEST="${LIQUID_PICOM_DEST:-${XDG_DATA_HOME:-$HOME/.local/share}/liquid-desktop/bin}"
PATCH="$HERE/tools/picom/liquid-glass.patch"

deps() {
  if command -v xbps-install >/dev/null; then
    echo "sudo xbps-install -S git meson ninja pkg-config gcc libconfig-devel libev-devel uthash pcre2-devel dbus-devel libepoxy-devel pixman-devel libX11-devel libxcb-devel xcb-util-devel xcb-util-image-devel xcb-util-renderutil-devel MesaLib-devel"
  elif command -v pacman >/dev/null; then
    echo "sudo pacman -S --needed git meson ninja pkgconf gcc libconfig libev uthash pcre2 dbus libepoxy pixman libx11 libxcb xcb-util xcb-util-image xcb-util-renderutil mesa"
  elif command -v apt-get >/dev/null; then
    echo "sudo apt-get install git meson ninja-build pkg-config gcc libconfig-dev libev-dev uthash-dev libpcre2-dev libdbus-1-dev libepoxy-dev libpixman-1-dev libx11-xcb-dev libxcb1-dev libxcb-composite0-dev libxcb-damage0-dev libxcb-dpms0-dev libxcb-glx0-dev libxcb-image0-dev libxcb-present-dev libxcb-randr0-dev libxcb-render0-dev libxcb-render-util0-dev libxcb-shape0-dev libxcb-util-dev libxcb-xfixes0-dev libxcb-sync-dev libxext-dev libgl-dev libegl-dev"
  elif command -v dnf >/dev/null; then
    echo "sudo dnf install git meson ninja-build pkgconf gcc libconfig-devel libev-devel uthash-devel pcre2-devel dbus-devel libepoxy-devel pixman-devel libX11-devel libxcb-devel xcb-util-devel xcb-util-image-devel xcb-util-renderutil-devel mesa-libGL-devel mesa-libEGL-devel"
  elif command -v zypper >/dev/null; then
    echo "sudo zypper install git meson ninja pkgconf gcc libconfig-devel libev-devel uthash-devel pcre2-devel dbus-1-devel libepoxy-devel libpixman-1-0-devel libX11-devel libxcb-devel xcb-util-devel xcb-util-image-devel xcb-util-renderutil-devel Mesa-libGL-devel Mesa-libEGL-devel"
  else
    echo "(install: git meson ninja pkg-config, and the development files of libconfig libev uthash pcre2 dbus epoxy pixman x11 xcb xcb-util xcb-image xcb-renderutil gl egl)"
  fi
}

case "$1" in
  --deps) deps; exit 0 ;;
  --remove) rm -f "$DEST/picom"; echo "Removed $DEST/picom: the session uses the system's picom from the next login."; exit 0 ;;
esac

for t in git meson ninja pkg-config cc; do
  command -v "$t" >/dev/null || { echo "$t is missing. Install what building needs with:"; echo; echo "  $(deps)"; exit 1; }
done

if [ ! -d "$SRC/.git" ]; then
  mkdir -p "$(dirname "$SRC")"
  git clone --depth 1 --branch "$VERSION" https://github.com/yshui/picom.git "$SRC"
fi
cd "$SRC"
git checkout -q -- . && git clean -qfd -e build
git apply "$PATCH"
if [ ! -d build ]; then
  meson setup build --buildtype=release -Dwith_docs=false -Dunittest=false \
    || { echo; echo "meson couldn't configure picom (a library missing?). Install what building needs with:"; echo; echo "  $(deps)"; exit 1; }
fi
ninja -C build
mkdir -p "$DEST"
install -m 755 build/src/picom "$DEST/picom"
echo
echo "Installed $DEST/picom."
echo "Log out and back in (or restart the nested session) to use it. To go back: $0 --remove"
