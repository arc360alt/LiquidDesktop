#!/usr/bin/env python3
"""Reviewing the Addons store from a terminal.
  ADDONS_URL=https://addons.example.com ADMIN_TOKEN=... python3 admin.py pending
  python3 admin.py show <id>        the pending version's findings and code
  python3 admin.py approve|reject|remove <id>
  python3 admin.py ban|unban <username>
  python3 admin.py users            every account and its role
  python3 admin.py reports          open reports
  python3 admin.py owner <username> make that account the head admin (if someone else signed up first, say)
The same things (and more) are in LiquidDesktop: Addons › Admin, for admin accounts.
"""
import json, os, sys, urllib.request

URL, TOKEN = os.environ.get("ADDONS_URL", "http://127.0.0.1:8080").rstrip("/"), os.environ.get("ADMIN_TOKEN", "")


def api(path, method="GET", body=None):
    req = urllib.request.Request(URL + path, method=method, data=json.dumps(body or {}).encode() if method == "POST" else None,
                                 headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


def main(argv):
    if len(argv) < 2:
        print(__doc__); return
    cmd = argv[1]
    if cmd in ("pending", "show"):
        items = api("/api/admin/pending")["items"]
        for it in items:
            if cmd == "show" and it["id"] != (argv[2] if len(argv) > 2 else ""):
                continue
            a = it["addon"]
            print("%s %s — %s (by %s)" % (it["id"], it["version"], a["name"], a.get("author") or "?"))
            print("   permissions: %s   network: %s" % (", ".join(a["permissions"]) or "-", ", ".join(a["network"]) or "-"))
            for f in it["findings"]:
                print("   [%s] %s %s" % (f["severity"], f["title"], ", ".join("line %d" % l["n"] for l in f["lines"])))
            if cmd == "show":
                for i, line in enumerate(a["code"].split("\n"), 1):
                    print("%5d  %s" % (i, line))
        if not items:
            print("Nothing waiting for review.")
    elif cmd in ("approve", "reject", "remove") and len(argv) > 2:
        print(api("/api/admin/addons/%s/%s" % (argv[2], cmd), "POST"))
    elif cmd in ("ban", "unban") and len(argv) > 2:
        print(api("/api/admin/users/%s/%s" % (argv[2], cmd), "POST"))
    elif cmd == "owner" and len(argv) > 2:
        print(api("/api/admin/users/%s/role" % argv[2], "POST", {"role": "owner"}))
    elif cmd == "users":
        for u in api("/api/admin/users")["items"]:
            print("%-32s %-6s %s%d addons" % (u["username"], u["role"], "BLOCKED " if u["banned"] else "", u["addons"]))
    elif cmd == "reports":
        items = api("/api/admin/reports")["items"]
        for r in items:
            print("#%d %s (%s) reported by %s: %s" % (r["id"], r["title"], r["addon"], r["reporter"], r["reason"].replace("\n", " ")))
        if not items:
            print("No open reports.")
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
