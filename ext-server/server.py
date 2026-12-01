#!/usr/bin/env python3
"""The LiquidDesktop Addons store: a small JSON API over SQLite. Python 3.9+, standard library only.

Public:   GET  /api/health
          GET  /api/addons?q=&page=          published addons (30 a page)
          GET  /api/addons/<id>              one addon's details
          GET  /api/addons/<id>/download     its latest published version (.ldaddon JSON; X-Addon-SHA256 = its code's hash)
          POST /api/addons/<id>/report       (Bearer token) {"reason": "..."}
Accounts: POST /api/register | /api/login   {"username", "password"} -> {"token", "username"}
          POST /api/addons                   (Bearer token) {"title", "readme" (Markdown), "addon": {...}}: a new addon or a newer version
          GET  /api/me/addons                (Bearer token) yours, in any state
          GET  /api/me                       (Bearer token) {"username", "role"}
Admin:    (Bearer ADMIN_TOKEN, or an admin's / the head admin's token)
          GET  /api/admin/whoami · /api/admin/reports?status=open|resolved · /api/admin/pending · /api/admin/addons?q= ·
               /api/admin/addons/<id> · /api/admin/users?q=
          POST /api/admin/reports/<n>/<resolve|reopen> · /api/admin/addons/<id>/<approve|reject|remove|delete> ·
               /api/admin/users/<name>/<ban|unban|delete> · /api/admin/users/<name>/role {"role": "user|admin|owner"}
Roles:    the first account is the head admin ("owner"); only it adds or removes admins. Reports need an account.

Safety: uploads at most 2 MB, checked (scanner.py) — anything serious waits for review instead of being published;
passwords hashed with scrypt; tokens stored hashed; per-IP and per-account rate limits; JSON only, no HTML.
Settings (environment): PORT (8080), DATA_DIR (./data), ADMIN_TOKEN, AUTO_PUBLISH (1: publish uploads with no
serious findings straight away; 0: review everything), ALLOW_REGISTRATION (1), TRUST_PROXY (1 behind Cloudflare:
the client's address comes from CF-Connecting-IP).
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

import scanner

PORT = int(os.environ.get("PORT", "8080"))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")
AUTO_PUBLISH = os.environ.get("AUTO_PUBLISH", "1") == "1"
ALLOW_REGISTRATION = os.environ.get("ALLOW_REGISTRATION", "1") == "1"
TRUST_PROXY = os.environ.get("TRUST_PROXY", "1") == "1"
MAX_BODY = scanner.MAX_BYTES + 64 * 1024
PAGE = 30

os.makedirs(DATA_DIR, exist_ok=True)
db = sqlite3.connect(os.path.join(DATA_DIR, "addons.db"), check_same_thread=False, isolation_level=None)
db.row_factory = sqlite3.Row
lock = threading.Lock()
with lock:
    db.executescript("""
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, pw TEXT NOT NULL, salt TEXT NOT NULL,
        created INTEGER NOT NULL, banned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS addons (id TEXT PRIMARY KEY, owner INTEGER NOT NULL, name TEXT, description TEXT, author TEXT, icon TEXT,
        permissions TEXT, network TEXT, version TEXT, status TEXT NOT NULL, flagged INTEGER NOT NULL DEFAULT 0,
        downloads INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, created INTEGER, updated INTEGER);
    CREATE TABLE IF NOT EXISTS versions (addon_id TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL, sha256 TEXT NOT NULL,
        findings TEXT, status TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (addon_id, version));
    CREATE TABLE IF NOT EXISTS reports (addon_id TEXT, reason TEXT, ip TEXT, created INTEGER);
    CREATE TABLE IF NOT EXISTS flags (id INTEGER PRIMARY KEY, addon_id TEXT NOT NULL, user_id INTEGER NOT NULL, reason TEXT NOT NULL,
        created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', handled_by TEXT, handled INTEGER);
    """)
    # newer columns, for databases made by an older version
    def _cols(t):
        return {r["name"] for r in db.execute("PRAGMA table_info(%s)" % t)}
    if "role" not in _cols("users"):
        db.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
    for _t in ("addons", "versions"):
        for _c in ("title", "readme"):
            if _c not in _cols(_t):
                db.execute("ALTER TABLE %s ADD COLUMN %s TEXT" % (_t, _c))
    # the first account is the head admin ("owner")
    if not db.execute("SELECT 1 FROM users WHERE role = 'owner'").fetchone():
        db.execute("UPDATE users SET role = 'owner' WHERE id = (SELECT MIN(id) FROM users)")

RANK = {"user": 0, "admin": 1, "owner": 2, "server": 3}   # "server": whoever holds ADMIN_TOKEN (admin.py)
TITLE_MAX, README_MAX = 80, 20000
CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def q(sql, args=(), one=False):
    with lock:
        cur = db.execute(sql, args)
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


# ---------------------------------------------------------------- rate limits (in memory; per key, a sliding window)
_hits, _hits_lock = {}, threading.Lock()


def allowed(key, limit, seconds):
    now = time.time()
    with _hits_lock:
        lst = [t for t in _hits.get(key, []) if now - t < seconds]
        if len(lst) >= limit:
            _hits[key] = lst
            return False
        lst.append(now)
        _hits[key] = lst
        if len(_hits) > 50000:  # forget the oldest keys
            for k in list(_hits)[:10000]:
                _hits.pop(k, None)
        return True


# ---------------------------------------------------------------- accounts
def hash_pw(pw, salt):
    return hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1, maxmem=64 * 1024 * 1024).hex()


def new_token(user_id):
    tok = secrets.token_urlsafe(32)
    q("INSERT INTO tokens VALUES (?,?,?)", (hashlib.sha256(tok.encode()).hexdigest(), user_id, int(time.time())))
    return tok


def user_for(token):
    if not token:
        return None
    return q("""SELECT users.* FROM tokens JOIN users ON users.id = tokens.user_id WHERE tokens.hash = ? AND users.banned = 0""",
             (hashlib.sha256(token.encode()).hexdigest(),), one=True)


def vtuple(v):
    return tuple(int(x) for x in v.split("."))


def public(row):
    return {"id": row["id"], "name": row["name"], "title": row["title"] or row["name"], "description": row["description"],
            "author": row["author"], "icon": row["icon"],
            "version": row["version"], "permissions": json.loads(row["permissions"] or "[]"), "network": json.loads(row["network"] or "[]"),
            "downloads": row["downloads"], "flagged": bool(row["flagged"]), "updated": row["updated"]}


class ApiError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status


class Handler(BaseHTTPRequestHandler):
    server_version = "LiquidAddons/1"
    sys_version = ""

    def log_message(self, fmt, *args):  # quiet: one line per request, no bodies
        print("%s %s" % (self.ip(), fmt % args), flush=True)

    def ip(self):
        if TRUST_PROXY and self.headers.get("CF-Connecting-IP"):
            return self.headers["CF-Connecting-IP"][:64]
        return self.client_address[0]

    def send_json(self, status, obj, extra=None):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ApiError(413, "Addons can be at most 2 MB")
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ApiError(400, "Expected JSON")

    def bearer(self):
        a = self.headers.get("Authorization", "")
        return a[7:].strip() if a.startswith("Bearer ") else ""

    def staff(self):
        """The admin making this request: ADMIN_TOKEN (the server's operator, via admin.py) or an admin/owner account."""
        tok = self.bearer()
        if ADMIN_TOKEN and tok and hmac.compare_digest(tok.encode(), ADMIN_TOKEN.encode()):
            return {"id": 0, "username": "server", "role": "server"}
        u = user_for(tok)
        if u and RANK.get(u["role"], 0) >= RANK["admin"]:
            return u
        raise ApiError(403, "Not allowed")

    def handle_any(self, method):
        if not allowed("ip:" + self.ip(), 240, 60):
            raise ApiError(429, "Too many requests: slow down")
        url = urlparse(self.path)
        parts = [unquote(p) for p in url.path.strip("/").split("/")]
        if method == "GET" and parts == [""]:   # the bare address: say what this is, so a browser shows something
            return self.send_json(200, {"name": "LiquidDesktop Addons store", "ok": True, "api": "/api/addons"})
        if parts[:1] != ["api"]:
            raise ApiError(404, "Not found")
        p = parts[1:]
        if method == "GET" and p == ["health"]:
            return self.send_json(200, {"ok": True})
        if method == "GET" and p == ["addons"]:
            return self.list_addons(parse_qs(url.query))
        if method == "GET" and len(p) == 2 and p[0] == "addons":
            return self.get_addon(p[1])
        if method == "GET" and len(p) == 3 and p[0] == "addons" and p[2] == "download":
            return self.download(p[1])
        if method == "POST" and len(p) == 3 and p[0] == "addons" and p[2] == "report":
            return self.report(p[1])
        if method == "POST" and p in (["register"], ["login"]):
            return self.account(p[0])
        if method == "GET" and p == ["me"]:
            u = self.me()
            return self.send_json(200, {"username": u["username"], "role": u["role"]})
        if method == "POST" and p == ["addons"]:
            return self.upload()
        if method == "GET" and p == ["me", "addons"]:
            return self.mine()
        if p[:1] == ["admin"]:
            return self.admin_api(method, p[1:])
        raise ApiError(404, "Not found")

    def do_GET(self):
        self._run("GET")

    def do_POST(self):
        self._run("POST")

    def _run(self, method):
        try:
            self.handle_any(method)
        except ApiError as e:
            self.send_json(e.status, {"error": str(e)})
        except Exception as e:  # never leak details
            print("error:", repr(e), flush=True)
            self.send_json(500, {"error": "Something went wrong"})

    # ------------------------------------------------------------ public
    def list_addons(self, qs):
        text = (qs.get("q", [""])[0] or "")[:100]
        raw_page = qs.get("page", ["0"])[0] or "0"
        page = min(1000, int(raw_page)) if raw_page.isdigit() else 0
        like = "%" + text.replace("%", "").replace("_", "") + "%"
        match = "(name LIKE ? OR title LIKE ? OR description LIKE ? OR author LIKE ?)"
        rows = q("SELECT * FROM addons WHERE status = 'published' AND " + match + " ORDER BY downloads DESC, updated DESC LIMIT ? OFFSET ?",
                 (like, like, like, like, PAGE, page * PAGE))
        total = q("SELECT COUNT(*) AS n FROM addons WHERE status = 'published' AND " + match, (like, like, like, like), one=True)["n"]
        self.send_json(200, {"items": [public(r) for r in rows], "total": total, "page": page})

    def get_addon(self, aid):
        r = q("SELECT * FROM addons WHERE id = ? AND status = 'published'", (aid,), one=True)
        if not r:
            raise ApiError(404, "No such addon")
        vers = q("SELECT version, created FROM versions WHERE addon_id = ? AND status = 'published' ORDER BY created DESC LIMIT 20", (aid,))
        self.send_json(200, {**public(r), "readme": r["readme"] or "", "versions": [dict(v) for v in vers]})

    def download(self, aid):
        r = q("SELECT * FROM addons WHERE id = ? AND status = 'published'", (aid,), one=True)
        if not r:
            raise ApiError(404, "No such addon")
        v = q("SELECT body, sha256 FROM versions WHERE addon_id = ? AND version = ? AND status = 'published'", (aid, r["version"]), one=True)
        if not v:
            raise ApiError(404, "No published version")
        if allowed("dl:%s:%s" % (self.ip(), aid), 1, 3600):  # count a download once an hour per address
            q("UPDATE addons SET downloads = downloads + 1 WHERE id = ?", (aid,))
        body = v["body"].encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Addon-SHA256", v["sha256"])
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Disposition", 'attachment; filename="%s.ldaddon"' % aid)
        self.end_headers()
        self.wfile.write(body)

    def report(self, aid):
        # signed-in accounts only (so reports can't be faked in bulk), a few an hour, one open report per person per addon
        u = self.me()
        if not allowed("report:%s" % u["id"], 10, 3600) or not allowed("report-ip:" + self.ip(), 20, 3600):
            raise ApiError(429, "Too many reports: try again later")
        b = self.body()
        reason = CTRL.sub("", str(b.get("reason", ""))).strip()
        if len(reason) < 5:
            raise ApiError(400, "Say what's wrong with it (a sentence is enough)")
        reason = reason[:1000]
        a = q("SELECT owner FROM addons WHERE id = ? AND status = 'published'", (aid,), one=True)
        if not a:
            raise ApiError(404, "No such addon")
        if a["owner"] == u["id"]:
            raise ApiError(400, "That's your own addon")
        now = int(time.time())
        if q("SELECT 1 FROM flags WHERE addon_id = ? AND user_id = ? AND status = 'open'", (aid, u["id"]), one=True):
            q("UPDATE flags SET reason = ?, created = ? WHERE addon_id = ? AND user_id = ? AND status = 'open'", (reason, now, aid, u["id"]))
        else:
            q("INSERT INTO flags (addon_id, user_id, reason, created) VALUES (?,?,?,?)", (aid, u["id"], reason, now))
        n = q("SELECT COUNT(DISTINCT user_id) AS n FROM flags WHERE addon_id = ? AND status = 'open'", (aid,), one=True)["n"]
        # reported by several different people: flagged; by more: hidden again until an admin looks at it
        q("UPDATE addons SET reports = ?, flagged = CASE WHEN ? >= 3 THEN 1 ELSE flagged END, status = CASE WHEN ? >= 5 THEN 'pending' ELSE status END WHERE id = ?", (n, n, n, aid))
        self.send_json(200, {"ok": True})

    # ------------------------------------------------------------ accounts
    def account(self, op):
        b = self.body()
        user, pw = str(b.get("username", "")).strip(), str(b.get("password", ""))
        if op == "register":
            if not ALLOW_REGISTRATION:
                raise ApiError(403, "New accounts are closed")
            if not allowed("reg:" + self.ip(), 5, 3600):
                raise ApiError(429, "Too many new accounts from here: try later")
            if not re.match(r"^[A-Za-z0-9_.-]{3,32}$", user):
                raise ApiError(400, "Usernames are 3-32 letters, digits, dots, dashes or underscores")
            if len(pw) < 10 or len(pw) > 200:
                raise ApiError(400, "Passwords need at least 10 characters")
            if q("SELECT 1 FROM users WHERE lower(username) = lower(?)", (user,), one=True):
                raise ApiError(409, "That username is taken")
            salt = secrets.token_hex(16)
            # the very first account becomes the head admin (one statement, so two sign-ups at once can't both get it)
            q("""INSERT INTO users (username, pw, salt, created, role) VALUES (?,?,?,?,
                 CASE WHEN EXISTS (SELECT 1 FROM users WHERE role = 'owner') THEN 'user' ELSE 'owner' END)""",
              (user, hash_pw(pw, salt), salt, int(time.time())))
        elif not allowed("login:" + self.ip(), 20, 3600):
            raise ApiError(429, "Too many sign-in attempts: try later")
        u = q("SELECT * FROM users WHERE lower(username) = lower(?)", (user,), one=True)
        if not u or not hmac.compare_digest(hash_pw(pw, u["salt"]), u["pw"]):
            raise ApiError(401, "Wrong username or password")
        if u["banned"]:
            raise ApiError(403, "This account is blocked")
        self.send_json(200, {"token": new_token(u["id"]), "username": u["username"], "role": u["role"]})

    def me(self):
        u = user_for(self.bearer())
        if not u:
            raise ApiError(401, "Sign in first")
        return u

    def upload(self):
        u = self.me()
        if not allowed("up:%s" % u["id"], 10, 3600):
            raise ApiError(429, "Too many uploads: try again in an hour")
        b = self.body()
        # {"title", "readme" (Markdown), "addon": {the .ldaddon}}; a bare .ldaddon (older desktops) works too
        raw = b.get("addon") if isinstance(b.get("addon"), dict) else b
        try:
            addon = scanner.validate(raw)
        except ValueError as e:
            raise ApiError(400, str(e))
        title = CTRL.sub("", str(b.get("title") or "")).strip() if raw is not b else ""
        readme = CTRL.sub("", str(b.get("readme") or "")).strip() if raw is not b else ""
        if len(title) > TITLE_MAX:
            raise ApiError(400, "The title can be at most %d characters" % TITLE_MAX)
        if len(readme) > README_MAX:
            raise ApiError(400, "The description can be at most %d characters" % README_MAX)
        body = json.dumps(addon, ensure_ascii=False)
        if len(body.encode()) > scanner.MAX_BYTES:
            raise ApiError(413, "Addons can be at most 2 MB")
        existing = q("SELECT * FROM addons WHERE id = ?", (addon["id"],), one=True)
        if existing and existing["owner"] != u["id"]:
            raise ApiError(403, "Someone else already uses that addon id")
        if existing and existing["status"] == "removed":
            raise ApiError(403, "This addon was removed from the store")
        if existing and vtuple(addon["version"]) <= vtuple(existing["version"]):
            raise ApiError(409, "Give this version a higher number than %s" % existing["version"])
        result = scanner.scan(addon)
        serious = any(f["severity"] == "high" for f in result["findings"])
        status = "published" if AUTO_PUBLISH and not serious else "pending"
        now = int(time.time())
        sha = hashlib.sha256(addon["code"].encode()).hexdigest()
        # a new version without a title/description keeps the ones it had
        title = title or (existing["title"] if existing and existing["title"] else addon["name"])
        readme = readme or (existing["readme"] if existing and existing["readme"] else addon["description"])
        q("INSERT INTO versions (addon_id, version, body, sha256, findings, status, created, title, readme) VALUES (?,?,?,?,?,?,?,?,?)",
          (addon["id"], addon["version"], body, sha, json.dumps(result["findings"]), status, now, title, readme))
        meta = (addon["name"], title, readme, addon["description"], addon["author"] or u["username"], addon["icon"],
                json.dumps(addon["permissions"]), json.dumps(addon["network"]))
        if existing:
            if status == "published":
                q("UPDATE addons SET status='published', name=?, title=?, readme=?, description=?, author=?, icon=?, permissions=?, network=?, version=?, updated=?, flagged=? WHERE id=?",
                  (*meta, addon["version"], now, 1 if result["findings"] else 0, addon["id"]))
        else:
            q("INSERT INTO addons (id, owner, name, title, readme, description, author, icon, permissions, network, version, status, flagged, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
              (addon["id"], u["id"], *meta, addon["version"], status, 1 if result["findings"] else 0, now, now))
        self.send_json(200, {"status": status, "findings": result["findings"]})

    def mine(self):
        u = self.me()
        rows = q("SELECT * FROM addons WHERE owner = ? ORDER BY updated DESC", (u["id"],))
        out = []
        for r in rows:
            last = q("SELECT version, status FROM versions WHERE addon_id = ? ORDER BY created DESC LIMIT 1", (r["id"],), one=True)
            out.append({**public(r), "status": last["status"] if last else r["status"], "version": last["version"] if last else r["version"]})
        self.send_json(200, {"items": out})

    # ------------------------------------------------------------ admin
    # Admins (and the head admin, "owner") manage reports, uploads, addons and accounts. Only the owner adds or
    # removes admins; nobody can act on someone of the same or a higher rank. ADMIN_TOKEN (admin.py) outranks everyone.
    def admin_api(self, method, p):
        actor = self.staff()
        rank = RANK.get(actor["role"], 0)
        who = actor["username"]
        now = int(time.time())

        def target_user(name):
            t = q("SELECT * FROM users WHERE lower(username) = lower(?)", (name,), one=True)
            if not t:
                raise ApiError(404, "No such account")
            return t

        def outranks(t):
            if RANK.get(t["role"], 0) >= rank:
                raise ApiError(403, "You can't change an account of your own rank or higher")

        def close_flags(aid):
            q("UPDATE flags SET status = 'resolved', handled_by = ?, handled = ? WHERE addon_id = ? AND status = 'open'", (who, now, aid))
            q("UPDATE addons SET reports = 0 WHERE id = ?", (aid,))

        # --- who am I (for the desktop's Admin screen)
        if method == "GET" and p == ["whoami"]:
            return self.send_json(200, {"username": who, "role": actor["role"]})

        # --- reports
        if method == "GET" and p == ["reports"]:
            st = "resolved" if (parse_qs(urlparse(self.path).query).get("status", ["open"])[0] == "resolved") else "open"
            rows = q("""SELECT flags.*, addons.title, addons.name, addons.status AS addon_status, u.username AS reporter, o.username AS owner_name
                        FROM flags LEFT JOIN addons ON addons.id = flags.addon_id LEFT JOIN users u ON u.id = flags.user_id
                        LEFT JOIN users o ON o.id = addons.owner WHERE flags.status = ? ORDER BY flags.created DESC LIMIT 300""", (st,))
            return self.send_json(200, {"items": [{"id": r["id"], "addon": r["addon_id"], "title": r["title"] or r["name"] or r["addon_id"],
                                                   "addonStatus": r["addon_status"], "owner": r["owner_name"], "reporter": r["reporter"],
                                                   "reason": r["reason"], "created": r["created"], "handledBy": r["handled_by"]} for r in rows]})
        if method == "POST" and len(p) == 3 and p[0] == "reports" and p[2] in ("resolve", "reopen") and p[1].isdigit():
            f = q("SELECT addon_id FROM flags WHERE id = ?", (int(p[1]),), one=True)
            if not f:
                raise ApiError(404, "No such report")
            if p[2] == "resolve":
                q("UPDATE flags SET status = 'resolved', handled_by = ?, handled = ? WHERE id = ?", (who, now, int(p[1])))
            else:
                q("UPDATE flags SET status = 'open', handled_by = NULL, handled = NULL WHERE id = ?", (int(p[1]),))
            n = q("SELECT COUNT(DISTINCT user_id) AS n FROM flags WHERE addon_id = ? AND status = 'open'", (f["addon_id"],), one=True)["n"]
            q("UPDATE addons SET reports = ? WHERE id = ?", (n, f["addon_id"]))
            return self.send_json(200, {"ok": True})

        # --- uploads waiting for review
        if method == "GET" and p == ["pending"]:
            rows = q("""SELECT versions.addon_id, versions.version, versions.findings, versions.created, versions.body, versions.title, u.username AS owner_name
                        FROM versions LEFT JOIN addons ON addons.id = versions.addon_id LEFT JOIN users u ON u.id = addons.owner
                        WHERE versions.status = 'pending' ORDER BY versions.created""")
            return self.send_json(200, {"items": [{"id": r["addon_id"], "version": r["version"], "title": r["title"], "owner": r["owner_name"],
                                                   "findings": json.loads(r["findings"] or "[]"), "created": r["created"],
                                                   "addon": json.loads(r["body"])} for r in rows]})

        # --- addons
        if method == "GET" and p == ["addons"]:
            text = (parse_qs(urlparse(self.path).query).get("q", [""])[0] or "")[:100]
            like = "%" + text.replace("%", "").replace("_", "") + "%"
            rows = q("""SELECT addons.*, u.username AS owner_name FROM addons LEFT JOIN users u ON u.id = addons.owner
                        WHERE addons.id LIKE ? OR addons.name LIKE ? OR addons.title LIKE ? OR u.username LIKE ?
                        ORDER BY addons.reports DESC, addons.updated DESC LIMIT 300""", (like, like, like, like))
            return self.send_json(200, {"items": [{**public(r), "status": r["status"], "owner": r["owner_name"], "reports": r["reports"]} for r in rows]})
        if method == "GET" and len(p) == 2 and p[0] == "addons":
            r = q("SELECT addons.*, u.username AS owner_name FROM addons LEFT JOIN users u ON u.id = addons.owner WHERE addons.id = ?", (p[1],), one=True)
            if not r:
                raise ApiError(404, "No such addon")
            v = q("SELECT * FROM versions WHERE addon_id = ? ORDER BY created DESC LIMIT 1", (p[1],), one=True)
            return self.send_json(200, {**public(r), "status": r["status"], "owner": r["owner_name"], "readme": r["readme"] or "",
                                        "latest": v and {"version": v["version"], "status": v["status"], "findings": json.loads(v["findings"] or "[]"),
                                                         "addon": json.loads(v["body"])}})
        if method == "POST" and len(p) == 3 and p[0] == "addons" and p[2] in ("approve", "reject", "remove", "delete"):
            aid, act = p[1], p[2]
            v = q("SELECT * FROM versions WHERE addon_id = ? ORDER BY created DESC LIMIT 1", (aid,), one=True)
            if not v:
                raise ApiError(404, "No such addon")
            if act == "approve":   # also brings back a removed addon
                a = json.loads(v["body"])
                q("UPDATE versions SET status = 'published' WHERE addon_id = ? AND version = ?", (aid, v["version"]))
                q("""UPDATE addons SET status='published', name=?, title=COALESCE(?, title, ?), readme=COALESCE(?, readme), description=?,
                     author=COALESCE(NULLIF(?, ''), author), icon=?, permissions=?, network=?, version=?, updated=? WHERE id=?""",
                  (a["name"], v["title"], a["name"], v["readme"], a["description"], a["author"], a["icon"], json.dumps(a["permissions"]),
                   json.dumps(a["network"]), a["version"], now, aid))
            elif act == "reject":
                q("UPDATE versions SET status = 'rejected' WHERE addon_id = ? AND version = ?", (aid, v["version"]))
                if not q("SELECT 1 FROM versions WHERE addon_id = ? AND status = 'published'", (aid,), one=True):
                    q("UPDATE addons SET status = 'rejected' WHERE id = ?", (aid,))
            elif act == "remove":  # hidden from the store; its id stays taken
                q("UPDATE addons SET status = 'removed' WHERE id = ?", (aid,))
                q("UPDATE versions SET status = 'removed' WHERE addon_id = ?", (aid,))
                close_flags(aid)
            else:                  # gone for good (its id can be used again)
                q("DELETE FROM versions WHERE addon_id = ?", (aid,))
                q("DELETE FROM flags WHERE addon_id = ?", (aid,))
                q("DELETE FROM addons WHERE id = ?", (aid,))
            print("admin %s: %s %s" % (who, act, aid), flush=True)
            return self.send_json(200, {"ok": True})

        # --- accounts
        if method == "GET" and p == ["users"]:
            text = (parse_qs(urlparse(self.path).query).get("q", [""])[0] or "")[:64]
            like = "%" + text.replace("%", "").replace("_", "") + "%"
            rows = q("""SELECT users.id, users.username, users.role, users.banned, users.created,
                        (SELECT COUNT(*) FROM addons WHERE addons.owner = users.id) AS addons
                        FROM users WHERE username LIKE ? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created DESC LIMIT 300""", (like,))
            return self.send_json(200, {"items": [{"username": r["username"], "role": r["role"], "banned": bool(r["banned"]),
                                                   "created": r["created"], "addons": r["addons"]} for r in rows]})
        if method == "POST" and len(p) == 3 and p[0] == "users" and p[2] in ("ban", "unban", "delete", "role"):
            t = target_user(p[1])
            act = p[2]
            if act == "role":
                role = str(self.body().get("role", ""))
                if role not in ("user", "admin", "owner"):
                    raise ApiError(400, "Unknown role")
                if role == "owner":
                    # handing over the head admin: by the head admin or the server's operator; the old one becomes an admin
                    if rank < RANK["owner"]:
                        raise ApiError(403, "Only the head admin can hand that over")
                    q("UPDATE users SET role = 'admin' WHERE role = 'owner'")
                    q("UPDATE users SET role = 'owner', banned = 0 WHERE id = ?", (t["id"],))
                else:
                    if rank < RANK["owner"]:
                        raise ApiError(403, "Only the head admin can add or remove admins")
                    outranks(t)
                    q("UPDATE users SET role = ? WHERE id = ?", (role, t["id"]))
            else:
                outranks(t)
                if act == "ban":
                    q("UPDATE users SET banned = 1 WHERE id = ?", (t["id"],))
                    q("DELETE FROM tokens WHERE user_id = ?", (t["id"],))
                    for a in q("SELECT id FROM addons WHERE owner = ?", (t["id"],)):
                        q("UPDATE addons SET status = 'removed' WHERE id = ?", (a["id"],))
                        q("UPDATE versions SET status = 'removed' WHERE addon_id = ?", (a["id"],))
                        close_flags(a["id"])
                elif act == "unban":   # (their addons stay removed: restore them one by one with approve)
                    q("UPDATE users SET banned = 0 WHERE id = ?", (t["id"],))
                else:
                    for a in q("SELECT id FROM addons WHERE owner = ?", (t["id"],)):
                        q("DELETE FROM versions WHERE addon_id = ?", (a["id"],))
                        q("DELETE FROM flags WHERE addon_id = ?", (a["id"],))
                    q("DELETE FROM addons WHERE owner = ?", (t["id"],))
                    q("DELETE FROM flags WHERE user_id = ?", (t["id"],))
                    q("DELETE FROM tokens WHERE user_id = ?", (t["id"],))
                    q("DELETE FROM users WHERE id = ?", (t["id"],))
            print("admin %s: %s user %s" % (who, act, t["username"]), flush=True)
            return self.send_json(200, {"ok": True})
        raise ApiError(404, "Not found")


if __name__ == "__main__":
    if not ADMIN_TOKEN:
        print("warning: ADMIN_TOKEN isn't set, so the admin API (reviewing uploads) is off", flush=True)
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    print("LiquidDesktop Addons store on port %d (data in %s, auto-publish %s)" % (PORT, DATA_DIR, "on" if AUTO_PUBLISH else "off"), flush=True)
    srv.serve_forever()
