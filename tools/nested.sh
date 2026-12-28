#!/bin/sh
# Runs the real LiquidDesktop session (compositor + window manager + Linux apps) inside a window, on any desktop:
# Wayland or X11, including from inside LiquidDesktop itself. The session's compositor (compositor/) simply opens
# as a window there (wlroots' wayland or x11 backend), on your GPU; each monitor it has is a window of its own.
#   tools/nested.sh [WIDTHxHEIGHT] [options]          (or: npm run nested -- [options])
#     --dual [SECONDxH]  a second monitor, to its right (a second window): close that window to unplug it
#     --my-profile       use your own settings and widgets (~/.config/LiquidDesktop) instead of the test profile
#     --fresh            start the test profile from scratch (as a first login: Setup Assistant and all)
#     --soft             software rendering (no GPU), as on a machine without a graphics driver
#
# Settings: inside a running LiquidDesktop, your own profile is in use by it (two copies sharing it would overwrite
# each other's settings), so the window gets a test profile of its own, kept in ~/.local/share/liquid-desktop-test
# between runs. Elsewhere your own profile is used, unless you say otherwise. The test copy doesn't start KDE
# Connect (it would fight your session's for your phone).
# Keyboard: while the pointer is over the window, it gets your keys, Super shortcuts included where the desktop
# around it lets them through.
HERE="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
SIZE="" DUAL="" SECOND="" PROFILE=auto FRESH="" SOFT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dual) DUAL=1; case "$2" in [0-9]*x[0-9]*) SECOND="$2"; shift ;; esac ;;
    --my-profile) PROFILE=mine ;;
    --test-profile) PROFILE=test ;;
    --fresh) FRESH=1; PROFILE=test ;;
    --soft) SOFT=1 ;;
    --gpu) ;;   # (always on the GPU now; kept so old commands still work)
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    [0-9]*x[0-9]*) SIZE="$1" ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 1 ;;
  esac
  shift
done
[ -n "$WAYLAND_DISPLAY" ] || [ -n "$DISPLAY" ] || { echo "This needs a desktop to open its window on (no WAYLAND_DISPLAY or DISPLAY)" >&2; exit 1; }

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

# ---------------------------------------------------------------- the window's size
SIZE="${SIZE:-1440x900}"
SECOND="${SECOND:-$SIZE}"
for S in "$SIZE" "$SECOND"; do
  echo "$S" | grep -Eq '^[0-9]+x[0-9]+$' || { echo "Not a size: $S (use WIDTHxHEIGHT, like 1280x800)"; exit 1; }
done
# The compositor's pretend-monitor list (compositor/output.c, fake_monitors): the first window takes the main
# monitor's size, each further entry opens another window. "*" marks the main one.
if [ -n "$DUAL" ]; then
  LIQUID_FAKE_MONITORS="*${SIZE}+0+0,${SECOND}+${SIZE%x*}+0"
  echo "Two monitors: close the second window to unplug it; Settings › Displays arranges them."
else
  LIQUID_FAKE_MONITORS="*${SIZE}+0+0"
fi
export LIQUID_FAKE_MONITORS

# ---------------------------------------------------------------- the session
[ -n "$SOFT" ] && export LIQUID_NESTED_SOFTWARE=1
# you are already logged in, so the nested session skips the login screen; it gets a D-Bus of its own
LIQUID_SKIP_LOGIN=1 LIQUID_NESTED_SESSION=1 DBUS_SESSION_BUS_ADDRESS= exec "$HERE/session/liquid-desktop-session"
