import type { AudioCommand, AudioReport, Effects, Layer, LayerEvent, MusicCommand } from '../core/types';
import { softLimit, type Instrument } from './blocks';
import { EffectChain, Echo, Hall } from './effects';
import { patchOf, type Patch } from './patches';

/** Everything is timed in slices this long, about 1.3 ms. */
const SLICE = 64;
/** Beats in a bar. */
const BAR = 4;
/** Seconds between neighbouring strings in a strum, for a soft and a hard one. */
const BRUSH = [0.019, 0.008];
/** No note is held back for longer than this to put it on the beat. */
const LONGEST_WAIT_S = 0.045;
/** Keys used by strummed strings. */
const STRUM_KEY = 200;

/** One player in the band: an instrument with its own effects and fader. */
class Channel {
  readonly chain: EffectChain;
  patch: Patch;
  gain = 1;
  volume = 1;
  level = 0;
  private gainNow = 1;
  private instrument: Instrument;
  /** The previous instrument, while its last notes ring out. */
  private leaving: Instrument | null = null;
  private quiet = 0;

  constructor(private readonly rate: number, patch: string, effects: Effects) {
    this.patch = patchOf(patch);
    this.instrument = this.patch.make(rate);
    this.level = this.patch.level;
    this.chain = new EffectChain(rate);
    this.chain.set(effects, true);
  }

  get heldCount(): number {
    return this.instrument.heldCount;
  }

  sound(id: string, effects: Effects): void {
    this.chain.set(effects);
    if (id === this.patch.id) return;
    this.instrument.allOff();
    this.leaving = this.instrument;
    this.patch = patchOf(id);
    this.instrument = this.patch.make(this.rate);
  }

  run(c: MusicCommand): void {
    const { instrument: i, patch } = this;
    switch (c.type) {
      case 'noteOn':
        this.chain.tone = c.brightness;
        this.chain.touch = c.velocity;
        i.noteOn(c.key, c.midi + patch.shift, c.velocity, c.brightness);
        break;
      case 'noteGlide':
        i.noteGlide(c.key, c.midi + patch.shift);
        break;
      case 'noteBend':
        i.noteBend(c.key, c.by);
        break;
      case 'noteShape':
        this.chain.tone = c.brightness;
        i.noteShape(c.key, c.brightness);
        break;
      case 'noteOff':
        i.noteOff(c.key);
        break;
      case 'volume':
        this.volume = c.value;
        break;
      case 'allOff':
        i.allOff();
        break;
    }
  }

  /** Adds this channel to the mix. Returns quickly when there is nothing to hear. */
  mix(l: Float32Array, r: Float32Array, echo: Float32Array, hall: Float32Array, n: number): void {
    if (this.leaving?.silent) this.leaving = null;
    this.quiet = this.instrument.silent && !this.leaving ? this.quiet + n : 0;
    // Chorus and phaser tails are over within a tenth of a second.
    if (this.quiet > this.rate * 0.1) return;
    const target = this.gain * this.volume;
    for (let i = 0; i < n; i++) {
      this.gainNow += (target - this.gainNow) * 0.0015;
      this.level += (this.patch.level - this.level) * 0.0008;
      let x = this.instrument.next();
      if (this.leaving) x += this.leaving.next();
      this.chain.next(x);
      const g = this.gainNow * this.level;
      const a = this.chain.outL * g;
      const b = this.chain.outR * g;
      l[i] += a;
      r[i] += b;
      const mid = (a + b) * 0.5;
      echo[i] += mid * this.chain.delaySend;
      hall[i] += mid * this.chain.reverbSend;
    }
  }
}

