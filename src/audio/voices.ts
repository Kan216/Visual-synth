import { cutoff, Filter, glide, midiToHz, Noise, Saw, sine, Square, TAU, type Voice } from './blocks';

const wrap = (x: number) => (x >= 1 ? x - Math.floor(x) : x);

interface Envelope {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}

/** What every voice does the same way: loudness, pitch, slides, bends and vibrato. */
abstract class BaseVoice implements Voice {
  key = -1;
  protected amp = 0;
  protected velocity = 1;
  protected bright = 0.5;
  /** Pitch as played, refreshed 16 samples at a time along with `hz`. */
  protected midi = 60;
  protected hz = 440;
  protected since = 0;
  protected readonly inc: number;
  private stage: 'off' | 'attack' | 'decay' | 'release' = 'off';
  private midiTarget = 60;
  private bent = 0;
  private bentTarget = 0;
  private brightTarget = 0.5;
  private lfo = 0;
  private tick = 0;
  private readonly k;

  constructor(
    protected readonly rate: number,
    private readonly env: Envelope,
    private readonly vibrato: number,
  ) {
    this.inc = 1 / rate;
    this.k = {
      attack: glide(env.attack, rate),
      decay: glide(env.decay, rate),
      release: glide(env.release, rate),
      // For values refreshed once every 16 samples.
      pitch: glide(0.022, rate / 16),
      bright: glide(0.03, rate / 16),
    };
  }

  get off(): boolean {
    return this.stage === 'off';
  }
  get level(): number {
    return this.off ? 0 : this.amp;
  }

  start(key: number, midi: number, velocity: number, brightness: number): void {
    // A voice taken over mid-tail carries on from its level, so nothing clicks.
    if (this.off) {
      this.amp = 0;
      this.bright = brightness;
      this.clear();
    }
    this.key = key;
    this.midi = this.midiTarget = midi;
    this.bent = this.bentTarget = 0;
    this.velocity = velocity;
    this.brightTarget = brightness;
    this.since = 0;
    this.tick = 0;
    this.stage = 'attack';
    this.strike();
  }
  slideTo(midi: number): void {
    this.midiTarget = midi;
  }
  bend(by: number): void {
    this.bentTarget = by;
  }
  shape(brightness: number): void {
    this.brightTarget = brightness;
  }
  release(): void {
    if (!this.off) this.stage = 'release';
    this.key = -1;
  }

  next(): number {
    this.since += this.inc;
    if (this.stage === 'attack') {
      this.amp += (1.25 - this.amp) * this.k.attack;
      if (this.amp >= 1) {
        this.amp = 1;
        this.stage = 'decay';
      }
    } else if (this.stage === 'decay') {
      this.amp += (this.env.sustain - this.amp) * this.k.decay;
      if (this.env.sustain === 0 && this.amp < 0.0002) this.stage = 'off';
    } else {
      this.amp -= this.amp * this.k.release;
      if (this.amp < 0.0002) {
        this.stage = 'off';
        return 0;
      }
    }
    // Pitch and filters move slowly compared with the waveform, so their
    // costly maths runs every 16 samples (a third of a millisecond).
    if ((this.tick++ & 15) === 0) {
      this.midi += (this.midiTarget - this.midi) * this.k.pitch;
      this.bent += (this.bentTarget - this.bent) * this.k.pitch;
      this.bright += (this.brightTarget - this.bright) * this.k.bright;
      this.lfo = (this.lfo + 5.2 * 16 * this.inc) % 1;
      const depth = this.vibrato * Math.min(1, Math.max(0, (this.since - 0.35) / 0.6));
      this.hz = midiToHz(this.midi + this.bent + depth * Math.sin(TAU * this.lfo));
      this.refresh();
    }
    return this.sample() * this.amp * this.velocity;
  }

  protected clear(): void {}
  protected strike(): void {}
  protected abstract refresh(): void;
  protected abstract sample(): number;
}

export interface AnalogSettings extends Envelope {
  /** Detune between the two main oscillators, in semitones. */
  detune: number;
  /** Mix of saw (0) and square (1). */
  square: number;
  sub: number;
  noise: number;
  /** Filter opening as multiples of the note: always, by hand, and at the start. */
  open: number;
  hand: number;
  snap: number;
  snapTime: number;
  resonance: number;
  vibrato: number;
  gain: number;
}

/** A classic synthesizer voice: oscillators through a resonant 24 dB filter. */
export class AnalogVoice extends BaseVoice {
  private readonly sawA = new Saw();
  private readonly sawB = new Saw();
  private readonly square = new Square();
  private readonly noise = new Noise();
  private readonly f1 = new Filter();
  private readonly f2 = new Filter();
  private readonly detune: number;
  private readonly snapRate: number;
  private readonly k1: number;
  private subPhase = 0;
  private snap = 0;
  private g = 0.1;

