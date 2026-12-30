import { describe, expect, it } from 'vitest';
import type { AudioReport, Layer, LayerEvent } from '../src/core/types';
import { Band } from '../src/audio/band';
import { patchOf } from '../src/audio/patches';

const RATE = 48000;
const DRY = { ...patchOf('bass').effects };

class Desk {
  readonly band = new Band(RATE);
  readonly reports: AudioReport[] = [];
  constructor(bpm = 120) {
    this.band.onReport = (r) => this.reports.push(r);
    this.band.run({ type: 'tempo', bpm });
    this.band.run({ type: 'sound', patch: 'pluck', effects: DRY });
  }
  render(seconds: number): Float32Array {
    const out = new Float32Array(Math.round((seconds * RATE) / 128) * 128);
    const right = new Float32Array(128);
    for (let i = 0; i < out.length; i += 128) this.band.render(out.subarray(i, i + 128), right);
    return out;
  }
  tap(key = 0, midi = 69) {
    this.band.run({ type: 'noteOn', key, midi, velocity: 0.8, brightness: 0.5 });
  }
  lift(key = 0) {
    this.band.run({ type: 'noteOff', key });
  }
  get recorded(): Layer | undefined {
    return this.reports.flatMap((r) => (r.type === 'recorded' ? [r.layer] : [])).at(-1);
  }
}

const hit = (beat: number, midi = 7): LayerEvent => ({
  beat,
  command: { type: 'noteOn', key: 0, midi, velocity: 1, brightness: 0.5 },
});
const layer = (events: LayerEvent[], over: Partial<Layer> = {}): Layer => ({
  id: 'a', name: 'A', patch: 'drums', effects: DRY, beats: 4, gain: 1, muted: false, events, ...over,
});

/** Times in seconds at which the sound jumps from quiet to loud. */
function onsets(x: Float32Array): number[] {
  const found: number[] = [];
  let quiet = RATE;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) > 0.02) {
      if (quiet > RATE * 0.05) found.push(i / RATE);
      quiet = 0;
    } else quiet++;
  }
  return found;
}

describe('clock', () => {
  it.each([60, 93, 160])('keeps a loop in time at %i bpm for a minute', (bpm) => {
    const desk = new Desk(bpm);
    desk.band.run({ type: 'layer', layer: layer([hit(0, 7), hit(2, 7)]) });
    desk.band.run({ type: 'transport', playing: true });
    const times = onsets(desk.render(60));
    expect(times.length).toBeGreaterThanOrEqual(Math.floor(bpm / 2));
    times.forEach((t, i) => expect(Math.abs(t - i * 2 * (60 / bpm))).toBeLessThan(0.003));
  });

  it('reports every beat once, and restarts from the top', () => {
    const desk = new Desk();
    desk.band.run({ type: 'transport', playing: true });
    desk.render(2.1);
    desk.band.run({ type: 'transport', playing: false });
    desk.render(0.5);
    desk.band.run({ type: 'transport', playing: true });
    desk.render(0.6);
    const beats = desk.reports.flatMap((r) => (r.type === 'beat' && r.playing ? [r.beat] : []));
    expect(beats).toEqual([0, 1, 2, 3, 4, 0, 1]);
  });

  it('stops every loop at once', () => {
    const desk = new Desk();
    desk.band.run({ type: 'layer', layer: layer([hit(0), hit(1), hit(2), hit(3)]) });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(1.6);
    desk.band.run({ type: 'transport', playing: false });
    desk.render(1.5);
    expect(onsets(desk.render(2))).toEqual([]);
  });
});

