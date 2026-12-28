import type { Effects } from '../core/types';
import { cutoff, Filter, TAU } from './blocks';

export const NO_EFFECTS: Effects = {
  wah: 0, filter: 0, overdrive: 0, distortion: 0, amp: 0, cabinet: 0, phaser: 0, chorus: 0, delay: 0, reverb: 0,
};

const BIAS = 0.18;
const REST = Math.tanh(BIAS);
/** Slightly lopsided, which adds the even harmonics that make valves sound warm. */
const valve = (x: number) => Math.tanh(x + BIAS) - REST;
const clip = (x: number) => (x > 1 ? 1 : x < -1 ? -1 : 1.5 * x - 0.5 * x * x * x);

/** One distorting stage. Works at twice the rate, so new overtones fold back less. */
class Drive {
  private low = 0;
  private before = 0;
  private readonly tight: number;
  constructor(rate: number, private readonly shape: (x: number) => number, lowCut: number) {
    this.tight = 1 - Math.exp((-TAU * lowCut) / rate);
  }
  next(x: number, gain: number): number {
    // Lows are thinned first: they would turn to mud.
    this.low += this.tight * (x - this.low);
    const y = (x - this.low * 0.85) * gain;
    const out = 0.5 * (this.shape((this.before + y) / 2) + this.shape(y));
    this.before = y;
    return out;
  }
}

/**
 * Effects worn by one instrument, in the order a guitarist would plug them in.
 * Echo and hall are shared by everyone, so they are only measured out here.
 */
export class EffectChain {
  outL = 0;
  outR = 0;
  /** Hand brightness, 0 to 1. Opens and closes the speaker. */
  tone = 0.5;
  /** How hard the last note was played. Drive evens out loud and soft, so it is put back after. */
  touch = 0.8;
  /** Scales the wet effects, from a hand. */
  depth = 1;

  private want: Effects = NO_EFFECTS;
  private readonly now: Effects = { ...NO_EFFECTS };
  private readonly names = Object.keys(NO_EFFECTS) as (keyof Effects)[];
  private toneNow = 0.5;
  private depthNow = 1;
  private tick = 0;
  private time = 0;
  private follow = 0;
  private touchNow = 0.8;
  private readonly wah = new Filter();
  private readonly sweep = new Filter();
  private wahG = 0.1;
  private sweepG = 1;
  private readonly over: Drive;
  private readonly dist: Drive;
  private readonly ampA: Drive;
  private distTone = 0;
  private rumble = 0;
  private readonly thump: number;
  private readonly body = new Filter();
  private readonly bite = new Filter();
  private readonly bodyG: number;
  private readonly biteG: number;
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private cone = 0.3;
  private readonly all = new Float32Array(6);
  private phaseK = 0;
  private phaseBack = 0;
  private readonly line: Float32Array;
  private at = 0;
  private tapL = 500;
  private tapR = 500;

  constructor(private readonly rate: number) {
    this.over = new Drive(rate, valve, 220);
    this.dist = new Drive(rate, clip, 300);
    this.ampA = new Drive(rate, valve, 150);
    this.thump = 1 - Math.exp((-TAU * 80) / rate);
    this.bodyG = cutoff(125, rate);
    this.biteG = cutoff(2300, rate);
    this.line = new Float32Array(Math.ceil(rate * 0.04));
  }

  set(effects: Effects, atOnce = false): void {
    this.want = effects;
    if (atOnce) Object.assign(this.now, effects);
  }

  get delaySend(): number {
    return this.now.delay * this.depthNow * 0.8;
  }
  get reverbSend(): number {
    return this.now.reverb * this.depthNow * 0.4;
  }

  private refresh(): void {
    const { now, want, rate } = this;
    for (const n of this.names) now[n] += (want[n] - now[n]) * 0.02;
    this.toneNow += (this.tone - this.toneNow) * 0.02;
    this.depthNow += (this.depth - this.depthNow) * 0.02;
    this.time += 16 / rate;
    this.wahG = cutoff(380 + 2600 * Math.min(1, this.follow * 3.2), rate);
    const f = now.filter * this.depthNow;
    this.sweepG = cutoff(17000 * 2 ** (-f * (5.2 + 1.1 * Math.sin(TAU * 0.11 * this.time))), rate);
    this.cone = 1 - Math.exp((-TAU * (1500 + 4300 * this.toneNow)) / rate);
    const p = cutoff(500 * 2 ** (1.5 + 1.5 * Math.sin(TAU * 0.37 * this.time)), rate);
    this.phaseK = (p - 1) / (p + 1);
    const swing = 0.0045 * rate;
    this.tapL = 0.014 * rate + swing * Math.sin(TAU * 0.6 * this.time);
    this.tapR = 0.014 * rate + swing * Math.sin(TAU * 0.6 * this.time + 1.9);
  }

