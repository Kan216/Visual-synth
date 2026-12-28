import { midiToHz as hz, TAU, type Instrument } from './blocks';

/**
 * An electric guitar by physical modelling: vibrating strings and a pickup.
 * The amp and cabinet are effects, see effects.ts.
 */

export interface GuitarSettings {
  /** Where along the string the pick strikes, and where the pickup listens. */
  pickAt: number;
  pickupAt: number;
  /** Softening each trip along the string: high overtones die first, as on steel. */
  soften: number;
  /** Seconds a held note at A3 takes to fade away. */
  sustain: number;
  /** Pick noise. */
  scrape: number;
  /** Mix of a synthesizer driven by the strings. */
  synth: number;
}

/** Smallest pitch a string can be asked for, which sets the size of its memory. */
const LOWEST_HZ = 60;

class PluckedString {
  key = -1;
  /** Who played it last, so that picking a string again reuses that string. */
  owner = -1;
  ringing = false;

  private readonly line: Float32Array;
  private readonly pick: Float32Array;
  private at = 0;
  private pickAt = 0;
  private pickLength = 0;
  private last = 0;
  private midi = 60;
  private target = 60;
  private bent = 0;
  private bentTarget = 0;
  private span = 200;
  private keep = 0;
  private held = 0;
  private wobble = 0;
  private energy = 0;
  private tick = 0;

  constructor(private readonly rate: number, private readonly s: GuitarSettings) {
    this.line = new Float32Array(Math.ceil(rate / LOWEST_HZ) + 8);
    this.pick = new Float32Array(this.line.length);
  }

  get level(): number {
    return this.ringing ? this.energy : 0;
  }

  pluck(key: number, midi: number, velocity: number, brightness: number): void {
    this.key = this.owner = key;
    this.bent = this.bentTarget = 0;
    this.midi = this.target = midi;
    this.held = 0;
    this.tick = 0;
    this.strike(velocity, 0.25 + 0.4 * velocity + 0.25 * brightness);
  }

  /** Slides to another fret. A light touch keeps a long run from fading away. */
  slideTo(midi: number): void {
    if (midi === this.target) return;
    this.target = midi;
    this.strike(0.3, 0.3);
  }

  bend(by: number): void {
    this.bentTarget = by;
  }

  release(): void {
    this.key = -1;
  }

  private strike(force: number, edge: number): void {
    // Seen from a pickup, a plucked string starts as a rectangular pulse whose
    // width is the pick position. The noise is the pick scraping past.
    const n = Math.min(this.pick.length, Math.round(this.rate / hz(this.target)));
    const wide = Math.max(2, Math.round(n * this.s.pickAt));
    let soft = 0;
    for (let i = 0; i < n; i++) {
      const pulse = i < wide ? 1 - wide / n : -wide / n;
      const scrape = (Math.random() * 2 - 1) * this.s.scrape * (1 - i / n);
      soft += edge * (pulse + scrape - soft);
      this.pick[i] = soft * force;
    }
    this.pickLength = n;
    this.pickAt = 0;
    this.energy = Math.max(this.energy, force * 0.3);
    this.ringing = true;
  }

  next(): number {
    if (!this.ringing) return 0;
    if ((this.tick++ & 15) === 0) this.refresh();

    const back = this.read(this.span);
    const softened = back + this.s.soften * (this.last - back);
    this.last = back;
    const struck = this.pickAt < this.pickLength ? this.pick[this.pickAt++] : 0;
    const x = struck + softened * this.keep;
    this.line[this.at] = x;
    const out = x - 0.7 * this.read(this.span * this.s.pickupAt);
    if (++this.at === this.line.length) this.at = 0;

    this.energy += (Math.abs(x) - this.energy) * 0.0005;
    if (this.energy < 1e-5) {
      this.ringing = false;
      this.energy = 0;
      this.line.fill(0);
      this.last = 0;
    }
    return out;
  }

  private refresh(): void {
    const step = 16 / this.rate;
    this.held += step;
    this.midi += (this.target - this.midi) * (1 - Math.exp(-step / 0.028));
    this.bent += (this.bentTarget - this.bent) * (1 - Math.exp(-step / 0.03));
    // A finger's vibrato: starts once a note is held, and only ever pulls up.
    this.wobble = (this.wobble + 5.4 * step) % 1;
    const depth = 0.32 * Math.min(1, Math.max(0, (this.held - 0.45) / 0.5));
    const f = hz(this.midi + this.bent + depth * (0.5 - 0.5 * Math.cos(TAU * this.wobble)));
    this.span = this.rate / f - this.s.soften;
    const seconds = this.key >= 0 ? this.s.sustain * Math.sqrt(220 / f) : 0.22;
    this.keep = 10 ** (-3 / (f * seconds));
  }

  /** The string's shape `delay` samples ago, between samples (cubic Lagrange). */
  private read(delay: number): number {
    const { line } = this;
    const size = line.length;
    let p = this.at - delay;
    if (p < 0) p += size;
    const i = Math.floor(p);
    const f = p - i;
    const a = line[(i + size - 1) % size];
    const b = line[i % size];
    const c = line[(i + 1) % size];
    const d = line[(i + 2) % size];
    return (
      (-f * (f - 1) * (f - 2) * a) / 6 +
      ((f + 1) * (f - 1) * (f - 2) * b) / 2 -
      ((f + 1) * f * (f - 2) * c) / 2 +
      ((f + 1) * f * (f - 1) * d) / 6
    );
  }
}

export class Guitar implements Instrument {
  private readonly strings: PluckedString[];
  private under = 0;
  private readonly soft: number;

  constructor(rate: number, private readonly s: GuitarSettings) {
    this.strings = Array.from({ length: 8 }, () => new PluckedString(rate, s));
    this.soft = 1 - Math.exp((-TAU * 1800) / rate);
  }

  get heldCount(): number {
    return this.strings.reduce((n, s) => n + (s.key >= 0 ? 1 : 0), 0);
  }
  get silent(): boolean {
    return !this.strings.some((s) => s.ringing);
  }

  noteOn(key: number, midi: number, velocity: number, brightness: number): void {
    this.noteOff(key);
    const string =
      this.strings.find((s) => s.owner === key) ??
      [...this.strings].sort((a, b) => +(a.key >= 0) - +(b.key >= 0) || a.level - b.level)[0];
    string.pluck(key, midi, velocity, brightness);
  }
  noteGlide(key: number, midi: number): void {
    this.held(key)?.slideTo(midi);
  }
  noteBend(key: number, by: number): void {
    this.held(key)?.bend(by);
  }
  /** A string's tone is set by the pick; the amp follows the hand instead. */
  noteShape(): void {}
  noteOff(key: number): void {
    this.held(key)?.release();
  }
  allOff(): void {
    for (const s of this.strings) s.release();
  }

  next(): number {
    let x = 0;
    for (let i = 0; i < 8; i++) if (this.strings[i].ringing) x += this.strings[i].next();
    if (this.s.synth === 0) return x;
    // A guitar synth: the strings' pitch squared off, rounded, and still played by the pick.
    this.under += this.soft * (Math.tanh(x * 14) * 0.45 - this.under);
    return x * (1 - this.s.synth) + this.under * this.s.synth;
  }

  private held(key: number): PluckedString | undefined {
    return this.strings.find((s) => s.key === key);
  }
}