describe('keeping notes in time', () => {
  it('moves an early note to the next grid line', () => {
    const desk = new Desk();
    desk.band.run({ type: 'snap', grid: 0.5 });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(0.965); // 35 ms before beat 2 at 120 bpm
    desk.tap();
    const [first] = onsets(desk.render(0.5));
    expect(0.965 + first).toBeCloseTo(1, 2);
  });
  it('never holds a note back for long, however far off the beat it is', () => {
    for (const bpm of [60, 120, 160]) for (let at = 1; at < 1.6; at += 0.031) {
      const desk = new Desk();
      desk.band.run({ type: 'tempo', bpm });
      desk.band.run({ type: 'snap', grid: 0.25 });
      desk.band.run({ type: 'transport', playing: true });
      desk.render(at);
      desk.tap();
      expect(onsets(desk.render(0.3))[0]).toBeLessThan(0.052);
    }
  });
  it('plays a note that is only just late right away', () => {
    const desk = new Desk();
    desk.band.run({ type: 'snap', grid: 0.5 });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(1.03);
    desk.tap();
    expect(onsets(desk.render(0.3))[0]).toBeLessThan(0.006);
  });
  it('still plays a tap that ends before its grid line, and lets go of it', () => {
    const desk = new Desk();
    desk.band.run({ type: 'snap', grid: 0.5 });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(0.96);
    desk.tap();
    desk.render(0.02);
    desk.lift();
    expect(onsets(desk.render(0.4))).toHaveLength(1);
    expect(desk.band.heldCount).toBe(0);
  });
  it('adds no delay when the beat is not running', () => {
    const desk = new Desk();
    desk.band.run({ type: 'snap', grid: 0.5 });
    desk.render(0.33);
    desk.tap();
    expect(onsets(desk.render(0.2))[0]).toBeLessThan(0.006);
  });
});

describe('recording a loop', () => {
  it('counts in, records one bar, then repeats it', () => {
    const desk = new Desk();
    desk.band.run({ type: 'snap', grid: 0.25 });
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 4 });
    expect(onsets(desk.render(2))).toHaveLength(4); // four clicks
    for (const wait of [0.02, 0.48, 0.52]) {
      desk.render(wait);
      desk.tap();
      desk.render(0.1);
      desk.lift();
    }
    desk.render(0.9);
    const taken = desk.recorded!;
    expect(taken.patch).toBe('pluck');
    const on = taken.events.filter((e) => e.command.type === 'noteOn').map((e) => e.beat);
    expect(on).toEqual([0, 1.25, 2.5]);
    expect(taken.events.filter((e) => e.command.type === 'noteOff')).toHaveLength(3);
    // Once the first note has faded, two rounds of three notes.
    desk.render(0.35);
    expect(onsets(desk.render(4)).length).toBe(6);
  });

  it('joins at the next bar while music is playing, and leaves it playing', () => {
    const desk = new Desk();
    desk.band.run({ type: 'transport', playing: true });
    desk.render(2.6); // beat 5.2: bar 2 starts at beat 8
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 8 });
    desk.render(1.5);
    desk.tap();
    desk.render(0.2);
    desk.lift();
    desk.render(4);
    const [note] = desk.recorded!.events;
    // Beat 8.2 of the song is the same place in an eight-beat loop.
    expect(note.beat).toBeCloseTo(0.2, 1);
  });

  it('lets a note played a touch early into the loop, at its start', () => {
    const desk = new Desk();
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 4 });
    desk.render(1.92);
    desk.tap();
    desk.render(2.3);
    expect(desk.recorded!.events[0].beat).toBe(0);
  });

  it('ends notes that are still held when the loop closes', () => {
    const desk = new Desk();
    desk.band.run({ type: 'sound', patch: 'lead', effects: DRY });
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 4 });
    desk.render(3.5);
    desk.tap();
    desk.render(0.6);
    const events = desk.recorded!.events;
    expect(events.at(-1)).toMatchObject({ command: { type: 'noteOff', key: 0 } });
    expect(events.at(-1)!.beat).toBeLessThan(4);
  });

  it('keeps nothing when nothing was played, or when cancelled', () => {
    const desk = new Desk();
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 4 });
    desk.render(4.2);
    expect(desk.recorded!.events).toEqual([]);
    desk.band.run({ type: 'record', id: 'two', name: 'Two', beats: 4 });
    desk.band.run({ type: 'cancelRecord' });
    desk.tap();
    desk.render(6);
    expect(desk.recorded!.id).toBe('take');
  });

  it('records slides, and plays them back on the layer', () => {
    const desk = new Desk();
    desk.band.run({ type: 'sound', patch: 'lead', effects: DRY });
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 4 });
    desk.render(2.1);
    desk.tap();
    desk.render(0.3);
    desk.band.run({ type: 'noteGlide', key: 0, midi: 72 });
    desk.render(0.3);
    desk.lift();
    desk.render(1.5);
    expect(desk.recorded!.events.map((e) => e.command.type)).toEqual(['noteOn', 'noteGlide', 'noteOff']);
  });
});

