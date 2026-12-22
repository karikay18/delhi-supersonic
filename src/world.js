import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ground, hash, noise, toXZ, lonOf, latOf, txOf, tyOf, RUNWAYS } from './geo.js';
import { U, share, NOISE, HAZE } from './env.js';
import { R, CH, SEGS, chunks, generate, paintBase, paint, water, buildings, treesIn } from './plan.js';
const NS = 250;
export const Q = { near: 750, budget: 4, tile: 2.3, city: 13000, tree: 2300 };

// ---------- road glow map: every mapped main road drawn once, used as street lighting on ground and walls ----------
const GLOW = { value: null }, GLOW_R = R, WATER = { value: null }; export const OVER = { cv: null, box: null };
const patch = (m, vert, frag, extra = {}) => { m.onBeforeCompile = (s) => { share(s); Object.assign(s.uniforms, extra); vert && vert(s); frag(s); }; m.customProgramCacheKey = () => frag.toString() + vert; return m; };
const wpos = (s) => { s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <fog_vertex>', '#include <fog_vertex>\nvW = (modelMatrix * vec4(transformed, 1.)).xyz;'); };

// ---------- streamed satellite ground (quadtree) ----------
function groundFrag(s) {
  s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform sampler2D uGlow, uWater; uniform float uNight, uTime; float wet = 0.; ${NOISE}`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      float cd = length(vW - cameraPosition);
      vec3 base = diffuseColor.rgb; vec2 mu = vW.xz / ${(GLOW_R * 2).toFixed(1)} + .5; vec3 wm = texture2D(uWater, mu).rgb; float inside = step(max(abs(vW.x), abs(vW.z)), ${(R - 20).toFixed(1)});
      float big = vn(vW.xz / 900.) * .5 + vn(vW.xz / 370.) * .3 + vn(vW.xz / 150.) * .17; if (inside < .5) { wm = vec3(0.); vec2 q = vW.xz / vec2(260., 170.) + big * 2.; float h = h21(floor(q)); vec2 qe = min(fract(q), 1. - fract(q)); base = mix(vec3(.17,.18,.07), vec3(.25,.22,.12), h) * (.8 + .4 * vn(q * 3.)) * mix(.72, 1., smoothstep(0., .06, min(qe.x, qe.y))); float tw = vn(vW.xz / 22.) * .6 + vn(vW.xz / 9.) * .4; base = mix(base, vec3(.20,.185,.165) * (.65 + .7 * smoothstep(.35, .65, tw)), smoothstep(.46, .60, big) * .9); }
      base *= .74 + .52 * big; base *= .86 + .28 * vn(vW.xz / 38.);
      float mot = smoothstep(9000., 1500., cd); if (wm.b > .02 && base.g > base.r) { float dry = vn(vW.xz / 31.) * .6 + vn(vW.xz / 9.) * .4; base = mix(base, mix(vec3(.105,.135,.045), vec3(.21,.185,.09), smoothstep(.45, .85, dry)), wm.b * mot * .75); base *= mix(1., .90 + .2 * vn(vW.xz / 3.), wm.b * mot); }
      float near = 1. - smoothstep(60., 1400., cd); if (near > 0.) base *= 1. + near * ((fbm(vW.xz * .6) - .47) * .6 + (vn(vW.xz * 7.) - .5) * .34 * (1. - smoothstep(20., 160., cd)));
      wet = smoothstep(.4, .6, wm.r); base = mix(base, vec3(.032,.044,.038), wet);
      diffuseColor.rgb = base;`)
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, .10, wet);').replace('#include <normal_fragment_maps>', `if (wet > .1) { vec2 w = vW.xz * .16; float t = uTime * .5; vec2 g = vec2(vn(w + t) - vn(w + vec2(.6, 0.) + t), vn(w * 1.3 - t) - vn(w * 1.3 + vec2(0., .6) - t)); normal = normalize(normal + (viewMatrix * vec4(g.x, 0., g.y, 0.)).xyz * .16 * wet / (1. + cd * .0012)); }`)
    .replace('#include <emissivemap_fragment>', `vec3 gl = texture2D(uGlow, mu).rgb * inside * (1. - wet); totalEmissiveRadiance += gl * gl * (base * 1.8 + .05) * smoothstep(.2, 1., uNight) * 1.5;`);
}
const tileMats = [];
class Tile {
  constructor(z, x, y) { this.z = z; this.x = x; this.y = y; const [x0, z0] = toXZ(latOf(y, z), lonOf(x, z)), [x1, z1] = toXZ(latOf(y + 1, z), lonOf(x + 1, z)); this.c = [(x0 + x1) / 2, (z0 + z1) / 2]; this.s = x1 - x0; this.b = [x0, z0, x1, z1]; this.used = 0; }
  dist(p) { const dx = Math.max(this.b[0] - p.x, 0, p.x - this.b[2]), dz = Math.max(this.b[1] - p.z, 0, p.z - this.b[3]); return Math.hypot(dx, dz, Math.max(0, p.y - 230)); }
}
export class Ground {
  constructor(scene) { this.g = new THREE.Group(); scene.add(this.g); this.queue = []; this.all = new Set(); this.roots = []; const Z = 9, cx = Math.floor(txOf(77.17, Z)), cy = Math.floor(tyOf(28.585, Z)); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) this.roots.push(new Tile(Z, cx + i, cy + j)); }
  load(t, pri) { if (t.state) { t.pri = pri; return; } t.state = 1; t.pri = pri; this.queue.push(t); }
  pump() { // paint a few tiles per frame, inside a time budget
    if (!this.queue.length) return; const t0 = performance.now();
    this.queue = this.queue.filter(t => { if (this.frame - t.used > 90) { t.state = 0; return false; } return true; }); this.queue.sort((a, b) => b.pri - a.pri);
    while (this.queue.length && performance.now() - t0 < Q.budget) { const t = this.queue.pop(), cv = document.createElement('canvas'), N = t.s < 2600 ? 512 : 256; cv.width = cv.height = N; const c = cv.getContext('2d'), [x0, z0, x1, z1] = t.b;
      if (t.s > 3000) { const k = OVER.cv.width / (2 * R); c.fillStyle = '#77793f'; c.fillRect(0, 0, N, N); c.imageSmoothingQuality = 'high'; const sx = N / (x1 - x0), sz = N / (z1 - z0); c.drawImage(OVER.cv, (-R - x0) * sx, (-R - z0) * sz, 2 * R * sx, 2 * R * sz); } else if (x1 > -R && x0 < R && z1 > -R && z0 < R) paint(c, x0, z0, x1, z1, N);
      this.build(t, new THREE.CanvasTexture(cv)); }
  }
  build(t, tex) {
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const n = t.z < 11 ? 48 : t.z < 15 ? 24 : 12, P = [], N = [], uv = [], ix = [], e = t.s / n, sk = Math.min(60, t.s * .03 + 2);
    for (let j = -1; j <= n + 1; j++) for (let i = -1; i <= n + 1; i++) {
      const ci = Math.min(n, Math.max(0, i)), cj = Math.min(n, Math.max(0, j)), [x, z] = toXZ(latOf(t.y + cj / n, t.z), lonOf(t.x + ci / n, t.z)), h = ground(x, z);
      P.push(x - t.c[0], h - (ci !== i || cj !== j ? sk : 0), z - t.c[1]); uv.push(ci / n, 1 - cj / n);
      const nx = ground(x - e, z) - ground(x + e, z), nz = ground(x, z - e) - ground(x, z + e), l = Math.hypot(nx, 2 * e, nz); N.push(nx / l, 2 * e / l, nz / l);
    }
    const w = n + 3; for (let j = 0; j < w - 1; j++) for (let i = 0; i < w - 1; i++) { const a = j * w + i; ix.push(a, a + w, a + 1, a + 1, a + w, a + w + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
    t.mesh = new THREE.Mesh(g, patch(new THREE.MeshStandardMaterial({ map: tex, roughness: .97, metalness: 0, envMapIntensity: .35 }), wpos, groundFrag, { uGlow: GLOW, uWater: WATER }));
    t.mesh.position.set(t.c[0], 0, t.c[1]); t.mesh.receiveShadow = true; t.mesh.visible = false; t.mesh.matrixAutoUpdate = false; t.mesh.updateMatrix(); this.g.add(t.mesh); t.state = 2; this.all.add(t);
  }
  update(p, frame, ahead = p) {
    this.frame = frame; this.ah = ahead; for (const t of this.all) t.mesh.visible = false;
    this.roots.forEach(t => this.visit(t, p)); this.pump();
    if (frame % 120 === 0 && this.all.size > 700) for (const t of this.all) if (frame - t.used > 600 && t.z > 11) { this.g.remove(t.mesh); t.mesh.geometry.dispose(); t.mesh.material.map.dispose(); t.mesh.material.dispose(); t.mesh = null; t.state = 0; t.kids = null; this.all.delete(t); }
  }
  visit(t, p) { // returns true if the area is covered
    t.used = this.frame; const d = Math.min(t.dist(p), t.dist(this.ah));
    if (t.z < 17 && d < t.s * Q.tile) {
      t.kids ||= [0, 1, 2, 3].map(k => new Tile(t.z + 1, t.x * 2 + (k & 1), t.y * 2 + (k >> 1)));
      if (t.state !== 2) this.load(t, d + t.z);                       // parent first, so there is never a hole
      let ok = true; for (const k of t.kids) { k.used = this.frame; if (k.state !== 2) { ok = false; if (t.state === 2) this.load(k, k.dist(p) + k.z); } }
      if (ok) { t.kids.forEach(k => this.visit(k, p)); return true; }
    } else this.load(t, d);
    if (t.state === 2) { t.mesh.visible = true; return true; } return false;
  }
}

// ---------- OpenStreetMap buildings ----------
const SIGN = { value: null };
function makeSigns() { // hand-lettered shop boards, Hindi and English, all invented
  const T = ['शर्मा स्वीट्स', 'गुप्ता किराना स्टोर', 'MOBILE REPAIR', 'चाय • समोसा', 'VERMA MEDICOS', 'न्यू दिल्ली टेलर्स', 'JAIN SAREES', 'पंजाबी ढाबा', 'STUDIO & PHOTOSTAT', 'अग्रवाल मिष्ठान', 'HARDWARE & PAINTS', 'बुक डिपो', 'SINGH AUTO PARTS', 'जूस कॉर्नर', 'BEAUTY PARLOUR', 'खान बिरयानी', 'OPTICIANS', 'गर्ग ज्वैलर्स', 'COACHING CENTRE', 'दवाई की दुकान', 'LASSI WALA', 'साइकिल स्टोर', 'TRAVELS', 'राजू हेयर कटिंग', 'ELECTRICALS', 'शुद्ध शाकाहारी भोजन', 'CYBER CAFE', 'फल एवं सब्जी', 'BANGLES', 'कपड़ा भंडार', 'STEEL HOUSE', 'पान पैलेस'];
  const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 2048; const c = cv.getContext('2d'); const P = [['#b3171d', '#fff'], ['#f3c51b', '#a3121a'], ['#0b4c9c', '#fff'], ['#f4f1e8', '#b3171d'], ['#0f6b38', '#fff6c8'], ['#e2711d', '#fff'], ['#f4f1e8', '#123a7a'], ['#5a1a5e', '#ffe680']]; c.textAlign = 'center'; c.textBaseline = 'middle';
  for (let i = 0; i < 64; i++) { const x = i % 4 * 512, y = (i / 4 | 0) * 128, [b, f] = P[(i * 5 + (i / 9 | 0)) % 8]; c.fillStyle = b; c.fillRect(x, y, 512, 128); c.fillStyle = f; c.globalAlpha = .85; c.fillRect(x + 8, y + 8, 496, 5); c.fillRect(x + 8, y + 115, 496, 5); c.globalAlpha = 1; let z = 66; c.font = `800 ${z}px "Kohinoor Devanagari","Noto Sans Devanagari",Mangal,Arial`; const t = T[i % 32], w = c.measureText(t).width; if (w > 460) c.font = c.font.replace(/\d+px/, `${z * 460 / w | 0}px`); c.fillText(t, x + 256, y + 60); c.font = '600 17px Arial'; c.fillText(['Karol Bagh', 'Chandni Chowk', 'Lajpat Nagar', 'Since 1978'][i % 4], x + 256, y + 102); for (let k = 0; k < 30; k++) { c.fillStyle = `rgba(60,45,30,${Math.random() * .12})`; c.fillRect(x + Math.random() * 500, y + Math.random() * 60, 3 + Math.random() * 9, Math.random() * 70); } }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.flipY = false; SIGN.value = t;
}
const cityMat = () => patch(new THREE.MeshStandardMaterial({ roughness: .9, metalness: 0, envMapIntensity: .6 }), (s) => { wpos(s); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 bld; varying vec4 vB; varying vec2 vU; varying float vUp; varying vec3 vNw;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvB = bld; vU = uv; vUp = normal.y; vNw = normal;'); },
  (s) => { s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vW; varying vec4 vB; varying vec2 vU; varying float vUp; varying vec3 vNw; uniform sampler2D uGlow, uSign; uniform float uNight; float glassy = 0.; vec3 emi = vec3(0.); ${NOISE}`)
      .replace('#include <map_fragment>', `
      float cd = length(vW - cameraPosition), sd = vB.y, st = mod(vB.x, 10.); bool party = vB.x > 9.5;
      float rk = fract(sd * 3.77); vec3 roof = rk < .42 ? vec3(.33,.31,.28) : rk < .62 ? vec3(.46,.43,.38) : rk < .76 ? vec3(.22,.21,.20) : rk < .88 ? vec3(.30,.18,.13) : vec3(.17,.23,.29); if (st > 1.5) roof = rk < .5 ? vec3(.36,.39,.41) : vec3(.20,.29,.36); 
      if (vUp > .5 && vB.w > -1.5) { roof *= .82 + .34 * vn(vW.xz * .7 + sd * 50.); roof = mix(roof, vec3(.12,.11,.10), smoothstep(.55, .8, vn(vW.xz * .33 + sd * 9.)) * .45); if (cd < 1500.) { vec2 q = vW.xz * .22 + sd * 9.; float box = step(.93, h21(floor(q))) * step(.2, fract(q.x)) * step(.2, fract(q.y)); roof = mix(roof, vec3(.06,.07,.09) + step(.5, h21(floor(q) + 3.)) * .5, box * .7 * (1. - smoothstep(700., 1500., cd))); } diffuseColor.rgb = roof; }
      else {
        float k = fract(sd * 7.13), k3 = fract(sd * 23.7); vec3 wall = k < .20 ? vec3(.66,.60,.49) : k < .34 ? vec3(.72,.70,.66) : k < .43 ? vec3(.70,.55,.34) : k < .50 ? vec3(.66,.43,.36) : k < .57 ? vec3(.45,.58,.50) : k < .64 ? vec3(.42,.55,.65) : k < .76 ? vec3(.42,.20,.13) : k < .84 ? vec3(.47,.46,.44) : k < .92 ? vec3(.72,.60,.30) : vec3(.62,.44,.52);
        if (st > .5) wall = k < .4 ? vec3(.62,.60,.56) : k < .7 ? vec3(.50,.47,.42) : vec3(.42,.30,.24);
        bool brick = k >= .64 && k < .76 && st < .5; if (party && fract(sd * 61.) < .72) { brick = fract(sd * 61.) < .42; wall = brick ? vec3(.40,.20,.13) : vec3(.44,.42,.39); }
        if (vB.w < -4.5 && vB.w > -5.5) { brick = true; wall = vec3(.42,.21,.13); }
        wall *= .84 + .3 * fract(sd * 31.7);
        { float dn = vB.z - vU.y; float streak = vn(vec2(vU.x * 2.6 + sd * 90., vU.y * .09)) * .65 + vn(vec2(vU.x * 7., vU.y * .3)) * .35; float grime = smoothstep(.42, .85, streak + .30 * exp(-max(dn, 0.) / 1.3) + .16 * exp(-vU.y / 1.6)) * (.35 + .65 * k3); wall = mix(wall, vec3(.10,.095,.085), grime * .42); wall *= .84 + .28 * vn(vU * vec2(.35, .28) + sd * 40.); float patch_ = smoothstep(.66, .70, vn(vU * vec2(.55, .7) + sd * 17.)) * step(.6, k3); wall = mix(wall, vec3(.40,.37,.33), patch_ * (brick ? .3 : .5)); }
        bool office = st > .5 && st < 1.5; vec2 cell = office ? vec2(2.1, 3.4) : st > 1.5 ? vec2(6., 5.) : vec2(3.1, 3.15); if (vB.w > .5) cell.x = vB.w / max(1., floor(vB.w / cell.x + .5));
        float plain = step(vB.w, -.5), pk = -vB.w; if (vU.y > vB.z - .2 || vU.y < 0. || (party && fract(sd * 61.) < .72)) plain = 1.;
        vec2 g = vU / cell, id = floor(g), f = fract(g), aa = clamp(fwidth(g) * 1., .0008, 1.); float vis = 1. - smoothstep(.35, .9, max(aa.x, aa.y));
        vec2 lo = office ? vec2(.05, .20) : st > 1.5 ? vec2(.3, .6) : vec2(.26, .30), hi = office ? vec2(.95, .96) : st > 1.5 ? vec2(.7, .85) : vec2(.74, .80); float r = h21(id + floor(sd * 911.));
        bool shop = st < .5 && id.y < .5 && fract(sd * 5.7) < .55; if (shop) { lo = vec2(.06, .0); hi = vec2(.94, .74); }
        #define RECT(q) (smoothstep(lo.x - aa.x, lo.x + aa.x, q.x) * (1. - smoothstep(hi.x - aa.x, hi.x + aa.x, q.x)) * smoothstep(lo.y - aa.y, lo.y + aa.y, q.y) * (1. - smoothstep(hi.y - aa.y, hi.y + aa.y, q.y)))
        float has = (shop ? 1. : step(.10, r)) * (1. - plain), win = RECT(f) * has, cov = (hi.x - lo.x) * (hi.y - lo.y) * .88 * (1. - plain), w = mix(cov, win, vis);
        float px = fwidth(vU.x) + fwidth(vU.y);
        if (px < .5) { float k2 = 1. - smoothstep(.15, .5, px); if (brick) { vec2 b = vU / vec2(.24, .08); b.x += .5 * mod(floor(b.y), 2.); vec2 bf = fract(b); wall *= mix(1., .80 + .3 * h21(floor(b)) , k2 * (1. - smoothstep(.03, .14, px))); wall = mix(wall, vec3(.42, .39, .35), k2 * (1. - smoothstep(.02, .07, px)) * step(.86, bf.y) * .6); } wall *= 1. + k2 * ((vn(vU * 6.) - .5) * .16 + (vn(vec2(vU.x * 1.7, vU.y * .22) + sd * 70.) - .5) * .28); }
        wall *= 1. - .22 * (1. - smoothstep(0., .06 + aa.y, f.y)) * vis * (1. - plain); wall *= mix(.62, 1., smoothstep(0., 5., vU.y));
        vec3 inside = vec3(.045,.06,.075); float lit = 1.;
        if (vis > .3 && win > .01) { // look into the recess: reveals, frame, curtain, room
          vec3 e = normalize(cameraPosition - vW), nn = normalize(vNw); float vnn = max(dot(e, nn), .06); vec2 sh = vec2(dot(e, vec3(-nn.z, 0., nn.x)), e.y) / vnn / cell; float dep = office ? .10 : .20; vec2 q = f - sh * dep; float inGl = RECT(q);
          vec2 m = (q - lo) / (hi - lo); float fr = max(step(abs(m.x - .5), .022), max(step(m.x, .035) + step(.965, m.x), step(m.y, .03) + step(.97, m.y))); if (office) fr = max(step(m.x, .02) + step(.98, m.x), step(abs(m.y - .28), .012));
          vec2 rm = clamp((q - sh * 1.6 - lo) / (hi - lo), -1., 2.); float cur = step(.45, fract(r * 9.1)) * step(abs(m.x - .5), .5) * (step(m.x, .24 + .2 * fract(r * 31.)) + step(.78, m.x)); vec3 room = mix(vec3(.05,.055,.06), vec3(.16,.14,.12), smoothstep(-.4, 1.2, rm.y)) * (.6 + .6 * step(.4, fract(rm.x * 1.3 + r)));
          inside = mix(room, vec3(.42,.36,.30) * (.6 + .5 * fract(r * 77.)) * (.8 + .2 * sin(m.x * 90.)), cur * .8); lit = mix(1., .35, cur) * (.75 + .4 * smoothstep(1.3, .2, rm.y));
          if (shop) { float open = step(.45, fract(r * 13.)); inside = open > .5 ? mix(room, vec3(.3,.26,.2) * (.4 + h21(floor(m * vec2(14., 9.)) + r * 50.)), .7) : vec3(.28,.31,.33) * (.8 + .25 * sin(m.y * 95.)) ; fr = 0.; lit *= open; }
          vec3 fc = fract(r * 23.) < .6 ? vec3(.55,.54,.50) : fract(r * 23.) < .8 ? vec3(.12,.20,.17) : vec3(.24,.14,.08); inside = mix(inside, fc, clamp(fr, 0., 1.)); lit *= 1. - clamp(fr, 0., 1.);
          inside = mix(wall * .55, inside, inGl); lit *= inGl; w = win * (1.0); glassy = (shop ? .2 : 1.) * inGl * (1. - clamp(fr, 0., 1.)) * (1. - cur * .5); }
        else glassy = w * .8;
        diffuseColor.rgb = mix(wall, inside, w);
        if (shop && plain < .5 && f.y > .76) { float si = floor(fract(r * 57.3) * 64.); vec2 suv = (vec2(mod(si, 4.), floor(si / 4.)) + vec2(clamp(1. - f.x, .01, .99), clamp((1. - f.y) / .24, .02, .98))) / vec2(4., 16.); vec3 cs = textureGrad(uSign, suv, dFdx(vec2(-g.x, -g.y / .24)) / vec2(4., 16.), dFdy(vec2(-g.x, -g.y / .24)) / vec2(4., 16.)).rgb; diffuseColor.rgb = cs * .85; emi += cs * smoothstep(.25, .9, uNight) * step(.45, fract(r * 7.)) * .8; w = 0.; glassy = 0.; }
        if (pk > 1.5 && plain > .5) { if (pk < 2.5) diffuseColor.rgb = vec3(.022) * (1. + .8 * step(.8, fract(vU.y * 4.5))); else if (pk < 3.5) diffuseColor.rgb = vec3(.55,.55,.52) * (.7 + .3 * step(.5, fract(vU.y * 14.))); else if (pk < 4.5) { float bars = max(step(.72, fract(vU.x * 7.)), max(step(.9, fract(vU.y * 1.05)), step(fract(vU.y * 1.05), .1))); if (px < .12 && bars < .5) discard; diffuseColor.rgb = fract(sd * 9.) < .5 ? vec3(.07,.09,.10) : vec3(.42,.42,.40); } else if (pk > 5.5 && pk < 6.5) { vec3 cl = .5 + .5 * cos(6.28 * (sd + vec3(0., .33, .67))); diffuseColor.rgb = mix(cl * .62, vec3(.75), step(.8, fract(sd * 7.))) * (.8 + .2 * sin(vU.x * 9.)); if (fract(sd * 19.) < .4) diffuseColor.rgb *= .75 + .5 * step(.5, fract(vU.x * 1.6)); } }
        float on = step(1. - (office ? .34 : .30), fract(r * 17.7 + sd * 3.)); if (shop) on = 1.; on = mix(.30, on, vis) * lit; vec3 lc = fract(r * 5.3) < .55 ? vec3(1., .66, .32) : fract(r * 5.3) < .85 ? vec3(.95, .95, .82) : vec3(.62, .82, 1.);
        float N = smoothstep(.25, .9, uNight); emi += lc * w * on * N * (.35 + .9 * fract(r * 41.)) * mix(.75, 1., vis);
        if (office && plain < .5 && vB.z > 16.) emi += (fract(sd * 13.) < .4 ? vec3(1., .12, .1) : fract(sd * 13.) < .7 ? vec3(.15, .5, 1.) : vec3(1., .75, .3)) * smoothstep(1.6, 1.2, abs(vB.z - 2.2 - vU.y)) * step(.55, fract(sd * 57.)) * N * 1.6;
      }
      vec3 gl = texture2D(uGlow, vW.xz / ${(GLOW_R * 2).toFixed(1)} + .5).rgb; emi += gl * gl * diffuseColor.rgb * smoothstep(.2, 1., uNight) * (vUp > .5 ? .25 : 2.4 * exp(-vU.y / 9.));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, .16, glassy);').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += emi;'); },
  { uGlow: GLOW, uSign: SIGN });

