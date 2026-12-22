// Su-57 flight dynamics. Body axes: +x right, +y up, -z forward. World: x east, y up, z south. SI units.
import { Vector3 as V3, Quaternion } from 'three';

export const CFG = {
  // public figures
  emptyMass: 18500, maxFuel: 10300, startFuel: 6500, wingArea: 78.8, span: 14.1,
  dryThrust: 88000 * 2, abThrust: 142000 * 2, gMax: 9, gMin: -3,
  // estimates: tune these for feel
  clAlpha: 3.3, alphaStall: 0.52, alphaLimit: 0.45, cd0: 0.0185, kInduced: 0.14,
  spool: 0.55, rollRate: 3.9, pitchTau: 0.26, rollTau: 0.24, yawTau: 0.35,
  tsfcDry: 2.1e-5, tsfcAb: 4.9e-5,
  gear: [ // contact point, spring N/m, damper
    { p: [0, -2.2, -5.7], k: 3.2e5, c: 4.5e4, steer: true },
    { p: [-2.5, -2.2, 1.0], k: 9.0e5, c: 1.1e5 },
    { p: [2.5, -2.2, 1.0], k: 9.0e5, c: 1.1e5 },
  ],
};
const G = 9.80665, clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function atmosphere(h) {
  h = clamp(h, -500, 25000);
  let T, p;
  if (h < 11000) { T = 288.15 - 0.0065 * h; p = 101325 * Math.pow(T / 288.15, 5.2559); }
  else { T = 216.65; p = 22632 * Math.exp(-(h - 11000) / 6341.6); }
  return { T, p, rho: p / (287.05 * T), a: Math.sqrt(1.4 * 287.05 * T) };
}

export function liftCoef(alpha, mach, flaps = 0) {
  const comp = mach < 0.9 ? 1 / Math.sqrt(1 - Math.min(mach, 0.75) ** 2 * 0.6) : mach < 1.2 ? 1.25 - (mach - 0.9) * 0.7 : 1.04 / Math.sqrt(1 + (mach - 1.2) * 1.3);
  const lin = CFG.clAlpha * comp * alpha + flaps * 0.35;
  const post = 1.05 * Math.sin(2 * alpha);                    // flat plate once separated
  const s = smooth(CFG.alphaStall - 0.09, CFG.alphaStall + 0.14, Math.abs(alpha));
  return lin * (1 - s) + post * s;
}
export function dragCoef(alpha, cl, mach, d = {}) {
  const wave = 0.025 * smooth(0.84, 1.05, mach) - 0.012 * smooth(1.2, 2.2, mach);
  const k = CFG.kInduced + 0.2 * smooth(0.9, 1.6, mach);
  const s = smooth(CFG.alphaStall - 0.12, CFG.alphaStall + 0.25, Math.abs(alpha));
  return CFG.cd0 + wave + (1 - s) * k * cl * cl + s * 1.9 * Math.sin(alpha) ** 2
    + (d.gear || 0) * 0.022 + (d.flaps || 0) * 0.02 + (d.brake || 0) * 0.055;
}
export function thrustAt(power, ab, rho, mach) {
  const lapse = Math.pow(rho / 1.225, 0.72), ram = 1 - 0.12 * Math.min(mach, 0.5) + 0.42 * Math.max(0, mach - 0.5) * (mach < 2 ? 1 : Math.max(0, 3 - mach));
  return (CFG.dryThrust * power * (0.06 + 0.94 * power) + (CFG.abThrust - CFG.dryThrust) * ab) * lapse * ram;
}

const v = new V3(), f = new V3(), t = new V3(), r = new V3(), pv = new V3(), n = new V3(), tmp = new V3(), qi = new Quaternion(), dq = new Quaternion();