/** A looping part and its place in the loop. */
class Player {
  readonly channel: Channel;
  private next = 0;
  private base = 0;
  constructor(public layer: Layer, rate: number, beat: number) {
    this.channel = new Channel(rate, layer.patch, layer.effects);
    this.apply(layer, beat);
  }
  apply(layer: Layer, beat: number): void {
    this.layer = layer;
    this.channel.sound(layer.patch, layer.effects);
    this.channel.run({ type: 'allOff' });
    this.channel.gain = layer.muted ? 0 : layer.gain;
    this.seek(beat);
  }
  seek(beat: number): void {
    const { beats, events } = this.layer;
    this.base = Math.floor(beat / beats) * beats;
    this.next = events.findIndex((e) => this.base + e.beat >= beat - 1e-6);
    if (this.next < 0) {
      this.next = 0;
      this.base += beats;
    }
  }
  advance(until: number, play: (c: MusicCommand) => void): void {
    const { events, beats } = this.layer;
    if (!events.length) return;
    while (this.base + events[this.next].beat < until) {
      play(events[this.next].command);
      if (++this.next === events.length) {
        this.next = 0;
        this.base += beats;
      }
    }
  }
}

interface Take {
  id: string;
  name: string;
  beats: number;
  start: number;
  events: LayerEvent[];
  /** How far each key's note was moved to meet the grid. */
  moved: Map<number, number>;
  patch: string;
  effects: Effects;
}

const isMusic = (c: AudioCommand): c is MusicCommand =>
  c.type.startsWith('note') || c.type === 'strum' || c.type === 'volume' || c.type === 'allOff';

/**
 * The whole band: the live player, every looping layer, the clock they share
 * and the recorder. The clock counts samples, so nothing musical ever depends
 * on a timer in the interface. Plain arithmetic: tests run exactly this code.
 */
export class Band {
  onReport: (report: AudioReport) => void = () => {};

  private readonly live: Channel;
  private readonly players = new Map<string, Player>();
  private readonly click: Channel;
  private preview: Channel | null = null;
  private readonly echo: Echo;
  private readonly hall: Hall;
  private readonly echoIn = new Float32Array(SLICE);
  private readonly hallIn = new Float32Array(SLICE);

  private liveEffects: Effects;
  private bpm = 90;
  private playing = false;
  /** Beats since the start. Negative while counting in. */
  private beat = 0;
  private lastBeat = -Infinity;
  private grid = 0;
  private waiting: { beat: number; command: MusicCommand }[] = [];
  /** Things due at a sample count rather than a beat: strummed strings, previews. */
  private timed: { at: number; run: () => void }[] = [];
  private samples = 0;
  private progression: number[][] = [];
  private chord: number[] | null = null;
  private autoStrum = false;
  /** Strums since the start, to move the chords along when no beat does. */
  private freeStrums = 0;
  private told = -1;
  private take: Take | null = null;

  constructor(readonly rate: number) {
    const lead = patchOf('lead');
    this.liveEffects = lead.effects;
    this.live = new Channel(rate, lead.id, lead.effects);
    this.click = new Channel(rate, 'drums', patchOf('bass').effects);
    this.click.gain = 0.5;
    this.echo = new Echo(rate, 0.33);
    this.hall = new Hall(rate, 2.4);
  }

  get heldCount(): number {
    return this.live.heldCount;
  }

  /** Lets go of everything the hands are holding. Loops play on. */
  releaseLive(): void {
    this.waiting = [];
    this.play({ type: 'allOff' });
  }