const fract1 = x => x - Math.floor(x);
export function makeTemples(scene) { const at = []; for (const k of chunks.values()) for (const b of k.blocks) if (b.park && b.T.lot[0] < 30 && hash(b.id, 401) < .5) at.push(b); const lathe = p => new THREE.LatheGeometry(p.map(q => new THREE.Vector2(...q)), 14).toNonIndexed(), col = (g, r, gg, b) => { g = g.index ? g.toNonIndexed() : g; const n = g.attributes.position.count; g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [r, gg, b][i % 3]), 3)); g.deleteAttribute('uv'); return g; };
  const g = mergeGeometries([col(new THREE.BoxGeometry(12, 1, 16).translate(0, .5, 0), .6, .55, .5), col(new THREE.BoxGeometry(7, 4.5, 8).translate(0, 3.2, 2), .75, .68, .58), col(new THREE.BoxGeometry(7.8, .4, 9).translate(0, 5.6, 2), .72, .25, .08), col(new THREE.BoxGeometry(5.4, 5, 5.4).translate(0, 3.4, -4), .78, .7, .6), col(lathe([[3, 0], [2.9, 1.6], [2.5, 3.6], [1.8, 5.8], [1, 7.4], [.7, 8], [1.05, 8.4], [.5, 9], [.12, 9.5], [.05, 10.6]]).translate(0, 5.8, -4), .82, .42, .14), col(lathe([[2.4, 0], [2.2, 1.2], [1.2, 2.3], [.2, 3], [.05, 3.6]]).translate(0, 5.8, 3), .8, .72, .6), col(new THREE.CylinderGeometry(.04, .04, 4, 5).translate(0, 17.6, -4), .3, .3, .3), col(new THREE.PlaneGeometry(1.8, 1.1).translate(.9, 19, -4), .95, .35, .03)]);
  const m = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .8, side: THREE.DoubleSide }), at.length), M = new THREE.Matrix4(); at.forEach((b, i) => { M.makeRotationY(-Math.atan2(b.s, b.c)).setPosition(b.x, ground(b.x, b.z), b.z); m.setMatrixAt(i, M); }); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