export class Jet {
  constructor(ground = () => 0) { this.ground = ground; this.pos = new V3(); this.vel = new V3(); this.q = new Quaternion(); this.w = new V3(); this.reset({}); }
  reset({ pos = [0, 1000, 0], heading = 0, speed = 200, gear = 0, throttle = 0.6 }) {
    this.pos.set(...pos); this.q.setFromAxisAngle(new V3(0, 1, 0), -heading);
    this.vel.set(0, 0, -speed).applyQuaternion(this.q); this.w.set(0, 0, 0);
    this.in = { pitch: 0, roll: 0, yaw: 0, throttle, ab: false, brake: 0, wheel: 0, flaps: gear ? 1 : 0, gearDown: !!gear, limiter: true };
    Object.assign(this, { fuel: CFG.startFuel, power: throttle, ab: 0, gear, flaps: this.in.flaps, airbrake: 0, wind: this.wind || new V3(), alpha: 0, beta: 0, mach: 0, nz: 1, tas: speed, ias: speed, thrust: 0, wow: !!gear, touchdown: null, crashed: null, cl: 0, qbar: 0, time: 0 });
  }
  get mass() { return CFG.emptyMass + this.fuel; }
  step(dt) {
    if (this.crashed) return;
    const I = this.in; this.time += dt;
    const toward = (x, y, rate) => x + clamp(y - x, -rate * dt, rate * dt);
    // engines, fuel, actuators
    const dry = this.fuel > 0;
    this.power += ((dry ? 0.18 + 0.82 * I.throttle : 0) - this.power) * Math.min(1, dt * CFG.spool * 1.6);
    this.ab = toward(this.ab, dry && I.ab && this.power > 0.9 ? 1 : 0, 1.1);
    this.gear = toward(this.gear, I.gearDown ? 1 : 0, 0.21);
    this.flaps = toward(this.flaps, I.flaps, 0.38); this.airbrake = toward(this.airbrake, I.brake, 1.8);
    const atm = atmosphere(this.pos.y);
    // airflow in body axes
    qi.copy(this.q).invert();
    v.copy(this.vel).sub(this.wind).applyQuaternion(qi);
    const V = Math.max(v.length(), 0.01), fast = smooth(4, 18, V);
    this.tas = V; this.mach = V / atm.a; this.ias = V * Math.sqrt(atm.rho / 1.225);
    const alpha = this.alpha = Math.atan2(-v.y, -v.z) * fast, beta = this.beta = Math.asin(clamp(v.x / V, -1, 1)) * fast;
    const qbar = this.qbar = 0.5 * atm.rho * V * V, S = CFG.wingArea;
    const agl = this.pos.y - this.ground(this.pos.x, this.pos.z);
    const ge = 1 - 0.45 * Math.exp(-Math.max(0, agl) / (CFG.span * 0.35));       // ground effect on induced drag
    const cl = this.cl = liftCoef(alpha, this.mach, this.flaps);
    const cd0 = dragCoef(alpha, 0, this.mach, { gear: this.gear, flaps: this.flaps, brake: this.airbrake });
    const cd = cd0 + (dragCoef(alpha, cl, this.mach) - dragCoef(alpha, 0, this.mach)) * ge;
    this.thrust = thrustAt(this.power, this.ab, atm.rho, this.mach);
    this.fuel = Math.max(0, this.fuel - (this.thrust * (CFG.tsfcDry + (CFG.tsfcAb - CFG.tsfcDry) * this.ab)) * dt);
    // aerodynamic forces (body): lift perpendicular to the airflow, drag along it
    const ca = Math.cos(alpha), sa = Math.sin(alpha), L = qbar * S * cl, D = qbar * S * cd;
    f.set(-qbar * S * 0.95 * beta, L * ca + D * sa, D * ca - L * sa);
    this.nz = f.y / (this.mass * G);
    f.z -= this.thrust;
    // fly-by-wire: stick commands G / roll rate, limited by alpha and G
    const up = tmp.set(0, 1, 0).applyQuaternion(qi);
    const tvc = this.thrust / CFG.abThrust * 0.45, aero = clamp(qbar / 7000, 0, 1), auth = Math.min(1, aero + tvc);
    const Vr = Math.max(V, 95), s = I.pitch;
    let qc = (s > 0 ? s * (CFG.gMax - 1) : s * (1 - CFG.gMin)) * G / Vr;
    if (I.limiter) {
      qc = Math.min(qc, (CFG.alphaLimit - alpha) * 3.2 + G / Vr * (this.nz - up.y) * 0.9, (CFG.gMax - this.nz) * 0.25 + G / Vr * (CFG.gMax - 1));
      qc = Math.max(qc, (-0.2 - alpha) * 3.2 - 0.05);
      qc = clamp(qc, -0.5, 0.62);
    } else qc = clamp(s * 1.9, -1.0, 1.9) * (V < 170 ? 1 : 170 / V);
    const pc = -I.roll * CFG.rollRate * clamp(V / 210, 0.15, 1) * (1 - 0.6 * smooth(0.25, 0.6, Math.abs(alpha)));
    const rc = -I.yaw * 0.28 + clamp(-beta * 2.4, -0.6, 0.6) - up.x * G / Vr * fast;
    // angular acceleration = controls + weathervane when control authority runs out
    const acc = t.set((qc - this.w.x) / CFG.pitchTau * auth, (rc - this.w.y) / CFG.yawTau * auth, (pc - this.w.z) / CFG.rollTau * Math.min(1, aero + tvc * 0.5));
    if (this.wow) { acc.y *= 0.25; acc.z *= 0.3; if (s <= 0.02 && V < 90) acc.x *= 0.1; }
    acc.x -= (1 - auth) * alpha * 1.4 * aero * 4; acc.x = clamp(acc.x, -7, 7); acc.y = clamp(acc.y, -4, 4); acc.z = clamp(acc.z, -20, 20);
    // landing gear struts
    const m = this.mass, Ix = m * 15, Iy = m * 18, Iz = m * 5;
    let contact = false, sink = 0; this.comp ||= [0, 0, 0]; this.comp.fill(0);
    if (this.gear > 0.95 && agl < 12) for (const [gi, g] of CFG.gear.entries()) {
      r.set(...g.p).applyQuaternion(this.q); pv.copy(r).add(this.pos);
      const pen = this.ground(pv.x, pv.z) - pv.y; if (pen <= 0) continue;
      contact = true; this.comp[gi] = pen;
      pv.set(...g.p); n.copy(this.w).cross(pv).applyQuaternion(this.q).add(this.vel);  // contact point velocity, world
      sink = Math.max(sink, -n.y);
      const N = Math.max(0, g.k * pen - g.c * n.y);
      n.applyQuaternion(qi);                                                          // body axes
      const st = g.steer ? -I.yaw * 0.7 * clamp(1 - V / 60, 0.04, 1) : 0, cs = Math.cos(st), ss = Math.sin(st);
      const vlong = -n.z * cs - n.x * ss, vlat = n.x * cs - n.z * ss;
      const lat = -clamp(vlat * 0.9, -0.8, 0.8) * N, roll = -clamp(vlong * 2, -1, 1) * N * (0.018 + (g.steer ? 0 : 0.5 * I.wheel));
      const F = n.set(lat * cs - roll * ss, 0, -lat * ss - roll * cs); F.y = N * up.y; F.x += N * up.x; F.z += N * up.z;
      f.add(F); pv.cross(F); acc.x += pv.x / Ix; acc.y += pv.y / Iy; acc.z += pv.z / Iz;
    }
    if (contact && !this.wow && this.time > 1) this.touchdown = { sink, speed: this.ias };
    this.wow = contact;
    if (contact && sink > 7.5) this.crashed = 'Gear collapsed: touchdown was too hard';
    // integrate (semi-implicit Euler)
    f.applyQuaternion(this.q).multiplyScalar(1 / m); f.y -= G;
    this.vel.addScaledVector(f, dt); this.pos.addScaledVector(this.vel, dt);
    this.w.addScaledVector(acc, dt);
    const wl = this.w.length();
    if (wl > 1e-7) this.q.multiply(dq.setFromAxisAngle(tmp.copy(this.w).divideScalar(wl), wl * dt)).normalize();
    this.scrape = Math.max(0, (this.scrape || 0) - dt * 4);
    if (!this.crashed) for (const p of HULL) {
      r.set(...p).applyQuaternion(this.q).add(this.pos);
      const pen = this.ground(r.x, r.z) + 0.05 - r.y; if (pen <= 0) continue;
      const gs = (this.ground(r.x + this.vel.x * .05, r.z + this.vel.z * .05) - this.ground(r.x, r.z)) / .05;   // terrain rise rate along track
      if (gs - this.vel.y < 7 && tmp.set(0, 1, 0).applyQuaternion(this.q).y > 0.8) { this.pos.y += pen; this.vel.y = Math.max(this.vel.y, gs + 0.6); this.vel.x *= 1 - .05 * dt; this.vel.z *= 1 - .05 * dt; if (p[2] < 0) this.w.x = Math.max(this.w.x, .05); this.scrape = 1; }  // shallow skim: sparks, not a crash
      else { this.crashed = 'You hit the ground'; break; }
     
    }
  }
}
const HULL = [[0, -0.3, -11], [0, -1.15, 0], [-7, 0, 3], [7, 0, 3], [0, -0.6, 7.2], [0, 1.6, -5]];
