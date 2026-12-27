"""Checking an uploaded addon: the same rules as LiquidDesktop's main/addons/addonscan.js (keep them in step).

validate(obj) -> addon dict, or raises ValueError with a readable message
scan(addon)   -> {"findings": [...], "network": {...}}  (severity: high / medium / low)
"""
import re
from urllib.parse import urlparse

MAX_BYTES = 2 * 1024 * 1024
PERMISSIONS = {"system", "weather", "notifications", "settings", "files", "clipboard", "network", "ui"}
ID_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{2,63}$")
VERSION_RE = re.compile(r"^\d+(\.\d+){0,3}$")


def validate(a):
    if not isinstance(a, dict):
        raise ValueError("This isn't an addon file")

    def text(v, n):
        return isinstance(v, str) and v.strip() and len(v) <= n

    if not text(a.get("id"), 64) or not ID_RE.match(a["id"]):
        raise ValueError("The addon's id must be 3-64 lowercase letters, digits, dots or dashes")
    if not text(a.get("name"), 60):
        raise ValueError("The addon needs a name (up to 60 characters)")
    if not text(a.get("version"), 20) or not VERSION_RE.match(a["version"]):
        raise ValueError("The addon's version must look like 1.0 or 1.2.3")
    code = a.get("code")
    if not isinstance(code, str) or not code.strip():
        raise ValueError("The addon has no code")
    perms = a.get("permissions") or []
    if not isinstance(perms, list) or any(p not in PERMISSIONS for p in perms):
        raise ValueError("Unknown permission")
    net = a.get("network") or []
    if not isinstance(net, list):
        raise ValueError('"network" must be a list of addresses')
    for u in net:
        p = urlparse(str(u))
        if p.scheme not in ("https", "http", "wss", "ws") or not p.hostname:
            raise ValueError("Not a web address in \"network\": %s" % str(u)[:80])
    if net and "network" not in perms:
        raise ValueError("The addon lists network addresses but doesn't ask for the network permission")
    icon = a.get("icon") if isinstance(a.get("icon"), str) and len(a.get("icon")) < 20000 and a["icon"].strip().startswith("<svg") else ""
    return {
        "id": a["id"], "name": a["name"].strip(), "version": a["version"],
        "description": str(a.get("description") or "")[:500], "author": str(a.get("author") or "")[:60],
        "icon": icon, "permissions": sorted(set(perms)), "network": list(dict.fromkeys(net)), "code": code,
    }


RULES = [
    ("high", "Runs code made from text",
     r"\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*['\"`]|set(?:Timeout|Interval)\s*\(\s*['\"`]", 0),
    ("high", "Looks obfuscated",
     r"\b_0x[0-9a-f]{3,}\b|(?:\\x[0-9a-fA-F]{2}){8,}|(?:\\u[0-9a-fA-F]{4}){8,}|String\.fromCharCode\s*\((?:\s*\d+\s*,){8,}", 0),
    ("high", "Long encoded data", r"['\"`][A-Za-z0-9+/=]{300,}['\"`]|['\"`][0-9a-fA-F]{300,}['\"`]", 0),
    ("high", "Tries to reach things addons can't have",
     r"\brequire\s*\(|\bprocess\s*\.\s*(?:env|exit|kill|binding|mainModule)|child_process|\bexecSync\b|\bspawn\s*\(|__proto__|constructor\s*\.\s*constructor|\bglobalThis\s*\[\s*['\"`]|\belectron\b|ipcRenderer", 0),
    ("medium", "Connects to the network directly",
     r"(?<!net\.)\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bEventSource\b|\bimportScripts\s*\(|\bsendBeacon\b", 0),
    ("medium", "Mentions keystrokes or passwords",
     r"\bkeylog|\bkeystroke|\bkeydown\b|\bkeypress\b|\bpasswords?\b|\bcredential|\bcookies?\b|\bkeyring\b|\.ssh\b|id_rsa|wallet\.dat", re.I),
    ("medium", "May never stop", r"\bwhile\s*\(\s*(?:true|1|!0)\s*\)|\bfor\s*\(\s*;\s*;\s*\)", 0),
    ("low", "Heavy computation", r"\bWebAssembly\b|\bSharedArrayBuffer\b|\bAtomics\.wait\b", 0),
    ("low", "Encodes or decodes data", r"\batob\s*\(|\bbtoa\s*\(", 0),
]
RULES = [(s, t, re.compile(p, f)) for s, t, p, f in RULES]
URL_RE = re.compile(r"\b(?:https?|wss?)://[^\s'\"`<>)\]}\\]+")


def _lines(code, rx, limit=6):
    out, seen, lines = [], set(), code.split("\n")
    for m in rx.finditer(code):
        n = code.count("\n", 0, m.start()) + 1
        if n not in seen:
            seen.add(n)
            out.append({"n": n, "text": lines[n - 1].strip()[:200]})
        if len(out) >= limit:
            break
    return out


def scan(addon):
    code, findings = addon["code"], []
    for sev, title, rx in RULES:
        lines = _lines(code, rx)
        if lines:
            findings.append({"severity": sev, "title": title, "lines": lines})
    if any(len(l) > 1500 for l in code.split("\n")):
        findings.append({"severity": "medium", "title": "Code that can't be read (minified or packed)", "lines": []})
    perms = set(addon["permissions"])
    if "network" in perms and ("files" in perms or "clipboard" in perms):
        findings.append({"severity": "high", "title": "Reads your files or clipboard and connects to the internet", "lines": []})
    urls = list(dict.fromkeys(u.rstrip(".,;") for u in URL_RE.findall(code)))
    order = {"high": 0, "medium": 1, "low": 2}
    findings.sort(key=lambda f: order[f["severity"]])
    return {"findings": findings, "network": {"declared": addon["network"], "inCode": urls}}
