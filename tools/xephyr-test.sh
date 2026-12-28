#!/bin/sh
# kept for compatibility: see tools/nested.sh (the session no longer needs Xephyr to run in a window)
exec "$(dirname "$(readlink -f "$0")")/nested.sh" "$@"
