/**
 * An electric guitar by physical modelling: vibrating strings, a pickup, and a
 * warm overdriven amp. Like dsp.ts it is plain arithmetic, so tests can render it.
 */

const TAU = Math.PI * 2;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Smallest pitch a string can be asked for, which sets the size of its memory. */
const LOWEST_HZ = 60;
/** Where along the string the pick strikes, and where the pickup listens. */
const PICK_AT = 0.14;
const PICKUP_AT = 0.21;
/** Softening each trip along the string: high overtones die first, as on steel. */
const SOFTEN = 0.16;

class PluckedString {
  key = -1;
  ringing = false;

  private readonly line: Float32Array;
  private readonly pick: Float32Array;
  private at = 0;
  private pickAt = 0;
  private pickLength = 0;
  private last = 0;
  private midi = 60;
  private target = 60;
  private span = 200;
  private keep = 0;
  private held = 0;
  private wobble = 0;
  private energy = 0;
  private tick = 0;

  constructor(private readonly rate: number) {
    this.line = new Float32Array(Math.ceil(rate / LOWEST_HZ) + 8);
    this.pick = new Float32Array(this.line.length);
  }

  get level(): number {
    return this.ringing ? this.energy : 0;
  }

  pluck(key: number, midi: number, velocity: number, brightness: number): void {
    this.key = key;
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

  release(): void {
    this.key = -1;
  }

  private strike(force: number, edge: number): void {
    // Seen from a pickup, a plucked string starts as a rectangular pulse whose
    // width is the pick position. The noise is the pick scraping past.
    const n = Math.min(this.pick.length, Math.round(this.rate / hz(this.target)));
    const wide = Math.max(2, Math.round(n * PICK_AT));
    let soft = 0;
    for (let i = 0; i < n; i++) {
      const pulse = i < wide ? 1 - wide / n : -wide / n;
      const scrape = (Math.random() * 2 - 1) * 0.3 * (1 - i / n);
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
    const softened = back + SOFTEN * (this.last - back);
    this.last = back;
    const struck = this.pickAt < this.pickLength ? this.pick[this.pickAt++] : 0;
    const x = struck + softened * this.keep;
    this.line[this.at] = x;
    const out = x - 0.7 * this.read(this.span * PICKUP_AT);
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
    // A finger's vibrato: starts once a note is held, and only ever pulls up.
    this.wobble = (this.wobble + 5.4 * step) % 1;
    const depth = 0.32 * Math.min(1, Math.max(0, (this.held - 0.45) / 0.5));
    const f = hz(this.midi + depth * (0.5 - 0.5 * Math.cos(TAU * this.wobble)));
    this.span = this.rate / f - SOFTEN;
    const seconds = this.key >= 0 ? 18 * Math.sqrt(220 / f) : 0.22;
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

/** A valve-style amp and speaker. All strings share it, as on a real guitar. */
class Amp {
  private low = 0;
  private before = 0;
  private rumble = 0;
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private readonly tight: number;
  private readonly thump: number;

  constructor(private readonly rate: number) {
    this.tight = 1 - Math.exp((-TAU * 150) / rate);
    this.thump = 1 - Math.exp((-TAU * 80) / rate);
  }

  next(x: number, tone: number): number {
    this.low += this.tight * (x - this.low);
    const drive = (x - this.low) * 10;
    // Distort at twice the rate, so the new overtones fold back less.
    const y = 0.5 * (valve((this.before + drive) / 2) + valve(drive));
    this.before = drive;
    this.rumble += this.thump * (y - this.rumble);
    // A guitar speaker plays almost nothing above about 5 kHz.
    const open = 1 - Math.exp((-TAU * (1500 + 4300 * tone)) / this.rate);
    this.s1 += open * (y - this.rumble - this.s1);
    this.s2 += open * (this.s1 - this.s2);
    this.s3 += open * (this.s2 - this.s3);
    return this.s3;
  }
}

const BIAS = 0.18;
const REST = Math.tanh(BIAS);
/** Slightly lopsided, which adds the even harmonics that make valves sound warm. */
const valve = (x: number) => Math.tanh(x + BIAS) - REST;

export class Guitar {
  private readonly strings: PluckedString[];
  private readonly amp: Amp;
  private tone = 0.5;
  private toneTarget = 0.5;
  /** Overdrive evens out loud and soft, so the player's touch is put back after it. */
  private touch = 0.8;
  private touchTarget = 0.8;

  constructor(rate: number) {
    this.strings = Array.from({ length: 8 }, () => new PluckedString(rate));
    this.amp = new Amp(rate);
  }

  get heldCount(): number {
    return this.strings.reduce((n, s) => n + (s.key >= 0 ? 1 : 0), 0);
  }

  noteOn(key: number, midi: number, velocity: number, brightness: number): void {
    this.noteOff(key);
    const free = [...this.strings].sort((a, b) => +(a.key >= 0) - +(b.key >= 0) || a.level - b.level)[0];
    this.toneTarget = brightness;
    this.touchTarget = 0.35 + 0.65 * velocity;
    free.pluck(key, midi, velocity, brightness);
  }

  noteGlide(key: number, midi: number): void {
    this.held(key)?.slideTo(midi);
  }

  noteShape(key: number, brightness: number): void {
    if (this.held(key)) this.toneTarget = brightness;
  }

  noteOff(key: number): void {
    this.held(key)?.release();
  }

  allOff(): void {
    for (const s of this.strings) s.release();
  }

  next(): number {
    let x = 0;
    for (const s of this.strings) x += s.next();
    this.tone += 0.0008 * (this.toneTarget - this.tone);
    this.touch += 0.004 * (this.touchTarget - this.touch);
    return this.amp.next(x, this.tone) * this.touch;
  }

  private held(key: number): PluckedString | undefined {
    return this.strings.find((s) => s.key === key);
  }
}
