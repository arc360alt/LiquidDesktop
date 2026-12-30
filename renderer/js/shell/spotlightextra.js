// More in Spotlight: unit and currency conversion, your Shortcuts, quick actions for the controls, and every pane of
// Settings. shell/overlays.js asks these for results as you type.
import { store } from '../core/store.js';
import { api } from '../core/sys.js';

/* ------------------------------------------------------------------ units */
// each unit: its dimension and how many of the dimension's base unit it is
const U = {};
const def = (dim, factor, ...names) => { for (const n of names) U[n] = { dim, factor, name: names[0] }; };
def('length', 0.001, 'mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres');
def('length', 0.01, 'cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres');
def('length', 1, 'm', 'meter', 'meters', 'metre', 'metres');
def('length', 1000, 'km', 'kilometer', 'kilometers', 'kilometre', 'kilometres');
def('length', 0.0254, 'in', 'inch', 'inches', '"');
def('length', 0.3048, 'ft', 'foot', 'feet', "'");
def('length', 0.9144, 'yd', 'yard', 'yards');
def('length', 1609.344, 'mi', 'mile', 'miles');
def('length', 1852, 'nmi', 'nautical mile', 'nautical miles');
def('mass', 1e-6, 'mg', 'milligram', 'milligrams');
def('mass', 0.001, 'g', 'gram', 'grams');
def('mass', 1, 'kg', 'kilogram', 'kilograms', 'kilo', 'kilos');
def('mass', 1000, 't', 'tonne', 'tonnes', 'metric ton');
def('mass', 0.028349523125, 'oz', 'ounce', 'ounces');
def('mass', 0.45359237, 'lb', 'lbs', 'pound', 'pounds');
def('mass', 6.35029318, 'st', 'stone', 'stones');
def('volume', 0.001, 'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres');
def('volume', 0.01, 'cl', 'centiliter', 'centiliters');
def('volume', 1, 'l', 'liter', 'liters', 'litre', 'litres');
def('volume', 3.785411784, 'gal', 'gallon', 'gallons');
def('volume', 0.946352946, 'qt', 'quart', 'quarts');
def('volume', 0.473176473, 'pt', 'pint', 'pints');
def('volume', 0.2365882365, 'cup', 'cups');
def('volume', 0.0295735295625, 'fl oz', 'floz', 'fluid ounce', 'fluid ounces');
def('volume', 0.01478676478125, 'tbsp', 'tablespoon', 'tablespoons');
def('volume', 0.00492892159375, 'tsp', 'teaspoon', 'teaspoons');
def('area', 1, 'm²', 'm2', 'sq m', 'square meter', 'square meters');
def('area', 1e6, 'km²', 'km2', 'sq km', 'square kilometer', 'square kilometers');
def('area', 1e4, 'ha', 'hectare', 'hectares');
def('area', 4046.8564224, 'acre', 'acres', 'ac');
def('area', 0.09290304, 'ft²', 'ft2', 'sq ft', 'square foot', 'square feet');
def('area', 2589988.110336, 'mi²', 'mi2', 'sq mi', 'square mile', 'square miles');
def('data', 0.125, 'bit', 'bits');
def('data', 1, 'B', 'b', 'byte', 'bytes');
def('data', 1e3, 'KB', 'kb', 'kilobyte', 'kilobytes');
def('data', 1e6, 'MB', 'mb', 'megabyte', 'megabytes');
def('data', 1e9, 'GB', 'gb', 'gigabyte', 'gigabytes');
def('data', 1e12, 'TB', 'tb', 'terabyte', 'terabytes');
def('data', 1024, 'KiB', 'kib');
def('data', 1048576, 'MiB', 'mib');
def('data', 1073741824, 'GiB', 'gib');
def('data', 1099511627776, 'TiB', 'tib');
def('time', 0.001, 'ms', 'millisecond', 'milliseconds');
def('time', 1, 's', 'sec', 'secs', 'second', 'seconds');
def('time', 60, 'min', 'mins', 'minute', 'minutes');
def('time', 3600, 'h', 'hr', 'hrs', 'hour', 'hours');
def('time', 86400, 'day', 'days', 'd');
def('time', 604800, 'week', 'weeks', 'wk');
def('time', 31557600, 'year', 'years', 'yr');
def('speed', 1, 'm/s', 'mps');
def('speed', 1 / 3.6, 'km/h', 'kmh', 'kph');
def('speed', 0.44704, 'mph');
def('speed', 0.514444, 'knot', 'knots', 'kn');
const TEMP = { c: 'c', '°c': 'c', celsius: 'c', f: 'f', '°f': 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' };
const TNAME = { c: '°C', f: '°F', k: 'K' };
const toC = (v, u) => (u === 'c' ? v : u === 'f' ? (v - 32) * 5 / 9 : v - 273.15);
const fromC = (v, u) => (u === 'c' ? v : u === 'f' ? v * 9 / 5 + 32 : v + 273.15);

const unit = (s) => { const k = s.trim(); return U[k] || U[k.toLowerCase()] || null; };
const num = (s) => Number(String(s).replace(/,/g, ''));
const fmt = (v) => (Math.abs(v) >= 1e12 || (Math.abs(v) < 1e-4 && v !== 0) ? v.toExponential(4) : (+v.toPrecision(7)).toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 1 ? 6 : 3 }));
// (a unit may end in a digit: m2, km2)
const SPLIT = /^\s*(-?[\d.,]+)\s*(\D.*?)\s+(?:to|in|into|as|=|→)\s+(\D.*?)\s*$/i;

