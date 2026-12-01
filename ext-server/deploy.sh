#!/usr/bin/env bash
# Deploy or update the Addons store: pulls the latest code, then builds and (re)starts the containers.
#   ./deploy.sh            first run: sets things up and starts it; later runs: updates and restarts it
#   ./deploy.sh --no-pull  skip the git update (deploy the code as it is on disk)
#   ./deploy.sh --logs     follow the logs afterwards
# Made for Ubuntu with Docker installed; run it as a user in the "docker" group (or it uses sudo for docker).
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
HERE=$PWD
PULL=1 LOGS=0
for a in "$@"; do
  case $a in
    --no-pull) PULL=0 ;;
    --logs) LOGS=1 ;;
    -h|--help) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $a (see --help)" >&2; exit 1 ;;
  esac
done

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- 1. latest code
if [ "$PULL" = 1 ]; then
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$HERE isn't inside a git checkout (use --no-pull to deploy as is)"
  say "Fetching the latest code"
  before=$(git rev-parse HEAD) self=$(sha1sum < "$0")
  git fetch --prune
  # never throw away changes made on the server: stop and say so instead
  if ! git diff --quiet || ! git diff --cached --quiet; then
    git status --short
    die "there are local changes in the checkout (above). Commit or discard them (git stash), then run this again."
  fi
  git pull --ff-only || die "couldn't fast-forward to the latest code (the branches have diverged). Fix it with git, then run this again."
  after=$(git rev-parse HEAD)
  if [ "$before" != "$after" ]; then
    say "Updated $(git rev-parse --short "$before") → $(git rev-parse --short "$after")"
    # this script may have changed too: run the new version
    if [ "$(sha1sum < "$0")" != "$self" ]; then
      say "deploy.sh changed: running the new version"
      exec "$0" --no-pull "$@"
    fi
  else
    say "Already up to date ($(git rev-parse --short HEAD))"
  fi
fi

# ---------------------------------------------------------------- 2. Docker
command -v docker >/dev/null || die "Docker isn't installed. On Ubuntu:
    sudo apt update && sudo apt install -y docker.io docker-compose-v2
    sudo usermod -aG docker \$USER     # then log out and back in"
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  if sudo -n true 2>/dev/null || [ -t 0 ]; then DOCKER=(sudo docker); else die "can't talk to Docker (add yourself to the docker group: sudo usermod -aG docker \$USER)"; fi
  "${DOCKER[@]}" info >/dev/null 2>&1 || die "Docker isn't running (sudo systemctl enable --now docker)"
fi
if "${DOCKER[@]}" compose version >/dev/null 2>&1; then COMPOSE=("${DOCKER[@]}" compose)
elif command -v docker-compose >/dev/null; then COMPOSE=(docker-compose); [ "${DOCKER[0]}" = sudo ] && COMPOSE=(sudo docker-compose)
else die "Docker Compose isn't installed (sudo apt install -y docker-compose-v2)"; fi

# ---------------------------------------------------------------- 3. settings + data folder
if [ ! -f .env ]; then
  cp .env.example .env
  # a random admin token, so the first run is never left with a guessable one
  tok=$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)
  sed -i "s|^ADMIN_TOKEN=.*|ADMIN_TOKEN=$tok|" .env
  chmod 600 .env
  die "created .env with a random ADMIN_TOKEN. Now either put a Cloudflare tunnel token in TUNNEL_TOKEN, or (to use a
cloudflared you already run) set ADDONS_PORT. Edit it with: nano $HERE/.env, then run this again."
fi
grep -qE '^ADMIN_TOKEN=.{16,}' .env || die "ADMIN_TOKEN in $HERE/.env is missing or too short (use 16+ random characters)."

# the server runs as user 10001 inside the container and keeps its database in ./data
mkdir -p data
if [ "$(stat -c %u data)" != 10001 ]; then
  say "Letting the server write to ./data (needs sudo once)"
  sudo chown -R 10001:10001 data
fi

