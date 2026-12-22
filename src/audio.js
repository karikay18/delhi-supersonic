// All sound is synthesised with Web Audio: no sample files.
export class Sound {
  start() {
    if (this.c) { this.c.resume(); return; } const c = this.c = new AudioContext(), out = this.out = c.createGain(), lim = c.createDynamicsCompressor(); lim.threshold.value = -14; lim.ratio.value = 6; out.gain.value = .8; out.connect(lim).connect(c.destination);
    const N = c.sampleRate * 4, w = this.white = c.createBuffer(1, N, c.sampleRate), b = this.brown = c.createBuffer(1, N, c.sampleRate), W = w.getChannelData(0), B = b.getChannelData(0); let l = 0; for (let i = 0; i < N; i++) { W[i] = Math.random() * 2 - 1; l = (l + .02 * W[i]) / 1.02; B[i] = l * 3.4; } for (let i = 0; i < 4000; i++) { const k = i / 4000; B[N - 4000 + i] = B[N - 4000 + i] * (1 - k) + B[i] * k; }
    this.bus = c.createGain(); this.mix = c.createBiquadFilter(); this.mix.type = 'lowpass'; this.mix.frequency.value = 18000; this.bus.connect(this.mix).connect(out);
    const n = (buf, type, f, q = .7, to = this.bus) => { const s = c.createBufferSource(), F = c.createBiquadFilter(), g = c.createGain(); s.buffer = buf; s.loop = true; s.loopStart = 0; F.type = type; F.frequency.value = f; F.Q.value = q; g.gain.value = 0; s.connect(F).connect(g).connect(to); s.start(0, Math.random() * 3); return { s, F, g: g.gain }; };
    this.rumble = n(b, 'lowpass', 140); this.roar = n(w, 'bandpass', 420, .5); this.hiss = n(w, 'bandpass', 2600, .5); this.wind = n(w, 'bandpass', 800, .4); this.roll = n(b, 'lowpass', 90);
    // afterburner crackle: distorted low noise
    const sh = c.createWaveShaper(), cv = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; cv[i] = Math.sign(x) * Math.pow(Math.abs(x), .45); } sh.curve = cv; const ag = c.createGain(); ag.gain.value = 0; const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 750; sh.connect(lp).connect(ag).connect(this.bus); this.ab = n(b, 'highpass', 32, .7, sh); this.ab.g.value = .8; this.abg = ag.gain;
    this.wh = [1, 1.013, 2.02].map((k, i) => { const o = c.createOscillator(), g = c.createGain(); o.type = i < 2 ? 'sawtooth' : 'sine'; const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 6; g.gain.value = 0; o.connect(f).connect(g).connect(this.bus); o.start(); return { o, f, g: g.gain, k }; });
    const wo = c.createOscillator(); wo.type = 'square'; wo.frequency.value = 780; this.warn = c.createGain(); this.warn.gain.value = 0; const wf = c.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 2400; wo.connect(wf).connect(this.warn).connect(out); wo.start();
  }
  set(p, v, t = .08) { p.setTargetAtTime(v, this.c.currentTime, t); }
  // gain: distance loss; dop: doppler ratio; rear: 0 in front .. 1 behind the jet; inside: cockpit
  update({ power, ab, ias, mach, gain, dop, rear, inside, roll, warn, muted }) {
    if (!this.c) return; const S = this.set.bind(this), P = power, k = gain;
    S(this.out.gain, muted ? 0 : .8, .05); S(this.mix.frequency, inside ? 950 : 1800 + 16000 * Math.min(1, k * 1.5), .15); const q = inside ? .62 : 1;
    S(this.rumble.g, k * q * (.16 + P * .75 + ab * .5)); S(this.rumble.F.frequency, (90 + P * 170) * dop); S(this.roar.g, k * q * P * P * (.12 + rear * .28)); S(this.roar.F.frequency, (260 + P * 420) * dop); S(this.hiss.g, k * q * P * .07 * (1.3 - rear));
    S(this.abg, k * q * ab * (.3 + rear * .45), .12);
    const f = (520 + P * 1750) * dop; this.wh.forEach((w, i) => { S(w.o.frequency, f * w.k); S(w.f.frequency, f * w.k); S(w.g, k * (i < 2 ? .035 : .02) * (.35 + P) * (1.25 - rear * .9) * (inside ? 1.5 : 1)); });
    S(this.wind.g, (inside ? .55 : k * .35) * Math.min(1, (ias / 330) ** 2) * (mach > 1.02 && !inside ? .2 : 1)); S(this.wind.F.frequency, 350 + ias * 3.2); S(this.roll.g, roll * 1.6 * k);
    const t = this.c.currentTime; S(this.warn.gain, warn === 2 ? (t % .3 < .18 ? .09 : 0) : warn === 1 ? (t % .7 < .3 ? .05 : 0) : 0, .008);
  }
  hit(buf, f0, f1, dur, vol, type = 'lowpass', q = .8) { if (!this.c) return; const c = this.c, t = c.currentTime, s = c.createBufferSource(), F = c.createBiquadFilter(), g = c.createGain(); s.buffer = this[buf]; F.type = type; F.Q.value = q; F.frequency.setValueAtTime(f0, t); F.frequency.exponentialRampToValueAtTime(f1, t + dur); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .006); g.gain.exponentialRampToValueAtTime(.0008, t + dur); s.connect(F).connect(g).connect(this.out); s.start(t, Math.random() * 2, dur); }
  boom(v = 1) { this.hit('brown', 420, 40, 1.3, 2.6 * v); this.hit('white', 1800, 90, .5, .8 * v); setTimeout(() => { this.hit('brown', 380, 34, 2.4, 2.4 * v); }, 130); }
  explode() { this.hit('white', 3000, 60, 2.2, 1.3); this.hit('brown', 260, 28, 3.6, 3.2); }
  clunk() { this.hit('brown', 600, 80, .3, .9); this.hit('white', 900, 300, .12, .15, 'bandpass', 4); }
  hydraulic() { this.hit('white', 700, 1500, 1.8, .06, 'bandpass', 9); }
  chirp() { this.hit('white', 2600, 1300, .35, .32, 'bandpass', 7); this.hit('brown', 200, 60, .4, .9); }
  ding(f = 880) { if (!this.c) return; const c = this.c, t = c.currentTime; [f, f * 1.5].forEach((x, i) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = x; g.gain.setValueAtTime(.12, t + i * .09); g.gain.exponentialRampToValueAtTime(.0005, t + .7 + i * .09); o.connect(g).connect(this.out); o.start(t + i * .09); o.stop(t + 1); }); }
  say(text, atc) { if (!this.c || !window.speechSynthesis || this.muted) return; if (speechSynthesis.speaking && !atc) return; const u = new SpeechSynthesisUtterance(text), v = speechSynthesis.getVoices(); u.voice = (atc ? v.find(x => x.lang === 'en-IN') : v.find(x => /Samantha|female/i.test(x.name))) || null; u.rate = atc ? 1.12 : 1.15; u.pitch = atc ? .9 : 1.1; u.volume = .75; if (atc) this.hit('white', 1800, 1700, .18, .1, 'bandpass', 2); speechSynthesis.speak(u); }
}