  run(c: AudioCommand): void {
    if (isMusic(c)) return this.perform(c);
    switch (c.type) {
      case 'depth':
        this.live.chain.depth = c.value;
        break;
      case 'chord':
        this.chord = c.midis;
        break;
      case 'sound':
        this.releaseLive();
        this.liveEffects = c.effects;
        this.live.sound(c.patch, c.effects);
        break;
      case 'effects':
        this.liveEffects = c.effects;
        this.live.chain.set(c.effects);
        break;
      case 'transport':
        if (c.playing) this.start(0);
        else this.stop();
        break;
      case 'tempo':
        this.bpm = Math.min(160, Math.max(60, c.bpm));
        // Echoes land on the dotted eighth note.
        this.echo.seconds = (0.75 * 60) / this.bpm;
        break;
      case 'snap':
        this.grid = c.grid;
        break;
      case 'progression':
        this.progression = c.chords;
        this.freeStrums = 0;
        this.told = -1;
        if (c.chords.length) this.place();
        break;
      case 'autoStrum':
        this.autoStrum = c.on;
        break;
      case 'layer': {
        const player = this.players.get(c.layer.id);
        if (player) player.apply(c.layer, Math.max(0, this.beat));
        else this.players.set(c.layer.id, new Player(c.layer, this.rate, Math.max(0, this.beat)));
        break;
      }
      case 'mixLayer': {
        const player = this.players.get(c.id);
        if (player) player.channel.gain = c.muted ? 0 : c.gain;
        break;
      }
      case 'dropLayer':
        this.players.delete(c.id);
        break;
      case 'record':
        this.record(c.id, c.name, c.beats);
        break;
      case 'cancelRecord':
        if (this.take) this.onReport({ type: 'recording', state: 'off', beatsLeft: 0 });
        this.take = null;
        break;
      case 'preview':
        this.audition(c.patch, c.effects, c.notes);
        break;
    }
  }

  render(left: Float32Array, right: Float32Array): void {
    left.fill(0);
    right.fill(0);
    for (let from = 0; from < left.length; from += SLICE) {
      const n = Math.min(SLICE, left.length - from);
      if (this.playing) this.tick(n);
      if (this.timed.length) this.runTimed(n);
      this.samples += n;
      this.slice(left.subarray(from, from + n), right.subarray(from, from + n), n);
    }
  }

  private slice(l: Float32Array, r: Float32Array, n: number): void {
    const { echoIn, hallIn, echo, hall } = this;
    echoIn.fill(0);
    hallIn.fill(0);
    this.live.mix(l, r, echoIn, hallIn, n);
    this.click.mix(l, r, echoIn, hallIn, n);
    this.preview?.mix(l, r, echoIn, hallIn, n);
    for (const p of this.players.values()) p.channel.mix(l, r, echoIn, hallIn, n);
    for (let i = 0; i < n; i++) {
      echo.next(echoIn[i]);
      hall.next(hallIn[i] + (echo.outL + echo.outR) * 0.06);
      l[i] = softLimit(l[i] + echo.outL + hall.outL * 0.5);
      r[i] = softLimit(r[i] + echo.outR + hall.outR * 0.5);
    }
  }

  /* ---------- The clock ---------- */

  private start(at: number): void {
    this.playing = true;
    this.beat = at;
    this.lastBeat = -Infinity;
    for (const p of this.players.values()) p.seek(0);
  }

  private stop(): void {
    this.playing = false;
    this.beat = 0;
    this.freeStrums = 0;
    if (this.take) this.run({ type: 'cancelRecord' });
    this.flushWaiting(Infinity);
    for (const p of this.players.values()) p.channel.run({ type: 'allOff' });
    this.onReport({ type: 'beat', beat: 0, playing: false });
  }

  private tick(n: number): void {
    const until = this.beat + (n / this.rate) * (this.bpm / 60);
    const whole = Math.floor(until - 1e-9);
    if (whole > this.lastBeat && whole >= this.beat - 1e-6) {
      this.lastBeat = whole;
      if (until <= 0 || whole < 0) {
        this.click.run({ type: 'noteOn', key: 1, midi: 7, velocity: whole % BAR === 0 ? 1 : 0.6, brightness: 1 });
      }
      this.onReport({ type: 'beat', beat: whole, playing: true });
      if (whole % BAR === 0 && this.progression.length) this.place();
      if (this.take) {
        const { start, beats } = this.take;
        const on = whole >= start;
        this.onReport({ type: 'recording', state: on ? 'on' : 'waiting', beatsLeft: on ? start + beats - whole : start - whole });
      }
    }
    if (until > 0) {
      for (const p of this.players.values()) p.advance(until, (c) => this.dispatch(c, p.channel));
      if (this.autoStrum && this.chord) this.strumAlong(until);
      this.flushWaiting(until);
    }
    if (this.take && until >= this.take.start + this.take.beats) this.finishTake();
    this.beat = until;
  }

