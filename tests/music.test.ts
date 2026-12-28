import { describe, expect, it } from 'vitest';
import { patchOf, PATCHES } from '../src/audio/patches';
import { BASSES, BEATS, PADS } from '../src/music/backing';
import { COMMON_CHORDS, fretsIn, onGuitar } from '../src/music/fretboard';
import { MOODS } from '../src/music/moods';
import { chordOn, harmony, ladderFor, noteName, SCALES, type ScaleName } from '../src/music/scale';
import { FIRST_SETUP, planFor, withMood } from '../src/music/setup';

const scales = Object.keys(SCALES) as ScaleName[];
const PARENTS: Partial<Record<ScaleName, ScaleName>> = { minorPentatonic: 'minor', majorPentatonic: 'major', dorian: 'dorian', minor: 'minor' };

describe('scales', () => {
  it('starts out with the notes the app always had', () =>
    expect(ladderFor(9, 'minorPentatonic')).toEqual([57, 60, 62, 64, 67, 69, 72, 74, 76, 79, 81]));
  it.each(scales)('%s climbs evenly in every key', (scale) => {
    for (let key = 0; key < 12; key++) {
      const ladder = ladderFor(key, scale);
      expect(ladder[0] % 12).toBe(key);
      expect(ladder.at(-1)! % 12).toBe(key);
      ladder.slice(1).forEach((n, i) => expect(n).toBeGreaterThan(ladder[i]));
      expect(ladder[0]).toBeGreaterThanOrEqual(52);
      expect(ladder[0]).toBeLessThan(64);
    }
  });
});

describe('chords', () => {
  it('names the chords of a key', () => {
    expect([1, 6, 3, 7].map((d) => chordOn(d, 9, 'minorPentatonic').name)).toEqual(['Am', 'F', 'C', 'G']);
    expect([1, 2, 3, 4, 5, 6, 7].map((d) => chordOn(d, 0, 'major').name)).toEqual(['C', 'Dm', 'Em', 'F', 'G', 'Am', 'B°']);
  });
  it('adds notes that stay in the key', () => {
    for (const scale of ['minorPentatonic', 'majorPentatonic', 'minor', 'dorian'] as const) {
      for (let key = 0; key < 12; key++) {
        const allowed = new Set(SCALES[PARENTS[scale]!].map((s) => (s + key) % 12));
        for (const midi of ladderFor(key, scale)) {
          const above = harmony(midi, key, scale);
          expect(above).toHaveLength(2);
          for (const n of above) {
            expect(n).toBeGreaterThan(2);
            expect(allowed.has((midi + n) % 12)).toBe(true);
          }
        }
      }
    }
  });
  it('fingers the nine common chords as guitarists do', () => {
    expect(COMMON_CHORDS.map((c) => c.name).sort()).toEqual(['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G']);
    const am = COMMON_CHORDS.find((c) => c.name === 'Am')!;
    expect(am.midis).toEqual([45, 52, 57, 60, 64]);
  });
  it('finds a playable, correct shape for every chord in every key', () => {
    for (let key = 0; key < 12; key++)
      for (const scale of scales)
        for (let d = 1; d <= 7; d++) {
          const chord = chordOn(d, key, scale);
          const shape = onGuitar(chord);
          const classes = new Set(chord.notes.map((n) => n % 12));
          expect(shape.midis.length).toBeGreaterThanOrEqual(4);
          expect(shape.midis.every((n) => classes.has(n % 12)), `${chord.name} ${shape.frets}`).toBe(true);
          expect(new Set(shape.midis.map((n) => n % 12)).size).toBe(3);
          const fretted = shape.frets.filter((f) => f > 0);
          expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(3);
        }
  });
  it('knows which frets fit the key', () => {
    const frets = fretsIn(1, new Set([9, 0, 2, 4, 7]));
    expect(frets).toEqual([0, 3, 5, 7, 10, 12]);
  });
});

describe('moods', () => {
  it('has the eight from the brief, using sounds and patterns that exist', () => {
    expect(MOODS.map((m) => m.name)).toEqual(['Chill', 'Lo-fi', 'Electronic', 'Cinematic', 'Dreamy', 'Retro', 'Ambient', 'Dance']);
    const ids = PATCHES.map((p) => p.id);
    for (const m of MOODS) {
      expect(ids).toEqual(expect.arrayContaining([m.patch, m.kit, m.bassPatch, m.padPatch]));
      expect(BEATS[m.drums] && BASSES[m.bass] && PADS[m.pad]).toBeTruthy();
      expect(patchOf(m.kit).family).toBe('drums');
      expect(m.bpm).toBeGreaterThanOrEqual(60);
      expect(m.bpm).toBeLessThanOrEqual(160);
    }
  });

  it.each(MOODS.map((m) => m.id))('%s: every backing note fits what the player can play', (id) => {
    const setup = withMood(FIRST_SETUP, id);
    const plan = planFor(setup);
    const parent = PARENTS[setup.scale] ?? setup.scale;
    // A dominant chord may borrow; everything here is chosen not to.
    const allowed = new Set(SCALES[parent].map((s) => (s + setup.key) % 12));
    for (const n of plan.ladder) expect(allowed.has(n % 12)).toBe(true);
    for (const layer of plan.layers) {
      const beats = layer.events.map((e) => e.beat);
      expect([...beats].sort((a, b) => a - b)).toEqual(beats);
      expect(beats.every((b) => b >= 0 && b < layer.beats)).toBe(true);
      expect(16 % layer.beats).toBe(0);
      if (layer.id === 'backing-drums') continue;
      for (const { command: c } of layer.events) if (c.type === 'noteOn') expect(allowed.has(c.midi % 12), noteName(c.midi)).toBe(true);
    }
  });

  it('never leaves a note hanging in a backing part', () => {
    for (const m of MOODS)
      for (const layer of planFor(withMood(FIRST_SETUP, m.id)).layers) {
        const held = new Map<number, number>();
        for (const turn of [0, 1]) for (const { command: c } of layer.events) {
          if (c.type === 'noteOn') {
            if (turn) expect(held.get(c.key) ?? 0, `${m.id} ${layer.id}`).toBe(0);
            held.set(c.key, 1);
          }
          if (c.type === 'noteOff') held.set(c.key, 0);
        }
      }
  });
});

it('a drum kit puts drums on the ladder', () => {
  const plan = planFor({ ...FIRST_SETUP, patch: 'drums' });
  expect(plan.labels.slice(0, 3)).toEqual(['Kick', 'Snare', 'Clap']);
  expect(plan.ladder).toHaveLength(10);
});
