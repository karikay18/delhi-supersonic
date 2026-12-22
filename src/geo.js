// Local metric frame centred on Delhi: x east, y up (metres above sea level), z south. Keep constants in sync with tools/bake.py
export const LAT0 = 28.585, LON0 = 77.17, MX = 97826, MZ = 110829;
export const toXZ = (lat, lon) => [(lon - LON0) * MX, -(lat - LAT0) * MZ];
export const toLL = (x, z) => [LAT0 - z / MZ, LON0 + x / MX];
export const lonOf = (tx, z) => tx / 2 ** z * 360 - 180;
export const latOf = (ty, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / 2 ** z))) * 180 / Math.PI;
export const txOf = (lon, z) => (lon + 180) / 360 * 2 ** z;
export const tyOf = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
// Runways laid out from published length, width and heading around the airport reference point
const rw = (lat, lon, len, hdg, width, na, nb) => { const [x, z] = toXZ(lat, lon), h = hdg * Math.PI / 180, dx = Math.sin(h) * len / 2, dz = -Math.cos(h) * len / 2; return { a: [x - dx, z - dz], b: [x + dx, z + dz], width, names: [na, nb] }; };
export const RUNWAYS = [rw(28.5425, 77.0875, 4430, 104, 60, '11R', '29L'), rw(28.5455, 77.0900, 4400, 104, 46, '11L', '29R'), rw(28.5629, 77.1037, 3810, 104, 46, '10', '28'), rw(28.5702, 77.1025, 2810, 91, 46, '09', '27')];
const GS = 40, W = 2001, HALF = GS * (W - 1) / 2;
let H = new Float32Array(W * W);
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export function ground(x, z) {
  const fx = Math.min(W - 1.001, Math.max(0, (x + HALF) / GS)), fy = Math.min(W - 1.001, Math.max(0, (z + HALF) / GS)), i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, k = j * W + i;
  return (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) + (H[k + W] * (1 - u) + H[k + W + 1] * u) * v;
}
export const hash = (x, y = 0) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
export const noise = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j; u *= u * (3 - 2 * u); v *= v * (3 - 2 * v); return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v; };
export const segDist = (x, z, L) => { let m = 1e9; for (let i = 1; i < L.length; i++) { const [ax, az] = L[i - 1], dx = L[i][0] - ax, dz = L[i][1] - az, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz))); m = Math.min(m, Math.hypot(x - ax - dx * t, z - az - dz * t)); } return m; };
const LL = (a) => a.map(p => toXZ(...p));
export const YAMUNA = LL([[28.90, 77.20], [28.80, 77.215], [28.745, 77.222], [28.712, 77.234], [28.690, 77.231], [28.668, 77.241], [28.648, 77.256], [28.628, 77.257], [28.608, 77.266], [28.590, 77.276], [28.572, 77.288], [28.556, 77.305], [28.538, 77.318], [28.505, 77.338], [28.44, 77.36], [28.30, 77.42]]);
export const RIDGE = LL([[28.648, 77.176], [28.625, 77.172], [28.600, 77.168], [28.580, 77.162]]), SRIDGE = LL([[28.548, 77.168], [28.530, 77.172], [28.505, 77.176], [28.475, 77.205], [28.44, 77.235], [28.38, 77.24]]), NRIDGE = LL([[28.700, 77.213], [28.672, 77.214]]);
export function loadTerrain() { // the Delhi plain, the Aravalli ridge and the Yamuna floodplain
  const base = (x, z) => { const g = (d, w) => Math.exp(-(d * d) / (w * w)), y = segDist(x, z, YAMUNA); return 216 - 9 * g(y, 1700) + 26 * g(segDist(x, z, RIDGE), 1100) * (.6 + .7 * noise(x / 420, z / 420)) + 44 * g(segDist(x, z, SRIDGE), 1700) * (.5 + .8 * noise(x / 520, z / 520)) + 20 * g(segDist(x, z, NRIDGE), 450) + 5 * noise(x / 1900, z / 1900) + 1.6 * noise(x / 330, z / 330) + Math.max(0, z) * .0007; };
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) H[j * W + i] = base(i * GS - HALF, j * GS - HALF);
  const ends = RUNWAYS.map(r => [226, 224]), near = [Math.round((toXZ(28.556, 77.095)[0] + HALF) / GS), Math.round((toXZ(28.556, 77.095)[1] + HALF) / GS)];
  for (let j = near[1] - 95; j < near[1] + 95; j++) for (let i = near[0] - 110; i < near[0] + 110; i++) {
    const x = i * GS - HALF, z = j * GS - HALF;
    let p = 1, s = 0, sw = 0;
    RUNWAYS.forEach((r, n) => {
      const dx = r.b[0] - r.a[0], dz = r.b[1] - r.a[1], L2 = dx * dx + dz * dz, t = Math.min(1, Math.max(0, ((x - r.a[0]) * dx + (z - r.a[1]) * dz) / L2));
      const d = Math.hypot(x - r.a[0] - dx * t, z - r.a[1] - dz * t), w = 1 - sm(90, 480, d); p *= 1 - w; s += w * (ends[n][0] + (ends[n][1] - ends[n][0]) * t); sw += w;
    });
    if (sw) H[j * W + i] = (H[j * W + i] * p + s) / (p + sw);
  }
}
