// The animated ASCII wallpaper's renderer: the asciianimations project's look, drawn by the graphics card.
// The project's own renderer (engine/renderer.ts) draws every character with its own fillText call — tens of thousands a
// frame at 1080p — and makes its glow by blurring the full-size text twice on the CPU, which is what spins fans up.
// This one gives the same picture with the same rules, done differently:
//   1. the scene draws into its small buffer, exactly as on the website (the project's own scene code);
//   2. one GPU pass shrinks that to one pixel per character cell and works out each cell's character and color —
//      the same brightness / threshold / contrast / palette / sparkle math and the same hash, so it flickers the same;
//   3. the glow is the same two blurs (σ 0.9 and 3 cells, the website's sizes and strengths), but of that tiny
//      per-cell image instead of the full-size text — a few hundred pixels wide instead of thousands;
//   4. one pass draws every character from a glyph atlas (each glyph drawn once, not every frame) plus the glow,
//      vignette and scanlines.
// The CPU does only the scene's own drawing and a texture upload each frame.

const FONT_STACK = '"JetBrains Mono", ui-monospace, "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace';
const CELL_W = 0.6, CELL_H = 1.05;   // the project's cell shape (renderer.ts)

const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const HASH = `
float ih(int x, int y, int z) {
  uint h = uint(x) * 374761393u + uint(y) * 668265263u + uint(z) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= h >> 16u;
  return float(h) / 4294967296.0;
}`;

// 2: one pixel per cell → its color (rgb) and character (a = index + 1, 0 = nothing drawn)
const FS_CELLS = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uScene, uWord, uLut;
uniform vec2 uGrid; uniform ivec2 uTaps;
uniform float uGain, uThr, uInvThr, uGamma, uSat, uSparkle, uFlick;
uniform int uTick, uMode, uCount; uniform bool uUseLut;
out vec4 o;
${HASH}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec3 s = vec3(0.0);
  for (int j = 0; j < 4; j++) { if (j >= uTaps.y) break;
    for (int i = 0; i < 4; i++) { if (i >= uTaps.x) break;
      s += texture(uScene, (vec2(c) + (vec2(i, j) + 0.5) / vec2(uTaps)) / uGrid).rgb; } }
  vec3 p = s / float(uTaps.x * uTaps.y) * 255.0;
  float mx = max(p.r, max(p.g, p.b)), lum = 0.299 * p.r + 0.587 * p.g + 0.114 * p.b;
  float v = min((mx * 0.55 + lum * 0.45) / 255.0 * uGain, 1.0);
  v = (v - uThr) * uInvThr;
  if (v <= 0.025) { o = vec4(0.0); return; }
  v = pow(v, uGamma);
  if (v < 0.03) { o = vec4(0.0); return; }
  int gi;
  if (uMode == 0) gi = min(int(v * float(uCount)), uCount - 1);
  else if (uMode == 1) { float ph = ih(c.x, c.y, 7); gi = min(int(ih(c.x, c.y, int(floor(uFlick + ph * 9.0))) * float(uCount)), uCount - 1); }
  else { float w = texelFetch(uWord, ivec2((c.x + c.y * 3) % uCount, 0), 0).r * 255.0; if (w > 254.5) { o = vec4(0.0); return; } gi = int(w + 0.5); }
  vec3 col;
  if (uUseLut) col = texelFetch(uLut, ivec2(int(v * 255.0), 0), 0).rgb * 255.0;
  else {
    col = (lum + (p - lum) * uSat) * uGain;
    float cm = max(max(col.r, col.g), max(col.b, 1.0)), lift = v * 255.0 / cm;
    if (lift > 1.0) col *= min(lift, 2.2);
    col = clamp(col, 0.0, 255.0);
  }
  if (uSparkle > 0.0 && v > 0.28) { float ph = ih(c.x, c.y, 3); if (ih(c.x, c.y, uTick + int(ph * 1000.0)) < uSparkle * v) col = vec3(255.0); }
  col = floor(col / 8.0) * 8.226;   // the 5-bit colors the original draws with
  o = vec4(col / 255.0, float(gi + 1) / 255.0);
}`;

// 3: a gaussian blur along one direction; the first pass turns cells into light (color × how much of the cell the glyph covers)
const FS_BLUR = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uSrc, uCov; uniform ivec2 uDir, uSize; uniform float uSigma; uniform int uRadius; uniform bool uFromCells;
out vec4 o;
vec3 at(ivec2 q) {
  if (q.x < 0 || q.y < 0 || q.x >= uSize.x || q.y >= uSize.y) return vec3(0.0);
  vec4 c = texelFetch(uSrc, q, 0);
  if (!uFromCells) return c.rgb;
  int gi = int(c.a * 255.0 + 0.5) - 1;
  return gi < 0 ? vec3(0.0) : c.rgb * texelFetch(uCov, ivec2(gi, 0), 0).r;
}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec3 s = at(q); float ws = 1.0;
  for (int i = 1; i <= 30; i++) { if (i > uRadius) break;
    float w = exp(-float(i * i) / (2.0 * uSigma * uSigma));
    s += (at(q + uDir * i) + at(q - uDir * i)) * w; ws += 2.0 * w; }
  o = vec4(s / ws, 1.0);
}`;

