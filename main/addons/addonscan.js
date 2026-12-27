// Addons: checking an addon before it's installed. Validates the .ldaddon file (a JSON object: manifest + code) and
// scans the code for everything a user should see first:
//   • network: every URL / WebSocket address in it, the hosts its manifest asks for, and any use of the network API
//   • suspicious code: eval / new Function, obfuscation (long encoded strings, \x escapes, _0x names), attempts at
//     things addons can't have (require, process, child_process…), keyboard snooping words, endless loops, files +
//     network together (could send your files away)…
// Each finding: { severity: 'high'|'medium'|'low', title, why, lines: [{ n, text }] }.
// The same rules run on the addons server (ext-server/scanner.py), which refuses or holds back the worst.
// Remember: this only informs. What an addon can actually do is enforced when it runs (main/addons/addons.js): it has no
// network, files or system access of its own — only the `ld` API, checked against its permissions.

const MAX_BYTES = 2 * 1024 * 1024;
const PERMISSIONS = {
  system: 'Read system information: battery, processor and memory use, temperatures',
  weather: 'Get weather forecasts (from Open-Meteo, through LiquidDesktop)',
  notifications: 'Show notifications',
  settings: 'Read and change LiquidDesktop’s settings',
  files: 'Read files and folders in your home folder',
  clipboard: 'Read what you’ve copied',
  network: 'Connect to the internet (only the addresses listed below)',
  ui: 'Show an item in the menu bar and a desktop widget',
};
const ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;

/** Parse and validate an .ldaddon (string or Buffer). Throws with a readable message when it isn't one. */
function parseAddon(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('Addons can be at most 2 MB');
  let a;
  try { a = JSON.parse(text); } catch { throw new Error('This isn’t an addon file (it isn’t valid JSON)'); }
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('This isn’t an addon file');
  const str = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
  if (!str(a.id, 64) || !ID_RE.test(a.id)) throw new Error('The addon’s id must be 3–64 lowercase letters, digits, dots or dashes');
  if (!str(a.name, 60)) throw new Error('The addon needs a name (up to 60 characters)');
  if (!str(a.version, 20) || !/^\d+(\.\d+){0,3}$/.test(a.version)) throw new Error('The addon’s version must look like 1.0 or 1.2.3');
  if (typeof a.code !== 'string' || !a.code.trim()) throw new Error('The addon has no code');
  const perms = Array.isArray(a.permissions) ? a.permissions : [];
  const unknown = perms.filter((p) => !PERMISSIONS[p]);
  if (unknown.length) throw new Error(`Unknown permission: ${unknown.join(', ')}`);
  const network = Array.isArray(a.network) ? a.network : [];
  for (const u of network) {
    let ok = false;
    try { const x = new URL(u); ok = ['https:', 'http:', 'wss:', 'ws:'].includes(x.protocol) && !!x.hostname; } catch { /* not a URL */ }
    if (!ok) throw new Error(`Not a web address in "network": ${String(u).slice(0, 80)}`);
  }
  if (network.length && !perms.includes('network')) throw new Error('The addon lists network addresses but doesn’t ask for the network permission');
  return {
    id: a.id, name: a.name.trim(), version: a.version, description: String(a.description || '').slice(0, 500), author: String(a.author || '').slice(0, 60),
    icon: typeof a.icon === 'string' && a.icon.length < 20000 && /^<svg[\s>]/.test(a.icon.trim()) ? a.icon : '',
    permissions: [...new Set(perms)], network: [...new Set(network)], code: a.code,
  };
}