export class City {
  constructor(scene) { this.scene = scene; makeSigns(); this.mat = cityMat(); this.chunks = new Map(); }
  load() { this.size = CH; for (const [k, c] of chunks) if (c.blocks.length) this.chunks.set(k, c); }
  parse(c) { return c.list ||= c.blocks.flatMap(b => buildings(b).map(q => ({ P: q.P.map((v, i) => v - (i % 2 ? c.cz : c.cx)), h: q.h, st: q.st, sd: q.sd, row: q.row, y: ground(q.x, q.z), x: q.x, z: q.z }))); }
  *gen(c) { // builds one chunk in small slices so streaming never drops a frame
    const pos = [], nor = [], uv = [], bld = [], ix = []; let v = 0, cnt = 0;
    if (!c.list) { const L = []; for (const b of c.blocks) { for (const q of buildings(b)) L.push({ P: q.P.map((v, i) => v - (i % 2 ? c.cz : c.cx)), h: q.h, st: q.st, sd: q.sd, row: q.row, y: ground(q.x, q.z), x: q.x, z: q.z }); if (++cnt % 6 === 0) yield; } c.list ||= L; }
    for (const b of c.list) {
      const n = b.P.length / 2, top = b.y + b.h, bot = b.y - 4; let u = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, x0 = b.P[i * 2], z0 = b.P[i * 2 + 1], x1 = b.P[j * 2], z1 = b.P[j * 2 + 1], l = Math.hypot(x1 - x0, z1 - z0) || 1, nx = (z1 - z0) / l * 127, nz = -(x1 - x0) / l * 127;
        pos.push(x0, bot, z0, x1, bot, z1, x1, top, z1, x0, top, z0); uv.push(0, -4, l, -4, l, b.h, 0, b.h);
        for (let k = 0; k < 4; k++) { nor.push(nx, 0, nz); bld.push(b.st + (b.row && (i === 1 || i === n - 1) ? 10 : 0), b.sd, b.h, l); }
        ix.push(v, v + 2, v + 1, v, v + 3, v + 2); v += 4;
      }
      for (let i = 0; i < n; i++) { pos.push(b.P[i * 2], top, b.P[i * 2 + 1]); uv.push(0, b.h); nor.push(0, 127, 0); bld.push(b.st, b.sd, b.h, 0); }
      if (n === 6) ix.push(v, v + 3, v + 1, v + 1, v + 3, v + 2, v, v + 5, v + 3, v + 5, v + 4, v + 3); else ix.push(v, v + 2, v + 1, v, v + 3, v + 2); v += n; if (++cnt % 25 === 0) yield;
    }
    c.mesh = this.mesh(pos, nor, uv, bld, ix, c.cx, c.cz);
  }
  mesh(pos, nor, uv, bld, ix, x, z) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(nor), 3, true)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('bld', new THREE.Float32BufferAttribute(bld, 4)); g.setIndex(ix); const m = new THREE.Mesh(g, this.mat); m.position.set(x, 0, z); m.castShadow = m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.scene.add(m); return m; }
  *detail(e) { // real geometry for buildings near the jet: parapets, sunshades, balconies, tanks, AC units
    const c = this.chunks.get(Math.floor(e.x / CH) + ',' + Math.floor(e.z / CH)); e.done = true; if (!c?.list) { e.done = false; return; }
    const pos = [], nor = [], uv = [], bld = [], ix = []; let v = 0, cnt = 0;
    for (const b of c.list) { if (Math.abs(b.x - e.x) > NS / 2 || Math.abs(b.z - e.z) > NS / 2) continue; const n = b.P.length / 2, h = b.h, r = k => hash(b.sd * 1e6, k), ox = c.cx - e.x, oz = c.cz - e.z;
      // oriented box: a = along the wall, o = outwards, y = height above the base
      const F = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], bx = (X, Z, tx, tz, a0, a1, y0, y1, o0, o1, w, sd = b.sd) => { const nx = tz, nz = -tx; for (const [p, q, s] of F) { const A = p ? [[p > 0 ? a1 : a0, y0, o0], [p > 0 ? a1 : a0, y0, o1], [p > 0 ? a1 : a0, y1, o1], [p > 0 ? a1 : a0, y1, o0]] : q ? [[a0, q > 0 ? y1 : y0, o0], [a1, q > 0 ? y1 : y0, o0], [a1, q > 0 ? y1 : y0, o1], [a0, q > 0 ? y1 : y0, o1]] : [[a0, y0, s > 0 ? o1 : o0], [a1, y0, s > 0 ? o1 : o0], [a1, y1, s > 0 ? o1 : o0], [a0, y1, s > 0 ? o1 : o0]]; for (const [a, y, o] of A) { pos.push(X + tx * a + nx * o, b.y + y, Z + tz * a + nz * o); uv.push(a, y); nor.push((tx * p + nx * s) * 127, q * 127, (tz * p + nz * s) * 127); bld.push(b.st, sd, h, -w); } const e = pos.length, X1 = pos[e - 9] - pos[e - 12], Y1 = pos[e - 8] - pos[e - 11], Z1 = pos[e - 7] - pos[e - 10], X2 = pos[e - 6] - pos[e - 12], Y2 = pos[e - 5] - pos[e - 11], Z2 = pos[e - 4] - pos[e - 10], flip = (Y1 * Z2 - Z1 * Y2) * (tx * p + nx * s) + (Z1 * X2 - X1 * Z2) * q + (X1 * Y2 - Y1 * X2) * (tz * p + nz * s) < 0; flip ? ix.push(v, v + 2, v + 1, v, v + 3, v + 2) : ix.push(v, v + 1, v + 2, v, v + 2, v + 3); v += 4; } };
      for (let i = 0; i < n; i++) { const j = (i + 1) % n, x0 = b.P[i * 2] + ox, z0 = b.P[i * 2 + 1] + oz, x1 = b.P[j * 2] + ox, z1 = b.P[j * 2 + 1] + oz, l = Math.hypot(x1 - x0, z1 - z0), tx = (x1 - x0) / l, tz = (z1 - z0) / l; if (l < 1.5) continue;
        bx(x0, z0, tx, tz, 0, l, h - .15, h + (b.st === 2 ? .35 : 1), -.22, .04, 1); if (b.row && (i === 1 || i === n - 1)) continue; if (b.st) { if (b.st === 1) for (let y = 3.4; y < Math.min(h - 1, 60); y += 3.4) bx(x0, z0, tx, tz, 0, l, y - .12, y + .3, 0, .22, 1); continue; }
        if (fract1(b.sd * 5.7) < .55 && l > 4 && r(i + 700) < .55) { const a = r(i + 710) * (l - 3.2); bx(x0, z0, tx, tz, a, a + 3 + r(i + 711) * Math.min(4, l - a - 3), 2.25, 2.32, .05, 1.7, 6, r(i + 720)); }
        const fl = Math.min(9, Math.floor((h - .8) / 3.15)), cells = Math.max(1, Math.round(l / 3.1)), cw = l / cells; for (let f = 0; f < fl; f++) { const y = f * 3.15; if (f && l > 4) bx(x0, z0, tx, tz, .1, l - .1, y + 2.62, y + 2.72, 0, .55, 1);
          for (let k = 0; k < cells; k++) { const g = r(i * 97 + f * 13 + k * 31); if (f && g > .60 && l > 7 && (b.row || (i + (b.sd * 10 | 0)) % 2 === 0)) { const a = k * cw + .25, z = (k + 1) * cw - .25; bx(x0, z0, tx, tz, a, z, y - .1, y + .05, 0, 1.25, 1); bx(x0, z0, tx, tz, a, z, y + .05, y + .95, 1.18, 1.25, g > .72 ? 4 : 1); if (g > .9) bx(x0, z0, tx, tz, a + .4, z - .5, y + .25, y + .93, 1.26, 1.29, 6, g * 7.7 % 1); } else if (f && g < .2) bx(x0, z0, tx, tz, k * cw + cw * .74, k * cw + cw * .74 + .7, y + .55, y + 1.1, 0, .36, 3); } } }
      const X = b.x - e.x, Z = b.z - e.z, tx = (b.P[2] - b.P[0]) / Math.hypot(b.P[2] - b.P[0], b.P[3] - b.P[1]), tz = (b.P[3] - b.P[1]) / Math.hypot(b.P[2] - b.P[0], b.P[3] - b.P[1]); const cyl = (a, o, y, R, H, w) => { const cx = X + tx * a + tz * o, cz = Z + tz * a - tx * o, N = 10; for (let k = 0; k < N; k++) { const q = k / N * 6.2832, q1 = (k + 1) / N * 6.2832; for (const [t, yy] of [[q, 0], [q1, 0], [q1, H], [q, H]]) { pos.push(cx + Math.cos(t) * R, b.y + y + yy, cz + Math.sin(t) * R); nor.push(Math.cos(t) * 127, 0, Math.sin(t) * 127); uv.push(t * R, yy); bld.push(0, b.sd, h, -w); } ix.push(v, v + 2, v + 1, v, v + 3, v + 2); v += 4; pos.push(cx, b.y + y + H * 1.12, cz, cx + Math.cos(q) * R, b.y + y + H, cz + Math.sin(q) * R, cx + Math.cos(q1) * R, b.y + y + H, cz + Math.sin(q1) * R); for (let e = 0; e < 3; e++) { nor.push(Math.cos(q) * 40, 118, Math.sin(q) * 40); uv.push(0, 0); bld.push(0, b.sd, h, -w); } ix.push(v, v + 2, v + 1); v += 3; } };
      if (b.st === 0) { const big = r(3), W = Math.hypot(b.P[2] - b.P[0], b.P[3] - b.P[1]) / 2, D = Math.abs((b.P[4] - b.P[2]) * tz - (b.P[5] - b.P[3]) * tx) / 2 || 4; const sx = Math.min(W * .5, 2.2);
        if (big < .3) bx(X, Z, tx, tz, -W * .9, W * .25, h, h + 2.9, -D * .75, D * .1, 1, r(4)); else bx(X, Z, tx, tz, -sx - 1.3, -sx + 1.3, h, h + 2.5, -1.5, 1.5, 1);
        if (big > .84) for (const a of [-W * .9, 0, W * .9]) for (const o of [-D * .85, D * .85]) { bx(X, Z, tx, tz, a - .14, a + .14, h, h + 1.9, o - .14, o + .14, 1); for (const e of [-.08, .08]) bx(X, Z, tx, tz, a + e - .012, a + e + .012, h + 1.9, h + 2.9, o - .012, o + .012, 2); }
        for (let k = 0, m = 1 + r(5) * 3 | 0; k < m; k++) { const a = sx * .4 + k * 1.35, o = (r(k + 60) - .5) * D; bx(X, Z, tx, tz, a - .5, a + .5, h, h + .45, o - .5, o + .5, 5); cyl(a, o, h + .45, .55, 1.15, r(k + 40) > .25 ? 2 : 3); }
        if (r(8) > .55) { const o = D * .55; for (let k = 0; k < 5; k++) { const a = -W * .6 + k * W * .27; bx(X, Z, tx, tz, a, a + .5 + r(k + 80) * .6, h + .7 + r(k + 90) * .4, h + 1.75, o, o + .03, 6, r(k + 85)); } } if (r(9) > .6) { bx(X, Z, tx, tz, W * .7, W * .7 + .05, h + .9, h + 1.7, -D * .6, -D * .6 + .05, 2); bx(X, Z, tx, tz, W * .7 - .4, W * .7 + .45, h + 1.5, h + 2.2, -D * .6 - .06, -D * .6, 3); } } else if (b.st === 1) { bx(X, Z, tx, tz, -4, 3, h, h + 3.4, -3, 3, 1); for (let k = 0; k < 4; k++) bx(X, Z, tx, tz, 4 + k * 2.4, 5.8 + k * 2.4, h, h + 1.5, -1, 1, 3); }
      if (++cnt % 4 === 0) yield; }
    if (v) { e.mesh = this.mesh(pos, nor, uv, bld, ix, e.x, e.z); }
  }
  run(job, ms) { const t = performance.now(); do { if (job.next().done) return true; } while (performance.now() - t < ms); return false; }
  update(p, ahead, ms = 3) {
    let idle = true;
    if (!this.job) { let best = null, bd = 1e9; for (const c of this.chunks.values()) { const d = Math.hypot(c.cx - p.x, c.cz - p.z), e = Math.hypot(c.cx - ahead.x, c.cz - ahead.z); if (c.mesh) { c.mesh.visible = d < Q.city; c.mesh.castShadow = d < 2000; } else if (d < Q.city + 1200 && e < bd) { bd = e; best = c; } } if (best) this.job = this.gen(best); }
    if (this.job) { idle = false; if (this.run(this.job, ms)) this.job = null; }
    if (!this.near) this.near = new Map(); const N = Math.ceil(Q.near / NS), I = Math.floor(ahead.x / NS), J = Math.floor(ahead.z / NS); let nb = null, nd = 1e9;
    for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) { const k = (I + i) + ',' + (J + j); let e = this.near.get(k); if (!e) this.near.set(k, e = { x: (I + i + .5) * NS, z: (J + j + .5) * NS }); const d = Math.hypot(e.x - ahead.x, e.z - ahead.z); if (!e.done && d < Q.near && d < nd && p.y < 1500) { nd = d; nb = e; } }
    if (!this.njob && nb) this.njob = this.detail(nb); if (this.njob) { idle = false; if (this.run(this.njob, ms)) this.njob = null; }
    if ((this.tick = (this.tick || 0) + 1) % 20 === 0) for (const [k, e] of this.near) if (Math.hypot(e.x - p.x, e.z - p.z) > Q.near * 2.6) { if (e.mesh) { this.scene.remove(e.mesh); e.mesh.geometry.dispose(); } this.near.delete(k); }
    return idle;
  }
  hit(x, y, z) { // point inside a building?
    const c = this.chunks.get(Math.floor(x / this.size) + ',' + Math.floor(z / this.size)); if (!c) return false;
    for (const b of this.parse(c)) { if (y > b.y + b.h || Math.abs(b.x - x) > 200 || Math.abs(b.z - z) > 200) continue; const P = b.P, px = x - c.cx, pz = z - c.cz; let r = false; for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) if ((P[i + 1] > pz) !== (P[j + 1] > pz) && px < (P[j] - P[i]) * (pz - P[i + 1]) / (P[j + 1] - P[i + 1]) + P[i]) r = !r; if (r) return true; } return false;
  }
}

