// All sound is synthesised with the Web Audio API: there are no audio files.
// Each effect is a few oscillators and filtered noise bursts with envelopes.

import { W_ORB, W_ROCKET, type WeaponId } from '../sim/types';
import type { Vec3 } from '../sim/vec';

type Ctx = AudioContext;

/** Sounds out in the world further off than this are not played at all. */
const EARSHOT = 320;
/** How many sounds out in the world may be going at once; past that, only ones this close are let in. */
const VOICES = 18;
const VOICES_NEAR = 70;
const VOICES_HARD = 28;
/** Roughly how long one of them lasts, for the count. */
const VOICE_TIME = 0.35;

/** Sources keep running this many times their nominal duration so the decay finishes. */
const TAIL = 1.6;

export class Sfx {
  private ctx: Ctx | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private volume = 0.7;
  /** Where the listener is, and when each sound now playing out in the world will be done. */
  private readonly ear = { x: 0, y: 0, z: 0 };
  private readonly voices: number[] = [];
  /** Continuous layers for gliding: rushing air, the hum of gliding, booster. */
  private ambience: {
    wind: GainNode;
    windFilter: BiquadFilterNode;
    hum: GainNode;
    humTone: OscillatorNode;
    humOver: OscillatorNode;
    humFilter: BiquadFilterNode;
    humRate: OscillatorNode;
    boost: GainNode;
    boostTone: GainNode;
  } | null = null;

  /** Browsers only allow audio after a user gesture, so this is called from the Play click. */
  unlock(): void {
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        return;
      }
      const ctx = this.ctx;
      // A gentle compressor keeps overlapping explosions from clipping.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.18;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(comp).connect(ctx.destination);

