#!/bin/sh
# Starts the whole LiquidDesktop Wayland session headless (no screen, no window: wlroots' headless backend), waits
# for it, takes screenshots, and stops it. For checking a change to the session (compositor/, main/session/…)
# on any machine, over SSH or in CI, without logging in to it. (UI-only changes are quicker with tools/shot.js.)
#   tools/wl-test.sh [OUTDIR] [options]                  (or: npm run test:wayland -- [options])
#     --size WxH        the monitor (default 1440x900); --dual adds a second one to its right
#     --app 'CMD'       start a Linux app once the desktop is up (repeatable), e.g. --app weston-terminal --app xterm
#     --open ID,ID…     open built-in apps once the desktop is up, e.g. --open settings,files (:controlcenter too)
#     --wait SECONDS    how long the desktop gets before the first screenshot (default 12)
#     --shots N         screenshots to take, 3 s apart (default 2)
#     --profile DIR     settings from DIR (default: a fresh profile each run, Setup Assistant skipped)
#     --setup           show the Setup Assistant (a real first start)
#     --keep            leave the session running afterwards (it prints how to stop it)
# Writes OUTDIR/shot-N.png (and shot-N-HEADLESS-2.png with --dual), plus OUTDIR/session.log (LiquidDesktop's
# output), OUTDIR/compositor.log, which the summary at the end checks for crashes and errors, and OUTDIR/apps.log
# (the --app apps' output: a file of their own, as two programs writing one file overwrite each other's lines).
# LIQUID_COMPOSITOR=/path/to/liquid-compositor picks a build (otherwise as the session finds it).
HERE="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
OUT="" SIZE=1440x900 DUAL="" WAIT=12 SHOTS=2 PROFILE_ARG="" SETUP="" KEEP="" APPS="" OPEN=""
NL='
'
while [ $# -gt 0 ]; do
  case "$1" in
    --size) SIZE="$2"; shift ;;
    --dual) DUAL=1 ;;
    --app) APPS="$APPS$2$NL"; shift ;;
    --open) OPEN="$2"; shift ;;
    --wait) WAIT="$2"; shift ;;
    --shots) SHOTS="$2"; shift ;;
    --profile) PROFILE_ARG="$2"; shift ;;
    --setup) SETUP=1 ;;
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unknown option: $1 (see --help)" >&2; exit 1 ;;
    *) OUT="$1" ;;
  esac
  shift
done
OUT="${OUT:-wl-test}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
echo "$SIZE" | grep -Eq '^[0-9]+x[0-9]+$' || { echo "Not a size: $SIZE" >&2; exit 1; }
NODE="$(command -v node)"; [ -n "$NODE" ] || NODE="env ELECTRON_RUN_AS_NODE=1 $HERE/node_modules/.bin/electron"

# A runtime directory of its own: its sockets (Wayland, the window manager's, D-Bus) can't meet a session that's
# already running, and tools/wlshot.js finds exactly this one.
RT="$(mktemp -d "${TMPDIR:-/tmp}/liquid-wl-test.XXXXXX")"; chmod 700 "$RT"
PROFILE="${PROFILE_ARG:-$RT/profile}"; mkdir -p "$PROFILE"
MONS="*${SIZE}+0+0"; [ -n "$DUAL" ] && MONS="$MONS,${SIZE}+${SIZE%x*}+0"
# (headless draws with the GPU when there is one, else with Mesa's software renderer)
env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
  XDG_RUNTIME_DIR="$RT" WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 \
  LIQUID_FAKE_MONITORS="$MONS" LIQUID_PROFILE="$PROFILE" LIQUID_SKIP_LOGIN=1 LIQUID_NO_KDECONNECT=1 LIQUID_NO_AUTOSTART=1 LIQUID_TEST_OPEN="$OPEN" LIQUID_COMPOSITOR_LOG="$OUT/compositor.log" \
  LIQUID_NESTED_SESSION=1 LIQUID_TEST_INPUT=1 LIQUID_SKIP_SETUP="$([ -n "$SETUP" ] || echo 1)" \
  setsid "$HERE/session/liquid-desktop-session" > "$OUT/session.log" 2>&1 &