// 4: the characters, the glow, the vignette and scanlines
const FS_FINAL = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uCells, uAtlas, uGlowA, uGlowB;
uniform vec2 uCell, uGrid, uRes, uAtlasCell, uAtlasSize; uniform int uAtlasCols;
uniform vec3 uBg; uniform float uWA, uWB, uDpr; uniform bool uVig, uScan;
out vec4 o;
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  ivec2 c = ivec2(floor(px / uCell));
  vec3 col = uBg;
  if (c.x < int(uGrid.x) && c.y < int(uGrid.y)) {
    vec4 cc = texelFetch(uCells, c, 0);
    int gi = int(cc.a * 255.0 + 0.5) - 1;
    if (gi >= 0) {
      vec2 a = vec2(float(gi % uAtlasCols), float(gi / uAtlasCols)) * uAtlasCell + uAtlasCell * 0.5 + (px - vec2(c) * uCell - uCell * 0.5);
      col = mix(col, cc.rgb, texture(uAtlas, a / uAtlasSize).a);
    }
  }
  vec2 g = px / uCell / uGrid;
  col += texture(uGlowA, g).rgb * uWA + texture(uGlowB, g).rgb * uWB;
  col = min(col, 1.0);
  if (uVig) { vec2 d = (px / uRes - 0.5) * 2.0; float r = length(d) / 1.41421356; col *= 1.0 - clamp((r - 0.55) / 0.45, 0.0, 1.0) * 0.55; }
  if (uScan && mod((uRes.y - px.y) / uDpr, 3.0) < 1.0) col *= 0.72;
  o = vec4(col, 1.0);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.bindAttribLocation(p, 0, 'p');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}
const hexRgb = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); const n = m ? parseInt(m[1], 16) : 0x02040a; return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

