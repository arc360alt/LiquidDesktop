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
   for everyone, set `DEFAULT_SERVER` in `main/addons/addons.js`.

The container runs with a read-only filesystem, no Linux capabilities, a 256 MB memory limit, and no open ports:
only the tunnel reaches it.

### Updating with deploy.sh

`./deploy.sh` does all of the above and keeps it up to date. Run it again whenever you want the latest code.
- **Every run:** it runs `git fetch` and `git pull`. If the server's checkout has local changes, it stops rather
  than overwriting them.
- **First run:** it creates `.env` with a random `ADMIN_TOKEN` and asks you to paste in `TUNNEL_TOKEN`. It
  prepares `data/` and builds and starts the containers.
- **Later runs:** it rebuilds the store, recreates what changed and restarts it.
- **At the end:** it checks that the store answers.

By default the store opens no port on your server. Set `ADDONS_PORT` in `.env` (e.g. `18080`) to also reach it at
`http://127.0.0.1:<port>` on the server. That's for a cloudflared or reverse proxy running outside Docker, or for
testing. `deploy.sh` checks that the port is free first.

**Already running cloudflared on the server?** Leave `TUNNEL_TOKEN` empty and set `ADDONS_PORT`, for example
`18080`. deploy.sh then starts only the store. Then route a hostname to it in your existing tunnel:
- **Dashboard-managed tunnel:** add a public hostname → `http://localhost:18080`.
- **Tunnel set up with `config.yml`:** add an ingress rule, run `cloudflared tunnel route dns <tunnel> addons.yourdomain.com`,
  and restart cloudflared.

Use `--no-pull` to skip the git step and `--logs` to follow the logs afterwards. On Ubuntu, install Docker first:
`sudo apt install -y docker.io docker-compose-v2`.

Without Docker: `PORT=8080 DATA_DIR=./data ADMIN_TOKEN=… python3 server.py`, then
`cloudflared tunnel run --token …` pointed at `http://localhost:8080`.

## Admins, reviews and reports

- **Head admin:** the **first account that signs up** becomes the head admin, so create yours as soon as the store
  is online. The head admin adds and removes admins and can hand the role over to someone else.
- **Admins:** they handle reports, review uploads, remove or delete addons, and block or delete members' accounts.
  Nobody can act on an account of their own rank or higher.
- **Where:** all of this is in LiquidDesktop under **Addons › Admin**, which only admin accounts see. The store
  checks the rights on every request, so the desktop can't grant any.
- **Reports:** anyone with an account can report an addon from its store page by giving a reason. Reports need an
  account, so they can't be sent in bulk. Each person can report an addon once (a second report replaces their
  reason), and there's a limit per hour.
- **Report thresholds:** an addon reported by 3 different people is marked as flagged, and 5 send it back to
  review until an admin looks at it.
- **Review:** uploads with serious findings (eval, obfuscation, files + network…) wait for review. With
  `AUTO_PUBLISH=0`, every upload waits.

From a terminal, on the server, using `ADMIN_TOKEN`, which outranks every account:

```sh
export ADDONS_URL=https://addons.yourdomain.com ADMIN_TOKEN=…
python3 admin.py pending          # what's waiting, with its findings
python3 admin.py show <id>        # + its full code
python3 admin.py approve <id>     # or reject / remove
python3 admin.py reports          # open reports
python3 admin.py users            # accounts and their roles
python3 admin.py ban <username>   # blocks the account and removes its addons (unban to undo)
python3 admin.py owner <username> # makes that account the head admin
```

If someone else signs up before you, register your own account and run `admin.py owner <you>`. Then remove their
admin role in Addons › Admin › Accounts.

## API

See the top of `server.py`. Everything is JSON. Limits:
- uploads: 2 MB, 10 an hour per account; a title up to 80 characters and a Markdown description up to 20,000;
- reports: 10 an hour per account;
- new accounts: 5 an hour per address;
- sign-ins: 20 an hour;
- all requests: 240 a minute per address.
