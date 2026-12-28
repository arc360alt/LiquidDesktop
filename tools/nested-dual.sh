#!/bin/sh
# Runs the nested LiquidDesktop session with two monitors (each a window), to try multi-monitor support.
#   tools/nested-dual.sh [MAIN] [SECOND]        e.g. tools/nested-dual.sh 1440x900 1024x768
# The second monitor starts to the right of the main one; Settings › Displays moves it, and closing its window
# unplugs it. (Kept as its own command; it's tools/nested.sh --dual.)
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
case "$1" in
  -h|--help|help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  unplug|plug|swap|status) echo "Each monitor is a window now: close the second one to unplug it, use Settings › Displays for the rest."; exit 0 ;;
esac
exec "$HERE/nested.sh" "${1:-1280x800}" --dual "${2:-${1:-1280x800}}"
