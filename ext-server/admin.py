#!/usr/bin/env python3
"""Reviewing the Addons store from a terminal.
  ADDONS_URL=https://addons.example.com ADMIN_TOKEN=... python3 admin.py pending
  python3 admin.py show <id>        the pending version's findings and code
  python3 admin.py approve|reject|remove <id>
  python3 admin.py ban <username>   blocks the account and removes its addons
"""
import json, os, sys, urllib.request

URL, TOKEN = os.environ.get("ADDONS_URL", "http://127.0.0.1:8080").rstrip("/"), os.environ.get("ADMIN_TOKEN", "")


def api(path, method="GET"):
    req = urllib.request.Request(URL + path, method=method, data=b"{}" if method == "POST" else None,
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
    elif cmd == "ban" and len(argv) > 2:
        print(api("/api/admin/users/%s/ban" % argv[2], "POST"))
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
