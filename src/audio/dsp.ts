/**
 * The synthesizer itself: plain sample-by-sample DSP with no browser APIs, so
 * the exact code that runs on the audio thread can also be rendered and
 * measured in tests.
 */

import type { Instrument } from '../core/types';
import { Guitar } from './guitar';

const TAU = Math.PI * 2;

export const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Per-sample coefficient for an exponential move that is ~63% done after `s` seconds. */
const glide = (s: number, rate: number) => 1 - Math.exp(-1 / (s * rate));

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

class Saw {
  private phase = Math.random();
  next(hz: number, rate: number): number {
    const inc = hz / rate;
    this.phase += inc;
    if (this.phase >= 1) this.phase -= 1;
    return 2 * this.phase - 1 - polyBlep(this.phase, inc);
  }
}

/** Two-pole state variable low-pass (Simper's TPT form): stable while swept fast. */
class LowPass {
  private a = 0;
  private b = 0;
  next(x: number, g: number, k: number): number {
    const h = 1 / (1 + g * (g + k));
    const v1 = h * (this.a + g * (x - this.b));
    const v2 = this.b + g * v1;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    return v2;
  }
  clear(): void {
    this.a = this.b = 0;
  }
}

type Stage = 'off' | 'attack' | 'decay' | 'release';

/** One lead voice: two detuned saws and a sub, through a resonant 24 dB filter. */
class Voice {
  key = -1;
  stage: Stage = 'off';
  age = 0;

  private readonly sawA = new Saw();
  private readonly sawB = new Saw();
  private subPhase = 0;
  private readonly f1 = new LowPass();
  private readonly f2 = new LowPass();
  private midi = 60;
  private midiTarget = 60;
  private amp = 0;
  private pluck = 0;
  private bright = 0.5;
  private brightTarget = 0.5;
  private velocity = 1;
  private vibrato = 0;
  private held = 0;
  private g = 0.1;
  private hzA = 0;
  private hzB = 0;
  private hzSub = 0;
  private tick = 0;

  private readonly rates;

  constructor(private readonly rate: number) {
    this.rates = {
      attack: glide(0.006, rate),
      decay: glide(0.35, rate),
      release: glide(0.13, rate),
      pluck: glide(0.16, rate),
      // For values refreshed once every 16 samples.
      pitch: glide(0.022, rate / 16),
      bright: glide(0.03, rate / 16),
    };
  }

  start(key: number, midi: number, velocity: number, brightness: number): void {
    // If this voice was stolen mid-tail, carry on from its current level so
    // there is no click.
    if (this.stage === 'off') {
      this.f1.clear();
      this.f2.clear();
      this.amp = 0;
      this.bright = brightness;
    }
    this.key = key;
    this.midi = this.midiTarget = midi;
    this.velocity = velocity;
    this.brightTarget = brightness;
    this.pluck = 1;
    this.held = 0;
    this.age = 0;
    this.tick = 0;
    this.stage = 'attack';
  }

  slideTo(midi: number): void {
    this.midiTarget = midi;
  }

  shape(brightness: number): void {
    this.brightTarget = brightness;
  }

  release(): void {
    if (this.stage !== 'off') this.stage = 'release';
    this.key = -1;
  }

  /** Loudness now, used to pick which voice to steal. */
  get level(): number {
    return this.stage === 'off' ? 0 : this.amp;
  }

  next(): number {
    if (this.stage === 'off') return 0;
    const rate = this.rate;
    this.age++;
    this.held += 1 / rate;

    if (this.stage === 'attack') {
      this.amp += (1.25 - this.amp) * this.rates.attack;
      if (this.amp >= 1) {
        this.amp = 1;
        this.stage = 'decay';
      }
    } else if (this.stage === 'decay') {
      this.amp += (0.74 - this.amp) * this.rates.decay;
    } else {
      this.amp += -this.amp * this.rates.release;
      if (this.amp < 0.0002) {
        this.stage = 'off';
        return 0;
      }
    }
    this.pluck -= this.pluck * this.rates.pluck;

    // Pitch and filter move slowly compared with the waveform, so their costly
    // maths runs every 16 samples (a third of a millisecond).
    if ((this.tick++ & 15) === 0) {
      this.midi += (this.midiTarget - this.midi) * this.rates.pitch;
      this.bright += (this.brightTarget - this.bright) * this.rates.bright;
      this.vibrato = (this.vibrato + (5.2 * 16) / rate) % 1;
      const depth = 0.14 * Math.min(1, Math.max(0, (this.held - 0.35) / 0.6));
      const midi = this.midi + depth * Math.sin(TAU * this.vibrato);
      this.hzA = midiToHz(midi + 0.07);
      this.hzB = midiToHz(midi - 0.07);
      this.hzSub = midiToHz(midi - 12);
      const cutoff = Math.min(
        rate * 0.4,
        midiToHz(midi) * (1.3 + this.bright * 7 + this.pluck * this.velocity * 5) + 180,
      );
      this.g = Math.tan((Math.PI * cutoff) / rate);
    }

    this.subPhase = (this.subPhase + this.hzSub / rate) % 1;
    const tone =
      // Uneven levels, so the slow beating between the two never cancels the note.
      0.52 * this.sawA.next(this.hzA, rate) +
      0.32 * this.sawB.next(this.hzB, rate) +
      0.4 * Math.sin(TAU * this.subPhase);
    const filtered = this.f2.next(this.f1.next(tone, this.g, 1.75), this.g, 0.72);
    return filtered * this.amp * this.velocity;
  }
}