// ---------- light points: lamps, runway lights, moving traffic ----------
export function lightPoints(scene, { pos, col, size, to, day = 0 }) {
  const g = new THREE.BufferGeometry(), n = pos.length / 3; g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('col', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('sz', new THREE.Float32BufferAttribute(size, 1));
  g.setAttribute('to', new THREE.Float32BufferAttribute(to || new Float32Array(n * 4), 4));  // xyz delta, phase
  const m = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...U, uDay: { value: day }, uPx: PX },
    vertexShader: `attribute vec3 col; attribute float sz; attribute vec4 to; uniform float uTime, uNight, uDay, uPx; varying vec3 vC; varying vec3 rel;
      void main(){ vec3 p = position; float L = length(to.xyz); if (L > .1) p += to.xyz * fract(to.w + uTime * 14. / L); vec4 mv = viewMatrix * vec4(p, 1.); rel = transpose(mat3(viewMatrix)) * mv.xyz; gl_Position = projectionMatrix * mv; float s = sz * uPx / max(-mv.z, 1.); gl_PointSize = clamp(s * 2.4, 1.5, 120.); float on = max(uDay, smoothstep(.2, .8, uNight)); vC = col * on * clamp(s * .42, .045, 1.); if (on < .01) gl_Position = vec4(2., 2., 2., 1.); }`,
    fragmentShader: `varying vec3 vC, rel; ${HAZE} void main(){ float r = length(gl_PointCoord - .5) * 2.; float a = exp(-r * r * 42.) * 1.5 + .10 * exp(-r * r * 7.) * (1. - r); if (r > 1.) a = 0.; float h = exp(-hazeD * exp(-max(cameraPosition.y - 220., 0.) / hazeH) * length(rel) * .8); gl_FragColor = vec4(vC * a * h * 2.2, 1.); }`,
  }));
  m.frustumCulled = false; m.renderOrder = 3; scene.add(m); return m;
}
export const PX = { value: 900 };