const lineOf = (code, index) => code.slice(0, index).split('\n').length;
function linesFor(code, re, max = 6) {
  const lines = code.split('\n'), out = [];
  re.lastIndex = 0;
  let m;
  const seen = new Set();
  while ((m = re.exec(code)) && out.length < max) {
    const n = lineOf(code, m.index);
    if (!seen.has(n)) { seen.add(n); out.push({ n, text: lines[n - 1].trim().slice(0, 200) }); }
    if (!re.global) break;
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}

// [severity, title, why, regex]
const RULES = [
  ['high', 'Runs code made from text', 'eval / new Function / string timers run code that isn’t visible here — a common way to hide what an addon really does.',
    /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]|set(?:Timeout|Interval)\s*\(\s*['"`]/g],
  ['high', 'Looks obfuscated', 'Code made deliberately unreadable (hex-named variables, packed strings) hides what it does.',
    /\b_0x[0-9a-f]{3,}\b|(?:\\x[0-9a-fA-F]{2}){8,}|(?:\\u[0-9a-fA-F]{4}){8,}|String\.fromCharCode\s*\((?:\s*\d+\s*,){8,}/g],
  ['high', 'Long encoded data', 'A long run of base64 or hex can hide code or addresses.', /['"`][A-Za-z0-9+/=]{300,}['"`]|['"`][0-9a-fA-F]{300,}['"`]/g],
  ['high', 'Tries to reach things addons can’t have', 'Addons have no Node.js, processes or Electron. Code that looks for them is probing for a way out.',
    /\brequire\s*\(|\bprocess\s*\.\s*(?:env|exit|kill|binding|mainModule)|child_process|\bexecSync\b|\bspawn\s*\(|__proto__|constructor\s*\.\s*constructor|\bglobalThis\s*\[\s*['"`]|\belectron\b|ipcRenderer/g],
  ['medium', 'Connects to the network directly', 'fetch / XMLHttpRequest / WebSocket / importScripts are blocked for addons; only ld.net works, and only with the listed addresses. Code trying them anyway is suspicious.',
    /(?<!net\.)\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bEventSource\b|\bimportScripts\s*\(|\bsendBeacon\b/g],
  ['medium', 'Mentions keystrokes or passwords', 'Words linked to keyloggers or password theft.', /\bkeylog|\bkeystroke|\bkeydown\b|\bkeypress\b|\bpasswords?\b|\bcredential|\bcookies?\b|\bkeyring\b|\.ssh\b|id_rsa|wallet\.dat/gi],
  ['medium', 'May never stop', 'A loop with no way out can freeze the addon (LiquidDesktop stops addons that stop responding).', /\bwhile\s*\(\s*(?:true|1|!0)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/g],
  ['low', 'Heavy computation', 'WebAssembly or shared memory: unusual for an addon, and able to use a lot of processor time.', /\bWebAssembly\b|\bSharedArrayBuffer\b|\bAtomics\.wait\b/g],
  ['low', 'Encodes or decodes data', 'atob / btoa — often harmless, sometimes used to hide strings.', /\batob\s*\(|\bbtoa\s*\(/g],
];
const URL_RE = /\b(?:https?|wss?):\/\/[^\s'"`<>)\]}\\]+/g;

/** Everything to show before installing. */
function scanAddon(addon) {
  const code = addon.code, findings = [];
  for (const [severity, title, why, re] of RULES) {
    const lines = linesFor(code, re);
    if (lines.length) findings.push({ severity, title, why, lines });
  }
  // very long lines: minified or packed code nobody can review
  const long = code.split('\n').map((t, i) => ({ n: i + 1, text: t })).filter((l) => l.text.length > 1500);
  if (long.length) findings.push({ severity: 'medium', title: 'Code that can’t be read', why: 'Very long lines (minified or packed code) can’t be checked by reading them.', lines: long.slice(0, 3).map((l) => ({ n: l.n, text: l.text.slice(0, 200) + '…' })) });
  if (addon.permissions.includes('files') && addon.permissions.includes('network')) {
    findings.push({ severity: 'high', title: 'Reads your files and connects to the internet', why: 'An addon that can do both could send your files to someone. Only install it if you trust its author completely.', lines: linesFor(code, /\bld\s*\.\s*(?:files|net)\b/g) });
  }
  if (addon.permissions.includes('clipboard') && addon.permissions.includes('network')) {
    findings.push({ severity: 'high', title: 'Reads your clipboard and connects to the internet', why: 'Copied passwords or messages could be sent away.', lines: linesFor(code, /\bld\s*\.\s*(?:clipboard|net)\b/g) });
  }
  // the network: every address in the code, the ones it may use, and whether it uses the network API at all
  const urls = [...new Set((code.match(URL_RE) || []).map((u) => u.replace(/[.,;]+$/, '')))];
  const usesNet = /\bld\s*\.\s*net\b|\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b|\bimportScripts\b/.test(code);
  const network = { declared: addon.network, inCode: urls, usesApi: usesNet, any: addon.network.length > 0 || urls.length > 0 || usesNet || addon.permissions.includes('network') };
  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { findings, network };
}

module.exports = { parseAddon, scanAddon, PERMISSIONS, MAX_BYTES };