PID=$!
# The processes of this session only: those started with its runtime directory (the session, the apps, and what
# its D-Bus started: portals, gvfs, PipeWire…). Nothing else on the machine has that directory.
ours() {
  for p in /proc/[0-9]*; do
    grep -qz "^XDG_RUNTIME_DIR=$RT\$" "$p/environ" 2>/dev/null && echo "${p#/proc/}"
  done
}
stop() {
  kill -TERM -- "-$PID" 2>/dev/null   # the compositor first (setsid: the session is its own process group)
  i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 30 ]; do sleep 0.2; i=$((i + 1)); done
  LEFT="$(ours)"; [ -n "$LEFT" ] && { kill $LEFT 2>/dev/null; sleep 1; }
  LEFT="$(ours)"; [ -n "$LEFT" ] && kill -9 $LEFT 2>/dev/null
  # the document portal and gvfs mount folders in the runtime directory
  for m in "$RT/doc" "$RT/gvfs"; do fusermount3 -u "$m" 2>/dev/null || fusermount -u "$m" 2>/dev/null; done
  rm -rf "$RT" 2>/dev/null || echo "(couldn't remove all of $RT)"
}

# the compositor is up when its tools socket is
i=0; while [ -z "$(ls "$RT"/liquid-wm.*.tools.sock 2>/dev/null)" ] && [ $i -lt 100 ]; do
  kill -0 "$PID" 2>/dev/null || break; sleep 0.1; i=$((i + 1)); done
SOCK="$(ls "$RT"/liquid-wm.*.tools.sock 2>/dev/null | head -n1)"
if [ -z "$SOCK" ]; then
  echo "The compositor didn't start. Its output:" >&2; tail -n 30 "$OUT/compositor.log" "$OUT/session.log" >&2; stop; exit 1
fi
WL="$(basename "$SOCK" .tools.sock)"; WL="${WL#liquid-wm.}"
echo "Session running (WAYLAND_DISPLAY=$WL in $RT); giving it ${WAIT}s…"
sleep "$WAIT"

# Linux apps, as if started from the Dock: on the session's Wayland display, X11 ones through its Xwayland
if [ -n "$APPS" ]; then
  XD="$(sed -n 's/^DISPLAY=//p' "$OUT/session.log" | tail -n1)"
  # and on its D-Bus (dbus-run-session's), so menus, notifications and portals reach this session
  DB="$(for p in $(ours); do tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | sed -n 's/^DBUS_SESSION_BUS_ADDRESS=//p'; done | head -n1)"
  printf '%s' "$APPS" | while IFS= read -r CMD; do
    [ -n "$CMD" ] || continue
    echo "Starting $CMD"
    env XDG_RUNTIME_DIR="$RT" WAYLAND_DISPLAY="$WL" DISPLAY="${XD:-:0}" ${DB:+DBUS_SESSION_BUS_ADDRESS="$DB"} sh -c "$CMD" >> "$OUT/apps.log" 2>&1 &
  done
  sleep 4
fi

n=1
while [ $n -le "$SHOTS" ]; do
  LIQUID_TOOL_SOCKET="$SOCK" $NODE "$HERE/tools/wlshot.js" "$OUT/shot-$n.png" || echo "(no screenshot $n)"
  [ -n "$DUAL" ] && LIQUID_TOOL_SOCKET="$SOCK" $NODE "$HERE/tools/wlshot.js" "$OUT/shot-$n-HEADLESS-2.png" HEADLESS-2
  n=$((n + 1)); [ $n -le "$SHOTS" ] && sleep 3
done
LIQUID_TOOL_SOCKET="$SOCK" $NODE "$HERE/tools/wlshot.js" --list

# real trouble only (the logs also collect every program's harmless warnings): crashes, failed assertions,
# uncaught JavaScript errors, LiquidDesktop restarting
ERRS="$(cat "$OUT/session.log" "$OUT/compositor.log" 2>/dev/null | grep -E "Segmentation fault|Aborted|Assertion|Uncaught|TypeError|ReferenceError|SyntaxError|crashed|exited unexpectedly|render-process-gone" | head -n 15)"
if [ -n "$ERRS" ]; then echo "Errors in the logs ($OUT):"; echo "$ERRS"; else echo "No errors in the logs ($OUT)."; fi
if [ -n "$KEEP" ]; then
  echo "Still running: XDG_RUNTIME_DIR=$RT WAYLAND_DISPLAY=$WL. Stop it with: kill -- -$PID"
else
  stop
fi