export function makePlan() { // plan -> overview map, water mask
  generate(); paintBase(); const cv = document.createElement('canvas'), S = 4096; cv.width = cv.height = S; const c = cv.getContext('2d'); paint(c, -R, -R, R, R, S); OVER.cv = cv; OVER.box = { x: -R, y: -R, z: 1 / (2 * R), w: 1 / (2 * R) };
  const w = new THREE.CanvasTexture(water); w.flipY = false; WATER.value = w; const m = water.getContext('2d').getImageData(0, 0, 1024, 1024).data, n = c.getImageData(0, 0, 1, 1); c.save(); c.fillStyle = '#2d3a35'; for (let j = 0; j < 1024; j++) for (let i = 0; i < 1024; i++) if (m[(j * 1024 + i) * 4] > 128) c.fillRect(i * 4, j * 4, 4, 4); c.restore();
}
// Instanced sets keep only what is near the jet: cells are copied into the GPU buffers as it moves
const NEAR = [];
function nearSet(mesh, src, R) { const cells = new Map(), ip = src.ip[0], n = ip.length / 3; for (let i = 0; i < n; i++) { const k = Math.floor(ip[i * 3] / 400) + ',' + Math.floor(ip[i * 3 + 2] / 400); (cells.get(k) || cells.set(k, []).get(k)).push(i); } mesh.geometry.instanceCount = 0; NEAR.push({ mesh, src, R, cells, x: 1e9, z: 1e9 }); }
export function updateNear(p) { let left = 1; for (const s of NEAR) { const on = p.y < 220 + s.R * 1.2; s.mesh.visible = on; if (!on || !left || Math.hypot(p.x - s.x, p.z - s.z) < 180) continue; left--; s.x = p.x; s.z = p.z; const A = s.mesh.geometry.attributes, N = Math.ceil(s.R / 400), I = Math.floor(p.x / 400), J = Math.floor(p.z / 400); let c = 0; const cap = A.ip.count;
    for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) { const l = s.cells.get((I + i) + ',' + (J + j)); if (l) for (const q of l) { if (c >= cap) break; for (const k in s.src) { const [a, w] = s.src[k], o = A[k].array; for (let e = 0; e < w; e++) o[c * w + e] = a[q * w + e]; } c++; } }
    for (const k in s.src) { A[k].clearUpdateRanges(); A[k].addUpdateRange(0, c * s.src[k][1]); A[k].needsUpdate = true; } s.mesh.geometry.instanceCount = c; } }
