/* DT_FILM — the WebGL2 film, in three acts, all drawn from her own pixels.
     1  resolve   one dot splits into four, again and again (on the beat, or under her finger) until it is her
     2  stardust  each photo dissolves into ~40k points of light that fly and re-form as the next
     3  mosaic    all 27 photos tile into her face — and every tile is itself a mosaic. Zoom forever.
   Stateless where possible: everything is a function of film time T, so seeking/replay just works. */
(function () {
  'use strict';

  var N = 36;            // mosaic cells per side (must match tools/build_assets.py)
  var LMAX = 7;          // quadtree depth: 128 x 128 dots at the end
  var MAXI = 16384;
  var STYLES = { burst: 0, wind: 1, galaxy: 2, rain: 3, star: 4 };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function sstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

  /* ------------------------------------------------------------------ timeline */
  function makePlan(D, C, dur) {
    var DUR = (dur && isFinite(dur) && dur > 5) ? dur : (D.audio.duration || 30);
    var beats = (D.audio.beats || []).filter(function (b) { return b < DUR - 0.05; });
    function snap(t, tol) {
      var best = t, bd = tol == null ? 0.42 : tol;
      for (var i = 0; i < beats.length; i++) { var d = Math.abs(beats[i] - t); if (d < bd) { bd = d; best = beats[i]; } }
      return best;
    }
    var full = snap(Math.min(20.2, DUR * 0.675));
    var res = {
      start: snap(1.6), full: full,
      roundAt: full + 0.7, roundDur: 0.8, fadeAt: full + 1.4, fadeDur: 1.0,
      stageAt: full + 2.1, stageDur: 1.2, titleIn: full + 2.3, titleOut: DUR - 4.4, capHero: DUR - 3.7
    };
    var ids = D.photos.map(function (p) { return p.id; });
    var seq = C.stardust.map(function (s) { return Math.max(0, ids.indexOf(s.id)); });
    var n = seq.length - 1, cuts = [], styles = [];
    for (var k = 0; k < n; k++) {
      cuts.push(DUR + snap(k * DUR / n, 0.45));
      styles.push(STYLES[C.stardust[k + 1].style] || 0);
    }
    var mos = { fade: 1.1, outAt: 0.9, outDur: 9.0, holdEnd: 13.6, in1: 8.0, in2: 7.4 };
    mos.freeAt = mos.holdEnd + mos.in1 + mos.in2;
    return { DUR: DUR, A2: DUR, A3: 2 * DUR, beats: beats, res: res, seq: seq, cuts: cuts, styles: styles,
             morph: Math.min(2.3, DUR / n * 0.54), mos: mos };
  }

  /* ------------------------------------------------------------------ shaders */
  var VS_RECT = '#version 300 es\n' +
    'layout(location=0) in vec2 aPos;\n' +
    'uniform vec2 uRes; uniform vec4 uRect;\n' +
    'out vec2 vUV;\n' +
    'void main(){ vUV = aPos; vec2 p = uRect.xy + aPos*uRect.zw;\n' +
    '  gl_Position = vec4(p.x/uRes.x*2.0-1.0, 1.0-p.y/uRes.y*2.0, 0.0, 1.0); }\n';

  var FS_GLOW = '#version 300 es\nprecision highp float;\n' +
    'uniform vec2 uRes; uniform vec4 uStage; uniform vec3 uTint; uniform float uAmt, uTime;\n' +
    'in vec2 vUV; out vec4 o;\n' +
    'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }\n' +
    'void main(){\n' +
    '  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);\n' +
    '  vec2 d = (p - (uStage.xy + uStage.zw*0.5))/(uStage.w*0.82);\n' +
    '  float g = exp(-dot(d,d)*1.25);\n' +
    '  vec3 col = vec3(0.0196,0.0157,0.0275) + uTint*g*uAmt;\n' +
    '  col += (hash(gl_FragCoord.xy + fract(uTime)*61.0) - 0.5)*(2.0/255.0);\n' +
    '  o = vec4(col, 1.0);\n' +
    '}\n';

  var FS_PHOTO = '#version 300 es\nprecision highp float; precision highp sampler2DArray;\n' +
    'uniform sampler2DArray uTiles; uniform float uLayer, uAlpha, uRadius; uniform vec4 uUV; uniform vec2 uSize;\n' +
    'in vec2 vUV; out vec4 o;\n' +
    'void main(){\n' +
    '  vec3 c = texture(uTiles, vec3(mix(uUV.xy, uUV.zw, vUV), uLayer)).rgb;\n' +
    '  vec2 q = abs((vUV - 0.5)*uSize) - (uSize*0.5 - uRadius);\n' +
    '  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;\n' +
    '  float m = uRadius > 0.0 ? 1.0 - smoothstep(-1.0, 1.0, d) : 1.0;\n' +
    '  o = vec4(c*uAlpha*m, uAlpha*m);\n' +
    '}\n';

  var VS_DOTS = '#version 300 es\nprecision highp float;\n' +
    'layout(location=0) in vec2 aCorner;\n' +
    'layout(location=1) in vec4 iPosR;\n' +     // centre x, y, radius (units of the square), birth time
    'layout(location=2) in vec4 iCol;\n' +      // rgb + which quadrant of the parent (0-3; 4 = root)
    'layout(location=3) in vec4 iPar;\n' +      // parent rgb
    'uniform vec2 uRes; uniform vec3 uSquare; uniform float uTime, uDur, uPulse;\n' +
    'out vec2 vLocal; out vec3 vCol; out float vPx;\n' +
    'void main(){\n' +
    '  float e = clamp((uTime - iPosR.w)/uDur, 0.0, 1.0);\n' +
    '  float y = e - 1.0;\n' +
    '  float k = 1.0 + 2.70158*y*y*y + 1.70158*y*y;\n' +          // back-out: the four children pop apart
    '  float q = floor(iCol.a*255.0 + 0.5);\n' +
    '  float r = iPosR.z; vec2 c = iPosR.xy; float rr = r;\n' +
    '  if (q < 3.5) {\n' +
    '    vec2 sgn = vec2(mod(q, 2.0), floor(q*0.5))*2.0 - 1.0;\n' +
    '    c = iPosR.xy - sgn*r*(1.0 - k);\n' +
    '    rr = r*(2.0 - clamp(k, 0.0, 1.12));\n' +
    '  }\n' +
    '  rr *= 1.0 + uPulse;\n' +
    '  vCol = mix(iPar.rgb, iCol.rgb, clamp(e*1.6, 0.0, 1.0));\n' +
    '  float hs = rr*uSquare.z;\n' +
    '  vec2 p = uSquare.xy + c*uSquare.z + aCorner*hs;\n' +
    '  vLocal = aCorner; vPx = hs;\n' +
    '  gl_Position = vec4(p.x/uRes.x*2.0-1.0, 1.0-p.y/uRes.y*2.0, 0.0, 1.0);\n' +
    '}\n';

  var FS_DOTS = '#version 300 es\nprecision highp float;\n' +
    'in vec2 vLocal; in vec3 vCol; in float vPx;\n' +
    'uniform float uRound, uGap, uAlpha;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  float b = 1.0 - uGap; float cr = uRound*b;\n' +
    '  vec2 q = abs(vLocal) - (b - cr);\n' +
    '  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cr;\n' +
    '  float aa = 1.0/max(vPx, 1.0);\n' +
    '  float a = uRound > 0.001 ? 1.0 - smoothstep(-aa, aa, d) : 1.0;\n' +
    '  if (a < 0.004) discard;\n' +
    '  float shade = 1.0 + uRound*0.16*(0.55 - length(vLocal - vec2(-0.28, -0.34)));\n' +
    '  a *= uAlpha;\n' +
    '  o = vec4(vCol*shade*a, a);\n' +
    '}\n';

  var VS_STARS = '#version 300 es\nprecision highp float; precision highp sampler2DArray;\n' +
    'layout(location=0) in float aId;\n' +
    'uniform sampler2DArray uTiles;\n' +
    'uniform vec2 uRes; uniform vec4 uStage; uniform vec2 uGrid;\n' +
    'uniform float uLayerA, uLayerB, uM, uStyle, uTime, uLod, uFade, uCellPx;\n' +
    'out vec3 vCol; out float vFly; out float vA;\n' +
    'const float PI = 3.14159265;\n' +
    'float h1(float n){ return fract(sin(n*12.9898)*43758.5453); }\n' +
    'vec2 flow(vec2 p, float t){\n' +                                // a smooth, cheap, swirly field
    '  return vec2(sin(p.y*5.3 + t*1.7) + 0.5*sin(p.x*9.1 - t*1.1 + 2.0),\n' +
    '              cos(p.x*4.7 - t*1.3) + 0.5*cos(p.y*8.3 + t*0.9 + 1.0));\n' +
    '}\n' +
    'void main(){\n' +
    '  float gx = mod(aId, uGrid.x), gy = floor(aId/uGrid.x);\n' +
    '  vec2 uv = (vec2(gx, gy) + 0.5)/uGrid;\n' +
    '  float r1 = h1(aId + 0.5), r2 = h1(aId*1.618 + 3.1), r3 = h1(aId*0.731 + 9.7);\n' +
    '  vec2 cc = vec2(uv.x - 0.5, (uv.y - 0.5)*4.0/3.0);\n' +       // units of stage width, origin at the centre
    '  float rl = length(cc);\n' +
    '  float colH = h1(gx*7.13 + 1.7), colH2 = h1(gx*3.71 + 8.3);\n' +
    '  float delay, stag;\n' +
    '  if (uStyle < 0.5) { delay = rl*1.2 + r1*0.08; stag = 0.52; }\n' +
    '  else if (uStyle < 1.5) { delay = uv.x*0.78 + 0.07*sin(uv.y*7.0) + r1*0.12; stag = 0.60; }\n' +
    '  else if (uStyle < 2.5) { delay = r1*0.6 + rl*0.5; stag = 0.24; }\n' +
    '  else if (uStyle < 3.5) { delay = colH*0.72 + (1.0 - uv.y)*0.28; stag = 0.56; }\n' +
    '  else { delay = r2; stag = 0.30; }\n' +
    '  float m = clamp((uM - clamp(delay, 0.0, 1.0)*stag)/(1.0 - stag), 0.0, 1.0);\n' +
    '  float bump = max(0.0, sin(PI*m));\n' +
    '  float s = m < 0.5 ? (2.0*m)*(2.0*m) : -(2.0 - 2.0*m)*(2.0 - 2.0*m);\n' +   // leave one way, arrive from the other
    '  float gone = smoothstep(0.0, 0.34, abs(m - 0.5)*2.0);\n' +
    '  vec2 d = vec2(0.0); float alpha = 1.0; float gold = 0.0; float hot = 0.0;\n' +
    '  if (uStyle < 0.5) {\n' +                                        // ripple: a ring of light runs out from the centre
    '    vec2 dir = cc/(rl + 1e-4);\n' +
    '    float amp = 0.07 + 0.62*r1*r1*r1;\n' +
    '    d = (dir*amp*bump + vec2(-dir.y, dir.x)*(r3 - 0.5)*0.22*bump*bump)*smoothstep(0.0, 0.16, rl + r2*0.05)\n' +
    '      + flow(cc*1.6, uTime*0.6)*0.035*bump;\n' +
    '  } else if (uStyle < 1.5) {\n' +                                 // wind: blown away like sand, left to right
    '    d.x = s*(0.26 + 0.6*r2*r2);\n' +
    '    d.y = s*0.09*sin(uv.y*9.0 + r1*2.0);\n' +
    '    d += flow(cc*2.1 + r1*0.2, uTime*0.5)*0.06*bump;\n' +
    '    alpha = gone;\n' +
    '  } else if (uStyle < 2.5) {\n' +                                 // galaxy: everything winds into a spiral, then unwinds
    '    float hold = smoothstep(0.0, 0.42, m)*(1.0 - smoothstep(0.58, 1.0, m));\n' +
    '    float sm = m*m*(3.0 - 2.0*m);\n' +
    '    float a = 2.0*PI*sm;\n' +
    '    vec2 rc = vec2(cc.x*cos(a) - cc.y*sin(a), cc.x*sin(a) + cc.y*cos(a));\n' +
    '    float rs = 0.02 + 0.6*pow(r2, 0.8);\n' +
    '    float th = floor(r1*3.0)*2.0944 + rs*7.5 + (r3 - 0.5)*(1.1 - rs) + 3.4*m;\n' +
    '    vec2 gp = rs*vec2(cos(th), sin(th)*0.56);\n' +
    '    d = mix(rc, gp, hold) - cc;\n' +
    '    hot = hold*exp(-rs*9.0)*0.4;\n' +
    '    alpha = 1.0 - 0.45*hold;\n' +
    '  } else if (uStyle < 3.5) {\n' +                                 // curtain: columns of pixels fall away, new ones fall in
    '    d.y = s*(0.42 + 0.85*colH2);\n' +
    '    d.x = (r3 - 0.5)*0.02*bump;\n' +
    '    alpha = gone;\n' +
    '  } else {\n' +                                                   // star: everything gathers into one sparkle
    '    float hold = smoothstep(0.0, 0.36, m)*(1.0 - smoothstep(0.64, 1.0, m));\n' +
    '    float t = r1*2.0*PI;\n' +
    '    vec2 c = vec2(cos(t), sin(t));\n' +
    '    vec2 sp = sign(c)*pow(abs(c), vec2(3.0))*mix(1.0, sqrt(r3), 0.8)*vec2(0.44, 0.60);\n' +
    '    float wob = 0.12*sin(uTime*1.3);\n' +
    '    sp = vec2(sp.x*cos(wob) - sp.y*sin(wob), sp.x*sin(wob) + sp.y*cos(wob));\n' +
    '    d = (sp - cc)*hold + (vec2(r2, r3) - 0.5)*0.3*bump*(1.0 - hold);\n' +
    '    gold = 0.55*hold;\n' +
    '  }\n' +
    '  vec2 pos = uStage.xy + uStage.zw*0.5 + (cc + d)*uStage.z;\n' +
    '  vec3 cA = textureLod(uTiles, vec3(uv, uLayerA), uLod).rgb;\n' +
    '  vec3 cB = textureLod(uTiles, vec3(uv, uLayerB), uLod).rgb;\n' +
    '  vec3 c = mix(cA, cB, smoothstep(0.40, 0.60, m));\n' +
    '  float tw = 0.5 + 0.5*sin(uTime*7.0 + r1*40.0);\n' +
    '  c = mix(c, vec3(1.0, 0.80, 0.45), gold);\n' +
    '  c = c*(1.0 + 0.3*bump) + vec3(1.0, 0.9, 0.75)*(0.16*bump*tw*r3 + 0.6*hot);\n' +
    '  vCol = c; vFly = bump; vA = alpha*uFade;\n' +
    '  gl_Position = vec4(pos.x/uRes.x*2.0-1.0, 1.0-pos.y/uRes.y*2.0, 0.0, 1.0);\n' +
    '  gl_PointSize = uCellPx*mix(1.14, 0.6 + 0.9*r2, clamp(bump*2.0, 0.0, 1.0));\n' +
    '}\n';

  var FS_STARS = '#version 300 es\nprecision highp float;\n' +
    'in vec3 vCol; in float vFly; in float vA;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  float d = length(gl_PointCoord*2.0 - 1.0);\n' +
    '  float f = clamp(vFly*3.0, 0.0, 1.0);\n' +
    '  float a = mix(1.0, 1.0 - smoothstep(0.45, 1.0, d), f)*vA;\n' +
    '  if (a < 0.01) discard;\n' +
    '  float add = clamp(vFly*1.4, 0.0, 1.0)*0.5;\n' +
    '  o = vec4(vCol*a, a*(1.0 - add));\n' +
    '}\n';

  var FS_FADE = '#version 300 es\nprecision highp float;\nuniform float uKeep; in vec2 vUV; out vec4 o;\n' +
    'void main(){ o = vec4(0.0, 0.0, 0.0, uKeep); }\n';
  var FS_BLIT = '#version 300 es\nprecision highp float;\nuniform sampler2D uTex; in vec2 vUV; out vec4 o;\n' +
    'void main(){ o = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0); }\n';

  var FS_MOSAIC = '#version 300 es\nprecision highp float; precision highp int;\n' +
    'precision highp sampler2DArray; precision highp usampler2D;\n' +
    'uniform sampler2DArray uTiles; uniform usampler2D uTable;\n' +
    'uniform vec2 uRes, uCentrePx, uFrac, uCellPx; uniform ivec2 uCell;\n' +
    'uniform float uRoot, uMask, uAlpha, uDpr, uGain; uniform vec4 uStage;\n' +
    'in vec2 vUV; out vec4 o;\n' +
    'const float N = ' + N + '.0; const int NI = ' + N + ';\n' +
    'float wFar(float s){\n' +                 // how much of the parent photo still shows through a cell that is s css-px wide
    '  if (s <= 2.5) return 1.0;\n' +
    '  if (s < 11.0) return mix(1.0, 0.6, log(s/2.5)/log(4.4));\n' +
    '  return 0.6*(1.0 - clamp(log(s/11.0)/log(70.0/11.0), 0.0, 1.0));\n' +
    '}\n' +
    'void main(){\n' +
    '  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);\n' +
    '  vec2 q = uFrac + (p - uCentrePx)/uCellPx;\n' +
    '  vec2 fq = floor(q);\n' +
    '  ivec2 c = uCell + ivec2(fq);\n' +
    '  if (c.x < 0 || c.y < 0 || c.x >= NI || c.y >= NI) { o = vec4(0.0); return; }\n' +
    '  vec2 l = q - fq;\n' +
    '  float s = uCellPx.x;\n' +
    '  float parent = uRoot;\n' +
    '  vec3 col = textureLod(uTiles, vec3((vec2(c) + l)/N, parent), max(0.0, log2(480.0/(s*N)))).rgb;\n' +
    '  float pa = 1.0; vec3 pb = vec3(0.0);\n' +
    '  float cellLod = log2(480.0/N);\n' +
    '  for (int k = 0; k < 4; k++) {\n' +
    '    float sc = s/uDpr;\n' +
    '    if (sc < 2.5) break;\n' +
    '    float tl = float(texelFetch(uTable, ivec2(c.x, c.y + int(parent + 0.5)*NI), 0).r);\n' +
    '    vec3 T = textureLod(uTiles, vec3(l, tl), max(0.0, log2(480.0/s))).rgb;\n' +
    '    vec3 Tm = textureLod(uTiles, vec3(0.5, 0.5, tl), 12.0).rgb;\n' +
    '    vec3 Cm = pa*textureLod(uTiles, vec3((vec2(c) + 0.5)/N, parent), cellLod).rgb + pb;\n' +
    '    float kC = 1.0 - smoothstep(24.0, 96.0, sc);\n' +     // small tiles borrow the colour of what they stand for
    '    float kD = 0.62;\n' +
    '    float a = 1.0 - kC + kC*kD;\n' +
    '    vec3 b = kC*(Cm - Tm*kD);\n' +
    '    vec3 y = a*T + b;\n' +
    '    vec2 e = min(l, 1.0 - l)*vec2(s, s*4.0/3.0);\n' +
    '    float g = 1.0 - smoothstep(0.0, 1.5*uDpr, min(e.x, e.y));\n' +
    '    y *= 1.0 - 0.5*g*smoothstep(16.0, 56.0, sc);\n' +
    '    col = mix(y, col, wFar(sc));\n' +
    '    parent = tl; pa = a; pb = b;\n' +
    '    vec2 ln = l*N; vec2 fl = floor(ln);\n' +
    '    c = clamp(ivec2(fl), ivec2(0), ivec2(NI - 1)); l = ln - fl; s = s/N;\n' +
    '  }\n' +
    '  float rad = 12.0*uDpr;\n' +
    '  vec2 hq = abs(p - (uStage.xy + uStage.zw*0.5)) - (uStage.zw*0.5 - rad);\n' +
    '  float d = length(max(hq, 0.0)) + min(max(hq.x, hq.y), 0.0) - rad;\n' +
    '  float a = uAlpha*mix(1.0, 1.0 - smoothstep(-1.0, 1.0, d), uMask);\n' +
    '  o = vec4(col*uGain*a, a);\n' +
    '}\n';

  function shader(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
    return s;
  }
  function program(gl, vs, fs) {
    var p = gl.createProgram();
    gl.attachShader(p, shader(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, shader(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) { var info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
    return { p: p, u: u };
  }

  /* ------------------------------------------------------------------ the film */
  function create(canvas, D, C) {
    var gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false,
                                           powerPreference: 'high-performance' });
    if (!gl) return null;
    if (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) < D.photos.length) return null;

    var LAY = window.DT_LAYOUT;
    var film = { ok: false, live: false, T: 0, plan: null, touched: false, userCam: false, maxDpr: 2, stats: {} };
    var TW = D.tileW, TH = D.tileH, NP = D.photos.length;
    var W = 1, H = 1, dpr = 1, stage = null, square = null;

    var P = {
      glow: program(gl, VS_RECT, FS_GLOW),
      photo: program(gl, VS_RECT, FS_PHOTO),
      dots: program(gl, VS_DOTS, FS_DOTS),
      stars: program(gl, VS_STARS, FS_STARS),
      mosaic: program(gl, VS_RECT, FS_MOSAIC),
      fade: program(gl, VS_RECT, FS_FADE),
      blit: program(gl, VS_RECT, FS_BLIT)
    };

    // geometry
    var vaoRect = gl.createVertexArray();
    gl.bindVertexArray(vaoRect);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    var instBuf = new ArrayBuffer(MAXI * 24), f32 = new Float32Array(instBuf), u8 = new Uint8Array(instBuf);
    var vaoDots = gl.createVertexArray();
    gl.bindVertexArray(vaoDots);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    var glInst = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, glInst);
    gl.bufferData(gl.ARRAY_BUFFER, instBuf.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 24, 16); gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 24, 20); gl.vertexAttribDivisor(3, 1);

    var MAXSTARS = 230 * 307;
    var ids = new Float32Array(MAXSTARS);
    for (var i0 = 0; i0 < MAXSTARS; i0++) ids[i0] = i0;
    var vaoStars = gl.createVertexArray();
    gl.bindVertexArray(vaoStars);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, ids, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // mosaic table: which tile sits in each cell of each photo
    var tableBytes = (function () {
      var bin = atob(D.mosaic.table), a = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      return a;
    })();
    function tileAt(root, i, j) { return tableBytes[root * N * N + j * N + i]; }
    var texTable = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texTable);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, N, N * NP, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, tableBytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var texTiles = gl.createTexture();

    /* ---------------- act 1: the quadtree ---------------- */
    var off = [0]; for (var l0 = 0; l0 <= LMAX; l0++) off.push(off[l0] + (1 << (2 * l0)));
    var TOTAL = off[LMAX + 1];
    var colR = new Uint8Array(TOTAL), colG = new Uint8Array(TOTAL), colB = new Uint8Array(TOTAL);
    var score = new Float32Array(TOTAL), state = new Uint8Array(TOTAL), slotOf = new Int32Array(TOTAL), bornAt = new Float32Array(TOTAL);
    var heap = new Int32Array(TOTAL), heapN = 0, count = 0, dirtyLo = MAXI, dirtyHi = 0, lastRT = -1;

    function hpush(id) {
      var i = heapN++; heap[i] = id;
      while (i > 0) {
        var p = (i - 1) >> 1;
        if (score[heap[p]] >= score[heap[i]]) break;
        var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
      }
    }
    function hpop() {
      var top = heap[0]; heapN--;
      if (heapN > 0) {
        heap[0] = heap[heapN];
        var i = 0;
        for (;;) {
          var l = 2 * i + 1, r = l + 1, m = i;
          if (l < heapN && score[heap[l]] > score[heap[m]]) m = l;
          if (r < heapN && score[heap[r]] > score[heap[m]]) m = r;
          if (m === i) break;
          var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
        }
      }
      return top;
    }
    function put(slot, cx, cy, r, birth, id, q, pid) {
      var o = slot * 6; f32[o] = cx; f32[o + 1] = cy; f32[o + 2] = r; f32[o + 3] = birth;
      var b = slot * 24 + 16;
      u8[b] = colR[id]; u8[b + 1] = colG[id]; u8[b + 2] = colB[id]; u8[b + 3] = q;
      u8[b + 4] = colR[pid]; u8[b + 5] = colG[pid]; u8[b + 6] = colB[pid]; u8[b + 7] = 255;
      if (slot < dirtyLo) dirtyLo = slot;
      if (slot + 1 > dirtyHi) dirtyHi = slot + 1;
    }
    function buildPyramid(img) {
      var S = 1 << LMAX, cv = document.createElement('canvas');
      cv.width = S; cv.height = S;
      var cx = cv.getContext('2d', { willReadFrequently: true });
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(img, 0, D.hero.v0 * TH, TW, TW, 0, 0, S, S);
      var px = cx.getImageData(0, 0, S, S).data;
      var sr = new Float64Array(TOTAL), sg = new Float64Array(TOTAL), sb = new Float64Array(TOTAL),
          sl = new Float64Array(TOTAL), sl2 = new Float64Array(TOTAL);
      var base = off[LMAX];
      for (var i = 0; i < S * S; i++) {
        var r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], lum = 0.299 * r + 0.587 * g + 0.114 * b;
        sr[base + i] = r; sg[base + i] = g; sb[base + i] = b; sl[base + i] = lum; sl2[base + i] = lum * lum;
      }
      for (var L = LMAX - 1; L >= 0; L--) {
        var n = 1 << L, n2 = n << 1;
        for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
          var id = off[L] + y * n + x, c0 = off[L + 1] + (2 * y) * n2 + 2 * x;
          var kids = [c0, c0 + 1, c0 + n2, c0 + n2 + 1];
          for (var k = 0; k < 4; k++) {
            sr[id] += sr[kids[k]]; sg[id] += sg[kids[k]]; sb[id] += sb[kids[k]]; sl[id] += sl[kids[k]]; sl2[id] += sl2[kids[k]];
          }
        }
      }
      var fx = D.hero.face[0], fy = D.hero.face[1];
      for (var L2 = 0; L2 <= LMAX; L2++) {
        var m = 1 << L2, cnt = 1 << (2 * (LMAX - L2)), size = 1 / m;
        for (var y2 = 0; y2 < m; y2++) for (var x2 = 0; x2 < m; x2++) {
          var id2 = off[L2] + y2 * m + x2;
          colR[id2] = Math.round(sr[id2] / cnt); colG[id2] = Math.round(sg[id2] / cnt); colB[id2] = Math.round(sb[id2] / cnt);
          var mean = sl[id2] / cnt, va = Math.max(0, sl2[id2] / cnt - mean * mean);
          var dx = (x2 + 0.5) * size - fx, dy = (y2 + 0.5) * size - fy;
          var boost = 1 + 1.7 * Math.exp(-(dx * dx + dy * dy) / 0.07);
          score[id2] = (Math.sqrt(va) + 2.5) * Math.pow(size, 0.6) * boost;
        }
      }
    }
    function resolveReset() {
      state.fill(0); heapN = 0; count = 1; lastRT = -1;
      state[0] = 1; slotOf[0] = 0; bornAt[0] = -10;
      put(0, 0.5, 0.5, 0.5, -10, 0, 4, 0);
      hpush(0);
      film.touched = false;
    }
    function split(id, birth) {
      var L = 0; while (id >= off[L + 1]) L++;
      var rem = id - off[L], n = 1 << L, x = rem % n, y = (rem / n) | 0, n2 = n << 1;
      state[id] = 2;
      var s0 = slotOf[id], r = 0.5 / n2;
      for (var q = 0; q < 4; q++) {
        var cx = 2 * x + (q & 1), cy = 2 * y + (q >> 1), cid = off[L + 1] + cy * n2 + cx;
        var sl = q === 0 ? s0 : count++;
        state[cid] = 1; slotOf[cid] = sl;
        var b = birth + (q ? Math.random() * 0.05 : 0);
        bornAt[cid] = b;
        put(sl, (cx + 0.5) / n2, (cy + 0.5) / n2, r, b, cid, q, id);
        if (L + 1 < LMAX) hpush(cid);
      }
    }
    function resolveTarget(T) {
      var R = film.plan.res;
      if (T <= R.start) return 1;
      if (T >= R.full) return MAXI;
      var b = film.plan.beats, b0 = R.start, b1 = R.full;
      for (var i = 0; i < b.length; i++) {
        if (b[i] <= T) { if (b[i] > b0) b0 = b[i]; }
        else { if (b[i] < b1) b1 = b[i]; break; }
      }
      var x = (T - b0) / Math.max(0.05, b1 - b0);
      var Tw = b0 + (b1 - b0) * (1 - Math.pow(1 - x, 3));     // most of each beat's splitting happens right on the beat
      var p = clamp((Tw - R.start) / (R.full - R.start), 0, 1);
      return Math.max(1, Math.floor(Math.pow(MAXI, Math.pow(p, 0.86))));
    }
    function resolveUpdate(T) {
      if (lastRT >= 0 && T < lastRT - 0.3) resolveReset();
      var jump = lastRT < 0 || T - lastRT > 1.0;
      lastRT = T;
      var target = resolveTarget(T), cap = jump ? 1e9 : 700, n = 0;
      while (count < target && heapN > 0 && n < cap) {
        var id = hpop();
        if (state[id] !== 1) continue;
        split(id, jump ? T - 5 : Math.max(T, bornAt[id] + 0.12));
        n++;
      }
    }
    function resolveTouch(u, v, T) {
      var L = 0, id = 0, x = 0, y = 0;
      while (state[id] === 2 && L < LMAX) {
        L++; var n = 1 << L;
        x = Math.min(n - 1, (u * n) | 0); y = Math.min(n - 1, (v * n) | 0);
        id = off[L] + y * n + x;
      }
      if (state[id] !== 1 || L >= LMAX) return;
      var b = Math.max(T, bornAt[id] + 0.1);
      split(id, b);
      if (L + 1 < LMAX) {                       // and the child right under the finger, a moment later
        var n2 = 1 << (L + 1), cx = Math.min(n2 - 1, (u * n2) | 0), cy = Math.min(n2 - 1, (v * n2) | 0);
        split(off[L + 1] + cy * n2 + cx, b + 0.16);
      }
    }

    /* ---------------- act 3: the camera ---------------- */
    var uc = null, lastCam = null, maskV = 1, zoomAnim = null, lastFrame = 0;
    function normalize(cam) {
      for (var it = 0; it < 14; it++) {
        var sw = stage.w * cam.z, sh = stage.h * cam.z;
        var left = cam.cx - stage.cx / sw, right = cam.cx + (W - stage.cx) / sw;
        var top = cam.cy - stage.cy / sh, bottom = cam.cy + (H - stage.cy) / sh;
        if (cam.stack.length && (left < 0 || right > 1 || top < 0 || bottom > 1)) {
          var f = cam.stack.pop();
          cam.cx = (f.i + cam.cx) / N; cam.cy = (f.j + cam.cy) / N; cam.z *= N; cam.root = f.root;
          continue;
        }
        var i = Math.floor(cam.cx * N), j = Math.floor(cam.cy * N), m = 0.03 / N;
        if (i >= 0 && j >= 0 && i < N && j < N &&
            left > i / N + m && right < (i + 1) / N - m && top > j / N + m && bottom < (j + 1) / N - m) {
          cam.stack.push({ root: cam.root, i: i, j: j });
          cam.root = tileAt(cam.root, i, j);
          cam.cx = cam.cx * N - i; cam.cy = cam.cy * N - j; cam.z /= N;
          continue;
        }
        break;
      }
      if (!cam.stack.length) {
        if (cam.z < 1) cam.z = 1;
        var hx = 0.5 / cam.z;
        cam.cx = clamp(cam.cx, hx, 1 - hx); cam.cy = clamp(cam.cy, hx, 1 - hx);
      }
      return cam;
    }
    function autoCam(tau) {
      var M = film.plan.mos, hi = D.hero.index, s = D.mosaic.start, t = D.mosaic.target;
      var z, cx, cy;
      if (tau < M.holdEnd) {
        var e = ease(clamp((tau - M.outAt) / M.outDur, 0, 1));
        z = Math.pow(N, 1 - e);
        var w = (1 - 1 / z) / (1 - 1 / N);
        cx = 0.5 + ((s[0] + 0.5) / N - 0.5) * w; cy = 0.5 + ((s[1] + 0.5) / N - 0.5) * w;
      } else {
        var p = clamp((tau - M.holdEnd) / (M.in1 + M.in2), 0, 1);
        var E = p - Math.sin(2 * Math.PI * p) / (2 * Math.PI);
        z = Math.exp(Math.log(N * N) * E);
        var tx = (t[0] + 0.5) / N, ty = (t[1] + 0.5) / N;
        var f = D.photos[tileAt(hi, t[0], t[1])].face;
        var si = clamp(Math.floor(f[0] * N), 0, N - 1), sj = clamp(Math.floor(f[1] * N), 0, N - 1);
        if (z <= N) {
          var w1 = (1 - 1 / z) / (1 - 1 / N);
          cx = 0.5 + (tx - 0.5) * w1; cy = 0.5 + (ty - 0.5) * w1;
        } else {
          var w2 = (1 - N / z) / (1 - 1 / N);
          cx = tx + ((si + 0.5) / N - 0.5) / N * w2; cy = ty + ((sj + 0.5) / N - 0.5) / N * w2;
        }
      }
      return normalize({ root: hi, stack: [], cx: cx, cy: cy, z: z });
    }
    function takeOver() {
      if (film.userCam) return true;
      if (!film.plan || film.T < film.plan.A3 + 1.3 || !lastCam) return false;
      uc = { root: lastCam.root, stack: lastCam.stack.slice(), cx: lastCam.cx, cy: lastCam.cy, z: lastCam.z };
      film.userCam = true;
      if (film.onInteract) film.onInteract('mosaic');
      return true;
    }
    function zoomAt(px, py, f) {
      var sw = stage.w * uc.z, sh = stage.h * uc.z;
      var wx = uc.cx + (px - stage.cx) / sw, wy = uc.cy + (py - stage.cy) / sh;
      uc.z *= f;
      if (!uc.stack.length && uc.z < 1) uc.z = 1;
      uc.cx = wx - (px - stage.cx) / (stage.w * uc.z); uc.cy = wy - (py - stage.cy) / (stage.h * uc.z);
      normalize(uc);
    }
    function panBy(dx, dy) {
      uc.cx -= dx / (stage.w * uc.z); uc.cy -= dy / (stage.h * uc.z);
      normalize(uc);
    }

    /* ---------------- input ---------------- */
    var ptrs = {}, hov = {}, lastTap = 0, lastTapP = [0, 0];
    function act() { var pl = film.plan; return !pl ? 0 : film.T < pl.A2 ? 1 : film.T < pl.A3 ? 2 : 3; }
    function pos(e) { var r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr]; }
    function dab(a, b) {
      if (!square || film.T < 0.5 || film.T > film.plan.res.full) return;
      var d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(d / (7 * dpr))), hit = false;
      for (var i = 1; i <= n; i++) {
        var x = a[0] + (b[0] - a[0]) * i / n, y = a[1] + (b[1] - a[1]) * i / n;
        var u = (x - square.x) / square.w, v = (y - square.y) / square.w;
        if (u >= 0 && u < 1 && v >= 0 && v < 1) { resolveTouch(u, v, film.T); hit = true; }
      }
      if (hit && !film.touched) { film.touched = true; if (film.onInteract) film.onInteract('resolve'); }
    }
    canvas.addEventListener('pointerdown', function (e) {
      if (!film.live) return;
      var p = pos(e), a = act();
      if (a === 1) { hov[e.pointerId] = p; dab(p, p); return; }
      if (a === 3 && takeOver()) {
        ptrs[e.pointerId] = p;
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
        var now = performance.now();
        if (Object.keys(ptrs).length === 1) {
          if (now - lastTap < 330 && Math.hypot(p[0] - lastTapP[0], p[1] - lastTapP[1]) < 44 * dpr) {
            zoomAnim = { x: p[0], y: p[1], left: Math.log(6) };
          } else zoomAnim = null;
          lastTap = now; lastTapP = p;
        }
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!film.live) return;
      var p = pos(e), a = act();
      if (a === 1) { dab(hov[e.pointerId] || p, p); hov[e.pointerId] = p; return; }
      var prev = ptrs[e.pointerId];
      if (a !== 3 || !prev || !film.userCam) return;
      var keys = Object.keys(ptrs);
      if (keys.length === 1) panBy(p[0] - prev[0], p[1] - prev[1]);
      else if (keys.length === 2) {
        var o = ptrs[keys[0] === String(e.pointerId) ? keys[1] : keys[0]];
        var d0 = Math.hypot(prev[0] - o[0], prev[1] - o[1]), d1 = Math.hypot(p[0] - o[0], p[1] - o[1]);
        var mx = (p[0] + o[0]) / 2, my = (p[1] + o[1]) / 2;
        panBy(mx - (prev[0] + o[0]) / 2, my - (prev[1] + o[1]) / 2);
        if (d0 > 4) zoomAt(mx, my, clamp(d1 / d0, 0.5, 2));
      }
      ptrs[e.pointerId] = p;
    });
    function up(e) { delete ptrs[e.pointerId]; if (e.pointerType !== 'mouse') delete hov[e.pointerId]; }
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', function (e) { delete hov[e.pointerId]; });
    canvas.addEventListener('wheel', function (e) {
      if (!film.live || act() !== 3) return;
      e.preventDefault();
      if (!takeOver()) return;
      var p = pos(e), dy = e.deltaY * (e.deltaMode === 1 ? 32 : 1);
      zoomAnim = null;
      zoomAt(p[0], p[1], Math.exp(-clamp(dy, -400, 400) * 0.0018));
    }, { passive: false });
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault(); film.ok = false;
      if (film.onLost) film.onLost();
    });

    /* ---------------- drawing ---------------- */
    function resize() {
      var lay = LAY.get();
      var want = Math.min(window.devicePixelRatio || 1, film.maxDpr);
      var w = Math.max(1, Math.round(lay.vw * want)), h = Math.max(1, Math.round(lay.vh * want));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      W = w; H = h; dpr = w / lay.vw;
      stage = { x: lay.stage.x * dpr, y: lay.stage.y * dpr, w: lay.stage.w * dpr, h: lay.stage.h * dpr };
      stage.cx = stage.x + stage.w / 2; stage.cy = stage.y + stage.h / 2;
      square = { x: lay.square.x * dpr, y: lay.square.y * dpr, w: lay.square.w * dpr };
    }
    function use(pr) { gl.useProgram(pr.p); if (pr.u.uRes) gl.uniform2f(pr.u.uRes, W, H); return pr.u; }
    function drawGlow(tint, amt, now) {
      var u = use(P.glow);
      gl.bindVertexArray(vaoRect);
      gl.uniform4f(u.uRect, 0, 0, W, H);
      gl.uniform4f(u.uStage, stage.x, stage.y, stage.w, stage.h);
      gl.uniform3f(u.uTint, tint[0], tint[1], tint[2]);
      gl.uniform1f(u.uAmt, amt); gl.uniform1f(u.uTime, now);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function drawPhoto(layer, x, y, w, h, v0, v1, alpha, radius) {
      if (alpha <= 0.002) return;
      var u = use(P.photo);
      gl.bindVertexArray(vaoRect);
      gl.uniform4f(u.uRect, x, y, w, h);
      gl.uniform4f(u.uUV, 0, v0, 1, v1);
      gl.uniform2f(u.uSize, w, h);
      gl.uniform1f(u.uLayer, layer); gl.uniform1f(u.uAlpha, alpha); gl.uniform1f(u.uRadius, radius);
      gl.uniform1i(u.uTiles, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function stagePhoto(layer, alpha) { drawPhoto(layer, stage.x, stage.y, stage.w, stage.h, 0, 1, alpha, 12 * dpr); }
    function mean(i) { var m = D.photos[i].mean; return [m[0] / 255, m[1] / 255, m[2] / 255]; }

    function renderResolve(T, now, pulse) {
      var R = film.plan.res, hi = D.hero.index;
      resolveUpdate(T);
      var round = 1 - sstep(R.roundAt, R.roundAt + R.roundDur, T);
      var dotsA = 1 - sstep(R.fadeAt, R.fadeAt + R.fadeDur, T);
      var stageA = sstep(R.stageAt, R.stageAt + R.stageDur, T);
      var prog = clamp(Math.log(count) / Math.log(MAXI), 0, 1);
      drawGlow(mean(hi), 0.16 + 0.30 * prog + 0.07 * pulse, now);
      if (round < 1 && stageA < 1) drawPhoto(hi, square.x, square.y, square.w, square.w, D.hero.v0, D.hero.v0 + 0.75, 1 - round, 0);
      stagePhoto(hi, stageA);
      if (dotsA > 0.002) {
        if (dirtyHi > dirtyLo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, glInst);
          gl.bufferSubData(gl.ARRAY_BUFFER, dirtyLo * 24, u8, dirtyLo * 24, (dirtyHi - dirtyLo) * 24);
          dirtyLo = MAXI; dirtyHi = 0;
        }
        var u = use(P.dots);
        gl.bindVertexArray(vaoDots);
        gl.uniform3f(u.uSquare, square.x, square.y, square.w);
        gl.uniform1f(u.uTime, T); gl.uniform1f(u.uDur, 0.5);
        gl.uniform1f(u.uPulse, pulse * 0.045 * round * (count < 5 ? 0.6 : 1));
        gl.uniform1f(u.uRound, round); gl.uniform1f(u.uGap, 0.075 * round); gl.uniform1f(u.uAlpha, dotsA);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      }
      film.stats.dots = count;
    }

    // light trails: the stardust is drawn into its own buffer that fades a little every frame
    var trail = { fbo: null, tex: null, w: 0, h: 0, live: false };
    function ensureTrail() {
      if (trail.fbo && trail.w === W && trail.h === H) return;
      if (trail.tex) gl.deleteTexture(trail.tex);
      if (trail.fbo) gl.deleteFramebuffer(trail.fbo);
      trail.tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, trail.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      trail.fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, trail.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, trail.tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      trail.w = W; trail.h = H; trail.live = false;
    }

    var grid = { cols: 0, rows: 0 };
    function renderStardust(T, now, pulse, dt) {
      var pl = film.plan, k = -1;
      for (var i = 0; i < pl.cuts.length; i++) if (T >= pl.cuts[i]) k = i;
      if (k < 0) { trail.live = false; drawGlow(mean(pl.seq[0]), 0.36 + 0.07 * pulse, now); stagePhoto(pl.seq[0], 1); return; }
      var A = pl.seq[k], B = pl.seq[k + 1], m = (T - pl.cuts[k]) / pl.morph;
      var ma = mean(A), mb = mean(B), mm = clamp(m, 0, 1);
      var tint = [ma[0] + (mb[0] - ma[0]) * mm, ma[1] + (mb[1] - ma[1]) * mm, ma[2] + (mb[2] - ma[2]) * mm];
      var amt = 0.36 + 0.07 * pulse + 0.08 * Math.sin(Math.PI * mm);
      if (m >= 1) { trail.live = false; drawGlow(tint, amt, now); stagePhoto(B, 1); return; }
      var fade = sstep(0, 0.05, m);
      grid.cols = clamp(Math.round(stage.w / dpr / 2.5), 120, 220);
      grid.rows = Math.round(grid.cols * 4 / 3);

      ensureTrail();
      gl.bindFramebuffer(gl.FRAMEBUFFER, trail.fbo);
      gl.viewport(0, 0, W, H);
      var u;
      if (!trail.live) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); trail.live = true; }
      else {
        u = use(P.fade);
        gl.bindVertexArray(vaoRect);
        gl.uniform4f(u.uRect, 0, 0, W, H);
        gl.uniform1f(u.uKeep, Math.exp(-Math.max(dt, 0.008) * 9.0));
        gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      u = use(P.stars);
      gl.bindVertexArray(vaoStars);
      gl.uniform4f(u.uStage, stage.x, stage.y, stage.w, stage.h);
      gl.uniform2f(u.uGrid, grid.cols, grid.rows);
      gl.uniform1f(u.uLayerA, A); gl.uniform1f(u.uLayerB, B);
      gl.uniform1f(u.uM, m); gl.uniform1f(u.uStyle, pl.styles[k]); gl.uniform1f(u.uTime, now);
      gl.uniform1f(u.uLod, Math.max(0, Math.log2(TW / grid.cols)));
      gl.uniform1f(u.uFade, fade); gl.uniform1f(u.uCellPx, stage.w / grid.cols);
      gl.uniform1i(u.uTiles, 0);
      gl.drawArrays(gl.POINTS, 0, grid.cols * grid.rows);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      drawGlow(tint, amt, now);
      if (fade < 1) stagePhoto(A, 1);
      u = use(P.blit);
      gl.bindVertexArray(vaoRect);
      gl.uniform4f(u.uRect, 0, 0, W, H);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, trail.tex);
      gl.uniform1i(u.uTex, 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE0);
      stagePhoto(B, sstep(0.93, 1, m));
      film.stats.stars = grid.cols * grid.rows;
    }

    function renderMosaic(T, now, pulse, dt) {
      var pl = film.plan, M = pl.mos, tau = T - pl.A3, cam;
      if (film.userCam) {
        if (zoomAnim) {
          var st = Math.min(zoomAnim.left, dt * 3.4);
          zoomAnim.left -= st; zoomAt(zoomAnim.x, zoomAnim.y, Math.exp(st));
          if (zoomAnim.left <= 1e-4) zoomAnim = null;
        }
        cam = normalize(uc);
        maskV = Math.max(0, maskV - dt * 1.3);
      } else {
        cam = autoCam(tau);
        maskV = 1 - sstep(0.5, 2.6, tau);
      }
      lastCam = cam;
      var alpha = film.userCam ? 1 : sstep(0, M.fade, tau);
      var last = pl.seq[pl.seq.length - 1];
      drawGlow(mean(D.hero.index), 0.30 + 0.06 * pulse, now);
      if (alpha < 1) stagePhoto(last, 1);
      var u = use(P.mosaic);
      gl.bindVertexArray(vaoRect);
      gl.uniform4f(u.uRect, 0, 0, W, H);
      var qx = cam.cx * N, qy = cam.cy * N, ci = clamp(Math.floor(qx), 0, N - 1), cj = clamp(Math.floor(qy), 0, N - 1);
      gl.uniform2i(u.uCell, ci, cj);
      gl.uniform2f(u.uFrac, qx - ci, qy - cj);
      gl.uniform2f(u.uCellPx, stage.w * cam.z / N, stage.h * cam.z / N);
      gl.uniform2f(u.uCentrePx, stage.cx, stage.cy);
      gl.uniform4f(u.uStage, stage.x, stage.y, stage.w, stage.h);
      gl.uniform1f(u.uRoot, cam.root); gl.uniform1f(u.uMask, maskV); gl.uniform1f(u.uAlpha, alpha);
      gl.uniform1f(u.uDpr, dpr); gl.uniform1f(u.uGain, 1 + 0.035 * pulse);
      gl.uniform1i(u.uTiles, 0); gl.uniform1i(u.uTable, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      film.stats.depth = cam.stack.length; film.stats.z = cam.z;
    }

    var slowN = 0, slowSum = 0, downs = 0;
    film.render = function (T, now, pulse) {
      if (!film.ok || !film.plan) return;
      var dt = clamp(now - lastFrame, 0, 0.1); lastFrame = now;
      if (film.live && dt > 0) {                  // if the phone is struggling, trade sharpness for smoothness
        slowSum += dt; slowN++;
        if (slowN >= 50) {
          if (slowSum / slowN > 0.040 && downs < 3 && film.maxDpr > 1) { film.maxDpr = Math.max(1, film.maxDpr * 0.78); downs++; }
          slowN = 0; slowSum = 0;
        }
      }
      resize();
      film.T = T;
      gl.viewport(0, 0, W, H);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texTable);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, texTiles);
      var pl = film.plan;
      if (T < pl.A2) renderResolve(T, now, pulse);
      else if (T < pl.A3) renderStardust(T, now, pulse, dt);
      else renderMosaic(T, now, pulse, dt);
    };

    /** images: 27 decoded <img> (480x640), in photo order */
    film.load = function (images) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, texTiles);
      var levels = Math.floor(Math.log2(Math.max(TW, TH))) + 1;
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, TW, TH, NP);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      var cv = null;
      for (var i = 0; i < NP; i++) {
        var src = images[i];
        if (src.naturalWidth !== TW || src.naturalHeight !== TH) {      // never trust a size
          cv = cv || document.createElement('canvas'); cv.width = TW; cv.height = TH;
          cv.getContext('2d').drawImage(src, 0, 0, TW, TH); src = cv;
        }
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TW, TH, 1, gl.RGBA, gl.UNSIGNED_BYTE, src);
      }
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      var err = gl.getError();
      if (err) throw new Error('texture upload failed: ' + err);
      buildPyramid(images[D.hero.index]);
      resolveReset();
      film.ok = true;
    };
    film.reset = function () {
      resolveReset(); film.userCam = false; uc = null; maskV = 1; zoomAnim = null; ptrs = {}; hov = {};
    };
    film.setPlan = function (p) { film.plan = p; };
    return film;
  }

  window.DT_FILM = { create: create, makePlan: makePlan };
})();
