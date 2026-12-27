#!/usr/bin/env python3
"""ldaddon — turn a normal JavaScript file into a LiquidDesktop addon (.ldaddon), and keep it up to date.

Write your addon as an ordinary .js file, then:

  python3 tools/ldaddon.py build my-addon.js        first time: asks for its details (id, name, permissions…),
                                                   saves them in my-addon.addon.json, writes my-addon.ldaddon.
                                                   After that: rebuilds from the .js without asking anything.
  python3 tools/ldaddon.py update my-addon.js       a new version: raises the version number (asks which, or give
                                                   it: patch | minor | major | 1.4.2) and rebuilds
  python3 tools/ldaddon.py edit my-addon.js         change the saved details, then rebuild
  python3 tools/ldaddon.py unpack thing.ldaddon     the other way: an .ldaddon → thing.js + thing.addon.json
  python3 tools/ldaddon.py check my-addon.ldaddon   just check a file (the same rules and scanner the store uses)

Options: -o FILE (where to write the .ldaddon)

The details file (my-addon.addon.json) is yours to keep next to the code (commit it): it holds everything except
the code, and "icon" can be the path of an .svg file next to it. Python 3.8+, standard library only.
"""
import json
import os
import re
import sys
from urllib.parse import urlparse

MAX_BYTES = 2 * 1024 * 1024
ID_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{2,63}$")
VERSION_RE = re.compile(r"^\d+(\.\d+){0,3}$")
PERMISSIONS = {  # (the same as main/addons/addonscan.js), and the calls each one gives
    "system": ("battery, processor and memory use, temperatures", "ld.system.*"),
    "weather": ("weather forecasts from Open-Meteo", "ld.weather.*"),
    "notifications": ("show notifications", "ld.notify"),
    "settings": ("read and change LiquidDesktop's settings", "ld.settings.*"),
    "files": ("read files in the home folder", "ld.files.*"),
    "clipboard": ("read what's been copied", "ld.clipboard.*"),
    "network": ("connect to the internet: listed addresses only", "ld.net.*"),
    "ui": ("an item in the menu bar and a desktop widget", "ld.menubar.*, ld.widget.*"),
}
USES = {"system": r"\bld\.system\.", "weather": r"\bld\.weather\.", "notifications": r"\bld\.notify\b", "settings": r"\bld\.settings\.",
        "files": r"\bld\.files\.", "clipboard": r"\bld\.clipboard\.", "network": r"\bld\.net\.", "ui": r"\bld\.(menubar|widget)\."}
URL_RE = re.compile(r"\b(?:https?|wss?)://[^\s'\"`<>)\]}\\]+")

BOLD, DIM, RED, YEL, GRN, OFF = ("\033[1m", "\033[2m", "\033[31m", "\033[33m", "\033[32m", "\033[0m") if sys.stdout.isatty() else ("",) * 6


def die(msg):
    print(f"{RED}Error:{OFF} {msg}", file=sys.stderr)
    sys.exit(1)


def interactive():
    return sys.stdin.isatty()


def ask(question, default="", check=None):
    """Ask until the answer passes check (which returns an error message, or None)."""
    while True:
        try:
            a = input(f"{BOLD}{question}{OFF}" + (f" [{default}]" if default else "") + ": ").strip()
        except EOFError:
            die("no answer (run this in a terminal)")
        a = a or default
        err = check(a) if check else None
        if not err:
            return a
        print(f"  {RED}{err}{OFF}")


# ---------------------------------------------------------------- checks (the same rules as the desktop and the store)
def check_id(v):
    return None if ID_RE.match(v or "") else "3-64 lowercase letters, digits, dots or dashes, e.g. com.yourname.cpu-meter"


def check_name(v):
    return None if v and len(v) <= 60 else "a name, up to 60 characters"


def check_version(v):
    return None if VERSION_RE.match(v or "") else "a version like 1.0 or 1.2.3"


def check_url(u):
    p = urlparse(u)
    return None if p.scheme in ("https", "http", "wss", "ws") and p.hostname else "a web address starting with https://, http://, wss:// or ws://"


def vtuple(v):
    return tuple(int(x) for x in v.split("."))


def bump(v, how):
    parts = [int(x) for x in v.split(".")]
    i = {"major": 0, "minor": 1, "patch": 2}[how]
    parts += [0] * (i + 1 - len(parts))
    parts[i] += 1
    parts[i + 1:] = [0] * len(parts[i + 1:])
    return ".".join(str(x) for x in parts[:max(2, i + 1)])


def detect_permissions(code):
    return [p for p, rx in USES.items() if re.search(rx, code)]