/** Left/right echo with softened repeats. */
class Echo {
  private readonly l: Float32Array;
  private readonly r: Float32Array;
  private i = 0;
  private toneL = 0;
  private toneR = 0;
  outL = 0;
  outR = 0;
  constructor(rate: number, seconds: number) {
    this.l = new Float32Array(Math.round(rate * seconds));
    this.r = new Float32Array(this.l.length);
  }
  next(x: number): void {
    this.outL = this.l[this.i];
    this.outR = this.r[this.i];
    this.toneL += 0.35 * (this.outL - this.toneL);
    this.toneR += 0.35 * (this.outR - this.toneR);
    this.l[this.i] = x + this.toneR * 0.42;
    this.r[this.i] = this.toneL * 0.9;
    this.i = (this.i + 1) % this.l.length;
  }
}

/** Eight-line feedback delay network: a smooth hall for very little CPU. */
class Hall {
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

const VOICES = 8;

export class Synth {
  private readonly voices: Voice[];
  private readonly echo: Echo;
  private readonly hall: Hall;
  private readonly guitar: Guitar;
  private instrument: Instrument = 'synth';

  constructor(readonly rate: number) {
    this.voices = Array.from({ length: VOICES }, () => new Voice(rate));
    this.echo = new Echo(rate, 0.33);
    this.hall = new Hall(rate, 2.4);
    this.guitar = new Guitar(rate);
  }

  get heldCount(): number {
    return this.guitar.heldCount + this.voices.reduce((n, v) => n + (v.key >= 0 ? 1 : 0), 0);
  }

  /** Held notes let go; their tails and echoes ring on under the new instrument. */
  play(instrument: Instrument): void {
    if (instrument === this.instrument) return;
    this.allOff();
    this.instrument = instrument;
  }

  noteOn(key: number, midi: number, velocity: number, brightness: number): void {
    if (this.instrument === 'guitar') return this.guitar.noteOn(key, midi, velocity, brightness);
    this.noteOff(key);
    const idle = this.voices.find((v) => v.stage === 'off');
    const quietest = () =>
      [...this.voices].sort((a, b) => +(a.key >= 0) - +(b.key >= 0) || a.level - b.level)[0];
    (idle ?? quietest()).start(key, midi, velocity, brightness);
  }

  noteGlide(key: number, midi: number): void {
    this.guitar.noteGlide(key, midi);
    this.held(key)?.slideTo(midi);
  }

  noteShape(key: number, brightness: number): void {
    this.guitar.noteShape(key, brightness);
    this.held(key)?.shape(brightness);
  }

  noteOff(key: number): void {
    this.guitar.noteOff(key);
    this.held(key)?.release();
  }

  allOff(): void {
    this.guitar.allOff();
    for (const v of this.voices) v.release();
  }

  render(left: Float32Array, right: Float32Array): void {
    for (let i = 0; i < left.length; i++) {
      let dry = 0;
      for (const v of this.voices) dry += v.next();
      dry = dry * 0.34 + this.guitar.next() * 0.2;
      this.echo.next(dry * 0.32);
      this.hall.next(dry * 0.16 + (this.echo.outL + this.echo.outR) * 0.06);
      left[i] = softLimit(dry + this.echo.outL + this.hall.outL * 0.5);
      right[i] = softLimit(dry + this.echo.outR + this.hall.outR * 0.5);
    }
  }

  private held(key: number): Voice | undefined {
    return this.voices.find((v) => v.key === key);
  }
}

/** Clean at normal levels, then bends smoothly and never passes 1. */
function softLimit(x: number): number {
  const a = Math.abs(x);
  if (a < 0.6) return x;
  return Math.sign(x) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
}
