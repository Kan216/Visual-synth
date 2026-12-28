/** Small signal-processing parts shared by the instruments and effects. */

export const TAU = Math.PI * 2;

const SINE = Float32Array.from({ length: 4097 }, (_, i) => Math.sin((i / 4096) * TAU));
/** Sine of a phase counted in turns, from a table: several times faster than Math.sin. */
export function sine(turns: number): number {
  const p = (turns - Math.floor(turns)) * 4096;
  const i = p | 0;
  return SINE[i] + (SINE[i + 1] - SINE[i]) * (p - i);
}

export const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Per-sample coefficient for an exponential move that is ~63% done after `s` seconds. */
export const glide = (s: number, rate: number) => 1 - Math.exp(-1 / (s * rate));

/** Residual that rounds off a waveform's jump so it does not alias. */
function polyBlep(phase: number, inc: number): number {
  if (phase < inc) {
    const t = phase / inc;
    return t + t - t * t - 1;
  }
  if (phase > 1 - inc) {
    const t = (phase - 1) / inc;
    return t * t + t + t + 1;
  }
  return 0;
}

export class Saw {
  private phase = Math.random();
  next(inc: number): number {
    this.phase += inc;
    if (this.phase >= 1) this.phase -= 1;
    return 2 * this.phase - 1 - polyBlep(this.phase, inc);
  }
}

export class Square {
  private phase = Math.random();
  next(inc: number): number {
    this.phase += inc;
    if (this.phase >= 1) this.phase -= 1;
    const half = this.phase < 0.5 ? this.phase + 0.5 : this.phase - 0.5;
    return (this.phase < 0.5 ? 1 : -1) + polyBlep(this.phase, inc) - polyBlep(half, inc);
  }
}

/** Two-pole state variable filter (Simper's TPT form): stable while swept fast. */
export class Filter {
  private a = 0;
  private b = 0;
  low = 0;
  band = 0;
  high = 0;
  /** `g` is tan(pi * cutoff / rate), `k` is 1 / Q. */
  next(x: number, g: number, k: number): number {
    const h = 1 / (1 + g * (g + k));
    const v1 = h * (this.a + g * (x - this.b));
    const v2 = this.b + g * v1;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.low = v2;
    this.band = v1;
    this.high = x - k * v1 - v2;
    return v2;
  }
  clear(): void {
    this.a = this.b = 0;
  }
  /** As if it had been hearing `x` all along. */
  settle(x: number): void {
    this.a = 0;
    this.b = x;
  }
}

export const cutoff = (hz: number, rate: number) => Math.tan((Math.PI * Math.min(hz, rate * 0.45)) / rate);

/** Cheap repeatable noise, -1 to 1. */
export class Noise {
  private s = (Math.random() * 2 ** 31) | 1;
  next(): number {
    this.s ^= this.s << 13;
    this.s ^= this.s >>> 17;
    this.s ^= this.s << 5;
    return this.s / 2 ** 31;
  }
}

/** Something that plays notes. One sample at a time, in mono. */
export interface Instrument {
  noteOn(key: number, midi: number, velocity: number, brightness: number): void;
  noteGlide(key: number, midi: number): void;
  noteBend(key: number, by: number): void;
  noteShape(key: number, brightness: number): void;
  noteOff(key: number): void;
  allOff(): void;
  next(): number;
  readonly heldCount: number;
  /** True when nothing is sounding, not even a tail. */
  readonly silent: boolean;
}

/** One note of a polyphonic instrument. */
export interface Voice {
  key: number;
  readonly level: number;
  readonly off: boolean;
  start(key: number, midi: number, velocity: number, brightness: number): void;
  slideTo(midi: number): void;
  bend(by: number): void;
  shape(brightness: number): void;
  release(): void;
  next(): number;
}

/** Shares a fixed set of voices between keys, reusing the quietest when full. */
export class Poly implements Instrument {
  private readonly voices: Voice[];
  constructor(count: number, make: () => Voice) {
    this.voices = Array.from({ length: count }, make);
  }
  get heldCount(): number {
    let n = 0;
    for (const v of this.voices) if (v.key >= 0) n++;
    return n;
  }
  get silent(): boolean {
    for (const v of this.voices) if (!v.off) return false;
    return true;
  }
  noteOn(key: number, midi: number, velocity: number, brightness: number): void {
    this.noteOff(key);
    const voice =
      this.voices.find((v) => v.off) ??
      [...this.voices].sort((a, b) => +(a.key >= 0) - +(b.key >= 0) || a.level - b.level)[0];
    voice.start(key, midi, velocity, brightness);
  }
  noteGlide(key: number, midi: number): void {
    this.held(key)?.slideTo(midi);
  }
  noteBend(key: number, by: number): void {
    this.held(key)?.bend(by);
  }
  noteShape(key: number, brightness: number): void {
    this.held(key)?.shape(brightness);
  }
  noteOff(key: number): void {
    this.held(key)?.release();
  }
  allOff(): void {
    for (const v of this.voices) v.release();
  }
  next(): number {
    let x = 0;
    for (let i = 0; i < this.voices.length; i++) if (!this.voices[i].off) x += this.voices[i].next();
    return x;
  }
  private held(key: number): Voice | undefined {
    return this.voices.find((v) => v.key === key);
  }
}

/** Clean at normal levels, then bends smoothly and never passes 1. */
export function softLimit(x: number): number {
  const a = Math.abs(x);
  if (a < 0.6) return x;
  return Math.sign(x) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
}