# ---------------------------------------------------------------- files
def meta_path(js):
    return os.path.splitext(js)[0] + ".addon.json"


def load_meta(js):
    p = meta_path(js)
    if not os.path.exists(p):
        return None
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except ValueError as e:
        die(f"{p} isn't valid JSON ({e}). Fix it, or delete it to answer the questions again.")


def save_meta(js, meta):
    with open(meta_path(js), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
        f.write("\n")


def read_code(js):
    if not os.path.exists(js):
        die(f"there's no file {js}")
    with open(js, encoding="utf-8") as f:
        code = f.read()
    if not code.strip():
        die(f"{js} is empty")
    return code


def read_icon(js, icon):
    """The icon: an .svg file next to the code (or the SVG itself)."""
    if not icon:
        return ""
    if icon.lstrip().startswith("<svg"):
        svg = icon
    else:
        p = icon if os.path.isabs(icon) else os.path.join(os.path.dirname(os.path.abspath(js)), icon)
        if not os.path.exists(p):
            die(f"the icon file {p} doesn't exist (fix \"icon\" in {meta_path(js)})")
        with open(p, encoding="utf-8") as f:
            svg = f.read()
    svg = svg.strip()
    if not svg.startswith("<svg"):
        svg = svg[svg.find("<svg"):] if "<svg" in svg else ""   # (an XML header or comment before it)
    if not svg or len(svg) >= 20000:
        die("the icon must be an SVG smaller than 20 KB")
    return svg


# ---------------------------------------------------------------- the questions
def ask_meta(code, old=None):
    old = old or {}
    print(f"\n{BOLD}About your addon{OFF} {DIM}(Enter keeps the value in brackets){OFF}")
    meta = {}
    meta["id"] = ask("Id — unique in the store, never changes", old.get("id", ""), check_id)
    meta["name"] = ask("Name", old.get("name", ""), check_name)
    meta["version"] = ask("Version", old.get("version", "1.0"), check_version)
    meta["author"] = ask("Author", old.get("author", os.environ.get("USER", "")), lambda v: None if len(v) <= 60 else "up to 60 characters")
    meta["description"] = ask("Short description (one line; the store page gets a longer one when you publish)",
                              old.get("description", ""), lambda v: None if len(v) <= 500 else "up to 500 characters")
    meta["icon"] = ask("Icon — an .svg file next to the code (optional)", old.get("icon", "") if not str(old.get("icon", "")).startswith("<svg") else "",
                       lambda v: None if not v or v.endswith(".svg") else "the path of an .svg file, or nothing")

    used = detect_permissions(code)
    current = old.get("permissions", used)
    print(f"\n{BOLD}Permissions{OFF} — what it may do (people see this before installing). {DIM}Your code uses: {', '.join(used) or 'none'}{OFF}")
    names = list(PERMISSIONS)
    for i, p in enumerate(names, 1):
        what, calls = PERMISSIONS[p]
        print(f"  {i}. {p:<14} {what:<50} {DIM}{calls}{OFF}{'  ← used' if p in used else ''}")

    def check_perms(v):
        if v in ("", "-", "none"):
            return None
        for t in re.split(r"[\s,]+", v):
            if not (t in PERMISSIONS or (t.isdigit() and 1 <= int(t) <= len(names))):
                return f"unknown permission: {t} (numbers or names, separated by commas; - for none)"
        return None
    a = ask("Permissions (numbers or names, comma-separated; - for none)", ",".join(current) or "-", check_perms)
    perms = [] if a in ("", "-", "none") else sorted({names[int(t) - 1] if t.isdigit() else t for t in re.split(r"[\s,]+", a)})
    missing = [p for p in used if p not in perms]
    if missing:
        print(f"  {YEL}Note: your code uses {', '.join(missing)} but you didn't pick {'it' if len(missing) == 1 else 'them'}: those calls will be refused.{OFF}")
    meta["permissions"] = perms

    meta["network"] = []
    if "network" in perms:
        found = list(dict.fromkeys(u.rstrip(".,;") for u in URL_RE.findall(code)))
        known = old.get("network") or found
        print(f"\n{BOLD}Internet addresses{OFF} — the only ones it may reach (people see them, and your full code, before installing).")
        print(f"  {DIM}A whole site: https://api.example.com  ·  WebSockets: wss://example.com/socket{OFF}")
        if known:
            print("  " + "\n  ".join(known))
            if ask("Use these? (y/n)", "y", lambda v: None if v.lower() in ("y", "n", "yes", "no") else "y or n").lower().startswith("y"):
                meta["network"] = known
        if not meta["network"]:
            print("  One per line, an empty line to finish:")
            while True:
                u = ask(f"  Address {len(meta['network']) + 1}", "", lambda v: None if not v else check_url(v))
                if not u:
                    break
                meta["network"].append(u)
        if not meta["network"]:
            print(f"  {YEL}No addresses: every connection will be refused. Taking the network permission back off.{OFF}")
            meta["permissions"] = [p for p in perms if p != "network"]
    return meta


def validate(meta, js=None):
    for key, fn in (("id", check_id), ("name", check_name), ("version", check_version)):
        err = fn(str(meta.get(key, "")))
        if err:
            die(f'"{key}" in the details: {err}' + (f" (edit {meta_path(js)}, or run: ldaddon.py edit {js})" if js else ""))
    bad = [p for p in meta.get("permissions", []) if p not in PERMISSIONS]
    if bad:
        die(f"unknown permission: {', '.join(bad)} (known: {', '.join(PERMISSIONS)})")
    for u in meta.get("network", []):
        if check_url(u):
            die(f"not a web address in \"network\": {u}")
    if meta.get("network") and "network" not in meta.get("permissions", []):
        die('there are addresses in "network" but no "network" permission')


# ---------------------------------------------------------------- building
def build(js, meta, out=None):
    validate(meta, js)
    code = read_code(js)
    addon = {
        "id": meta["id"], "name": meta["name"].strip(), "version": meta["version"],
        "author": (meta.get("author") or "").strip(), "description": (meta.get("description") or "").strip(),
        **({"icon": read_icon(js, meta["icon"])} if meta.get("icon") else {}),
        "permissions": sorted(set(meta.get("permissions", []))), "network": list(dict.fromkeys(meta.get("network", []))),
        "code": code,
    }
    text = json.dumps(addon, indent=2, ensure_ascii=False) + "\n"
    size = len(text.encode("utf-8"))
    if size > MAX_BYTES:
        die(f"the addon is {size / 1048576:.1f} MB; the limit is 2 MB")
    out = out or os.path.splitext(js)[0] + ".ldaddon"
    with open(out, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"\n{GRN}✔{OFF} {BOLD}{out}{OFF} — {addon['name']} {addon['version']} ({addon['id']}), {size / 1024:.1f} KB")
    report(addon)
    return out


def report(addon):
    """What the store and the desktop will say about it: the same scanner, so there are no surprises."""
    code = addon["code"]
    used = detect_permissions(code)
    missing = [p for p in used if p not in addon["permissions"]]
    if missing:
        print(f"  {YEL}⚠ The code uses {', '.join(missing)} without the permission: those calls will be refused.{OFF}")
    undeclared = [u.rstrip(".,;") for u in URL_RE.findall(code) if not any(u.startswith(d.rstrip("/")) for d in addon["network"])]
    if undeclared:
        print(f"  {YEL}⚠ Addresses in the code that aren't in \"network\" (they'll be refused, and installers see them): {', '.join(sorted(set(undeclared))[:5])}{OFF}")
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(here, "..", "ext-server"))
    try:
        import scanner  # ext-server/scanner.py: the store's own checks
    except ImportError:
        return
    findings = scanner.scan({**addon, "icon": addon.get("icon", "")})["findings"]
    if not findings:
        print(f"  {GRN}The scanner found nothing to warn about.{OFF}")
    for f in findings:
        colour = RED if f["severity"] == "high" else YEL
        print(f"  {colour}[{f['severity']}] {f['title']}{OFF}" + ("  — line " + ", ".join(str(l["n"]) for l in f["lines"]) if f["lines"] else ""))
    if any(f["severity"] == "high" for f in findings):
        print(f"  {RED}With a serious finding, the store holds the upload for an admin to review, and installers get a strong warning.{OFF}")
    if addon["network"]:
        print(f"  {DIM}It uses the internet, so people are shown its addresses and full code before installing.{OFF}")