  /** Down on the beat, up between, lighter where the drums are not. */
  private strumAlong(until: number): void {
    const bar = Math.floor(until / BAR);
    for (const [at, down, velocity] of [[0, true, 0.9], [1.5, true, 0.6], [2, false, 0.5], [2.5, true, 0.8], [3.5, false, 0.55]] as const) {
      const when = bar * BAR + at;
      if (when >= this.beat - 1e-9 && when < until) {
        this.play({ type: 'strum', midis: this.chord, down, velocity });
      }
    }
  }

  /* ---------- Playing live ---------- */

  /** Plays now, or on the next grid line if notes are being kept in time. */
  private perform(c: MusicCommand): void {
    const strikes = c.type === 'noteOn' || c.type === 'strum';
    if (!this.playing || this.beat < 0 || !this.grid) return this.play(c);
    const key = 'key' in c ? c.key : -1;
    const queued = this.waiting.filter((w) => 'key' in w.command && w.command.key === key).at(-1);
    if (!strikes) {
      if (!queued) return this.play(c);
      // Keep a note's story in order: it cannot end before it has begun.
      const extra = c.type === 'noteOff' ? 0.12 : 0;
      this.waiting.push({ beat: queued.beat + extra, command: c });
      return;
    }
    const past = this.beat / this.grid - Math.floor(this.beat / this.grid);
    // Only a note that is nearly on time waits. Any longer would feel like a slow phone.
    const wait = ((1 - past) * this.grid * 60) / this.bpm;
    if (wait > LONGEST_WAIT_S && !queued) return this.play(c);
    this.waiting.push({ beat: (Math.floor(this.beat / this.grid) + 1) * this.grid, command: c });
  }

  private flushWaiting(until: number): void {
    if (!this.waiting.length) return;
    const due = this.waiting.filter((w) => w.beat < until);
    if (!due.length) return;
    this.waiting = this.waiting.filter((w) => w.beat >= until);
    for (const w of due) this.play(w.command, w.beat);
  }

  /** Sounds on the live channel, and goes on the record. */
  private play(c: MusicCommand, at = this.beat): void {
    // The chord depends on when it is played, so write down which one it was.
    if (c.type === 'strum' && !c.midis) {
      c = { ...c, midis: this.chordNow() };
      if (!this.playing) this.freeStrums++;
    }
    if (this.take) this.write(this.take, c, at);
    this.dispatch(c, this.live);
  }

  private chordNow(): number[] | null {
    if (this.chord) return this.chord;
    if (!this.progression.length) return null;
    return this.progression[this.place()];
  }

  /** Where the song is in its chords. Without a beat, four strums make a bar. */
  private place(): number {
    const bars = this.playing ? Math.max(0, this.beat) / BAR : this.freeStrums / 4;
    const index = Math.floor(bars + 1e-6) % this.progression.length;
    if (index !== this.told) this.onReport({ type: 'chord', index });
    return (this.told = index);
  }

  private dispatch(c: MusicCommand, channel: Channel): void {
    if (c.type !== 'strum') return channel.run(c);
    const midis = c.midis ?? this.chordNow();
    if (!midis) return;
    const order = c.down ? midis : [...midis].reverse();
    const gap = (BRUSH[0] + (BRUSH[1] - BRUSH[0]) * c.velocity) * this.rate;
    order.forEach((midi, i) => {
      const key = STRUM_KEY + (c.down ? i : midis.length - 1 - i);
      const velocity = c.velocity * (1 - i * 0.05);
      const hit = () => channel.run({ type: 'noteOn', key, midi, velocity, brightness: channel.chain.tone });
      if (i === 0) hit();
      else this.timed.push({ at: this.samples + gap * i, run: hit });
    });
    // Strings the last chord used and this one does not are damped by the hand.
    for (let i = midis.length; i < 6; i++) channel.run({ type: 'noteOff', key: STRUM_KEY + i });
  }

