#!/bin/sh
# Runs the nested LiquidDesktop session (tools/nested.sh) with two monitors, to try multi-monitor support.
#   tools/nested-dual.sh [MAIN] [SECOND] [right|left|below|above]
#     e.g. tools/nested-dual.sh                         two 1280x800 monitors, the second to the right
#          tools/nested-dual.sh 1440x900 1024x768 below
# The nested X server can only have one real output, so this opens one window holding both monitors (any part of
# it outside both, when they're different sizes, stays black, like the gap between real monitors) and tells
# LiquidDesktop to treat it as two (main/session/fakescreens.js). Each gets its own desktop, menu bar and windows.
#
# While it runs, from another terminal:
#   tools/nested-dual.sh unplug     unplug the second monitor (its windows move to the main one)
#   tools/nested-dual.sh plug       plug it back in
#   tools/nested-dual.sh swap       make the other monitor the main one
#   tools/nested-dual.sh status     show the monitors
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
STATE="${XDG_RUNTIME_DIR:-/tmp}/liquid-nested-monitors"

# what LiquidDesktop is told, from the two monitors ($STATE.a / .b), which is main ($STATE.main) and $STATE.plugged
write_spec() {
  A="$(cat "$STATE.a")"; B="$(cat "$STATE.b")"; MAIN="$(cat "$STATE.main")"; PLUGGED="$(cat "$STATE.plugged")"
  if [ "$PLUGGED" = 1 ]; then
    if [ "$MAIN" = 2 ]; then printf '%s,*%s\n' "$A" "$B"; else printf '*%s,%s\n' "$A" "$B"; fi
  else
    # unplugged: only the main one is left
    if [ "$MAIN" = 2 ]; then printf '*%s\n' "$B"; else printf '*%s\n' "$A"; fi
  fi > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"
}
running() { [ -r "$STATE" ] || { echo "No nested two-monitor session is running (start one with tools/nested-dual.sh)"; exit 1; }; }

case "$1" in
  unplug)  running; echo 0 > "$STATE.plugged"; write_spec; echo "Second monitor unplugged: $(cat "$STATE")"; exit 0 ;;
  plug)    running; echo 1 > "$STATE.plugged"; write_spec; echo "Second monitor plugged in: $(cat "$STATE")"; exit 0 ;;
  swap)    running; if [ "$(cat "$STATE.main")" = 2 ]; then echo 1; else echo 2; fi > "$STATE.main"; echo 1 > "$STATE.plugged"; write_spec
           echo "Main monitor is now monitor $(cat "$STATE.main"): $(cat "$STATE")"; exit 0 ;;
  status)  running; echo "Monitors (screen pixels, * = main): $(cat "$STATE")"; exit 0 ;;
  -h|--help|help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
esac

MAIN_SIZE="${1:-1280x800}"
SECOND_SIZE="${2:-1280x800}"
WHERE="${3:-right}"
for S in "$MAIN_SIZE" "$SECOND_SIZE"; do
  echo "$S" | grep -Eq '^[0-9]+x[0-9]+$' || { echo "Not a size: $S (use WIDTHxHEIGHT, like 1280x800)"; exit 1; }
done
AW=${MAIN_SIZE%x*}; AH=${MAIN_SIZE#*x}; BW=${SECOND_SIZE%x*}; BH=${SECOND_SIZE#*x}
max() { [ "$1" -gt "$2" ] && echo "$1" || echo "$2"; }
case "$WHERE" in
  right) AX=0;   AY=0;   BX=$AW; BY=0;   W=$((AW + BW)); H=$(max "$AH" "$BH") ;;
  left)  AX=$BW; AY=0;   BX=0;   BY=0;   W=$((AW + BW)); H=$(max "$AH" "$BH") ;;
  below) AX=0;   AY=0;   BX=0;   BY=$AH; W=$(max "$AW" "$BW"); H=$((AH + BH)) ;;
  above) AX=0;   AY=$BH; BX=0;   BY=0;   W=$(max "$AW" "$BW"); H=$((AH + BH)) ;;
  *) echo "Where the second monitor goes: right, left, below or above (not \"$WHERE\")"; exit 1 ;;
esac

[ -r "$STATE" ] && echo "(A two-monitor session may already be running: this one takes over unplug/plug/swap)"
echo "${AW}x${AH}+${AX}+${AY}" > "$STATE.a"
echo "${BW}x${BH}+${BX}+${BY}" > "$STATE.b"
echo 1 > "$STATE.main"; echo 1 > "$STATE.plugged"
write_spec
echo "Nested session, ${W}x${H}: main monitor ${MAIN_SIZE}, second ${SECOND_SIZE} to the ${WHERE}."
echo "Try: tools/nested-dual.sh unplug | plug | swap   (in another terminal)"
LIQUID_FAKE_MONITORS="@$STATE" "$HERE/nested.sh" "${W}x${H}"
rm -f "$STATE" "$STATE.a" "$STATE.b" "$STATE.main" "$STATE.plugged" "$STATE.tmp"