export class GLAsciiRenderer {
  /** canvas: an OffscreenCanvas (or canvas); lib: the project's palettes module ({ CHARSET_MAP, paletteLUT }). */
  constructor(canvas, look, lib, opts = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: !!opts.preserve, powerPreference: 'low-power' });
    if (!gl) throw new Error('no WebGL2');
    this.gl = gl; this.canvas = canvas; this.lib = lib; this.opts = opts;
    this.look = look; this.scene = null; this.state = null; this.t = 0;
    this.W = 1; this.H = 1; this.dpr = 1;
    this.bg = hexRgb('#02040a'); this.vignette = true; this.scanlines = false;
    this.buf = new OffscreenCanvas(8, 8);
    // a CPU canvas on purpose: the scenes draw thousands of small shapes into this small picture every frame. On a
    // GPU canvas each of them was a command sent to Chromium's GPU process, and the result then had to be copied
    // across to the WebGL context — measured at 2560×1440: the GPU process 9–21% busy per wallpaper, against 4–5%
    // this way (for 1–5% more here, in the worker). Its pixels are uploaded with one texImage2D either way.
    this.bctx = this.buf.getContext('2d', { willReadFrequently: true });
    this.half = !!gl.getExtension('EXT_color_buffer_float');   // smooth glow (no banding) where it can be
    gl.getExtension('OES_texture_float_linear');
    this.progs = { cells: compile(gl, VS, FS_CELLS), blur: compile(gl, VS, FS_BLUR), final: compile(gl, VS, FS_FINAL) };
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.tex = {};
    for (const k of ['scene', 'cells', 'atlas', 'lut', 'word', 'cov', 'gA', 'gA2', 'gB', 'gB2']) this.tex[k] = gl.createTexture();
    this.fbo = {};
    this.atlasKey = ''; this.lutKey = null; this.gridKey = '';
    this.setLook(look);
  }

  setScene(scene, startTime = 0) {
    if (this.scene?.dispose) try { this.scene.dispose(this.state); } catch { /* its own business */ }
    this.scene = scene;
    this.state = scene.setup ? scene.setup() : null;
    this.t = startTime;
    this.gridKey = '';
  }
  setLook(look) { this.look = look; this.atlasKey = ''; this.gridKey = ''; }
  setDisplay(d) {
    if (d.background) this.bg = hexRgb(d.background);
    if (d.vignette != null) this.vignette = !!d.vignette;
    if (d.scanlines != null) this.scanlines = !!d.scanlines;
  }
  resize(cssW, cssH, dpr = 1) {
    this.dpr = Math.min(this.opts.maxDpr ?? 2, dpr || 1);
    const W = Math.max(1, Math.round(cssW * this.dpr)), H = Math.max(1, Math.round(cssH * this.dpr));
    if (W === this.W && H === this.H) return;
    this.W = this.canvas.width = W; this.H = this.canvas.height = H;
    this.gridKey = ''; this.atlasKey = '';
  }
  destroy() {
    if (this.scene?.dispose) try { this.scene.dispose(this.state); } catch { /* ignore */ }
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  // the project's grid (renderer.ts grid()): cell size from the font size; the scene's buffer from its resolution
  grid() {
    const fontPx = Math.max(3, this.look.fontSize * this.dpr);
    const cw = fontPx * CELL_W, ch = fontPx * CELL_H;
    const cols = Math.max(4, Math.ceil(this.W / cw)), rows = Math.max(3, Math.ceil(this.H / ch));
    const res = this.scene?.resolution ?? 1;
    const bw = Math.max(8, Math.round(cols * res));
    const bh = Math.max(8, Math.round((bw * rows * ch) / (cols * cw)));
    return { fontPx, cw, ch, cols, rows, bw, bh };
  }

  /** Run the scene ahead without drawing characters (thumbnails start a few seconds in, like the website's). */
  warmup(seconds, step = 1 / 15) {
    if (!this.scene) return;
    const { bw, bh } = this.grid();
    this.sizeBuffer(bw, bh);
    for (let s = 0; s < seconds; s += step) { this.t += step; this.drawScene(bw, bh, step); }
  }
  sizeBuffer(bw, bh) { if (this.buf.width !== bw || this.buf.height !== bh) { this.buf.width = bw; this.buf.height = bh; } }
  drawScene(bw, bh, dt) {
    const g = this.bctx;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.shadowBlur = 0; g.filter = 'none';
    try { this.scene.draw({ g, w: bw, h: bh, t: this.t, dt, state: this.state, look: this.look }); }
    catch (e) { if (!this.warned) { console.error(`Scene "${this.scene.id}" failed:`, e); this.warned = true; } }
  }

  texture(t, w, h, data, { filter = 'nearest', internal, format, type } = {}) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    const f = filter === 'linear' ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal ?? gl.RGBA8, w, h, 0, format ?? gl.RGBA, type ?? gl.UNSIGNED_BYTE, data);
  }
  target(name, tex, w, h, float) {
    const gl = this.gl;
    this.texture(tex, w, h, null, { filter: 'linear', ...(float ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT } : {}) });
    const f = this.fbo[name] || (this.fbo[name] = gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  }

  // the characters this look uses, drawn once into an atlas (and how much of a cell each covers, for the glow)
  buildAtlas(fontPx, cw, ch) {
    const L = this.look, gl = this.gl;
    const cs = this.lib.CHARSET_MAP[L.charset] ?? this.lib.CHARSET_MAP.classic;
    let glyphs, mode, count, word = null;
    if (cs.ramp) { glyphs = cs.ramp.split(''); mode = 0; count = glyphs.length; }
    else if (cs.pool) { glyphs = cs.pool.split(''); mode = 1; count = glyphs.length; }
    else {
      let w = (L.word || 'ascii').replace(/\s+/g, ' ');
      if (!w.endsWith(' ')) w += ' ';
      const chars = w.split('');
      glyphs = [...new Set(chars.filter((c) => c !== ' '))].slice(0, 254);
      word = new Uint8Array(chars.length * 4);
      chars.forEach((c, i) => { const k = c === ' ' ? 255 : Math.max(0, glyphs.indexOf(c)); word[i * 4] = k; });
      mode = 2; count = chars.length;
    }
    glyphs = glyphs.slice(0, 254);
    const gw = Math.ceil(cw) + 2, gh = Math.ceil(ch) + 2, cols = Math.min(32, glyphs.length || 1), rowsN = Math.ceil((glyphs.length || 1) / cols);
    const a = new OffscreenCanvas(gw * cols, gh * rowsN), x = a.getContext('2d', { willReadFrequently: true });
    x.font = `${L.bold ? 700 : 400} ${fontPx}px ${FONT_STACK}`;
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff';
    const cov = new Uint8Array(256 * 4);
    glyphs.forEach((c, i) => {
      const ox = (i % cols) * gw, oy = Math.floor(i / cols) * gh;
      x.save(); x.beginPath(); x.rect(ox + 1, oy + 1, gw - 2, gh - 2); x.clip();
      x.fillText(c, ox + gw / 2, oy + gh / 2);
      x.restore();
      const d = x.getImageData(ox, oy, gw, gh).data;
      let s = 0; for (let k = 3; k < d.length; k += 4) s += d[k];
      cov[i * 4] = Math.min(255, Math.round(s / (cw * ch)));
    });
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, a);
    this.texture(this.tex.cov, 256, 1, cov);
    this.texture(this.tex.word, word ? word.length / 4 : 1, 1, word || new Uint8Array(4));
    this.atlas = { gw, gh, cols, w: a.width, h: a.height, mode, count: Math.max(1, count) };
  }
  updateLut() {
    if (this.lutKey === this.look.palette) return;
    this.lutKey = this.look.palette;
    const lut = this.lib.paletteLUT(this.look.palette);
    const d = new Uint8Array(256 * 4);
    if (lut) for (let i = 0; i < 256; i++) { d[i * 4] = lut[i * 3]; d[i * 4 + 1] = lut[i * 3 + 1]; d[i * 4 + 2] = lut[i * 3 + 2]; d[i * 4 + 3] = 255; }
    this.useLut = !!lut;
    this.texture(this.tex.lut, 256, 1, d);
  }

  /** Draw a frame, elapsed seconds after the last. */
  frame(elapsed) {
    const gl = this.gl, L = this.look;
    gl.viewport(0, 0, this.W, this.H);
    if (!this.scene) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(...this.bg, 1); gl.clear(gl.COLOR_BUFFER_BIT); return; }
    const dt = elapsed * L.speed;
    this.t += dt;
    const { fontPx, cw, ch, cols, rows, bw, bh } = this.grid();
    this.sizeBuffer(bw, bh);
    this.drawScene(bw, bh, dt);

    const key = `${cols}x${rows}`;
    if (key !== this.gridKey) {
      this.gridKey = key;
      this.target('cells', this.tex.cells, cols, rows, false);
      for (const k of ['gA', 'gA2', 'gB', 'gB2']) this.target(k, this.tex[k], cols, rows, this.half);
    }
    const aKey = `${L.charset}|${L.word}|${L.bold}|${fontPx}`;
    if (aKey !== this.atlasKey) { this.atlasKey = aKey; this.buildAtlas(fontPx, cw, ch); }
    this.updateLut();

    // the scene's picture
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.scene);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.buf);

    const bind = (unit, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); return unit; };
    // 2: cells
    let P = this.progs.cells; gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.cells); gl.viewport(0, 0, cols, rows);
    gl.uniform1i(P.u.uScene, bind(0, this.tex.scene)); gl.uniform1i(P.u.uWord, bind(1, this.tex.word)); gl.uniform1i(P.u.uLut, bind(2, this.tex.lut));
    gl.uniform2f(P.u.uGrid, cols, rows);
    gl.uniform2i(P.u.uTaps, Math.min(4, Math.max(1, Math.ceil(bw / cols))), Math.min(4, Math.max(1, Math.ceil(bh / rows))));
    const thr = Math.min(0.9, L.threshold);
    gl.uniform1f(P.u.uGain, L.gain); gl.uniform1f(P.u.uThr, thr); gl.uniform1f(P.u.uInvThr, 1 / (1 - thr)); gl.uniform1f(P.u.uGamma, L.contrast);
    gl.uniform1f(P.u.uSat, L.saturation); gl.uniform1f(P.u.uSparkle, L.sparkle * 0.035); gl.uniform1f(P.u.uFlick, this.t * 1.7);
    gl.uniform1i(P.u.uTick, Math.floor(this.t * 2.5)); gl.uniform1i(P.u.uMode, this.atlas.mode); gl.uniform1i(P.u.uCount, this.atlas.count);
    gl.uniform1i(P.u.uUseLut, this.useLut ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3: glow — the website's two blurs (σ 0.9 and 3 character widths), in cells
    const bloom = L.bloom, lite = !!this.opts.lite;
    const blur = (src, dst, dx, dy, sigma, fromCells) => {
      P = this.progs.blur; gl.useProgram(P.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[dst]); gl.viewport(0, 0, cols, rows);
      gl.uniform1i(P.u.uSrc, bind(0, this.tex[src])); gl.uniform1i(P.u.uCov, bind(1, this.tex.cov));
      gl.uniform2i(P.u.uDir, dx, dy); gl.uniform2i(P.u.uSize, cols, rows);
      gl.uniform1f(P.u.uSigma, Math.max(0.3, sigma)); gl.uniform1i(P.u.uRadius, Math.min(30, Math.ceil(sigma * 3)));
      gl.uniform1i(P.u.uFromCells, fromCells ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const aspect = cw / ch;
    if (bloom > 0) {
      blur('cells', 'gA2', 1, 0, 0.9, true); blur('gA2', 'gA', 0, 1, 0.9 * aspect, false);
      if (!lite) { blur('cells', 'gB2', 1, 0, 3, true); blur('gB2', 'gB', 0, 1, 3 * aspect, false); }
    }

    // 4: on screen
    P = this.progs.final; gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.W, this.H);
    gl.uniform1i(P.u.uCells, bind(0, this.tex.cells)); gl.uniform1i(P.u.uAtlas, bind(1, this.tex.atlas));
    gl.uniform1i(P.u.uGlowA, bind(2, this.tex.gA)); gl.uniform1i(P.u.uGlowB, bind(3, this.tex.gB));
    gl.uniform2f(P.u.uCell, cw, ch); gl.uniform2f(P.u.uGrid, cols, rows); gl.uniform2f(P.u.uRes, this.W, this.H);
    gl.uniform2f(P.u.uAtlasCell, this.atlas.gw, this.atlas.gh); gl.uniform2f(P.u.uAtlasSize, this.atlas.w, this.atlas.h); gl.uniform1i(P.u.uAtlasCols, this.atlas.cols);
    gl.uniform3f(P.u.uBg, ...this.bg);
    // the website's strengths: A at min(1, bloom·0.85) (+ more past 1.2), B at min(1, bloom·0.7)
    const wA = bloom > 0 ? Math.min(1, bloom * 0.85) + (!lite && bloom > 1.2 ? Math.min(1, (bloom - 1.2) * 0.8) : 0) : 0;
    const wB = bloom > 0 && !lite ? Math.min(1, bloom * 0.7) : 0;
    gl.uniform1f(P.u.uWA, wA); gl.uniform1f(P.u.uWB, wB); gl.uniform1f(P.u.uDpr, this.dpr);
    gl.uniform1i(P.u.uVig, this.vignette ? 1 : 0); gl.uniform1i(P.u.uScan, this.scanlines ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The top of the picture's brightness (0–1), for the menu bar's text color. */
  topLuma() {
    try {
      const d = this.bctx.getImageData(0, 0, this.buf.width, Math.max(1, Math.round(this.buf.height * 0.06))).data;
      let l = 0; for (let i = 0; i < d.length; i += 4) l += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      const src = l / (d.length / 4) / 255;
      // This is the scene before it becomes characters. On screen most of each cell is the background, with the
      // glyph covering only part of it, so the scene alone read far too bright: as it moved, the top crossed the
      // menu bar's threshold and the bar's text flipped to black over a dark wallpaper.
      const [r, g, b] = this.bg, bgL = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return bgL + (src - bgL) * 0.35;
    } catch { return 0.1; }
  }
}
