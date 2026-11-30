#!/bin/sh
# Installs the LiquidDesktop in this folder — exactly as it is now, uncommitted changes and new files included —
# instead of the version on GitHub. For testing a change in the real session before pushing it.
#
#   ./local-install.sh              (or: npm run local-install)
#   ./local-install.sh --minimal    any install.sh option works (--minimal, --dry-run…)
#
# It copies the working tree into a temporary git repository, commits it there (your own repository isn't
# touched: no commits, no stash, no branch), and runs install.sh against that copy. So it installs the same way a
# normal install does — on Arch the liquid-desktop-git package is built and installed (pacman then shows it as
# version …r<count>.<snapshot>); elsewhere it goes to /opt/liquid-desktop.
# Installing from GitHub again later (install.sh --update, or liquid-desktop-update) replaces it.
set -e
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m==>\033[0m %s\n' "$*" >&2; exit 1; }
command -v git >/dev/null || die "git is needed"
git -C "$HERE" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$HERE isn't a git checkout"
[ "$(id -u)" -eq 0 ] && die "Run this as your normal user, not root — it asks for sudo when it needs it."

SNAP="$(mktemp -d "${TMPDIR:-/tmp}/liquid-local-install.XXXXXX")"
trap 'rm -rf "$SNAP"' EXIT INT TERM

# a copy of the repository's history (cheap: it borrows the objects, nothing is copied), then the working tree as it is right now
say "Taking a snapshot of $HERE…"
git clone --quiet --no-checkout --shared "$HERE" "$SNAP/repo"
git -C "$SNAP/repo" checkout --quiet -B local-install "$(git -C "$HERE" rev-parse HEAD)"
# every file git would see (tracked, plus new ones that aren't ignored); node_modules, build output etc. are ignored
(cd "$HERE" && git ls-files -z --cached --others --exclude-standard | tar --null -T - --ignore-failed-read -cf - 2>/dev/null) | tar -xf - -C "$SNAP/repo"
# tracked files you deleted
(cd "$HERE" && git ls-files -z --deleted) | (cd "$SNAP/repo" && xargs -0 -r rm -f --)
CHANGED="$(git -C "$SNAP/repo" status --porcelain | wc -l)"
git -C "$SNAP/repo" add -A
git -C "$SNAP/repo" -c user.name="local-install" -c user.email="local-install@localhost" -c commit.gpgsign=false \
  commit --quiet --allow-empty -m "Local snapshot of $(git -C "$HERE" rev-parse --short HEAD) with $CHANGED changed file(s)"
say "Snapshot: $(git -C "$HERE" rev-parse --short HEAD) + $CHANGED uncommitted change(s)"

# install.sh from the snapshot (so changes to the installer itself are tested too), pointed at the snapshot
LIQUID_REPO="file://$SNAP/repo" LIQUID_BRANCH=local-install sh "$SNAP/repo/install.sh" --update "$@"
say "Installed the local version. Log out and back in (or restart LiquidDesktop) to use it."