describe('layers', () => {
  it('can be muted, turned down and removed without stopping the beat', () => {
    const desk = new Desk();
    const beatOnly = [hit(0), hit(1), hit(2), hit(3)];
    desk.band.run({ type: 'layer', layer: layer(beatOnly) });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(2);
    desk.band.run({ type: 'mixLayer', id: 'a', gain: 1, muted: true });
    desk.render(0.5);
    expect(onsets(desk.render(1.5))).toEqual([]);
    desk.band.run({ type: 'mixLayer', id: 'a', gain: 1, muted: false });
    desk.render(0.5);
    expect(onsets(desk.render(1.5)).length).toBeGreaterThanOrEqual(3);
    desk.band.run({ type: 'dropLayer', id: 'a' });
    desk.render(0.5);
    expect(onsets(desk.render(1.5))).toEqual([]);
  });

  it('carry on while the player changes instrument', () => {
    const desk = new Desk();
    desk.band.run({ type: 'layer', layer: layer([hit(0), hit(1), hit(2), hit(3)]) });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(1.2);
    desk.band.run({ type: 'sound', patch: 'guitar', effects: patchOf('guitar').effects });
    expect(onsets(desk.render(2)).length).toBe(4);
  });

  it('a full band fits comfortably in real time', () => {
    const desk = new Desk();
    ['drums', 'bass', 'pad', 'guitar', 'bell', 'air'].forEach((patch, i) =>
      desk.band.run({
        type: 'layer',
        layer: layer(
          [0, 1, 2, 3].flatMap((b) => [0, 4, 7].map((n) => ({
            beat: b, command: { type: 'noteOn' as const, key: n, midi: patch === 'drums' ? n : 60 + n, velocity: 0.8, brightness: 0.5 },
          }))),
          { id: String(i), patch, effects: patchOf(patch).effects },
        ),
      }),
    );
    desk.band.run({ type: 'transport', playing: true });
    desk.render(1);
    const start = performance.now();
    desk.render(4);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('strumming', () => {
  const chord = [45, 52, 57, 60, 64];
  const strum = (midis: number[] | null, down = true) =>
    ({ type: 'strum', midis, down, velocity: 0.8 }) as const;

  it('sounds every string, a moment apart', () => {
    const desk = new Desk();
    desk.band.run({ type: 'sound', patch: 'guitar', effects: patchOf('guitar').effects });
    desk.band.run(strum(chord));
    expect(desk.band.heldCount).toBe(1);
    desk.render(0.1);
    expect(desk.band.heldCount).toBe(5);
  });

  it('follows the song when no chord is held, and records what it was', () => {
    const desk = new Desk();
    desk.band.run({ type: 'sound', patch: 'guitar', effects: patchOf('guitar').effects });
    desk.band.run({ type: 'progression', chords: [[57, 60, 64], [53, 57, 60]] });
    desk.band.run({ type: 'record', id: 'take', name: 'Take', beats: 8 });
    desk.render(2.1);
    desk.band.run(strum(null));
    desk.render(2);
    desk.band.run(strum(null, false));
    desk.render(2.5);
    const strums = desk.recorded!.events.flatMap((e) => (e.command.type === 'strum' ? [e.command.midis] : []));
    expect(strums).toEqual([[57, 60, 64], [53, 57, 60]]);
  });

  it('strums by itself in time, only while a chord is held', () => {
    const desk = new Desk();
    desk.band.run({ type: 'sound', patch: 'guitar-clean', effects: DRY });
    desk.band.run({ type: 'autoStrum', on: true });
    desk.band.run({ type: 'transport', playing: true });
    desk.render(2);
    expect(desk.band.heldCount).toBe(0);
    desk.band.run({ type: 'chord', midis: chord });
    desk.render(2);
    expect(desk.band.heldCount).toBe(5);
  });
});
