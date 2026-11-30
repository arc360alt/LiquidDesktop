#!/bin/sh
# Runs the LiquidDesktop session in a window on an X11 desktop — including from inside LiquidDesktop itself.
# (tools/nested.sh does this on Wayland with Xwayland; on X11 there's no Wayland to put Xwayland in, so this uses
# Xephyr, an X server in a window. It offers to install it.)
#   tools/nested-x11.sh [WIDTHxHEIGHT] [options]          (or: npm run nested:x11 -- [options])
#     --dual [SECONDxH]  two monitors side by side (tools/nested-dual.sh): unplug/plug/swap them from a terminal
#     --my-profile       use your own settings and widgets (~/.config/LiquidDesktop) instead of the test profile
#     --fresh            start the test profile from scratch (as a first login: Setup Assistant and all)
#
# Settings: inside a running LiquidDesktop, your own profile is in use by it — two copies sharing it would
# overwrite each other's settings — so the window gets a test profile of its own (kept in
# ~/.local/share/liquid-desktop-test between runs). Elsewhere (XFCE, KDE on X11…) your own profile is used, unless
# you say otherwise. The test copy doesn't start KDE Connect (it would fight your session's for your phone).
#
# Keyboard: press Ctrl+Shift in the window to give it the whole keyboard (so Super shortcuts reach the nested
# desktop, not yours); Ctrl+Shift again gives it back. Resize the window to resize its screen.
# Graphics: Xephyr has no GPU, so the nested desktop uses software rendering (no blur); it's for testing behaviour.
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
SIZE="" DUAL="" SECOND="" PROFILE=auto FRESH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dual) DUAL=1; case "$2" in [0-9]*x[0-9]*) SECOND="$2"; shift ;; esac ;;
    --my-profile) PROFILE=mine ;;
    --test-profile) PROFILE=test ;;
    --fresh) FRESH=1; PROFILE=test ;;
    -h|--help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    [0-9]*x[0-9]*) SIZE="$1" ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 1 ;;
  esac
  shift
done
[ -n "$DISPLAY" ] || { echo "This needs an X11 desktop to open its window on (no DISPLAY)" >&2; exit 1; }

# ---------------------------------------------------------------- Xephyr
if ! command -v Xephyr >/dev/null; then
  . /etc/os-release 2>/dev/null
  case " $ID $ID_LIKE " in
    *" arch "*) PKG="sudo pacman -S --needed xorg-server-xephyr" ;;
    *" debian "*|*" ubuntu "*) PKG="sudo apt install xserver-xephyr" ;;
    *" fedora "*|*" rhel "*) PKG="sudo dnf install xorg-x11-server-Xephyr" ;;
    *" opensuse"*|*" suse "*) PKG="sudo zypper install xorg-x11-server-Xephyr" ;;
    *) PKG="" ;;
  esac
  echo "Xephyr (an X server in a window) is needed to run LiquidDesktop in a window on X11."
  if [ -n "$PKG" ] && [ -t 0 ]; then
    printf 'Install it now with "%s"? [y/N] ' "$PKG"
    read -r ans
    case "$ans" in y|Y|yes) $PKG || exit 1 ;; *) echo "Install it with: $PKG"; exit 1 ;; esac
  else
    echo "Install it with your package manager${PKG:+: $PKG}"; exit 1
  fi
  command -v Xephyr >/dev/null || { echo "Xephyr still isn't there" >&2; exit 1; }
fi

# ---------------------------------------------------------------- the profile
if [ "$PROFILE" = auto ]; then
  if [ "$XDG_CURRENT_DESKTOP" = LiquidDesktop ]; then PROFILE=test; else PROFILE=mine; fi
fi
if [ "$PROFILE" = test ]; then
  TEST_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/liquid-desktop-test"
  if [ -n "$FRESH" ] && [ -d "$TEST_DIR" ]; then rm -rf "$TEST_DIR"; fi
  mkdir -p "$TEST_DIR"
  export LIQUID_PROFILE="$TEST_DIR" LIQUID_NO_KDECONNECT=1
  echo "Using the test profile ($TEST_DIR)${FRESH:+, from scratch}. Your own settings aren't touched."
elif [ "$XDG_CURRENT_DESKTOP" = LiquidDesktop ]; then
  echo "Warning: using your own profile while LiquidDesktop is running — both copies will change the same settings." >&2
fi

# ---------------------------------------------------------------- a size that fits this screen
if [ -z "$SIZE" ]; then
  SIZE=1440x900
  if command -v xrandr >/dev/null; then
    # the main monitor's size: keep the window (both monitors, with --dual) within ~85% of it
    MON="$(xrandr --query 2>/dev/null | awk '/ connected primary [0-9]/ { split($4, a, "+"); print a[1]; exit }')"
    [ -z "$MON" ] && MON="$(xrandr --query 2>/dev/null | awk '/ connected [0-9]/ { split($3, a, "+"); print a[1]; exit }')"
    if [ -n "$MON" ]; then
      MW=${MON%x*}; MH=${MON#*x}
      W=$((MW * 85 / 100)); H=$((MH * 85 / 100))
      [ -n "$DUAL" ] && W=$((W / 2))
      [ "$W" -gt 1600 ] && W=1600; [ "$H" -gt 1000 ] && H=1000
      SIZE="${W}x${H}"
    fi
  fi
fi

export LIQUID_NESTED=xephyr LIQUID_XEPHYR_GRAB=1
echo "Tip: press Ctrl+Shift in the window to send it the whole keyboard (Super shortcuts too); again to give it back."
if [ -n "$DUAL" ]; then
  exec "$HERE/nested-dual.sh" "$SIZE" "${SECOND:-$SIZE}"
fi
export LIQUID_XEPHYR_RESIZE=1
exec "$HERE/nested.sh" "$SIZE"
