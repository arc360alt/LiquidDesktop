#!/bin/sh
# Runs the real LiquidDesktop session (window manager + compositor + Linux apps) inside a window.
#   tools/nested.sh [WIDTHxHEIGHT]
# On Wayland this uses rootful Xwayland, which renders on your GPU (fast). Otherwise it falls back to
# Xephyr, which only has software rendering, so expect it to be slow there.
HERE="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
SIZE="${1:-1440x900}"
N=7
while [ -e /tmp/.X$N-lock ] || [ -e /tmp/.X11-unix/X$N ]; do N=$((N+1)); done
D=:$N
# -noreset: an X server resets when its last client disconnects, and rootful Xwayland crashes doing that. The
# session restarts LiquidDesktop after a crash (session/liquid-desktop-session-inner); the display must outlive it.
if [ -n "$WAYLAND_DISPLAY" ] && command -v Xwayland >/dev/null && [ "$LIQUID_NESTED" != xephyr ]; then
  # (LIQUID_XWAYLAND_FULLSCREEN=1, from nested-x11.sh --gpu: filling a compositor's window, which is the "screen")
  # (-geometry too: without it a full-window Xwayland keeps its default 800x600 screen inside the window)
  if [ "$LIQUID_XWAYLAND_FULLSCREEN" = 1 ]; then Xwayland $D -fullscreen -geometry "$SIZE" -ac -noreset &
  else Xwayland $D -geometry "$SIZE" -decorate -ac -noreset &
  fi
  XEPHYR=""
else
  XEPHYR=1
  command -v Xephyr >/dev/null || { echo "Need Xwayland (on Wayland) or Xephyr to run a nested session (on X11: tools/nested-x11.sh)"; exit 1; }
  # LIQUID_XEPHYR_GRAB=1: Ctrl+Shift grabs the keyboard into the window (so Super shortcuts reach the nested
  # desktop, not the one it runs on); LIQUID_XEPHYR_RESIZE=1: resizing the window resizes its screen
  GRAB="-no-host-grab"; [ "$LIQUID_XEPHYR_GRAB" = 1 ] && GRAB=""
  RESIZE=""; [ "$LIQUID_XEPHYR_RESIZE" = 1 ] && RESIZE="-resizeable"
  # shellcheck disable=SC2086
  Xephyr $D -screen "$SIZE" $GRAB $RESIZE -title "LiquidDesktop (nested session)" -ac -glamor -noreset &
  XPID=$!
  sleep 1.5
  # glamor (drawing with the host's GPU) can fail on some drivers: then without it
  if ! kill -0 $XPID 2>/dev/null; then
    echo "Xephyr couldn't start with glamor: trying without it" >&2
    # shellcheck disable=SC2086
    Xephyr $D -screen "$SIZE" $GRAB $RESIZE -title "LiquidDesktop (nested session)" -ac -noreset &
  fi
fi
XPID=$!
sleep 1.5
kill -0 $XPID 2>/dev/null || { echo "The nested X server didn't start" >&2; exit 1; }
# Software OpenGL means no GPU: LiquidDesktop must draw with Chromium's software compositor (its GPU path on
# llvmpipe leaves windows empty: only picom's blur showed where they should be, and no wallpaper), and picom uses
# its cheapest settings. Xephyr never gives its clients the host's GPU (-glamor only speeds up Xephyr itself; GLX
# inside it is always llvmpipe), so it's software there without asking: glxinfo is in an optional package, and
# without it the session's own llvmpipe check can't tell.
SOFT=""
if [ -n "$XEPHYR" ] || DISPLAY=$D glxinfo -B 2>/dev/null | grep -i "renderer string" | grep -qiE "llvmpipe|softpipe|swrast"; then
  SOFT=1
  DEFAULT_PICOM="--backend xrender --blur-method box --blur-size 5 --no-fading-openclose --shadow-radius 12"
else
  DEFAULT_PICOM=""
fi
# you are already logged in, so the nested session skips the login screen
[ -n "$SOFT" ] && export LIQUID_SOFTWARE_RENDERING=1 LIQUID_NESTED_SOFTWARE=1
DISPLAY=$D LIQUID_SKIP_LOGIN=1 LIQUID_NESTED_SESSION=1 LIQUID_PICOM_ARGS="${LIQUID_PICOM_ARGS:-$DEFAULT_PICOM}" DBUS_SESSION_BUS_ADDRESS= "$HERE/session/liquid-desktop-session"
kill $XPID 2>/dev/null
