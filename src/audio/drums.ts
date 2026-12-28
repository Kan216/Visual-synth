import { cutoff, Filter, glide, Noise, sine, TAU, type Instrument } from './blocks';

/** The pads, lowest first. A drum's "note" is its place in this list. */
export const DRUMS = [
  'Kick', 'Snare', 'Clap', 'Hat', 'Open hat', 'Low tom', 'High tom', 'Rim', 'Bell', 'Crash',
] as const;

export interface KitSettings {
  /** 1 is natural pitch. */
  tune: number;
  /** 1 is natural length. */
  length: number;
  /** Extra weight and bite. */
  dirt: number;
  /** Highest frequency let through, in hertz. */
  top: number;
}

interface Recipe {
  /** Drum skin: starting and settled pitch, fall time, ring time, level. */
  tone?: [from: number, to: number, fall: number, ring: number, level: number];
  /** Noise: ring time, level, filter in hertz, and whether it is a band or everything above. */
  noise?: [ring: number, level: number, hz: number, kind: 'high' | 'band'];
  /** Clashing square waves, for metal: ring time, level, base pitch. */
  metal?: [ring: number, level: number, hz: number];
  /** Repeats the noise's start, like several hands clapping. */
  hands?: number;
}

const RECIPES: Recipe[] = [
  { tone: [190, 47, 0.028, 0.16, 1.15], noise: [0.004, 0.35, 2500, 'high'] },
  { tone: [270, 182, 0.02, 0.07, 0.6], noise: [0.075, 0.62, 1600, 'high'] },
  { noise: [0.09, 1.5, 1250, 'band'], hands: 3 },
  { noise: [0.022, 0.3, 7500, 'high'], metal: [0.02, 0.22, 420] },
  { noise: [0.14, 0.26, 7000, 'high'], metal: [0.15, 0.2, 420] },
  { tone: [150, 88, 0.06, 0.17, 0.85], noise: [0.01, 0.12, 900, 'band'] },
  { tone: [230, 145, 0.05, 0.14, 0.8], noise: [0.01, 0.12, 1200, 'band'] },
  { tone: [1750, 1650, 0.004, 0.012, 0.6], noise: [0.008, 0.5, 2400, 'band'] },
  { metal: [0.09, 0.34, 560] },
  { noise: [0.55, 0.3, 5200, 'high'], metal: [0.6, 0.14, 390] },
];
const CLASH = [1, 1.342, 1.523, 1.78, 2.13, 2.71];

class Drum {
  on = false;
  private since = 0;
  private velocity = 1;
  private phase = 0;
  private toneAmp = 0;
  private noiseAmp = 0;
  private metalAmp = 0;
  private readonly noise = new Noise();
  private readonly filter = new Filter();
  private readonly shine = new Filter();
  private readonly clash = new Float64Array(6);
  private readonly k;

  constructor(private readonly rate: number, private readonly r: Recipe, private readonly kit: KitSettings) {
    this.k = {
      tone: glide((r.tone?.[3] ?? 1) * kit.length, rate),
      noise: glide((r.noise?.[0] ?? 1) * kit.length, rate),
      metal: glide((r.metal?.[0] ?? 1) * kit.length, rate),
      g: cutoff((r.noise?.[2] ?? 1000) * kit.tune, rate),
      shine: cutoff(r.metal ? r.metal[2] * (r.noise ? 14 : 1.8) : 1000, rate),
    };
  }
  hit(velocity: number): void {
    this.on = true;
    this.since = 0;
    this.velocity = velocity;
    this.phase = 0;
    this.toneAmp = this.noiseAmp = this.metalAmp = 1;
  }
  choke(): void {
    this.noiseAmp *= 0.05;
    this.metalAmp *= 0.05;
  }
  next(): number {
    if (!this.on) return 0;
    const { r, kit, k } = this;
    this.since += 1 / this.rate;
    let x = 0;
    if (r.tone) {
      const [from, to, fall, , level] = r.tone;
      const hz = (to + (from - to) * Math.exp(-this.since / fall)) * kit.tune;
      this.phase = (this.phase + hz / this.rate) % 1;
      this.toneAmp -= this.toneAmp * k.tone;
      x += sine(this.phase) * this.toneAmp * level;
    }
    if (r.noise) {
      const [, level, , kind] = r.noise;
      this.noiseAmp -= this.noiseAmp * k.noise;
      let amp = this.noiseAmp;
      if (r.hands && this.since < 0.011 * r.hands) amp *= 1 - ((this.since % 0.011) / 0.011) * 0.9;
      this.filter.next(this.noise.next(), k.g, kind === 'band' ? 0.6 : 1.2);
      x += (kind === 'band' ? this.filter.band : this.filter.high) * amp * level;
    }
    if (r.metal) {
      const [, level, base] = r.metal;
      this.metalAmp -= this.metalAmp * k.metal;
      let m = 0;
      const voices = r.noise ? 6 : 2;
      for (let i = 0; i < voices; i++) {
        this.clash[i] = (this.clash[i] + (base * kit.tune * (r.noise ? CLASH[i] : i ? 1.5 : 1)) / this.rate) % 1;
        m += this.clash[i] < 0.5 ? 1 : -1;
      }
      this.shine.next(m / voices, k.shine, 1);
      x += (r.noise ? this.shine.high : this.shine.band * 2) * this.metalAmp * level;
    }
    if (this.toneAmp * +!!r.tone + this.noiseAmp * +!!r.noise + this.metalAmp * +!!r.metal < 0.0005) this.on = false;
    // A sharp start is the point of a drum, but not a one-sample cliff.
    return x * this.velocity * Math.min(1, this.since * 2500);
  }
}

/** A synthesized drum kit. Hits ring for their own time; letting go does nothing. */
export class DrumKit implements Instrument {
  private readonly drums: Drum[];
  private readonly soften: number;
  private s1 = 0;
  private s2 = 0;
  private readonly down = new Map<number, number>();
  constructor(rate: number, private readonly kit: KitSettings) {
    this.drums = RECIPES.map((r) => new Drum(rate, r, kit));
    this.soften = kit.top >= 16000 ? 1 : 1 - Math.exp((-TAU * kit.top) / rate);
  }
  get heldCount(): number {
    return this.down.size;
  }
  get silent(): boolean {
    return !this.drums.some((d) => d.on);
  }
  noteOn(key: number, midi: number, velocity: number): void {
    const pad = Math.max(0, Math.min(DRUMS.length - 1, Math.round(midi)));
    this.down.set(key, pad);
    if (pad === 3) this.drums[4].choke();
    this.drums[pad].hit(velocity);
  }
  /** Sliding a held hand across the pads plays them. */
  noteGlide(key: number, midi: number): void {
    if (this.down.has(key) && this.down.get(key) !== midi) this.noteOn(key, midi, 0.7);
  }
  noteBend(): void {}
  noteShape(): void {}
  noteOff(key: number): void {
    this.down.delete(key);
  }
  allOff(): void {
    this.down.clear();
  }
  next(): number {
    let x = 0;
    for (const d of this.drums) x += d.next();
    if (this.kit.dirt > 0) x = Math.tanh(x * (1 + this.kit.dirt * 3)) / (1 + this.kit.dirt * 0.9);
    if (this.soften === 1) return x;
    this.s1 += this.soften * (x - this.s1);
    this.s2 += this.soften * (this.s1 - this.s2);
    return this.s2;
  }
}