def next_steps(out, updated=False):
    print(f"\n{BOLD}Next{OFF}")
    print(f"  Try it:    Addons › Installed › Install from File… › {os.path.basename(out)}")
    if updated:
        print("  Publish:   Addons › Developer › Choose File… › Publish. The same id and a higher version make it an update")
        print("             for everyone who has it; leave the title and description empty to keep the store page as it is.")
    else:
        print("  Publish:   Addons › Developer — give it a title and a description for its store page, choose the file, Publish.")
        print("  Later:     change the .js, then  python3 tools/ldaddon.py update " + os.path.basename(os.path.splitext(out)[0]) + ".js")


# ---------------------------------------------------------------- commands
def cmd_build(js, out):
    code = read_code(js)
    meta = load_meta(js)
    if meta is None:
        if not interactive():
            die(f"no details yet for {js}: run this in a terminal to answer a few questions (or write {meta_path(js)})")
        meta = ask_meta(code)
        save_meta(js, meta)
        print(f"{DIM}Saved the details in {meta_path(js)} — keep it next to the code.{OFF}")
        next_steps(build(js, meta, out))
    else:
        build(js, meta, out)


def cmd_update(js, how, out):
    read_code(js)
    meta = load_meta(js)
    if meta is None:
        die(f"{js} hasn't been built before: run  ldaddon.py build {js}  first")
    validate(meta, js)
    old = meta["version"]
    if not how:
        if interactive():
            print(f"Now version {BOLD}{old}{OFF}. The new one:  1) {bump(old, 'patch')} fixes   2) {bump(old, 'minor')} new features   3) {bump(old, 'major')} big changes")
            how = ask("Pick 1-3 or type a version", "1", lambda v: None if v in ("1", "2", "3") or VERSION_RE.match(v) else "1, 2, 3 or a version like 1.4.2")
            how = {"1": "patch", "2": "minor", "3": "major"}.get(how, how)
        else:
            how = "patch"
    new = bump(old, how) if how in ("patch", "minor", "major") else how
    if check_version(new):
        die(f"not a version: {new}")
    if vtuple(new) <= vtuple(old):
        die(f"the new version ({new}) has to be higher than {old}")
    meta["version"] = new
    save_meta(js, meta)
    print(f"{old} → {BOLD}{new}{OFF}")
    next_steps(build(js, meta, out), updated=True)


