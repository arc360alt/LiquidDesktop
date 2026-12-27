// Liquid Glass refraction for the session's shell (the Dock, Control Center, menus, Spotlight, notifications…).
//
// macOS 26's glass bends what's behind it at its edges, like a thick lens: near the rim you see what's just outside
// the glass, pulled in and split slightly into colours, with light catching the edge. In a session the shell is a
// see-through window and picom blurs what's under its glass, but picom can't refract (its shaders never see what's
// behind a window). So the main process sends the pixels behind each glass surface (main/session/backdrop.js), and this
// draws the rim of every glass surface from them, in WebGL, on one canvas under the whole shell:
//   1. each new picture is blurred about as much as picom's frost (so rim and middle match)
//   2. per surface: a rounded-rectangle bevel (signed distance), its surface normal, Snell's law for the ray through
//      it — a slightly different index of refraction per colour gives the chromatic fringe — and the blurred
//      picture read where the bent ray lands, outside the glass
//   3. a rim light from the top left (and its weaker reflection at the bottom right), and a glint along the edge
//   4. it fades out towards the middle, where picom's live blur takes over
// The glass's own tint and contents are drawn by the page on top, as before. Off with software rendering, Reduce
// Transparency, or Settings › Appearance › Glass refraction.
import { session as S } from '../core/layer.js';
import { store } from '../core/store.js';

let gl = null, canvas = null, on = false;
let progBlur, progRim, vao, back, ping, pong, fbPing, fbPong;
let W = 0, H = 0, HW = 0, HH = 0;           // the canvas, and the half-size blur buffers (device pixels)
let items = [], itemsKey = '';               // glass surfaces: { x, y, w, h, r } in CSS pixels
let covered = [];                            // where the last pictures were (device pixels): rims are drawn only there
let queued = false, blurStale = false;

const VS = `#version 300 es
in vec2 a; uniform vec4 uRect; uniform vec2 uView;
void main() {
  // a unit quad stretched over uRect (device pixels, y down) — or the whole target when uRect.z is 0
  vec2 p = uRect.z > 0.0 ? uRect.xy + a * uRect.zw : a * uView;
  gl_Position = vec4(p / uView * 2.0 - 1.0, 0.0, 1.0);
  if (uRect.z > 0.0) gl_Position.y = -gl_Position.y;
}`;