  constructor(rate: number, private readonly s: AnalogSettings) {
    super(rate, s, s.vibrato);
    this.detune = 2 ** (s.detune / 24);
    this.snapRate = glide(s.snapTime, rate);
    this.k1 = 1.75 - s.resonance * 0.9;
  }
  protected override clear(): void {
    this.f1.clear();
    this.f2.clear();
  }
  protected override strike(): void {
    this.snap = 1;
  }
  protected override refresh(): void {
    const { s } = this;
    const open = s.open + this.bright * s.hand + this.snap * this.velocity * s.snap;
    this.g = cutoff(this.hz * open + 180, this.rate);
  }
  protected override sample(): number {
    const { s } = this;
    this.snap -= this.snap * this.snapRate;
    const inc = this.hz * this.inc;
    this.subPhase += inc * 0.5;
    if (this.subPhase >= 1) this.subPhase -= 1;
    let x = s.sub * sine(this.subPhase);
    // Uneven levels, so the slow beating between the two never cancels the note.
    if (s.square < 1) x += (1 - s.square) * (0.52 * this.sawA.next(inc * this.detune) + 0.32 * this.sawB.next(inc / this.detune));
    if (s.square > 0) x += s.square * 0.5 * this.square.next(inc);
    if (s.noise > 0) x += s.noise * this.noise.next();
    return this.f2.next(this.f1.next(x, this.g, this.k1), this.g, 0.72 - s.resonance * 0.4) * s.gain;
  }
}

export interface FmSettings extends Envelope {
  /** Pairs of (carrier, modulator) sine waves. Times in seconds. */
  pairs: { carrier: number; ratio: number; index: number; fade: number; level: number; decay: number }[];
  tremolo: number;
  /** How much the hand's brightness adds to the modulation. */
  hand: number;
  gain: number;
}

/** Electric pianos and bells: sine waves bending other sine waves. */
export class FmVoice extends BaseVoice {
  private readonly phases: Float64Array;
  private readonly index: Float64Array;
  private readonly ring: Float64Array;
  private readonly fades: number[];
  private readonly decays: number[];
  private shake = 0;
  private push = 1;

  constructor(rate: number, private readonly s: FmSettings) {
    super(rate, s, 0.03);
    this.phases = new Float64Array(s.pairs.length * 2);
    this.index = new Float64Array(s.pairs.length);
    this.ring = new Float64Array(s.pairs.length);
    this.fades = s.pairs.map((p) => glide(p.fade, rate));
    this.decays = s.pairs.map((p) => glide(p.decay, rate));
  }
  protected override clear(): void {
    this.phases.fill(0);
  }
  protected override strike(): void {
    this.index.fill(1);
    this.ring.fill(1);
  }
  protected override refresh(): void {
    // Hit harder, or held further to the bright side, and it bites more.
    this.push = (0.35 + 0.65 * this.velocity) * (1 - this.s.hand / 2 + this.s.hand * this.bright);
    this.shake = 1 - this.s.tremolo * (0.5 + 0.5 * Math.sin(TAU * 4.6 * this.since));
  }
  protected override sample(): number {
    let x = 0;
    for (let i = 0; i < this.fades.length; i++) {
      const p = this.s.pairs[i];
      const inc = this.hz * this.inc * p.carrier;
      this.index[i] -= this.index[i] * this.fades[i];
      this.ring[i] -= this.ring[i] * this.decays[i];
      // Overtones above what the sample rate can hold would come back as grit.
      if (inc * (1 + p.ratio) > 0.45) continue;
      const m = i * 2;
      this.phases[m] = wrap(this.phases[m] + inc * p.ratio);
      this.phases[m + 1] = wrap(this.phases[m + 1] + inc);
      const mod = (p.index / TAU) * this.index[i] * this.push * sine(this.phases[m]);
      x += p.level * this.ring[i] * sine(this.phases[m + 1] + mod);
    }
    return x * this.shake * this.s.gain;
  }
}

export interface AirSettings extends Envelope {
  partials: number[];
  /** Breath: noise tuned to the note. */
  breath: number;
  drift: number;
  gain: number;
}

/** Atmospheres: slowly breathing tones and wind tuned to the note. */
export class AirVoice extends BaseVoice {
  private readonly noise = new Noise();
  private readonly wind = [new Filter(), new Filter()];
  private readonly phases: Float64Array;
  private readonly levels: Float64Array;
  private readonly speeds: number[];
  private g = 0.1;

  constructor(rate: number, private readonly s: AirSettings) {
    super(rate, s, 0.08);
    this.phases = new Float64Array(s.partials.length);
    this.levels = new Float64Array(s.partials.length);
    this.speeds = s.partials.map(() => s.drift * (0.6 + Math.random() * 0.8));
  }
  protected override refresh(): void {
    this.g = cutoff(this.hz * (1 + Math.round(this.bright * 3)), this.rate);
    this.s.partials.forEach((ratio, i) => {
      const swell = 0.55 + 0.45 * Math.sin(TAU * this.speeds[i] * this.since + i * 2.1);
      const edge = ratio === 1 ? 1 : 0.25 + this.bright;
      this.levels[i] = (swell * edge) / (1 + i * 0.7);
    });
  }
  protected override sample(): number {
    let x = 0;
    for (let i = 0; i < this.phases.length; i++) {
      this.phases[i] = wrap(this.phases[i] + this.hz * this.inc * this.s.partials[i]);
      x += this.levels[i] * sine(this.phases[i]);
    }
    if (this.s.breath > 0) {
      this.wind[0].next(this.noise.next(), this.g, 0.03);
      this.wind[1].next(this.wind[0].band, this.g, 0.12);
      x += this.s.breath * this.wind[1].band * 0.35;
    }
    return x * this.s.gain;
  }
}
