// Shared lighting state, haze, sky dome, clouds. The haze maths is injected into every material so the horizon always matches.
import * as THREE from 'three';
export const U = {
  uTime: { value: 0 }, uNight: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  hazeCol: { value: new THREE.Color() }, hazeSun: { value: new THREE.Color() }, hazeD: { value: 5e-5 }, hazeH: { value: 900 },
  uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSunCol: { value: new THREE.Color() }, uCloudLit: { value: new THREE.Color() }, uCloudDark: { value: new THREE.Color() },
};
export const HAZE = /*glsl*/`
uniform vec3 hazeCol, hazeSun, uSunDir; uniform float hazeD, hazeH;
vec3 applyHaze(vec3 c, vec3 rel){
  float dist = length(rel); vec3 dir = rel / max(dist, .001);
  float ky = rel.y / hazeH, f = abs(ky) < .001 ? 1. : (1. - exp(-clamp(ky, -20., 60.))) / clamp(ky, -20., 60.);
  float od = hazeD * exp(-max(cameraPosition.y - 220., 0.) / hazeH) * dist * f + dist * 2.2e-6;
  float s = max(dot(dir, uSunDir), 0.);
  return mix(c, hazeCol + hazeSun * (pow(s, 5.) * .45 + pow(s, 40.) * .5), 1. - exp(-od));
}`;
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n varying vec3 vFogRel;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\n vFogRel = transpose(mat3(viewMatrix)) * mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\n varying vec3 vFogRel;\n' + HAZE + '\n#endif';
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\n vec3 fc = gl_FragColor.rgb; if (!(fc.r < 1e4 && fc.g < 1e4 && fc.b < 1e4)) fc = vec3(0.); gl_FragColor.rgb = applyHaze(min(fc, vec3(24.)), vFogRel);\n#endif';
export const share = (s) => { for (const k in U) s.uniforms[k] = U[k]; };
THREE.Material.prototype.onBeforeCompile = share;

export const NOISE = /*glsl*/`
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, r = 0.; for(int i=0;i<5;i++){ r += a*vn(p); p = p*2.03 + 7.1; a *= .5; } return r; }`;

const C = (r, g, b) => new THREE.Color(r, g, b);
export const TIMES = {
  Day:   { az: 135, el: 42, sun: C(1, .93, .82), si: 5.4, hemi: .46, zen: C(.10, .24, .56), hor: C(.52, .66, .84), haze: C(.62, .66, .70), hs: C(.55, .48, .36), d: 5.2e-5, H: 1000, night: 0, exp: .78, lit: C(1.7, 1.66, 1.6), dark: C(.62, .68, .78) },
  Dusk:  { az: 255, el: 5, sun: C(1, .50, .20), si: 3.6, hemi: .32, zen: C(.07, .11, .28), hor: C(.80, .38, .20), haze: C(.50, .31, .23), hs: C(1.5, .62, .18), d: 7e-5, H: 900, night: .45, exp: .92, lit: C(1.7, .82, .45), dark: C(.26, .20, .26) },
  Night: { az: 200, el: 48, sun: C(.55, .68, 1), si: .5, hemi: .11, zen: C(.004, .007, .02), hor: C(.022, .02, .032), haze: C(.040, .027, .021), hs: C(.012, .015, .024), d: 4.2e-5, H: 700, night: 1, exp: 1.25, lit: C(.06, .06, .08), dark: C(.035, .026, .024) },
  Dawn:  { az: 112, el: 7, sun: C(1, .66, .40), si: 3.0, hemi: .36, zen: C(.10, .17, .38), hor: C(.85, .58, .42), haze: C(.58, .47, .41), hs: C(1.0, .60, .30), d: 9.5e-5, H: 550, night: .3, exp: .88, lit: C(1.5, 1.05, .78), dark: C(.36, .34, .42) },
};

