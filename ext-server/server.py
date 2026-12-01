#!/usr/bin/env python3
"""The LiquidDesktop Addons store: a small JSON API over SQLite. Python 3.9+, standard library only.

Public:   GET  /api/health
          GET  /api/addons?q=&page=          published addons (30 a page)
          GET  /api/addons/<id>              one addon's details
          GET  /api/addons/<id>/download     its latest published version (.ldaddon JSON; X-Addon-SHA256 = its code's hash)
          POST /api/addons/<id>/report       {"reason": "..."}
Accounts: POST /api/register | /api/login   {"username", "password"} -> {"token", "username"}
          POST /api/addons                   (Bearer token) upload a new addon or a newer version of yours
          GET  /api/me/addons                (Bearer token) yours, in any state
Admin:    (Bearer ADMIN_TOKEN) GET /api/admin/pending · POST /api/admin/addons/<id>/<approve|reject|remove>
          POST /api/admin/users/<name>/ban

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
    """)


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
    return {"id": row["id"], "name": row["name"], "description": row["description"], "author": row["author"], "icon": row["icon"],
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

    def admin(self):
        if not ADMIN_TOKEN or not hmac.compare_digest(self.bearer(), ADMIN_TOKEN):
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
        rows = q("""SELECT * FROM addons WHERE status = 'published' AND (name LIKE ? OR description LIKE ? OR author LIKE ?)
                    ORDER BY downloads DESC, updated DESC LIMIT ? OFFSET ?""", (like, like, like, PAGE, page * PAGE))
        total = q("SELECT COUNT(*) AS n FROM addons WHERE status = 'published' AND (name LIKE ? OR description LIKE ? OR author LIKE ?)",
                  (like, like, like), one=True)["n"]
        self.send_json(200, {"items": [public(r) for r in rows], "total": total, "page": page})

    def get_addon(self, aid):
        r = q("SELECT * FROM addons WHERE id = ? AND status = 'published'", (aid,), one=True)
        if not r:
            raise ApiError(404, "No such addon")
        vers = q("SELECT version, created FROM versions WHERE addon_id = ? AND status = 'published' ORDER BY created DESC LIMIT 20", (aid,))
        self.send_json(200, {**public(r), "versions": [dict(v) for v in vers]})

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
        if not allowed("report:" + self.ip(), 10, 3600):
            raise ApiError(429, "Too many reports")
        b = self.body()
        if not q("SELECT 1 FROM addons WHERE id = ?", (aid,), one=True):
            raise ApiError(404, "No such addon")
        q("INSERT INTO reports VALUES (?,?,?,?)", (aid, str(b.get("reason", ""))[:1000], self.ip(), int(time.time())))
        n = q("SELECT COUNT(DISTINCT ip) AS n FROM reports WHERE addon_id = ?", (aid,), one=True)["n"]
        # reported by several different people: flagged, and back to review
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
            q("INSERT INTO users (username, pw, salt, created) VALUES (?,?,?,?)", (user, hash_pw(pw, salt), salt, int(time.time())))
        elif not allowed("login:" + self.ip(), 20, 3600):
            raise ApiError(429, "Too many sign-in attempts: try later")
        u = q("SELECT * FROM users WHERE lower(username) = lower(?)", (user,), one=True)
        if not u or not hmac.compare_digest(hash_pw(pw, u["salt"]), u["pw"]):
            raise ApiError(401, "Wrong username or password")
        if u["banned"]:
            raise ApiError(403, "This account is blocked")
        self.send_json(200, {"token": new_token(u["id"]), "username": u["username"]})

    def me(self):
        u = user_for(self.bearer())
        if not u:
            raise ApiError(401, "Sign in first")
        return u

    def upload(self):
        u = self.me()
        if not allowed("up:%s" % u["id"], 10, 3600):
            raise ApiError(429, "Too many uploads: try again in an hour")
        try:
            addon = scanner.validate(self.body())
        except ValueError as e:
            raise ApiError(400, str(e))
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
        q("INSERT INTO versions VALUES (?,?,?,?,?,?,?)", (addon["id"], addon["version"], body, sha, json.dumps(result["findings"]), status, now))
        meta = (addon["name"], addon["description"], addon["author"] or u["username"], addon["icon"], json.dumps(addon["permissions"]), json.dumps(addon["network"]))
        if existing:
            if status == "published":
                q("UPDATE addons SET status='published', name=?, description=?, author=?, icon=?, permissions=?, network=?, version=?, updated=?, flagged=? WHERE id=?",
                  (*meta, addon["version"], now, 1 if result["findings"] else 0, addon["id"]))
        else:
            q("INSERT INTO addons (id, owner, name, description, author, icon, permissions, network, version, status, flagged, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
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
    def admin_api(self, method, p):
        self.admin()
        if method == "GET" and p == ["pending"]:
            rows = q("SELECT addon_id, version, findings, created, body FROM versions WHERE status = 'pending' ORDER BY created")
            return self.send_json(200, {"items": [{"id": r["addon_id"], "version": r["version"], "findings": json.loads(r["findings"] or "[]"),
                                                   "created": r["created"], "addon": json.loads(r["body"])} for r in rows]})
        if method == "POST" and len(p) == 3 and p[0] == "addons" and p[2] in ("approve", "reject", "remove"):
            aid, act = p[1], p[2]
            v = q("SELECT * FROM versions WHERE addon_id = ? ORDER BY created DESC LIMIT 1", (aid,), one=True)
            if not v:
                raise ApiError(404, "No such addon")
            if act == "approve":
                a = json.loads(v["body"])
                q("UPDATE versions SET status = 'published' WHERE addon_id = ? AND version = ?", (aid, v["version"]))
                q("UPDATE addons SET status='published', name=?, description=?, author=COALESCE(NULLIF(?, ''), author), icon=?, permissions=?, network=?, version=?, updated=? WHERE id=?",
                  (a["name"], a["description"], a["author"], a["icon"], json.dumps(a["permissions"]), json.dumps(a["network"]), a["version"], int(time.time()), aid))
            elif act == "reject":
                q("UPDATE versions SET status = 'rejected' WHERE addon_id = ? AND version = ?", (aid, v["version"]))
                if not q("SELECT 1 FROM versions WHERE addon_id = ? AND status = 'published'", (aid,), one=True):
                    q("UPDATE addons SET status = 'rejected' WHERE id = ?", (aid,))
            else:
                q("UPDATE addons SET status = 'removed' WHERE id = ?", (aid,))
                q("UPDATE versions SET status = 'removed' WHERE addon_id = ?", (aid,))
            return self.send_json(200, {"ok": True})
        if method == "POST" and len(p) == 3 and p[0] == "users" and p[2] == "ban":
            u = q("SELECT id FROM users WHERE lower(username) = lower(?)", (p[1],), one=True)
            if not u:
                raise ApiError(404, "No such user")
            q("UPDATE users SET banned = 1 WHERE id = ?", (u["id"],))
            q("DELETE FROM tokens WHERE user_id = ?", (u["id"],))
            q("UPDATE addons SET status = 'removed' WHERE owner = ?", (u["id"],))
            return self.send_json(200, {"ok": True})
        raise ApiError(404, "Not found")


if __name__ == "__main__":
    if not ADMIN_TOKEN:
        print("warning: ADMIN_TOKEN isn't set, so the admin API (reviewing uploads) is off", flush=True)
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    print("LiquidDesktop Addons store on port %d (data in %s, auto-publish %s)" % (PORT, DATA_DIR, "on" if AUTO_PUBLISH else "off"), flush=True)
    srv.serve_forever()
