#!/bin/sh
# kept for compatibility: tools/nested.sh now runs the session in a window on X11 desktops too (and on Wayland ones)
exec "$(dirname "$(readlink -f "$0")")/nested.sh" "$@"