  next(x: number): void {
    if ((this.tick++ & 15) === 0) this.refresh();
    const e = this.now;
    const d = this.depthNow;
    this.follow += (Math.abs(x) - this.follow) * (Math.abs(x) > this.follow ? 0.01 : 0.0004);
    this.touchNow += (0.35 + 0.65 * this.touch - this.touchNow) * 0.004;

    if (e.wah > 0.003) {
      this.wah.next(x, this.wahG, 0.22);
      x += (this.wah.band * 0.55 + this.wah.low * 0.25 - x) * e.wah * d;
    }
    if (e.overdrive > 0.003) {
      const wet = Math.min(1, e.overdrive * d * 3);
      x += (this.over.next(x, 2 + e.overdrive * 11) * 0.42 - x) * wet;
    }
    if (e.distortion > 0.003) {
      const wet = Math.min(1, e.distortion * d * 3);
      this.distTone += 0.42 * (this.dist.next(x, 4 + e.distortion * 34) * 0.4 - this.distTone);
      x += (this.distTone - x) * wet;
    }
    if (e.amp > 0.003) {
      const y = this.ampA.next(x, 2 + e.amp * 16);
      this.rumble += this.thump * (y - this.rumble);
      x += ((y - this.rumble) * 0.6 - x) * Math.min(1, e.amp * 5);
    }
    x *= 1 + (this.touchNow - 1) * Math.min(1, e.overdrive * 3 + e.distortion * 3 + e.amp * 3);
    if (e.cabinet > 0.003) {
      // A guitar speaker plays almost nothing above about 5 kHz.
      this.s1 += this.cone * (x - this.s1);
      this.s2 += this.cone * (this.s1 - this.s2);
      this.s3 += this.cone * (this.s2 - this.s3);
      this.body.next(this.s3, this.bodyG, 0.8);
      this.bite.next(this.s3, this.biteG, 0.9);
      x += (this.s3 + this.body.band * 0.3 + this.bite.band * 0.45 - x) * e.cabinet;
    }
    // Kept up to date while off, or it would start from silence under a ringing note.
    if (e.filter > 0.003) x += (this.sweep.next(x, this.sweepG, 0.55) - x) * Math.min(1, e.filter * 20);
    else this.sweep.settle(x);
    if (e.phaser > 0.003) {
      let y = x + this.phaseBack * 0.35;
      for (let i = 0; i < 6; i++) {
        const v = this.phaseK * y + this.all[i];
        this.all[i] = y - this.phaseK * v;
        y = v;
      }
      this.phaseBack = y;
      x += (y - x) * 0.5 * e.phaser * d;
    }
    // Always kept full. If it began empty, the note would arrive in it with a click.
    this.line[this.at] = x;
    if (e.chorus > 0.003) {
      const w = e.chorus * d * 0.6;
      this.outL = x * (1 - w * 0.45) + this.read(this.tapL) * w;
      this.outR = x * (1 - w * 0.45) + this.read(this.tapR) * w;
    } else {
      this.outL = this.outR = x;
    }
    if (++this.at === this.line.length) this.at = 0;
  }

  private read(delay: number): number {
    let p = this.at - delay;
    if (p < 0) p += this.line.length;
    const i = Math.floor(p);
    const b = this.line[i + 1 === this.line.length ? 0 : i + 1];
    return this.line[i] + (b - this.line[i]) * (p - i);
  }
}

/** Left/right echo with softened repeats, whose time can follow the tempo. */
export class Echo {
  private readonly l: Float32Array;
  private readonly r: Float32Array;
  private i = 0;
  private toneL = 0;
  private toneR = 0;
  private span: number;
  private target: number;
  outL = 0;
  outR = 0;
  constructor(private readonly rate: number, seconds: number) {
    this.l = new Float32Array(Math.ceil(rate * 1.1));
    this.r = new Float32Array(this.l.length);
    this.span = this.target = rate * seconds;
  }
  set seconds(s: number) {
    this.target = Math.min(this.l.length - 2, s * this.rate);
  }
  next(x: number): void {
    this.span += (this.target - this.span) * 0.0002;
    this.outL = this.read(this.l);
    this.outR = this.read(this.r);
    this.toneL += 0.35 * (this.outL - this.toneL);
    this.toneR += 0.35 * (this.outR - this.toneR);
    this.l[this.i] = x + this.toneR * 0.42;
    this.r[this.i] = this.toneL * 0.9;
    if (++this.i === this.l.length) this.i = 0;
  }
  private read(line: Float32Array): number {
    let p = this.i - this.span;
    if (p < 0) p += line.length;
    const n = Math.floor(p);
    const b = line[n + 1 === line.length ? 0 : n + 1];
    return line[n] + (b - line[n]) * (p - n);
  }
}

/** Eight-line feedback delay network: a smooth hall for very little CPU. */
export class Hall {
  private readonly lines: Float32Array[];
  private readonly at = new Int32Array(8);
  private readonly damp = new Float32Array(8);
  private readonly tap = new Float32Array(8);
  private readonly gain: number[];
  outL = 0;
  outR = 0;
  constructor(rate: number, decay: number) {
    const ms = [29.7, 37.1, 41.1, 43.7, 53.3, 59.9, 67.7, 73.1];
    this.lines = ms.map((m) => new Float32Array(Math.round((m / 1000) * rate)));
    this.gain = ms.map((m) => 10 ** ((-3 * m) / 1000 / decay));
  }
  next(x: number): void {
    let sum = 0;
    for (let n = 0; n < 8; n++) {
      const y = this.lines[n][this.at[n]];
      this.damp[n] += 0.45 * (y - this.damp[n]);
      this.tap[n] = this.damp[n] * this.gain[n];
      sum += this.tap[n];
    }
    this.outL = this.tap[0] - this.tap[2] + this.tap[4] - this.tap[6];
    this.outR = this.tap[1] - this.tap[3] + this.tap[5] - this.tap[7];
    for (let n = 0; n < 8; n++) {
      const line = this.lines[n];
      // Householder mixing keeps the energy constant.
      line[this.at[n]] = x + this.tap[n] - sum * 0.25;
      this.at[n] = (this.at[n] + 1) % line.length;
    }
  }
}