def cmd_edit(js, out):
    code = read_code(js)
    if not interactive():
        die(f"edit asks questions: run it in a terminal (or edit {meta_path(js)} directly)")
    old = load_meta(js) or {}
    meta = ask_meta(code, old)
    if old.get("id") and meta["id"] != old["id"]:
        print(f"  {YEL}The id changed: the store treats it as a different addon (people with the old one won't get updates).{OFF}")
    save_meta(js, meta)
    build(js, meta, out)


def load_addon(path):
    try:
        with open(path, encoding="utf-8") as f:
            a = json.load(f)
    except (OSError, ValueError) as e:
        die(f"can't read {path}: {e}")
    if not isinstance(a, dict) or not isinstance(a.get("code"), str):
        die(f"{path} isn't an addon file")
    return a


def cmd_unpack(path):
    a = load_addon(path)
    base = os.path.splitext(path)[0]
    js = base + ".js"
    if os.path.exists(js) or os.path.exists(meta_path(js)):
        die(f"{js} or {meta_path(js)} already exists: move it away first")
    meta = {k: a[k] for k in ("id", "name", "version", "author", "description", "permissions", "network") if k in a}
    if a.get("icon"):
        with open(base + ".svg", "w", encoding="utf-8") as f:
            f.write(a["icon"])
        meta["icon"] = os.path.basename(base) + ".svg"
    with open(js, "w", encoding="utf-8") as f:
        f.write(a["code"] if a["code"].endswith("\n") else a["code"] + "\n")
    save_meta(js, meta)
    print(f"{GRN}✔{OFF} {js} and {meta_path(js)}" + (f" (+ {base}.svg)" if a.get("icon") else "") + f" — now edit the .js and run: ldaddon.py update {js}")


def cmd_check(path):
    a = load_addon(path)
    validate({**a, "permissions": a.get("permissions") or [], "network": a.get("network") or []})
    size = os.path.getsize(path)
    if size > MAX_BYTES:
        die(f"{size / 1048576:.1f} MB; the limit is 2 MB")
    print(f"{GRN}✔{OFF} {a['name']} {a['version']} ({a['id']}), {size / 1024:.1f} KB")
    report({**a, "permissions": a.get("permissions") or [], "network": a.get("network") or []})


def main(argv):
    out = None
    if "-o" in argv:
        i = argv.index("-o")
        if i + 1 >= len(argv):
            die("-o needs a file name")
        out = argv[i + 1]
        del argv[i:i + 2]
    if len(argv) < 2 or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return
    cmd, target, rest = argv[0], argv[1], argv[2:]
    if cmd in ("build", "update", "edit") and not target.endswith(".js"):
        die(f"{cmd} takes your addon's .js file (got {target})")
    if cmd == "build":
        cmd_build(target, out)
    elif cmd == "update":
        cmd_update(target, rest[0] if rest else None, out)
    elif cmd == "edit":
        cmd_edit(target, out)
    elif cmd == "unpack":
        cmd_unpack(target)
    elif cmd == "check":
        cmd_check(target)
    else:
        die(f"unknown command: {cmd} (build, update, edit, unpack, check — see --help)")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        print()
        sys.exit(130)
