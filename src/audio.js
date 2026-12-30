import { state } from './state.js';
import { getEffectiveEnginePower } from './ship.js';

/* ---------- AUDIO ENGINE (WEB AUDIO API, USER-TRIGGERED) ---------- */
const AudioEngine = {
  ctx: null,
  enabled: true,
  master: null,
  boosterSrc: null,
  boosterFilter: null,
  boosterGain: null,
  rumbleOsc: null,
  rumbleGain: null,
  retroSrc: null,
  retroFilter: null,
  retroGain: null,
  alarmTimer: 0,

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.28;
    this.master.connect(this.ctx.destination);

    // Build warm brown/pink-weighted looping noise buffer for boosters & retro jets
    const sampleRate = this.ctx.sampleRate;
    const len = Math.floor(sampleRate * 2.5);
    const noiseBuf = this.ctx.createBuffer(1, len, sampleRate);
    const data = noiseBuf.getChannelData(0);
    let lastOut = 0.0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.045 * white) / 1.045;
      data[i] = lastOut * 2.8 + white * 0.14;
    }

    // Main aft booster path (warm lowpass-filtered noise)
    this.boosterSrc = this.ctx.createBufferSource();
    this.boosterSrc.buffer = noiseBuf;
    this.boosterSrc.loop = true;
    this.boosterFilter = this.ctx.createBiquadFilter();
    this.boosterFilter.type = 'lowpass';
    this.boosterFilter.frequency.value = 160;
    this.boosterFilter.Q.value = 0.7;
    this.boosterGain = this.ctx.createGain();
    this.boosterGain.gain.value = 0.0;
    this.boosterSrc.connect(this.boosterFilter);
    this.boosterFilter.connect(this.boosterGain);
    this.boosterGain.connect(this.master);
    this.boosterSrc.start();

    // Subtle low rumble undertone (strictly gated by active forward thrust)
    this.rumbleOsc = this.ctx.createOscillator();
    this.rumbleOsc.type = 'sine';
    this.rumbleOsc.frequency.value = 44;
    this.rumbleGain = this.ctx.createGain();
    this.rumbleGain.gain.value = 0.0;
    this.rumbleOsc.connect(this.rumbleGain);
    this.rumbleGain.connect(this.master);
    this.rumbleOsc.start();

    // Bow retro-braking thruster path (lighter, airier bandpass hiss)
    this.retroSrc = this.ctx.createBufferSource();
    this.retroSrc.buffer = noiseBuf;
    this.retroSrc.loop = true;
    this.retroFilter = this.ctx.createBiquadFilter();
    this.retroFilter.type = 'bandpass';
    this.retroFilter.frequency.value = 1050;
    this.retroFilter.Q.value = 0.9;
    this.retroGain = this.ctx.createGain();
    this.retroGain.gain.value = 0.0;
    this.retroSrc.connect(this.retroFilter);
    this.retroFilter.connect(this.retroGain);
    this.retroGain.connect(this.master);
    this.retroSrc.start(0, 0.7);
  },

  silenceBoosters(tau = 0.08) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.boosterGain) this.boosterGain.gain.setTargetAtTime(0.0, now, tau);
    if (this.rumbleGain) this.rumbleGain.gain.setTargetAtTime(0.0, now, tau);
    if (this.retroGain) this.retroGain.gain.setTargetAtTime(0.0, now, tau);
  },

  unlock() {
    if (!this.enabled) return false;
    this.init();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  },

  toggle() {
    this.init();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.enabled = !this.enabled;
    if (!this.enabled) {
      this.silenceBoosters(0.05);
    } else {
      this.playChime([392, 523.25], 0.14, 0.09);
      if (state) {
        this.updateBooster(
          Number(state.throttle) || 0,
          getEffectiveEnginePower(),
          Number(state.velocity) || 0,
          state.mode === 'playing'
        );
      }
    }
    return this.enabled;
  },

  updateBooster(throttlePct, effEng, velocity, isPlaying) {
    if (!this.ctx || !this.enabled || !this.boosterGain) return;
    if (!isPlaying || effEng <= 0 || throttlePct === 0) {
      this.silenceBoosters(0.09);
      return;
    }
    const now = this.ctx.currentTime;
    const engWeight = 0.45 + 0.55 * (Math.min(effEng, 3) / 3);
    if (throttlePct > 0) {
      const tFrac = Math.min(1, throttlePct / 100);
      const intensity = tFrac * engWeight;
      this.boosterGain.gain.setTargetAtTime(intensity * 0.40, now, 0.085);
      this.boosterFilter.frequency.setTargetAtTime(160 + intensity * 440, now, 0.09);
      this.rumbleGain.gain.setTargetAtTime(intensity * 0.11, now, 0.085);
      this.rumbleOsc.frequency.setTargetAtTime(42 + intensity * 26, now, 0.1);
      this.retroGain.gain.setTargetAtTime(0.0, now, 0.07);
    } else if (velocity > 0.001) {
      const tFrac = Math.min(1, Math.abs(throttlePct) / 100);
      const intensity = tFrac * engWeight;
      this.boosterGain.gain.setTargetAtTime(0.0, now, 0.07);
      this.rumbleGain.gain.setTargetAtTime(0.0, now, 0.07);
      this.retroGain.gain.setTargetAtTime(intensity * 0.24, now, 0.08);
      this.retroFilter.frequency.setTargetAtTime(900 + intensity * 650, now, 0.09);
    } else {
      this.silenceBoosters(0.08);
    }
  },

  playTone(freq, duration = 0.12, type = 'sine', vol = 0.18, slideTo = null) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  },

  playChime(notes, vol = 0.16, step = 0.08) {
    if (!this.ctx || !this.enabled || !Array.isArray(notes) || notes.length === 0) return;
    notes.forEach((f, i) => {
      setTimeout(() => this.playTone(f, 0.28, 'sine', vol), i * step * 1000);
    });
  },

  // Distinct calm resonant sonar sweep when Sensors detect the dense asteroid ring around Kestrel
  playBeltProximityCue() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const makePulse = (t0, f0, f1, dur, peak) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + dur);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(peak, t0 + 0.045);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(this.master || this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    };
    makePulse(now, 310, 245, 0.42, 0.12);
    makePulse(now + 0.22, 465, 390, 0.48, 0.09);
  },

  playClick() {
    this.playTone(460, 0.045, 'triangle', 0.1, 340);
  },

  playAlarm() {
    this.playTone(540, 0.12, 'sawtooth', 0.075, 420);
    setTimeout(() => this.playTone(420, 0.14, 'sawtooth', 0.07, 360), 140);
  },

  // Subtle cloth rustle + holster slide when drawing a sidearm (no bloopy oscillator tone!)
  playBlasterDraw(vol = 0.09) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const dur = 0.16;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    // Soft smoothed noise (feels like fabric/leather rubbing instead of static hiss)
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.sin(t * Math.PI) * (0.7 + 0.3 * (1 - t));
      const raw = Math.random() * 2 - 1;
      prev = prev * 0.55 + raw * 0.45;
      data[i] = prev * env;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(620, now);
    bp.frequency.exponentialRampToValueAtTime(1650, now + dur * 0.85);
    bp.Q.setValueAtTime(1.3, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(now);
    src.stop(now + dur);
  },

  // Soft airy gas-hiss burst for Shift+WASD RCS nudge thrusters
  playRcsHiss(vol = 0.042) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const dur = 0.14;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.sin((i / len) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2400, now);
    hp.Q.setValueAtTime(0.85, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.master);
    src.start(now);
    src.stop(now + dur);
  },

  // Subtle soft chime/drop when engines settle cleanly into target cruise speed
  playCruiseLock() {
    if (!this.ctx || !this.enabled) return;
    this.playTone(195, 0.11, 'sine', 0.036, 152);
  },

  // Snappy sci-fi sidearm pew for the player Pulse Blaster
  playBlaster() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const pitchJitter = 0.94 + Math.random() * 0.12;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc2.type = 'sine';
    osc.frequency.setValueAtTime(980 * pitchJitter, now);
    osc.frequency.exponentialRampToValueAtTime(195 * pitchJitter, now + 0.095);
    osc2.frequency.setValueAtTime(1420 * pitchJitter, now);
    osc2.frequency.exponentialRampToValueAtTime(320 * pitchJitter, now + 0.065);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
    osc.connect(g);
    osc2.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.11);
    osc2.stop(now + 0.11);
  },

  // Distinct urgent bridge red-alert klaxon for system emergency faults (SURGE / OFFLINE / STALL / GLITCH)
  playSystemEmergencyAlarm() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const pulses = [
      { offset: 0.00, f0: 820, f1: 560, dur: 0.16, peak: 0.15 },
      { offset: 0.21, f0: 785, f1: 525, dur: 0.16, peak: 0.145 },
      { offset: 0.42, f0: 750, f1: 490, dur: 0.20, peak: 0.14 }
    ];
    for (const p of pulses) {
      const t0 = now + p.offset;
      const oscSaw = this.ctx.createOscillator();
      const oscSq = this.ctx.createOscillator();
      oscSaw.type = 'sawtooth';
      oscSq.type = 'square';
      oscSaw.frequency.setValueAtTime(p.f0, t0);
      oscSaw.frequency.exponentialRampToValueAtTime(p.f1, t0 + p.dur);
      oscSq.frequency.setValueAtTime(p.f0 * 0.5, t0);
      oscSq.frequency.exponentialRampToValueAtTime(p.f1 * 0.5, t0 + p.dur);

      const sawGain = this.ctx.createGain();
      sawGain.gain.value = 0.68;
      const sqGain = this.ctx.createGain();
      sqGain.gain.value = 0.32;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(p.f0 * 1.15, t0);
      bp.frequency.exponentialRampToValueAtTime(p.f1 * 1.05, t0 + p.dur);
      bp.Q.value = 1.6;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1650, t0);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(p.peak, t0 + 0.015);
      g.gain.setValueAtTime(p.peak * 0.88, t0 + p.dur * 0.7);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + p.dur);

      oscSaw.connect(sawGain);
      oscSq.connect(sqGain);
      sawGain.connect(bp);
      sqGain.connect(bp);
      bp.connect(lp);
      lp.connect(g);
      g.connect(this.master);

      oscSaw.start(t0);
      oscSq.start(t0);
      oscSaw.stop(t0 + p.dur + 0.02);
      oscSq.stop(t0 + p.dur + 0.02);
    }
  },

  // Gentle low-urgency radar blip for 1-pip Proximity mode
  playProximityPing() {
    this.playTone(520, 0.085, 'sine', 0.032, 460);
  },

  playImpact() {
    if (!this.ctx || !this.enabled) return;
    this.playTone(115, 0.35, 'sawtooth', 0.28, 34);
    const len = Math.floor(this.ctx.sampleRate * 0.22);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const src = this.ctx.createBufferSource();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();
    filter.type = 'lowpass';
    filter.frequency.value = 600;
    g.gain.value = 0.24;
    src.buffer = buf;
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start();
  },

  playLaser(pips = 1, heatFrac = 0) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const pScale = 0.85 + Math.max(1, Math.min(3, pips)) * 0.14;
    // 1) Crisp filtered plasma crack (sawtooth sweep through resonant lowpass)
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    const baseF = (pips === 1 ? 520 : pips === 2 ? 610 : 720) + heatFrac * 150;
    osc.frequency.setValueAtTime(baseF, now);
    osc.frequency.exponentialRampToValueAtTime(92 + heatFrac * 35, now + 0.15);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2600 + pips * 600, now);
    lp.frequency.exponentialRampToValueAtTime(420, now + 0.16);
    lp.Q.setValueAtTime(1.8, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.115 * pScale, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    osc.connect(lp); lp.connect(gain); gain.connect(this.master);
    osc.start(now); osc.stop(now + 0.18);
    // 2) Punchy sub-bass thump for real cannon weight
    const sub = this.ctx.createOscillator();
    const sg = this.ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(140 + pips * 16, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(0.15 * pScale, now + 0.004);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    sub.connect(sg); sg.connect(this.master);
    sub.start(now); sub.stop(now + 0.16);
    // 3) Tight muzzle-crack noise burst
    const nLen = Math.floor(this.ctx.sampleRate * 0.075);
    const buf = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < nLen; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nLen, 2.2);
    const ns = this.ctx.createBufferSource();
    ns.buffer = buf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1600, now);
    bp.Q.setValueAtTime(0.9, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.095 * pScale, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    ns.connect(bp); bp.connect(ng); ng.connect(this.master);
    ns.start(now); ns.stop(now + 0.08);
  },

  // Heavy deep-bass rail cannon boom for Oakhaven's armored dome defense turret!
  playStationCannon() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    // Deep sub-kick
    const sub = this.ctx.createOscillator();
    const sg = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(98, now);
    sub.frequency.exponentialRampToValueAtTime(26, now + 0.28);
    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(0.24, now + 0.008);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    sub.connect(sg); sg.connect(this.master);
    sub.start(now); sub.stop(now + 0.32);
    // Gritty metallic cannon bark
    const bark = this.ctx.createOscillator();
    const blp = this.ctx.createBiquadFilter();
    const bg = this.ctx.createGain();
    bark.type = 'sawtooth';
    bark.frequency.setValueAtTime(230, now);
    bark.frequency.exponentialRampToValueAtTime(52, now + 0.24);
    blp.type = 'lowpass';
    blp.frequency.setValueAtTime(1500, now);
    blp.frequency.exponentialRampToValueAtTime(240, now + 0.26);
    bg.gain.setValueAtTime(0.001, now);
    bg.gain.linearRampToValueAtTime(0.14, now + 0.006);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    bark.connect(blp); blp.connect(bg); bg.connect(this.master);
    bark.start(now); bark.stop(now + 0.27);
    // Filtered blast noise punch
    const dur = 0.22;
    const nLen = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < nLen; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nLen, 1.8);
    const ns = this.ctx.createBufferSource();
    ns.buffer = buf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1350, now);
    lp.frequency.exponentialRampToValueAtTime(280, now + dur);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.13, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    ns.connect(lp); lp.connect(ng); ng.connect(this.master);
    ns.start(now); ns.stop(now + dur);
  },

  playOverheat() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const dur = 0.52;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 1.4);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(1400, now);
    flt.frequency.exponentialRampToValueAtTime(420, now + dur);
    flt.Q.value = 2.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.master);
    src.start();
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.28);
    og.gain.setValueAtTime(0.08, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    osc.connect(og);
    og.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.31);
  },

  playCoolReady() {
    if (!this.ctx || !this.enabled) return;
    this.playChime([523.25, 659.25], 0.09, 0.045);
  },

  playAsteroidCrack() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(175 + Math.random() * 45, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.16);
  },

      lastFizzleAt: 0,
  playShieldFizzle(size = 2, bleedThrough = false) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    if (now - this.lastFizzleAt < 0.09) return;
    this.lastFizzleAt = now;
    const dur = size === 1 ? 0.19 : size === 2 ? 0.30 : size === 3 ? 0.42 : 0.56;
    const startFreq = size === 1 ? 2500 : size === 2 ? 1850 : size === 3 ? 1350 : 980;
    const endFreq = size === 1 ? 560 : size === 2 ? 360 : size === 3 ? 230 : 165;
    const peakGain = size === 1 ? 0.16 : size === 2 ? 0.22 : size === 3 ? 0.28 : 0.34;

    const sampleCount = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, sampleCount, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0;
    for (let i = 0; i < sampleCount; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.7 * b0 + 0.3 * w;
      b1 = 0.4 * b1 + 0.6 * w;
      const crackle = Math.random() < 0.03 ? (Math.random() * 0.65 + 0.35) : 1.0;
      const env = Math.pow(1 - i / sampleCount, 1.35);
      data[i] = (b0 * 0.5 + b1 * 0.5) * crackle * env;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.4, now);
    bp.frequency.setValueAtTime(startFreq, now);
    bp.frequency.exponentialRampToValueAtTime(endFreq, now + dur);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(startFreq * 1.35, now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peakGain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(bp);
    bp.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start(now);

    // Subtle low thump underneath on partial shield bleed-through
    if (bleedThrough) {
      this.playTone(112, 0.22, 'sine', 0.16, 46);
    }
  },

  playShipExplosion() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;

    // Deep descending sub-thump
    this.playTone(125, 1.15, 'triangle', 0.34, 26);
    this.playTone(88, 0.95, 'sine', 0.28, 22);

    // Filtered noise main blast
    const makeNoiseBurst = (startOffset, dur, startFreq, endFreq, vol) => {
      const len = Math.floor(this.ctx.sampleRate * dur);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, 1.15);
        data[i] = (Math.random() * 2 - 1) * env;
      }
      const s = this.ctx.createBufferSource();
      s.buffer = buf;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(startFreq, now + startOffset);
      lp.frequency.exponentialRampToValueAtTime(endFreq, now + startOffset + dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now + startOffset);
      g.gain.linearRampToValueAtTime(vol, now + startOffset + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
      s.connect(lp);
      lp.connect(g);
      g.connect(this.master);
      s.start(now + startOffset);
    };

    makeNoiseBurst(0, 1.35, 1300, 120, 0.34);
    // Secondary chain-reaction crackle pops
    makeNoiseBurst(0.18, 0.36, 950, 180, 0.18);
    makeNoiseBurst(0.42, 0.42, 1100, 150, 0.21);
    makeNoiseBurst(0.68, 0.38, 860, 140, 0.17);
    makeNoiseBurst(0.95, 0.90, 1450, 110, 0.28);
  },

  playRepairTick() {
    this.playTone(300 + Math.random() * 110, 0.055, 'square', 0.055, 220);
  },

  playJump() {
    this.playChime([261.6, 329.6, 392, 523.25], 0.15, 0.075);
  }
};

export { AudioEngine };