export function makeSky(scene) {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms: { ...U },
    vertexShader: 'varying vec3 d; void main(){ d = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position * 100., 1.); gl_Position = p; }',
    fragmentShader: `varying vec3 d; uniform vec3 uZenith, uHorizon, uSunCol; uniform float uNight, uTime; ${HAZE} ${NOISE}
    void main(){ vec3 r = normalize(d); float y = max(r.y, 0.), s = max(dot(r, uSunDir), 0.);
      vec3 c = mix(uHorizon, uZenith, pow(y, .42));
      c += uSunCol * (pow(s, 8.) * .10 + pow(s, 90.) * .22) * (1. - uNight * .75);
      float day = step(uNight, .9);
      if (day > .5) c += uSunCol * smoothstep(.99994, .99998, s) * 60. ;
      else { // moon, stars
        float m = smoothstep(.99990, .99993, s); vec3 q = (r - uSunDir) * 160.; c = mix(c, vec3(1.5, 1.45, 1.3) * (.72 + .45 * fbm(q.xy * 2.2 + 3.)), m); c += vec3(.10,.12,.16) * pow(s, 700.);
        vec3 g = r * 190.; vec3 i = floor(g); float h = h21(i.xy + i.z * 17.3); float st = smoothstep(.9965, 1., h) * smoothstep(.5, .05, length(fract(g) - .5)); c += st * vec3(.9,.95,1.1) * (.7 + .3 * sin(uTime * 3. + h * 900.)) * smoothstep(.08, .5, r.y);
      }
      float ci = smoothstep(.48, .85, fbm(r.xz / (r.y + .12) * vec2(1.1, 2.6))) * smoothstep(.04, .35, r.y); c = mix(c, uHorizon * .6 + uSunCol * .5 * (1. - uNight), ci * .28 * (1. - step(.9, uNight)));
      gl_FragColor = vec4(applyHaze(c, r * 90000.), 1.); }`,
  }));
  sky.frustumCulled = false; sky.renderOrder = -10; scene.add(sky); return sky;
}

export function makeClouds(scene, count = 95) {
  const R = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })(), puffs = [];
  for (let i = 0; i < count; i++) {
    const cx = (R() - .5) * 64000, cz = (R() - .5) * 64000, cy = 2300 + R() * 700, sz = 260 + R() * 620, n = 14 + R() * 26 | 0;
    for (let k = 0; k < n; k++) { const a = R() * 6.28, d = Math.sqrt(R()) * sz, h = R() * (1 - d / sz) * sz * .6; puffs.push([cx + Math.cos(a) * d * 1.5, cy + h, cz + Math.sin(a) * d, sz * (.32 + R() * .4), h / (sz * .6), R()]); }
  }
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
  const A = new THREE.InstancedBufferAttribute(new Float32Array(puffs.length * 4), 4), B = new THREE.InstancedBufferAttribute(new Float32Array(puffs.length * 2), 2);
  g.setAttribute('a', A); g.setAttribute('b', B); g.instanceCount = puffs.length;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { ...U },
    vertexShader: 'attribute vec4 a; attribute vec2 b; varying vec2 p; varying vec3 rel; varying vec2 vb; void main(){ p = position.xy; vb = b; vec4 mv = viewMatrix * vec4(a.xyz, 1.); mv.xy += position.xy * a.w * vec2(1.25, .85); rel = transpose(mat3(viewMatrix)) * mv.xyz; gl_Position = projectionMatrix * mv; }',
    fragmentShader: `varying vec2 p; varying vec3 rel; varying vec2 vb; uniform vec3 uCloudLit, uCloudDark; ${HAZE} ${NOISE}
    void main(){ float r = length(p); if (r > 1.) discard; float n = fbm(p * 2.1 + vb.y * 91.); float al = smoothstep(1., .25, r + (n - .5) * 1.15) * .62;
      al *= smoothstep(60., 700., length(rel)); if (al < .004) discard;
      float l = clamp(vb.x * .75 + p.y * .35 + (n - .45) * .9 + .22, 0., 1.); vec3 c = mix(uCloudDark, uCloudLit, l); c += uCloudLit * pow(max(dot(normalize(rel), uSunDir), 0.), 12.) * .5 * (1. - al);
      gl_FragColor = vec4(applyHaze(c, rel), al); }`,
  }));
  m.frustumCulled = false; m.renderOrder = 5; scene.add(m);
  let last = -9;
  m.userData.update = (cam, t) => { // back-to-front sort, twice a second
    if (t - last < .5) return; last = t;
    for (const q of puffs) q.d = (q[0] - cam.x) ** 2 + (q[1] - cam.y) ** 2 + (q[2] - cam.z) ** 2;
    puffs.sort((x, y) => y.d - x.d); puffs.forEach((q, i) => { A.array.set(q.slice(0, 4), i * 4); B.array[i * 2] = q[4]; B.array[i * 2 + 1] = q[5]; }); A.needsUpdate = B.needsUpdate = true;
  };
  return m;
}