const temp = (x, z, k) => { const n = noise(x / 1300 + 40, z / 1300), j = .9 + hash(x, z) * .2; return (k < 2 ? n > .35 : n > .56) ? [1 * j, .87 * j, .70 * j] : [1 * j, .50 * j, .15 * j]; };  // LED or sodium, by district
// lamp posts, pools of light on the road, and vehicles with headlight beams. Everything is instanced and moved on the GPU.
function streetFurniture(scene, lamp, car) {
  const n = lamp.size.length, inst = (geo, o) => { const g = new THREE.InstancedBufferGeometry(); g.index = geo.index; for (const k in geo.attributes) g.setAttribute(k, geo.attributes[k]); for (const k in o) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(Math.min(16000, o[k][0].length / o[k][1]) * o[k][1]), o[k][1])); return g; };
  const poolV = (body) => `attribute vec3 ip, ic; attribute vec4 iv; uniform float uTime, uNight; varying vec2 q; varying vec3 c, rel; void main(){ q = position.xz; vec3 p; ${body} vec4 mv = viewMatrix * vec4(p, 1.); rel = transpose(mat3(viewMatrix)) * mv.xyz; float d = length(rel); c = ic * smoothstep(.2, .8, uNight) * (1. - smoothstep(1400., 2600., d)); gl_Position = projectionMatrix * mv; }`;
  const pool = (o, body, frag) => { const m = new THREE.Mesh(inst(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), o), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -60, uniforms: { ...U }, vertexShader: poolV(body), fragmentShader: `varying vec2 q; varying vec3 c, rel; ${HAZE} void main(){ ${frag} float h = exp(-hazeD * length(rel)); gl_FragColor = vec4(c * a * h, 1.); }` })); m.frustumCulled = false; m.renderOrder = 2; scene.add(m); nearSet(m, o, 2600); };
  pool({ ip: [lamp.pos, 3], ic: [lamp.col, 3], iv: [Array.from({ length: n }, (_, i) => [lamp.nx[i * 3], lamp.nx[i * 3 + 1], lamp.nx[i * 3 + 2], 0]).flat(), 4] }, 'float R = 21. * iv.z; vec2 e = iv.xy; vec2 w = e * position.x * R * .85 + vec2(-e.y, e.x) * position.z * R * 1.2; p = ip + vec3(w.x + e.x * 4., -9. * mix(.78, 1., step(.9, iv.z)) + .35, w.y + e.y * 4.);', 'float r = length(q); if (r > 1.) discard; float a = pow(1. / (1. + r * r * 9.), 1.5) * (1. - r) * .24;');
  const M = car.size.length / 2, cp = [], ct = [], cc = [], cl = []; const pal = [[.62, .62, .6], [.62, .62, .6], [.10, .10, .11], [.28, .29, .31], [.30, .03, .03], [.04, .09, .22], [.03, .22, .06], [.55, .42, .04]]; for (let i = 0; i < M; i++) { const k = i * 2; cp.push(car.pos[k * 3], car.pos[k * 3 + 1] - 1, car.pos[k * 3 + 2]); ct.push(...car.to.slice(k * 4, k * 4 + 4)); const kd = hash(i, 9), t = kd < .16 ? 6 : pal.length * hash(i, 3) | 0; cc.push(...pal[t]); cl.push(kd < .16 ? .68 : kd > .93 ? 2.5 : 1, kd < .16 ? 1.15 : kd > .93 ? 2.1 : 1, kd > .93 ? 1.35 : kd < .16 ? .75 : 1); }
  const mvp = 'float L = length(iv.xyz); p = ip + iv.xyz * fract(iv.w + uTime * 14. / L); vec2 dr = iv.xz / L;';
  pool({ ip: [cp, 3], iv: [ct, 4], ic: [cp.map(() => .9), 3] }, mvp + ' vec2 w = dr * (12. + position.x * 11.) + vec2(-dr.y, dr.x) * position.z * 5.; p += vec3(w.x, .35, w.y);', 'float l = q.x * .5 + .5, y = q.y * 5.; float wd = .8 + l * 3.; float b = exp(-pow((y - .7) / wd, 2.) * 1.6) + exp(-pow((y + .7) / wd, 2.) * 1.6); float a = b * smoothstep(0., .1, l) * pow(1. - l, 1.6) * .16;');
  // body shell: lower box, tapered cabin
  const bx = (w, h, d, y, z, tp, c) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(), p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setX(i, p.getX(i) * tp); p.setZ(i, p.getZ(i) * tp); } g.translate(0, y, z); g.computeVertexNormals(); g.setAttribute('gls', new THREE.BufferAttribute(new Float32Array(p.count).fill(c), 1)); return g; };
  const parts = [bx(1.76, .62, 4.2, .66, 0, .96, 0), bx(1.6, .55, 2.3, 1.22, .2, .74, 1), bx(1.2, .04, 1.55, 1.51, .2, 1, 0)]; for (const x of [-.82, .82]) for (const z of [-1.35, 1.35]) { const w = new THREE.CylinderGeometry(.32, .32, .2, 10).rotateZ(Math.PI / 2).toNonIndexed().translate(x, .32, z); w.setAttribute('gls', new THREE.BufferAttribute(new Float32Array(w.attributes.position.count).fill(2), 1)); parts.push(w); }
  const cars = new THREE.Mesh(inst(mergeGeometries(parts), { ip: [cp, 3], iv: [ct, 4], ic: [cc, 3], is: [cl, 3] }), patch(new THREE.MeshStandardMaterial({ roughness: .35, metalness: .25 }), (s) => { s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 ip, ic, is; attribute vec4 iv; attribute float gls; uniform float uTime; varying vec3 vCc; varying float vG;').replace('#include <beginnormal_vertex>', 'vec2 dr = iv.xz / length(iv.xyz); vec3 objectNormal = vec3(-dr.y * normal.x - dr.x * normal.z, normal.y, dr.x * normal.x - dr.y * normal.z);').replace('#include <begin_vertex>', 'vec3 p; ' + mvp.replace('vec2 dr = iv.xz / L;', '') + ' vec3 lp = position * is.zyx; vec3 transformed = p + vec3(-dr.y * lp.x - dr.x * lp.z, lp.y, dr.x * lp.x - dr.y * lp.z); if (distance(p, cameraPosition) > 2200.) transformed = vec3(0., -1e4, 0.); vCc = ic; vG = gls;'); }, (s) => { s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCc; varying float vG;').replace('#include <map_fragment>', 'diffuseColor.rgb = vG < .5 ? vCc : vG < 1.5 ? vec3(.02, .025, .03) : vec3(.015);'); })); cars.frustumCulled = false; scene.add(cars); nearSet(cars, { ip: [cp, 3], iv: [ct, 4], ic: [cc, 3], is: [cl, 3] }, 1900);
  // posts
  const post = mergeGeometries([new THREE.CylinderGeometry(.06, .1, 9, 6).translate(0, -4.5, 0), new THREE.BoxGeometry(2.4, .07, .07).translate(1.1, .05, 0), new THREE.BoxGeometry(.7, .09, .24).translate(2.2, 0, 0)].map(g => g.toNonIndexed()));
  const posts = new THREE.Mesh(inst(post, { ip: [lamp.pos, 3], iv: [Array.from({ length: n }, (_, i) => [lamp.nx[i * 3], lamp.nx[i * 3 + 1], lamp.nx[i * 3 + 2], 0]).flat(), 4] }), patch(new THREE.MeshStandardMaterial({ color: 0x74797c, roughness: .6, metalness: .5 }), (s) => { s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 ip; attribute vec4 iv;').replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(iv.x * normal.x - iv.y * normal.z, normal.y, iv.y * normal.x + iv.x * normal.z);').replace('#include <begin_vertex>', 'vec3 lp = position; lp.y *= mix(.78, 1., step(.9, iv.z)); lp.x -= 2.2; vec3 transformed = ip + vec3(iv.x * lp.x - iv.y * lp.z, lp.y, iv.y * lp.x + iv.x * lp.z); if (distance(ip, cameraPosition) > 1300.) transformed = vec3(0., -1e4, 0.);'); }, (s) => { })); posts.frustumCulled = false; scene.add(posts); nearSet(posts, { ip: [lamp.pos, 3], iv: [Array.from({ length: n }, (_, i) => [lamp.nx[i * 3], lamp.nx[i * 3 + 1], lamp.nx[i * 3 + 2], 0]).flat(), 4] }, 1100);
}
export function loadRoads(scene) {
  const a = []; for (const s of SEGS) if (Math.max(...s.a.map(Math.abs), ...s.b.map(Math.abs)) < R) a.push(s.a[0] * 2, s.a[1] * 2, s.b[0] * 2, s.b[1] * 2, s.c); const S = 4096, cv = document.createElement('canvas'); cv.width = cv.height = S; const c = cv.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, S, S); c.lineCap = 'round'; c.globalCompositeOperation = 'lighter';
  const T = v => (v / 2 + GLOW_R) / (GLOW_R * 2) * S, lamp = { pos: [], col: [], size: [], nx: [] }, car = { pos: [], col: [], size: [], to: [] }, r = Math.random;
  for (const [w, al] of [[16, .05], [6, .13], [2.6, .55]]) for (let i = 0; i < a.length; i += 5) { const k = a[i + 4]; c.strokeStyle = (k < 2 ? 'rgba(255,214,160,' : k < 4 ? 'rgba(255,176,92,' : 'rgba(255,160,80,') + al * (1 - k * .13) + ')'; c.lineWidth = w; c.beginPath(); c.moveTo(T(a[i]), T(a[i + 1])); c.lineTo(T(a[i + 2]), T(a[i + 3])); c.stroke(); }
  for (const k of chunks.values()) for (const b of k.blocks) { if (b.T.lot[0] > 30 && b.g < .4) continue; const x = b.x + (b.w / 2 + 3) * b.c - (b.d / 2 + 2) * b.s, z = b.z + (b.w / 2 + 3) * b.s + (b.d / 2 + 2) * b.c, cool = temp(b.x, b.z, 4)[2] > .6, X = (x + R) / (2 * R) * S, Z = (z + R) / (2 * R) * S; lamp.pos.push(x, ground(x, z) + 7, z); lamp.col.push(...temp(b.x, b.z, 4).map(v => v * .8)); lamp.size.push(1.05); lamp.nx.push(-b.c, -b.s, .72); c.fillStyle = cool ? 'rgba(170,180,200,.10)' : 'rgba(255,150,64,.10)'; c.beginPath(); c.arc(X, Z, 7, 0, 7); c.fill(); c.beginPath(); c.arc(X, Z, 2.4, 0, 7); c.fill(); }
  const tex = new THREE.CanvasTexture(cv); tex.flipY = false; tex.anisotropy = 4; GLOW.value = tex;
  let carry = 0;
  for (let i = 0; i < a.length; i += 5) {
    const x0 = a[i] / 2, z0 = a[i + 1] / 2, dx = a[i + 2] / 2 - x0, dz = a[i + 3] / 2 - z0, k = a[i + 4], L = Math.hypot(dx, dz), nx = -dz / L, nz = dx / L, hw = 12 - k * 1.6, gap = 42 + k * 6, y0 = ground(x0, z0), y1 = ground(x0 + dx, z0 + dz);
    for (carry += L; carry > gap; carry -= gap) { const u = r(), s = r() < .5 ? -hw : hw; lamp.pos.push(x0 + dx * u + nx * s, y0 + (y1 - y0) * u + 9, z0 + dz * u + nz * s); lamp.col.push(...temp(x0, z0, k)); lamp.size.push(1.5); lamp.nx.push(nx * (s < 0 ? 1 : -1), nz * (s < 0 ? 1 : -1), 1); }
    const n = L / (34 + k * 22), cnt = (n | 0) + (r() < n % 1 ? 1 : 0);
    for (let q = 0; q < cnt; q++) { const f = r() < .5, o = -(2 + r() * hw * .6) * (f ? 1 : -1), X = f ? x0 : x0 + dx, Z = f ? z0 : z0 + dz, D = f ? 1 : -1; for (const hd of [0, 1]) { const b = hd ? 0 : -4.2; car.pos.push(X + nx * o + dx / L * D * b, (f ? y0 : y1) + 1, Z + nz * o + dz / L * D * b); car.to.push(dx * D, (y1 - y0) * D, dz * D, q / cnt + .01); car.col.push(...(hd ? [1, .95, .82] : [1, .06, .03])); car.size.push(hd ? 2.0 : 1.5); } }
  }
  lightPoints(scene, lamp); lightPoints(scene, car); streetFurniture(scene, lamp, car); return { lamps: lamp.size.length, cars: car.size.length / 2 };
}

