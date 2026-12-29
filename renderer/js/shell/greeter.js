// The LiquidDesktop login screen (run by greetd, see main/login/greeter.js): the lock screen's look, with real
// blur, for logging in — pick a person and a session, type the password, or sleep / restart / shut down.
import { wallpaperUrl } from '../wallpaper/wallpapers.js';
import { sym, logoBadge } from '../core/icons.js';

const $ = (s) => document.querySelector(s);
const g = window.greeter;
const night = () => { const hr = new Date().getHours(); return hr < 7 || hr >= 19; };

// wallpaper and clock
const picture = (isNight) => wallpaperUrl('peaks', Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio), isNight);
// a picture is decoded before it's put up: a background image is otherwise drawn a frame or two after the page, and
// that frame would be the plain background colour
async function putUp(el, url) {
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
  el.style.backgroundImage = `url("${url}")`;
}
const frames = (n) => new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
// (showing: the first picture's night-or-day while it's up, so going full screen redraws that one, not the other)
let showing = null;
function wall() { putUp($('#g-wall'), picture(showing ?? night())); }
// The first picture: the window is shown only once it's drawn (main/login/greeter.js). Coming from Lumen's boot
// screen, which shows the night picture, a daytime login starts from that and fades to the day one, so the
// picture doesn't jump as the boot screen goes.
async function firstWall() {
  const fromBoot = !!(await g.info().catch(() => null))?.plymouth && !night();
  showing = fromBoot ? true : night();
  await putUp($('#g-wall'), picture(showing));
  await frames(2);
  g.painted?.();
  if (!fromBoot) { showing = null; return; }
  // (the window is shown once it has the picture: the fade starts once it's on screen, or it would be over unseen)
  if (document.visibilityState !== 'visible') await new Promise((r) => document.addEventListener('visibilitychange', function f() { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', f); r(); } }));
  await new Promise((r) => setTimeout(r, 500));
  const fade = document.createElement('div');
  fade.className = 'g-wall-fade';
  await putUp(fade, picture(false));
  $('#g-wall').append(fade);
  await frames(1);
  fade.classList.add('in');
  fade.addEventListener('transitionend', async () => { showing = null; await putUp($('#g-wall'), picture(night())); fade.remove(); }, { once: true });
}
function clock() {
  const d = new Date();
  $('.g-date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  $('.g-time').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
}
firstWall(); clock();
$('.g-bye-logo').innerHTML = logoBadge();
setInterval(clock, 1000);
addEventListener('resize', wall);

let info = { users: [], sessions: [], last: {} }, user = null, session = null, busy = false;
const initials = (n) => n.split(/\s+/).map((x) => x[0]).join('').slice(0, 2).toUpperCase();
const avatar = (u, cls = '') => {
  const el = document.createElement('div');
  el.className = 'g-av ' + cls;
  if (u?.avatar) { const img = document.createElement('img'); img.src = u.avatar; el.append(img); } else el.textContent = u ? initials(u.realName || u.name) : '?';
  return el;
};

function pick(u) {
  user = u;
  $('.g-avatar').replaceChildren(avatar(u, 'big'));
  $('.g-name').textContent = u ? u.realName : 'Other User';
  $('.g-user').hidden = !!u;
  document.querySelectorAll('.g-person').forEach((p) => p.classList.toggle('sel', p.dataset.name === (u?.name ?? '')));
  msg('');
  (u ? $('.g-pass') : $('.g-user')).focus();
}
function drawPeople() {
  const box = $('.g-people');
  box.replaceChildren();
  if (info.users.length < 2) return;
  for (const u of [...info.users, null]) {
    const b = document.createElement('button');
    b.className = 'g-person'; b.dataset.name = u?.name ?? '';
    b.append(u ? avatar(u) : Object.assign(avatar(null), { textContent: '…' }), Object.assign(document.createElement('span'), { textContent: u ? u.realName : 'Other' }));
    b.addEventListener('click', () => pick(u));
    box.append(b);
  }
}
// the session menu: the button opens and closes it, and so does a click anywhere else or Escape
let menu = null;
function closeSessions() {
  const m = menu; if (!m) return;
  menu = null;
  $('.g-session').classList.remove('open');
  m.classList.remove('open');
  setTimeout(() => m.remove(), 220);   // after the closing transition
}
function openSessions() {
  const btn = $('.g-session');
  const m = menu = document.createElement('div');
  m.className = 'g-menu glass';
  for (const s of info.sessions) {
    const it = document.createElement('button');
    it.textContent = s.name + (s.type === 'wayland' && !/wayland/i.test(s.name) ? '  (Wayland)' : '');
    if (s === session) it.className = 'on';
    it.onclick = () => { session = s; drawSession(); closeSessions(); $('.g-pass').focus(); };
    m.append(it);
  }
  m.addEventListener('click', (e) => e.stopPropagation());
  document.body.append(m);
  const r = btn.getBoundingClientRect();
  m.style.left = r.left + 'px'; m.style.bottom = innerHeight - r.top + 8 + 'px';
  btn.classList.add('open');
  requestAnimationFrame(() => requestAnimationFrame(() => m.classList.add('open')));
}
function drawSession() {
  const btn = $('.g-session');
  btn.textContent = session ? session.name : 'No sessions';
  btn.onclick = (e) => { e.stopPropagation(); if (menu) closeSessions(); else if (info.sessions.length) openSessions(); };
}
addEventListener('click', closeSessions);
function drawPower() {
  const box = $('.g-power');
  for (const [action, label, icon] of [['suspend', 'Sleep', sym.moon], ['restart', 'Restart', sym.restart], ['shutdown', 'Shut Down', sym.power]]) {
    const b = document.createElement('button');
    b.className = 'g-pbtn';
    b.innerHTML = `<span class="glass">${icon}</span>${label}`;
    // (it says why if it couldn't: no logind, say)
    b.onclick = async () => { const r = await g.power(action).catch((e) => ({ ok: false, error: e.message })); if (r?.ok === false && r.error) msg(r.error, true); };
    box.append(b);
  }
}
function msg(t, bad) { const m = $('.g-msg'); m.textContent = t; m.classList.toggle('bad', !!bad); }

$('.g-field').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  const name = user ? user.name : $('.g-user').value.trim();
  const pass = $('.g-pass').value;
  // with fingerprint login on, an empty password (just Enter) means "use my finger" (the PAM stack asks for it)
  if (!name || (!pass && !info?.fingerprint)) return;
  busy = true; msg(pass ? 'Logging in…' : 'Touch the fingerprint sensor…'); document.body.classList.add('busy');
  const r = await g.login(name, pass, session?.id).catch((err) => ({ ok: false, error: err.message }));
  busy = false; document.body.classList.remove('busy');
  if (r.ok) {
    if (r.test) { msg(`Test mode: would start ${r.cmd.join(' ')}`); return; }
    msg('Welcome'); document.body.classList.add('leaving');
    return;
  }
  $('.g-pass').value = '';
  msg(r.error || 'Couldn’t log in', true);
  const f = $('.g-field'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
  $('.g-pass').focus();
});
addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (menu) { closeSessions(); return; } $('.g-pass').value = ''; msg(''); });

(async () => {
  try { info = await g.info(); } catch { /* not under the greeter */ }
  if (info?.fingerprint) $('.g-pass').placeholder = 'Password, or Enter for fingerprint';
  session = info.sessions.find((s) => s.id === info.last?.session) || info.sessions[0] || null;
  drawPeople(); drawSession(); drawPower();
  pick(info.users.find((u) => u.name === info.last?.user) || info.users[0] || null);
  document.body.classList.add('ready');
})();