// a 9-tap Gaussian along one axis (linear sampling makes it ~17 taps' worth)
const BLUR = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uDir; uniform vec2 uSize; out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  float w[5] = float[](0.2270270, 0.1945946, 0.1216216, 0.0540541, 0.0162162);
  float off[5] = float[](0.0, 1.3846154, 3.2307692, 5.0769231, 6.9230769);
  vec4 c = texture(uTex, uv) * w[0];
  for (int i = 1; i < 5; i++) { vec2 d = uDir * off[i] / uSize; c += (texture(uTex, uv + d) + texture(uTex, uv - d)) * w[i]; }
  o = c;
}`;

const RIM = `#version 300 es
precision highp float;
uniform sampler2D uBlur, uSharp; uniform vec2 uView; uniform vec4 uRect; uniform float uRadius, uBevel, uThick, uDark, uAlpha;
out vec4 o;
float sdRR(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r; }
// what's behind, sharp at the very edge and frosted towards the middle (like the glass's own depth); the pictures are BGRA
float frost = 0.0;
vec3 back(vec2 px) { vec2 uv = px / uView; return mix(texture(uSharp, uv), texture(uBlur, uv), frost).bgr; }
void main() {
  vec2 px = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
  vec2 b = uRect.zw * 0.5, p = px - (uRect.xy + b);
  float r = min(uRadius, min(b.x, b.y));
  float d = sdRR(p, b, r);                                   // < 0 inside the glass
  float cover = 1.0 - smoothstep(-0.7, 0.7, d);
  float t = clamp(-d / uBevel, 0.0, 1.0);                     // 0 at the edge … 1 where the bevel ends
  if (cover <= 0.0 || t >= 1.0) discard;
  // the outward direction at this point of the outline
  vec2 e = vec2(0.75, 0.0);
  vec2 n2 = normalize(vec2(sdRR(p + e.xy, b, r) - sdRR(p - e.xy, b, r), sdRR(p + e.yx, b, r) - sdRR(p - e.yx, b, r)) + 1e-5);
  // the surface: a rounded bevel, steep at the very edge and flat where it meets the middle (a squircle-ish profile)
  float u = 1.0 - t;
  frost = smoothstep(0.0, 0.75, t);
  float slope = 1.25 * u * u * (1.5 - 0.5 * u);
  vec3 N = normalize(vec3(n2 * sin(slope), cos(slope)));
  // Snell's law, a little differently per colour: the bent ray lands outside the glass, so the rim shows what's just
  // beyond its edge, pulled in
  vec3 I = vec3(0.0, 0.0, -1.0);
  vec3 rr = refract(I, N, 1.0 / 1.47), rg = refract(I, N, 1.0 / 1.50), rb = refract(I, N, 1.0 / 1.54);
  float kr = length(rr.xy) / max(-rr.z, 0.2), kg = length(rg.xy) / max(-rg.z, 0.2), kb = length(rb.xy) / max(-rb.z, 0.2);
  vec3 col = vec3(back(px + n2 * kr * uThick).r, back(px + n2 * kg * uThick).g, back(px + n2 * kb * uThick).b);
  // light: from the top left onto the bevel facing it, and a weaker bounce at the bottom right; a glint on the edge
  vec2 L = normalize(vec2(-0.62, -0.78));
  float face = u * u * u;
  float lit = pow(max(dot(n2, L), 0.0), 1.6) * 0.42 + pow(max(dot(n2, -L), 0.0), 2.0) * 0.18;
  float glint = pow(u, 9.0) * 0.32;
  float light = (lit * face + glint) * (uDark > 0.5 ? 0.55 : 1.0);
  col = col + light * (1.0 - col);                            // screen blend: light brightens, never clips
  // solid at the edge, fading into picom's live blur towards the middle
  float a = cover * (1.0 - smoothstep(0.3, 1.0, t)) * uAlpha;
  o = vec4(col * a, a);
}`;

function compile(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.bindAttribLocation(p, 0, 'a');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}
function texture(w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function framebuffer(t) { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; }

function resize() {
  const dpr = devicePixelRatio || 1;
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (w === W && h === H) return;
  W = w; H = h; HW = Math.max(1, W >> 1); HH = Math.max(1, H >> 1);
  canvas.width = W; canvas.height = H;
  for (const t of [back, ping, pong]) if (t) gl.deleteTexture(t);
  for (const f of [fbPing, fbPong]) if (f) gl.deleteFramebuffer(f);
  back = texture(W, H); ping = texture(HW, HH); pong = texture(HW, HH);
  fbPing = framebuffer(ping); fbPong = framebuffer(pong);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  covered = [];   // the old pictures are gone with the texture: all of them again, please (not just what changed)
  if (on) S.send('shell:glassrim', true);
  request();
}

// new pictures from the main process: [{ x, y, w, h, data }] in device pixels, BGRA (data null: unchanged, already here)
function onPictures(regions) {
  if (!on || !gl) return;
  gl.bindTexture(gl.TEXTURE_2D, back);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const next = [];
  for (const r of regions || []) {
    // (cut to the canvas: the shell's size and the window's can differ by a pixel)
    const w = Math.min(r.w, W - r.x), h = Math.min(r.h, H - r.y);
    if (w <= 0 || h <= 0 || r.x < 0 || r.y < 0) continue;
    if (!r.data) { if (covered.some((c) => c.x === r.x && c.y === r.y && c.w === w && c.h === h)) next.push({ x: r.x, y: r.y, w, h }); continue; }
    const src = new Uint8Array(r.data.buffer || r.data, r.data.byteOffset || 0, r.w * r.h * 4);
    let px = src;
    if (w !== r.w) { px = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) px.set(src.subarray(y * r.w * 4, y * r.w * 4 + w * 4), y * w * 4); }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px.subarray(0, w * h * 4));
    next.push({ x: r.x, y: r.y, w, h });
  }
  covered = next;
  blurStale = true;
  request();
}

// the pictures, blurred at half size: picture → ping (down, across) → pong (down) → ping (across) → pong (down)
function blurPictures() {
  gl.useProgram(progBlur.p);
  gl.uniform2f(progBlur.u.uView, HW, HH);
  gl.uniform4f(progBlur.u.uRect, 0, 0, 0, 0);
  gl.uniform2f(progBlur.u.uSize, HW, HH);
  gl.viewport(0, 0, HW, HH);
  gl.disable(gl.BLEND);
  const pass = (src, fb, dx, dy) => { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform2f(progBlur.u.uDir, dx, dy); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };
  pass(back, fbPing, 1.6, 0); pass(ping, fbPong, 0, 1.6);
  pass(pong, fbPing, 2.6, 0); pass(ping, fbPong, 0, 2.6);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  blurStale = false;
}

function draw() {
  queued = false;
  if (!gl || gl.isContextLost()) return;
  resize();
  if (blurStale) blurPictures();
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (!on || !covered.length) return;
  const dpr = devicePixelRatio || 1, dark = document.documentElement.dataset.theme === 'dark' ? 1 : 0;
  gl.useProgram(progRim.p);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, back);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, pong);
  gl.uniform2f(progRim.u.uView, W, H);
  gl.uniform1f(progRim.u.uDark, dark);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  for (const it of items) {
    const x = it.x * dpr, y = it.y * dpr, w = it.w * dpr, h = it.h * dpr;
    // only over a picture (a surface that just appeared waits for its own, a moment later: never a black rim)
    if (!covered.some((c) => x >= c.x && y >= c.y && x + w <= c.x + c.w && y + h <= c.y + c.h)) continue;
    const small = Math.min(w, h);
    gl.uniform4f(progRim.u.uRect, x, y, w, h);
    gl.uniform1f(progRim.u.uRadius, Math.min(it.r * dpr, small / 2));
    gl.uniform1f(progRim.u.uBevel, Math.max(7 * dpr, Math.min(24 * dpr, small * 0.32)));
    gl.uniform1f(progRim.u.uThick, Math.max(8 * dpr, Math.min(30 * dpr, small * 0.42)));
    gl.uniform1f(progRim.u.uAlpha, it.o ?? 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
function request() { if (!queued) { queued = true; requestAnimationFrame(draw); } }

const enabled = () => !!store.get('refraction') && !store.get('reduceTransparency') && !window.sys?.softwareRendering;
function apply() {
  const next = !!gl && enabled();
  document.documentElement.dataset.glassrim = next ? 'on' : 'off';
  if (next !== on) { on = next; S.send('shell:glassrim', on); if (!on) covered = []; }
  request();
}

/**
 * The glass surfaces on screen now (shellshape.js measures them every frame while anything moves):
 * [{ x, y, w, h, r, o }] in CSS pixels (o: how opaque it is now, as it fades in or out).
 */
export function setGlassItems(list) {
  if (!gl) return;
  const key = JSON.stringify(list);
  if (key === itemsKey) return;
  itemsKey = key; items = list;
  request();
}

export function initGlassRim() {
  // The compositor refracts the glass now (LiquidDesktop's picom build: live, on the GPU). This older way — the
  // main process photographs what's behind the glass and the shell bends that — only updates about once a
  // second; it stays for trying out, with LIQUID_JS_GLASSRIM=1.
  if (gl || !S || window.sys?.softwareRendering || !window.sys?.jsGlassRim) return;
  canvas = document.createElement('canvas');
  canvas.id = 'glass-rim';
  // under everything in the shell: each glass surface's own tint and contents are drawn over its rim
  Object.assign(canvas.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: '0' });
  try {
    gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('no WebGL2');
    progBlur = compile(VS, BLUR); progRim = compile(VS, RIM);
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const p of [progBlur, progRim]) { gl.useProgram(p.p); gl.uniform1i(p.u.uTex ?? p.u.uBlur, 0); }
    gl.uniform1i(progRim.u.uSharp, 1);
  } catch (e) {
    console.warn('[glass] refraction off:', e.message);
    gl = null; return;
  }
  document.body.prepend(canvas);
  resize();
  addEventListener('resize', resize);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); covered = []; });
  canvas.addEventListener('webglcontextrestored', () => { gl = null; on = false; W = H = 0; back = ping = pong = fbPing = fbPong = null; canvas.remove(); initGlassRim(); });
  S.on('session:backdrop', onPictures);
  store.on('change', (k) => { if (['refraction', 'reduceTransparency'].includes(k)) apply(); if (k === 'theme') request(); });
  apply();
}
