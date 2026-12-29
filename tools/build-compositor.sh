#!/bin/sh
# Builds liquid-compositor, LiquidDesktop's Wayland compositor (compositor/), and puts it where the session looks
# for it: ~/.local/share/liquid-desktop/bin/liquid-compositor. (A build in compositor/build is found too, so working
# from a checkout needs no install.) wlroots 0.20 and SceneFX 0.5 come from the system when it has them; otherwise
# meson downloads and builds them into the compositor (compositor/subprojects/*.wrap).
#
#   tools/build-compositor.sh            build and install
#   tools/build-compositor.sh --deps     only print the command that installs what building needs
#   tools/build-compositor.sh --remove   remove the installed compositor
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
# install.sh builds in its own temporary folder and installs system-wide, so both can be moved
BUILD="${LIQUID_COMPOSITOR_BUILD:-$HERE/compositor/build}"
DEST="${LIQUID_COMPOSITOR_DEST:-${XDG_DATA_HOME:-$HOME/.local/share}/liquid-desktop/bin}"

# What wlroots, SceneFX and the compositor need to build (wlroots' own dependencies included, for when it's built here)
deps() {
  if command -v xbps-install >/dev/null; then
    echo "sudo xbps-install -S git meson ninja pkg-config gcc wayland-devel wayland-protocols libxkbcommon-devel libinput-devel pixman-devel libdrm-devel MesaLib-devel libseat-devel eudev-libudev-devel libdisplay-info-devel libliftoff-devel hwids libxcb-devel xcb-util-wm-devel xcb-util-renderutil-devel xorg-server-xwayland"
  elif command -v pacman >/dev/null; then
    echo "sudo pacman -S --needed git meson ninja pkgconf gcc wayland wayland-protocols libxkbcommon libinput pixman libdrm mesa seatd libdisplay-info libliftoff hwdata libxcb xcb-util-wm xcb-util-renderutil xorg-xwayland"
  elif command -v apt-get >/dev/null; then
    echo "sudo apt-get install git meson ninja-build pkg-config gcc libwayland-dev wayland-protocols libxkbcommon-dev libinput-dev libpixman-1-dev libdrm-dev libgbm-dev libegl-dev libgles-dev libvulkan-dev glslang-tools libseat-dev libudev-dev libdisplay-info-dev hwdata libxcb1-dev libxcb-icccm4-dev libxcb-render-util0-dev libxcb-res0-dev libxcb-composite0-dev libxcb-xfixes0-dev libxcb-ewmh-dev xwayland"
  elif command -v dnf >/dev/null; then
    echo "sudo dnf install git meson ninja-build pkgconf gcc wayland-devel wayland-protocols-devel libxkbcommon-devel libinput-devel pixman-devel libdrm-devel mesa-libgbm-devel mesa-libEGL-devel mesa-libGLES-devel vulkan-loader-devel glslang libseat-devel systemd-devel libdisplay-info-devel hwdata libxcb-devel xcb-util-wm-devel xcb-util-renderutil-devel xorg-x11-server-Xwayland"
  elif command -v zypper >/dev/null; then
    echo "sudo zypper install git meson ninja pkgconf gcc wayland-devel wayland-protocols-devel libxkbcommon-devel libinput-devel libpixman-1-0-devel libdrm-devel libgbm-devel Mesa-libEGL-devel Mesa-libGLESv2-devel vulkan-devel glslang-devel libseat-devel libudev-devel libdisplay-info-devel hwdata libxcb-devel xcb-util-wm-devel xcb-util-renderutil-devel xwayland"
  elif command -v emerge >/dev/null; then
    echo "sudo emerge --noreplace dev-vcs/git dev-build/meson dev-build/ninja dev-util/pkgconf dev-libs/wayland dev-util/wayland-scanner dev-libs/wayland-protocols x11-libs/libxkbcommon dev-libs/libinput x11-libs/pixman x11-libs/libdrm media-libs/mesa media-libs/vulkan-loader dev-util/vulkan-headers dev-util/glslang sys-auth/seatd virtual/libudev media-libs/libdisplay-info dev-libs/libliftoff sys-apps/hwdata x11-libs/libxcb x11-libs/xcb-util-wm x11-libs/xcb-util-renderutil x11-base/xwayland"
  else
    echo "(install meson, ninja, a C compiler and the development files of wayland, wayland-protocols, xkbcommon, libinput, pixman, libdrm, gbm/EGL/GLES, libseat, udev, libdisplay-info, xcb and xcb-icccm)"
  fi
}

case "$1" in
  --deps) deps; exit 0 ;;
  --remove) rm -f "$DEST/liquid-compositor"; echo "Removed $DEST/liquid-compositor."; exit 0 ;;
esac

command -v meson >/dev/null && command -v ninja >/dev/null || { echo "meson and ninja are needed. Install what building needs with:"; deps; exit 1; }
# A SceneFX checkout patched with an older Liquid Glass patch (compositor/subprojects/packagefiles), or none: meson
# applies the patch only when it downloads SceneFX, so that checkout goes and is fetched again. The checkout remembers
# which patch it got (.liquid-glass-patch, written below).
FX="$HERE/compositor/subprojects/scenefx"
PATCH_ID="$(cksum < "$HERE/compositor/subprojects/packagefiles/scenefx-liquid-glass.patch")"
if [ -d "$FX" ] && [ ! -L "$FX" ] && [ "$(cat "$FX/.liquid-glass-patch" 2>/dev/null)" != "$PATCH_ID" ]; then
  rm -rf "$FX"
  # (the build folder remembers the old checkout's files: start it again)
  [ -f "$BUILD/build.ninja" ] && rm -rf "$BUILD"
fi
if [ -f "$BUILD/build.ninja" ]; then meson setup --reconfigure "$BUILD" "$HERE/compositor" >/dev/null
else meson setup "$BUILD" "$HERE/compositor" || { echo; echo "Setting up the build failed; it may be missing development files. Install them with:"; deps; exit 1; }; fi
[ -d "$FX" ] && [ ! -L "$FX" ] && printf '%s\n' "$PATCH_ID" > "$FX/.liquid-glass-patch"
meson compile -C "$BUILD"
mkdir -p "$DEST"
install -m755 "$BUILD/liquid-compositor" "$DEST/liquid-compositor"
echo "Installed $DEST/liquid-compositor."