/** "5 km in miles", "72 f to c", "3 cups in ml" → { title: '3.10686 mi', sub: '5 km' }, or null. */
export function convertUnits(q) {
  const m = SPLIT.exec(q);
  if (!m) return null;
  const v = num(m[1]);
  if (!Number.isFinite(v)) return null;
  const a = m[2].trim().toLowerCase(), b = m[3].trim().toLowerCase();
  if (TEMP[a] && TEMP[b]) { const r = fromC(toC(v, TEMP[a]), TEMP[b]); return { title: `${fmt(r)} ${TNAME[TEMP[b]]}`, sub: `${fmt(v)} ${TNAME[TEMP[a]]}`, value: r }; }
  const ua = unit(m[2]), ub = unit(m[3]);
  if (!ua || !ub || ua.dim !== ub.dim) return null;
  const r = (v * ua.factor) / ub.factor;
  return { title: `${fmt(r)} ${ub.name}`, sub: `${fmt(v)} ${ua.name}`, value: r };
}

/* ------------------------------------------------------------------ currency */
const SYM = { '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR', '₩': 'KRW', '₽': 'RUB', '₺': 'TRY', 'r$': 'BRL', 'a$': 'AUD', 'c$': 'CAD', 'chf': 'CHF' };
const NAMES = { dollar: 'USD', dollars: 'USD', euro: 'EUR', euros: 'EUR', pound: 'GBP', pounds: 'GBP', yen: 'JPY', rupee: 'INR', rupees: 'INR', yuan: 'CNY', franc: 'CHF', francs: 'CHF', won: 'KRW' };
const code = (s) => { const k = s.trim().toLowerCase(); if (SYM[k]) return SYM[k]; if (NAMES[k]) return NAMES[k]; return /^[a-z]{3}$/i.test(k) ? k.toUpperCase() : null; };
// "100 usd to eur", "$20 in gbp", "€5 to yen"
const CUR = /^\s*([$€£¥₹₩₽₺]|[a-z]\$)?\s*(-?[\d.,]+)\s*([a-z]{3}|[a-z]+)?\s+(?:to|in|into|as|=|→)\s+([$€£¥₹₩₽₺]|[a-z]+)\s*$/i;

