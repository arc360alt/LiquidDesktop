# LiquidDesktop Addons store (ext-server)

The server behind **Addons › Discover**: accounts, uploads, reviews, downloads. Python 3 standard library and SQLite.
It has no dependencies.

## Deploy with Docker + Cloudflare Tunnel

1. In Cloudflare: **Zero Trust › Networks › Tunnels › Create a tunnel** (Cloudflared). Copy its token. Under
   **Public Hostname**, add e.g. `addons.yourdomain.com` → Service `HTTP` → `addons:8080`.
2. On your server:
   ```sh
   cd ext-server
   cp .env.example .env      # set ADMIN_TOKEN (long and random) and TUNNEL_TOKEN
   docker compose up -d
   ```
   Data (the SQLite database) is kept in `ext-server/data/`. Back it up.
3. In LiquidDesktop: **Addons › Settings › Addons store** → `https://addons.yourdomain.com`. To make it the default
   for everyone, set `DEFAULT_SERVER` in `main/addons.js`.

The container runs with a read-only filesystem, no Linux capabilities, a 256 MB memory limit, and no open ports:
only the tunnel reaches it.

Without Docker: `PORT=8080 DATA_DIR=./data ADMIN_TOKEN=… python3 server.py`, then
`cloudflared tunnel run --token …` pointed at `http://localhost:8080`.

## Reviewing

Uploads with serious findings (eval, obfuscation, files + network…) wait for you. With `AUTO_PUBLISH=0`, every
upload waits.

```sh
export ADDONS_URL=https://addons.yourdomain.com ADMIN_TOKEN=…
python3 admin.py pending          # what's waiting, with its findings
python3 admin.py show <id>        # + its full code
python3 admin.py approve <id>     # or reject / remove
python3 admin.py ban <username>   # blocks the account and removes its addons
```

An addon reported by 3 different people is marked as flagged in the store; 5 reports send it back to review.

## API

See the top of `server.py`. Everything is JSON. Limits:
- uploads: 2 MB, 10 an hour per account;
- new accounts: 5 an hour per address;
- sign-ins: 20 an hour;
- all requests: 240 a minute per address.