  private runTimed(n: number): void {
    const until = this.samples + n;
    const due = this.timed.filter((t) => t.at < until);
    if (!due.length) return;
    this.timed = this.timed.filter((t) => t.at >= until);
    for (const t of due) t.run();
  }

  private audition(patch: string, effects: Effects, notes: { at: number; midi: number; length: number }[]): void {
    this.preview?.run({ type: 'allOff' });
    if (this.preview) this.preview.sound(patch, effects);
    else this.preview = new Channel(this.rate, patch, effects);
    const channel = this.preview;
    notes.forEach(({ at, midi, length }, i) => {
      const key = 300 + (i % 8);
      const start = this.samples + at * this.rate;
      const mine = () => this.preview === channel && channel.patch.id === patch;
      this.timed.push({ at: start, run: () => mine() && channel.run({ type: 'noteOn', key, midi, velocity: 0.8, brightness: 0.55 }) });
      this.timed.push({ at: start + length * this.rate, run: () => channel.run({ type: 'noteOff', key }) });
    });
  }

  /* ---------- Recording ---------- */

  private record(id: string, name: string, beats: number): void {
    let start = 0;
    if (!this.playing) {
      // A bar of clicks to get your hands in place.
      this.start(-BAR);
    } else {
      start = Math.ceil(Math.max(0, this.beat) / BAR) * BAR;
      if (start - this.beat < 2) start += BAR;
    }
    this.take = { id, name, beats, start, events: [], moved: new Map(), patch: this.live.patch.id, effects: this.liveEffects };
    this.onReport({ type: 'recording', state: 'waiting', beatsLeft: start - this.beat });
  }

  private write(take: Take, c: MusicCommand, at: number): void {
    if (c.type === 'allOff' && !take.moved.size) return;
    const strikes = c.type === 'noteOn' || c.type === 'strum';
    // A first note played a touch early belongs to the loop.
    if (at < take.start - (strikes ? 0.3 : 0)) return;
    let beat = at;
    if (strikes) {
      if (this.grid) beat = Math.round(at / this.grid) * this.grid;
      beat = Math.max(take.start, beat);
      if (!take.events.length) {
        take.patch = this.live.patch.id;
        take.effects = this.liveEffects;
      }
      if ('key' in c) take.moved.set(c.key, beat - at);
    } else if ('key' in c) {
      if (!take.moved.has(c.key)) return;
      beat = at + take.moved.get(c.key)!;
      if (c.type === 'noteOff') {
        take.moved.delete(c.key);
        beat += 0.05;
      }
    }
    take.events.push({ beat, command: c });
  }

  private finishTake(): void {
    const take = this.take!;
    this.take = null;
    const end = take.start + take.beats;
    // Notes still held stop at the seam, or they would never stop.
    for (const key of take.moved.keys()) take.events.push({ beat: end - 0.02, command: { type: 'noteOff', key } });
    const strums = take.events.some((e) => e.command.type === 'strum');
    if (strums) for (let i = 0; i < 6; i++) take.events.push({ beat: end - 0.02, command: { type: 'noteOff', key: STRUM_KEY + i } });
    const events = take.events
      .map((e, order) => ({ beat: e.beat % take.beats, command: e.command, order }))
      .sort((a, b) => a.beat - b.beat || a.order - b.order)
      .map(({ beat, command }) => ({ beat, command }));
    this.onReport({ type: 'recording', state: 'off', beatsLeft: 0 });
    if (!events.some((e) => e.command.type === 'noteOn' || e.command.type === 'strum')) {
      this.onReport({ type: 'recorded', layer: this.toLayer(take, []) });
      return;
    }
    const layer = this.toLayer(take, events);
    this.players.set(layer.id, new Player(layer, this.rate, this.beat));
    this.onReport({ type: 'recorded', layer });
  }

  private toLayer(take: Take, events: LayerEvent[]): Layer {
    const { id, name, patch, effects, beats } = take;
    return { id, name, patch, effects, beats, gain: 1, muted: false, events };
  }
}