let rates = null, ratesAt = 0, loading = null;
async function loadRates() {
  if (rates && Date.now() - ratesAt < 6 * 3600e3) return rates;
  const cached = store.get('spotlightRates');
  if (!rates && cached?.at && Date.now() - cached.at < 12 * 3600e3) { rates = cached.rates; ratesAt = cached.at; return rates; }
  loading ||= (async () => {
    // (open.er-api.com: free daily exchange rates, no account needed; only the base currency is sent)
    const text = await api.net.fetch('https://open.er-api.com/v6/latest/USD');
    const j = JSON.parse(text);
    if (j.result !== 'success' || !j.rates) throw new Error('No rates');
    rates = j.rates; ratesAt = Date.now();
    store.set('spotlightRates', { at: ratesAt, rates });
    return rates;
  })().finally(() => { loading = null; });
  return loading;
}
/** "100 usd to eur" → a promise of { title, sub } (null when it isn't one, or the rates can't be had). */
export async function convertCurrency(q) {
  const m = CUR.exec(q);
  if (!m) return null;
  const from = code(m[1] || m[3] || ''), to = code(m[4]);
  const v = num(m[2]);
  if (!from || !to || from === to || !Number.isFinite(v)) return null;
  const r = await loadRates().catch(() => null);
  if (!r?.[from] || !r?.[to]) return null;
  const out = (v / r[from]) * r[to];
  const money = (x, c) => { try { return x.toLocaleString(undefined, { style: 'currency', currency: c, maximumFractionDigits: 2 }); } catch { return `${fmt(x)} ${c}`; } };
  return { title: money(out, to), sub: `${money(v, from)} · rates of ${new Date(ratesAt).toLocaleDateString()}`, value: out };
}

/* ------------------------------------------------------------------ Settings' panes */
// (the names in Settings' sidebar, with words people search for)
export const SETTINGS_PANES = [
  ['general', 'General', 'about software update version'], ['defaults', 'Default Apps', 'browser default open with'], ['appearance', 'Appearance', 'dark light theme accent color'],
  ['wallpaper', 'Wallpaper', 'background picture'], ['dock', 'Desktop & Dock', 'dock hot corners spaces windows tiling'], ['menubar', 'Menu Bar', 'menu bar clock status'],
  ['display', 'Displays', 'resolution monitor brightness night shift scale'], ['energy', 'Battery', 'power battery energy saver'], ['sound', 'Sound', 'volume output input microphone speaker'],
  ['network', 'Wi-Fi', 'wifi wireless network internet'], ['vpn', 'VPN', 'vpn wireguard'], ['bluetooth', 'Bluetooth', 'bluetooth pair headphones'],
  ['airpods', 'AirPods', 'airpods earbuds'], ['phone', 'Phone', 'phone kde connect android'], ['homeassistant', 'Home Assistant', 'home lights smart'],
  ['notifications', 'Notifications', 'notifications alerts banners'], ['focus', 'Focus', 'focus do not disturb sleep work'], ['screentime', 'Screen Time', 'screen time usage limits'],
  ['lock', 'Lock Screen', 'lock password login'], ['accessibility', 'Accessibility', 'accessibility zoom contrast motion voiceover'], ['timemachine', 'Time Machine', 'backup restore'],
  ['mouse', 'Mouse & Trackpad', 'mouse trackpad cursor gestures scrolling'], ['keyboard', 'Keyboard', 'keyboard shortcuts layout input'], ['printers', 'Printers & Scanners', 'printer scanner'],
  ['gamemode', 'Game Mode', 'game mode games vrr freesync gaming'], ['terminal', 'Terminal', 'terminal shell'], ['apps', 'Apps', 'apps startup login items'], ['android', 'Android', 'android waydroid'],
  ['account', 'Users & Accounts', 'user account name avatar'], ['developer', 'Developer', 'developer title bars debug'],
];