      const len = ctx.sampleRate * 2;
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Keep the listener at the camera so positional sounds pan and attenuate. */
  setListener(pos: { x: number; y: number; z: number }, fwd: { x: number; y: number; z: number }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!Number.isFinite(pos.x + pos.y + pos.z + fwd.x + fwd.y + fwd.z)) return;
    this.ear.x = pos.x;
    this.ear.y = pos.y;
    this.ear.z = pos.z;
    const l = ctx.listener;
    if (l.positionX) {
      // Plain assignments: scheduling an automation event every frame would
      // just grow the parameters' timelines.
      l.positionX.value = pos.x;
      l.positionY.value = pos.y;
      l.positionZ.value = pos.z;
      l.forwardX.value = fwd.x;
      l.forwardY.value = fwd.y;
      l.forwardZ.value = fwd.z;
      l.upX.value = 0;
      l.upY.value = 1;
      l.upZ.value = 0;
    } else {
      // Older Safari and Firefox.
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
    }
  }

  /**
   * Continuous movement sound for gliding, set every frame: wind that rises
   * with speed, a fluttering hum while gliding over the ground, higher and louder the faster you go, and the booster's rumble.
   * Pass zero speed and false to fade everything out (paused, or not gliding).
   */
  setAmbience(speed: number, _skiing: boolean, boosting: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    if (!this.ambience) {
      if (speed <= 0 && !boosting) return; // nothing to play yet: don't build the graph
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const layer = (type: BiquadFilterType, freq: number, q: number): [BiquadFilterNode, GainNode] => {
        const filter = ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = freq;
        filter.Q.value = q;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(filter).connect(gain).connect(this.master!);
        return [filter, gain];
      };
      const [windFilter, wind] = layer('bandpass', 400, 0.55);
      // Gliding over the ground: a hum with a flutter in it, rising in pitch and getting louder with speed.
      const hum = ctx.createGain();
      hum.gain.value = 0;
      const humFilter = ctx.createBiquadFilter();
      humFilter.type = 'lowpass';
      humFilter.frequency.value = 260;
      humFilter.Q.value = 0.7;
      const flutter = ctx.createGain();
      flutter.gain.value = 0.65;
      const humTone = ctx.createOscillator();
      humTone.type = 'sine';
      humTone.frequency.value = 70;
      const humOver = ctx.createOscillator();
      humOver.type = 'sine';
      humOver.frequency.value = 105;
      const humRate = ctx.createOscillator();
      humRate.type = 'sine';
      humRate.frequency.value = 7;
      const depth = ctx.createGain();
      depth.gain.value = 0.18;
      humRate.connect(depth).connect(flutter.gain);
      humTone.connect(humFilter);
      humOver.connect(humFilter);
      humFilter.connect(flutter).connect(hum).connect(this.master);
      humTone.start();
      humOver.start();
      humRate.start();
      const [, boost] = layer('lowpass', 240, 1.1);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 58;
      const boostTone = ctx.createGain();
      boostTone.gain.value = 0;
      osc.connect(boostTone).connect(this.master);
      src.start();
      osc.start();
      this.ambience = { wind, windFilter, hum, humTone, humOver, humFilter, humRate, boost, boostTone };
    }
    const a = this.ambience;
    const t = ctx.currentTime;
    // (No rushing air: the wind layer is left silent.)
    const h = Math.min(1, speed / 80);
    a.hum.gain.setTargetAtTime(speed > 1 ? 0.02 + h * 0.075 : 0, t, 0.1);
    a.humTone.frequency.setTargetAtTime(58 + h * 46, t, 0.15);
    a.humOver.frequency.setTargetAtTime((58 + h * 46) * 2, t, 0.15);
    a.humFilter.frequency.setTargetAtTime(240 + h * 240, t, 0.15);
    a.humRate.frequency.setTargetAtTime(6 + h * 6, t, 0.15);
    a.boost.gain.setTargetAtTime(boosting ? 0.5 : 0, t, 0.05);
    a.boostTone.gain.setTargetAtTime(boosting ? 0.26 : 0, t, 0.05);
  }

  // --- building blocks -----------------------------------------------------------

  /** Output node for a sound: straight to master, or through a panner at a world position. */
  private out(at?: Vec3 | null, refDistance = 6): AudioNode | null {
    const ctx = this.ctx;
    if (!ctx || !this.master) return null;
    if (!at) return this.master;
    // A match can have dozens of repeaters going at once. Every shot is several sound sources, and enough of
    // them together overwhelm the sound thread until nothing comes out at all. So: nothing that is too far off
    // to matter, and only so many at a time, the near ones first.
    const far = Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
    if (!(far < EARSHOT)) return null;
    const now = ctx.currentTime;
    const voices = this.voices;
    while (voices.length && voices[0] <= now) voices.shift();
    if (voices.length >= VOICES_HARD || (voices.length >= VOICES && far > VOICES_NEAR)) return null;
    voices.push(now + VOICE_TIME);
    const p = ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = refDistance;
    p.rolloffFactor = 1;
    p.maxDistance = 400;
    if (p.positionX) {
      p.positionX.value = at.x;
      p.positionY.value = at.y;
      p.positionZ.value = at.z;
    } else {
      p.setPosition(at.x, at.y, at.z);
    }
    p.connect(this.master);
    return p;
  }

  /**
   * Quick attack, then a natural exponential decay that is about 40 dB down
   * after `dur` seconds and inaudible by the time the source stops.
   */
  private envelope(param: AudioParam, t: number, attack: number, dur: number, gain: number): void {
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(gain, t + attack);
    param.setTargetAtTime(0, t + attack, dur / 4.5);
  }

  /** Oscillator with a pitch sweep and a decaying envelope. */
  private tone(
    dest: AudioNode,
    type: OscillatorType,
    f0: number,
    f1: number,
    dur: number,
    gain: number,
    delay = 0,
    attack = 0.003,
  ): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(1, f0), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    this.envelope(g.gain, t, attack, dur, gain);
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + dur * TAIL + 0.02);
  }

  /** Burst of filtered noise with a filter sweep and a decaying envelope. */
  private burst(
    dest: AudioNode,
    type: BiquadFilterType,
    f0: number,
    f1: number,
    dur: number,
    gain: number,
    q = 0.8,
    delay = 0,
    attack = 0.002,
  ): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = 2;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    this.envelope(g.gain, t, attack, dur, gain);
    src.connect(filter).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur * TAIL + 0.02);
  }

  // --- weapons ---------------------------------------------------------------------

  /** A weapon firing: your own (no position), or someone else's out in the world. */
  fire(weapon: WeaponId, at?: Vec3): void {
    const o = at ? this.out(at, 30) : this.out();
    if (!o) return;
    const jitter = 1 + (Math.random() - 0.5) * 0.06;
    if (weapon === W_ROCKET) {
      this.tone(o, 'sine', 105, 30, 0.32, 0.95);
      this.burst(o, 'bandpass', 900, 170, 0.46, 0.55, 0.7);
      this.burst(o, 'highpass', 1900, 950, 0.06, 0.2);
    } else if (weapon === W_ORB) {
      this.tone(o, 'square', 760 * jitter, 180 * jitter, 0.09, 0.14);
      this.tone(o, 'sine', 380 * jitter, 110, 0.08, 0.26);
      this.burst(o, 'bandpass', 1900, 850, 0.04, 0.12, 1.2);
    }
  }

  impact(weapon: WeaponId, at: Vec3): void {
    if (weapon === W_ROCKET) {
      const o = this.out(at, 26);
      if (!o) return;
      this.burst(o, 'lowpass', 1600, 60, 1.2, 1.3, 0.6);
      this.tone(o, 'sine', 78, 24, 0.7, 1.25);
      this.burst(o, 'highpass', 1700, 600, 0.06, 0.4);
      this.burst(o, 'bandpass', 340, 80, 0.8, 0.5, 0.5, 0.05);
    } else if (weapon === W_ORB) {
      const o = this.out(at, 11);
      if (!o) return;
      this.burst(o, 'bandpass', 1400, 450, 0.1, 0.45, 1.5);
      this.tone(o, 'sine', 330, 90, 0.1, 0.32);
    }
  }

  // --- feedback ----------------------------------------------------------------------

  /** Hit confirmation. Bigger hits ring lower, so you can hear damage. */
  hit(damage: number): void {
    const o = this.out();
    if (!o) return;
    const f = damage >= 75 ? 540 : damage >= 45 ? 700 : damage >= 22 ? 880 : 1080;
    this.tone(o, 'triangle', f, f * 0.96, 0.1, 0.62, 0, 0.002);
    this.tone(o, 'sine', f * 2, f * 1.9, 0.06, 0.2);
  }

  kill(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'triangle', 780, 780, 0.1, 0.5, 0.03);
    this.tone(o, 'triangle', 1170, 1170, 0.18, 0.55, 0.11);
    this.tone(o, 'sine', 1560, 1560, 0.24, 0.2, 0.11);
  }

  targetPop(at: Vec3): void {
    const o = this.out(at, 16);
    if (!o) return;
    this.burst(o, 'bandpass', 1800, 400, 0.22, 0.6, 0.8);
    this.tone(o, 'sine', 300, 70, 0.22, 0.5);
  }

  pain(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'sawtooth', 130, 70, 0.14, 0.3);
    this.burst(o, 'lowpass', 600, 200, 0.12, 0.3);
  }

  // --- movement ----------------------------------------------------------------------

  land(speed: number): void {
    const o = this.out();
    if (!o) return;
    const v = Math.min(1, speed / 14);
    if (v < 0.12) return;
    this.tone(o, 'sine', 120, 46, 0.11, 0.25 + 0.5 * v);
    this.burst(o, 'lowpass', 700, 180, 0.09, 0.12 + 0.3 * v);
  }

  /** The burst: a short rush of air. */
  rush(): void {
    const o = this.out();
    if (!o) return;
    this.burst(o, 'bandpass', 500, 2600, 0.28, 0.5, 0.8, 0, 0.02);
    this.tone(o, 'sine', 140, 320, 0.2, 0.3, 0, 0.01);
  }

  respawn(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'sine', 300, 900, 0.25, 0.25, 0, 0.03);
    this.burst(o, 'bandpass', 800, 2400, 0.3, 0.14, 1, 0, 0.05);
  }

  // --- battle royale -------------------------------------------------------------------

  /** The ground has started to go: a low horn over a long rumble. */
  collapse(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'sawtooth', 196, 185, 0.7, 0.22, 0, 0.04);
    this.tone(o, 'sawtooth', 147, 139, 0.9, 0.22, 0.32, 0.04);
    this.burst(o, 'lowpass', 220, 60, 2.6, 0.7, 0.7, 0, 0.3);
  }

  /** A life gained. */
  life(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'triangle', 880, 880, 0.12, 0.3, 0.16);
    this.tone(o, 'triangle', 1320, 1320, 0.22, 0.34, 0.26);
  }

  /** A whole team put out, by yours: three rising notes over a low thump. */
  squad(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'sine', 90, 40, 0.5, 0.9);
    [392, 523, 784].forEach((f, i) => this.tone(o, 'triangle', f, f, i === 2 ? 0.7 : 0.2, 0.45, i * 0.12, 0.01));
    this.tone(o, 'sine', 1568, 1568, 0.7, 0.14, 0.24, 0.01);
  }

  /** Shot down, or over the edge. */
  down(): void {
    const o = this.out();
    if (!o) return;
    this.tone(o, 'sawtooth', 320, 60, 0.7, 0.4);
    this.burst(o, 'lowpass', 900, 120, 0.8, 0.5, 0.7);
  }

  victory(): void {
    const o = this.out();
    if (!o) return;
    const notes = [523, 659, 784, 1047];
    notes.forEach((f, i) => this.tone(o, 'triangle', f, f, i === 3 ? 0.9 : 0.22, 0.42, i * 0.14, 0.01));
    this.tone(o, 'sine', 1568, 1568, 0.9, 0.16, 0.42, 0.01);
  }
}