// ---------- trees ----------
export class Trees {
  constructor(scene) { this.scene = scene; this.map = new Map();
    const blob = (r, x, y, z, s, lod = 1) => { const g = new THREE.IcosahedronGeometry(r, lod), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const n = 1 + .22 * Math.sin(p.getX(i) * 3.1 + s) * Math.cos(p.getZ(i) * 2.7 + p.getY(i) * 2 + s); p.setXYZ(i, p.getX(i) * n + x, p.getY(i) * n * .8 + y, p.getZ(i) * n + z); } const nn = g.attributes.normal; for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3(p.getX(i) - x, p.getY(i) - y + r * .35, p.getZ(i) - z).normalize(); nn.setXYZ(i, v.x, v.y, v.z); } g.deleteAttribute('uv'); return g; };
    const limb = (r0, r1, h, x, rz, ry) => { const g = new THREE.CylinderGeometry(r1, r0, h, 5).toNonIndexed().translate(0, h / 2, 0).rotateZ(rz).rotateY(ry).translate(0, x, 0); g.deleteAttribute('uv'); return g; };
    const tr = mergeGeometries([limb(.36, .24, 3, 0, .05, 0), limb(.2, .1, 3.2, 2.5, .75, .4), limb(.2, .1, 3.2, 2.4, .7, 2.5), limb(.18, .1, 3, 2.7, .6, 4.5)]);
    const tone = parts => { parts.forEach((g, i) => { const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let k = 0; k < n; k++) { const y = g.attributes.position.getY(k), s = i ? Math.max(.3, Math.min(1.35, .1 + (y - 3) * .22)) : 1; c.set(i ? [.075 * s, .125 * s, .038 * s] : [.13, .09, .06], k * 3); } g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }); return mergeGeometries(parts); };
    this.geo = tone([tr, blob(2.7, .2, 6.6, 0, 1), blob(2.3, 2.7, 5.3, .7, 2), blob(2.2, -2.3, 5.2, -1.3, 4), blob(2.1, -.6, 5.0, 2.6, 6), blob(2, 1, 5.1, -2.6, 8)]); const tl = new THREE.CylinderGeometry(.2, .34, 4.4, 3).toNonIndexed().translate(0, 2.2, 0); tl.deleteAttribute('uv'); this.lo = tone([tl, blob(3.1, .3, 6.2, -.4, 1, 0), blob(2.7, 2.2, 5.2, .8, 2, 0), blob(2.7, -1.9, 5.1, .3, 4, 0)]);  this.mat = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95, envMapIntensity: .5, side: THREE.DoubleSide }), (s) => { wpos(s); s.vertexShader = s.vertexShader.replace('vW = (modelMatrix * vec4(transformed, 1.)).xyz;', 'vW = transformed; vNt = normal; vFar = length(mvPosition.xyz);').replace('#include <common>', '#include <common>\nvarying vec3 vNt; varying float vFar; uniform float uTr;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvec3 to_ = (modelMatrix * instanceMatrix * vec4(0., 0., 0., 1.)).xyz; transformed *= 1. - smoothstep(uTr * .62, uTr * .95, distance(to_, cameraPosition));'); }, (s) => { s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW, vNt; varying float vFar; ${NOISE}`).replace('#include <color_fragment>', `#include <color_fragment>
      if (vColor.g > vColor.r) { float nr = 1. - smoothstep(120., 420., vFar); vec2 a = vec2(vW.x + vW.y * .6, vW.z - vW.y * .8); float cn = 1. - smoothstep(14., 60., vFar); float lf = mix(vn(a * 5.5) * .6 + vn(a * 13.) * .4, vn(a * 17.) * .55 + vn(a * 41.) * .45, cn), cl = vn(a * 1.6 + 5.); float edge = abs(dot(normalize(vNormal), normalize(vViewPosition))); if (nr > .02 && lf + cl * .35 < .62 - edge * 1.1 * mix(3., 1., nr)) discard; if (nr > .3 && lf < mix(.22, .30, cn)) discard; diffuseColor.rgb *= mix(1., .35 + 1.15 * lf + .25 * cl, .35 + .65 * nr); diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.5, 1.25, .7), smoothstep(.55, .8, cl) * .5); }`); }, { uTr: { get value() { return Q.tree; } } }); }
  update(p) {
    let one = false; const S = 375, n = Math.ceil(Q.tree / S); if (p.y < 2500) for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const I = Math.floor(p.x / S) + i, J = Math.floor(p.z / S) + j, k = I + ',' + J; if (!this.map.has(k)) this.map.set(k, { x: (I + .5) * S, z: (J + .5) * S, I, J }); } for (const c of this.map.values()) { const d = Math.hypot(c.x - p.x, c.z - p.z), on = d < Q.tree && p.y < 2500;
      if (on && !c.m && !c.none && !one) { one = true; const l = treesIn(c.I, c.J, 375); if (!l.length) { c.none = true; continue; } c.l = l; const n = l.length / 2, m = c.m = new THREE.InstancedMesh(this.geo, this.mat, n), M = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), col = new THREE.Color(); for (let i = 0; i < n; i++) { const x = c.l[i * 2], z = c.l[i * 2 + 1], s = .9 + ((x * 7.3 + z * 3.1) % 1 + 1) % 1 * 1.1; M.compose(new THREE.Vector3(x - c.x, ground(x, z), z - c.z), q.setFromAxisAngle(Y, x), new THREE.Vector3(s, s * 1.1, s)); m.setMatrixAt(i, M); m.setColorAt(i, col.setRGB(.8 + s * .25, .85 + s * .15, .7 + s * .1)); } m.position.set(c.x, 0, c.z); m.castShadow = m.receiveShadow = true; m.frustumCulled = true; m.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 230, 0), 330); this.scene.add(m); }
      if (c.m) { const ge = d < (c.m.geometry === this.geo ? 620 : 540) ? this.geo : this.lo; if (c.m.geometry !== ge) c.m.geometry = ge; c.m.visible = on; c.m.castShadow = d < 1200; if (d > Q.tree * 2.5) { this.scene.remove(c.m); c.m.dispose(); c.m = null; } } }
  }
}

// ---------- runways ----------
export function makeRunways(scene) {
  const L = { pos: [], col: [], size: [] }, add = (x, y, z, c, s) => { L.pos.push(x, y, z); L.col.push(...c); L.size.push(s); };
  for (const r of RUNWAYS) {
    const dx = r.b[0] - r.a[0], dz = r.b[1] - r.a[1], len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len, W = r.width + 15, n = Math.ceil(len / 30), P = [], uv = [], ix = [];
    for (let i = 0; i <= n; i++) for (let k = 0; k <= 4; k++) { const a = i / n * len, c = (k / 4 - .5) * W, x = r.a[0] + ux * a - uz * c, z = r.a[1] + uz * a + ux * c; P.push(x - r.a[0], ground(x, z) + .06, z - r.a[1]); uv.push(a, c); if (i && k) { const q = i * 5 + k; ix.push(q, q - 5, q - 1, q - 1, q - 5, q - 6); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix); g.computeVertexNormals(); if (g.attributes.normal.getY(0) < 0) { ix.reverse(); g.setIndex(ix); g.computeVertexNormals(); }
    const num = document.createElement('canvas'); num.width = 512; num.height = 256; const c = num.getContext('2d'); c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; r.names.forEach((t, i) => { c.save(); c.translate(128 + 256 * i, 128); c.scale(1, 1.0); c.font = 'bold 120px Arial'; c.fillText(t, 0, 0); c.restore(); });
    const tex = new THREE.CanvasTexture(num), len_ = len.toFixed(2), hw = (r.width / 2).toFixed(2);
    const fr = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; varying vec2 vR; uniform sampler2D uNum; uniform float uLen, uHW, uNight; float bx(float x, float a, float b, float w){ return smoothstep(a - w, a + w, x) * (1. - smoothstep(b - w, b + w, x)); } ${NOISE}`).replace('#include <map_fragment>', `
        float a = vR.x, c = vR.y, e = min(a, uLen - a), side = a < uLen * .5 ? 0. : 1., wa = fwidth(a) + .02, wc = fwidth(c) + .02, ac = abs(c); float LN = uLen;
        vec3 as = mix(vec3(.115,.115,.12), vec3(.17,.165,.155), fbm(vec2(a * .02, c * .25))) * (.86 + .28 * vn(vR * 5.)); { float cl = 1. - smoothstep(8., 70., length(vW - cameraPosition)); as *= 1. + cl * ((vn(vR * 46.) - .5) * .55 + (vn(vR * 17.) - .5) * .3); } as *= 1. - .25 * bx(fract(a / 60.) * 60., 0., .3, wa); as = mix(as, vec3(.2,.19,.17), smoothstep(uHW - 1., uHW + 1., ac) * .7);
        as *= 1. - .62 * exp(-pow((ac - 4.) / 4.5, 2.)) * bx(e, 180., 1150., 160.) * (.55 + .5 * vn(vec2(a * .012, c * 2.4)));
        float m = bx(fract(a / 50.) * 50., 0., 30., wa) * (1. - smoothstep(.45 - wc * .5, .45 + wc, ac)) * step(110., e);
        m = max(m, bx(ac, uHW - 1.6, uHW - .7, wc)); m = max(m, bx(e, 6., 48., wa) * bx(ac, 2., uHW - 4., wc) * bx(fract(ac / 3.6) * 3.6, .3, 2.1, wc));
        m = max(m, bx(e, 400., 460., wa) * bx(ac, 9., 17., wc)); for (int i = 0; i < 3; i++) { float s0 = 150. + float(i) * 125.; m = max(m, bx(e, s0, s0 + 22.5, wa) * bx(ac, 9., 9. + float(3 - i) * 3., wc) * bx(fract((ac - 9.) / 3.) * 3., .1, 1.9, wc)); }
        vec2 nu = vec2((side < .5 ? c : -c) / 20. + .5, (e - 58.) / 24.); if (nu.x > 0. && nu.x < 1. && nu.y > 0. && nu.y < 1.) m = max(m, texture2D(uNum, vec2(nu.x * .5 + side * .5, nu.y)).a);
        diffuseColor.rgb = mix(as, vec3(.78), m * (.7 + .25 * vn(vR * 2.)));`); };
    const mat = patch(new THREE.MeshStandardMaterial({ roughness: .82, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, envMapIntensity: .5 }), (s) => { wpos(s); s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vR;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvR = uv;'); }, fr, { uNum: { value: tex }, uLen: { value: len }, uHW: { value: r.width / 2 } });
    const m = new THREE.Mesh(g, mat); m.position.set(r.a[0], 0, r.a[1]); m.receiveShadow = true; m.renderOrder = 1; scene.add(m);
    const at = (a, c) => [r.a[0] + ux * a - uz * c, r.a[1] + uz * a + ux * c], hW = r.width / 2 + 1.5;
    for (let a = 0; a <= len; a += 60) for (const s of [-hW, hW]) { const [x, z] = at(a, s); add(x, ground(x, z) + .5, z, len - a < 600 ? [1, .75, .3] : [1, .95, .85], 1.7); }
    for (let a = 30; a < len; a += 30) { const [x, z] = at(a, 0); add(x, ground(x, z) + .2, z, [.9, .9, .85], .8); }
    for (let a = 60; a < 900; a += 30) for (const b of [a, len - a]) for (const s of [-10, -8.5, 8.5, 10]) { const [x, z] = at(b, s); add(x, ground(x, z) + .2, z, [.9, .9, .9], .8); }
    for (let c2 = -hW; c2 <= hW; c2 += 3) for (const e of [-1, len + 1]) { const [x, z] = at(e, c2); add(x, ground(x, z) + .5, z, [.1, 1, .35], 1.6); }
    for (let d = 30; d <= 900; d += 30) for (const e of [-d, len + d]) for (let c2 = -(d === 300 ? 15 : 2); c2 <= (d === 300 ? 15 : 2); c2 += 1.5) { const [x, z] = at(e, c2); add(x, ground(x, z) + 1.5, z, [1, .96, .86], 2); }
  }
  const pts = lightPoints(scene, { ...L, day: .12 });
  // PAPI: four lights each end; red/white by approach angle
  const papi = []; for (const r of RUNWAYS) for (const e of [0, 1]) { const A = e ? r.b : r.a, B = e ? r.a : r.b, l = Math.hypot(B[0] - A[0], B[1] - A[1]), ux = (B[0] - A[0]) / l, uz = (B[1] - A[1]) / l; for (let i = 0; i < 4; i++) { const c = -(r.width / 2 + 15 + i * 9), x = A[0] + ux * 400 - uz * c, z = A[1] + uz * 400 + ux * c; papi.push([x, ground(x, z) + .8, z, 3.5 - i * .33]); } }
  const pp = lightPoints(scene, { pos: papi.flatMap(p => p.slice(0, 3)), col: papi.flatMap(() => [1, 1, 1]), size: papi.map(() => 3.6), day: .9 }), col = pp.geometry.attributes.col;
  return { update(p) { papi.forEach((q, i) => { const a = Math.atan2(p.y - q[1], Math.hypot(p.x - q[0], p.z - q[2])) * 57.3; a > q[3] - .5 + .0 ? col.setXYZ(i, 1.4, 1.4, 1.3) : col.setXYZ(i, 1.6, .05, .03); }); col.needsUpdate = true; } };
}