# optional port on this server (ADDONS_PORT in .env); empty = tunnel only, no port opened
PORT_=$(sed -n 's/^ADDONS_PORT=[[:space:]]*\([^[:space:]#]*\).*/\1/p' .env | tail -1)
if [ -n "$PORT_" ]; then
  [[ "$PORT_" =~ ^[0-9]+$ ]] && [ "$PORT_" -ge 1 ] && [ "$PORT_" -le 65535 ] || die "ADDONS_PORT in .env must be a number from 1 to 65535 (it's \"$PORT_\")"
  COMPOSE+=(-f docker-compose.yml -f docker-compose.port.yml)
  # free, or already ours from the last deploy
  if ss -ltnH "sport = :$PORT_" 2>/dev/null | grep -q . && ! "${COMPOSE[@]}" port addons 8080 2>/dev/null | grep -q ":$PORT_\$"; then
    die "port $PORT_ is already used by another program (sudo ss -ltnp 'sport = :$PORT_' shows which). Pick another ADDONS_PORT in .env."
  fi
  BIND_=$(sed -n 's/^ADDONS_BIND=[[:space:]]*\([^[:space:]#]*\).*/\1/p' .env | tail -1)
  case "${BIND_:-127.0.0.1}" in
    127.0.0.1|localhost) say "The store will also answer at http://127.0.0.1:$PORT_ (on this server only: set ADDONS_BIND=0.0.0.0 in .env to reach it from other computers)" ;;
    *) say "The store will also answer on port $PORT_ from other computers, e.g. http://$(hostname -I 2>/dev/null | awk '{print $1}'):$PORT_/api/health" ;;
  esac
fi

# the tunnel: our own cloudflared container (TUNNEL_TOKEN), or a cloudflared you already run (TUNNEL_TOKEN empty:
# point it at http://localhost:$ADDONS_PORT yourself)
SERVICES=(addons cloudflared)
if ! grep -qE '^TUNNEL_TOKEN=[^[:space:]#]+' .env; then
  [ -n "$PORT_" ] || die "TUNNEL_TOKEN is empty in $HERE/.env. Either paste a Cloudflare tunnel token there, or, to use a
cloudflared you already run, set ADDONS_PORT (e.g. 18080) and point your tunnel at http://localhost:<that port>."
  SERVICES=(addons)
  say "No TUNNEL_TOKEN: not starting a tunnel (your own cloudflared should send addons traffic to http://localhost:$PORT_)"
  "${COMPOSE[@]}" rm -sf cloudflared >/dev/null 2>&1 || true
fi

# ---------------------------------------------------------------- 4. build + start / update
if [ -n "$("${COMPOSE[@]}" ps -aq 2>/dev/null)" ]; then
  say "Updating the running store"
  [ ${#SERVICES[@]} -gt 1 ] && "${COMPOSE[@]}" pull cloudflared
  "${COMPOSE[@]}" build --pull addons
  # recreates the containers whose image or settings changed, and restarts the store so it runs the new code
  "${COMPOSE[@]}" up -d --remove-orphans "${SERVICES[@]}"
  "${COMPOSE[@]}" restart addons
else
  say "First deploy: building and starting the store"
  [ ${#SERVICES[@]} -gt 1 ] && "${COMPOSE[@]}" pull cloudflared
  "${COMPOSE[@]}" build --pull addons
  "${COMPOSE[@]}" up -d --remove-orphans "${SERVICES[@]}"
fi
"${DOCKER[@]}" image prune -f >/dev/null 2>&1 || true   # drop the old, replaced images

# ---------------------------------------------------------------- 5. check it came up
say "Waiting for the store to answer"
ok=0
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T addons wget -qO- http://127.0.0.1:8080/api/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
"${COMPOSE[@]}" ps
if [ "$ok" = 1 ]; then
  say "The Addons store is running. Reach it through your Cloudflare hostname."
else
  "${COMPOSE[@]}" logs --tail 40 addons || true
  die "the store didn't answer within 30 seconds (its log is above)"
fi
if [ ${#SERVICES[@]} -gt 1 ] && "${COMPOSE[@]}" logs --tail 20 cloudflared 2>&1 | grep -qiE 'error|unauthorized|invalid'; then
  echo "Note: the tunnel's log mentions an error. Check it with: ${COMPOSE[*]} logs cloudflared"
fi

[ "$LOGS" = 1 ] && exec "${COMPOSE[@]}" logs -f
exit 0
