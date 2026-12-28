import type { Effects, Layer, LayerEvent } from '../core/types';
import { patchOf } from '../audio/patches';
import type { Chord } from './scale';

/**
 * The parts the app plays by itself: drums, bass and chords. They are built
 * as ordinary layers, so the audio thread treats them like recorded loops.
 */

const BAR = 4;
const SIXTEENTH = 0.25;

/** One line per drum pad, sixteen steps a bar. X is loud, x normal, o a ghost note. */
interface Beat {
  name: string;
  /** How late every second sixteenth is, as a share of a sixteenth. */
  swing: number;
  /** Pad number to its bars. Two bars unless a line has one. */
  pads: Record<number, string>;
}

export const BEATS: Record<string, Beat> = {
  none: { name: 'No drums', swing: 0, pads: {} },
  'laid-back': { name: 'Laid back', swing: 0.18, pads: {
    0: 'X.......x.x..... X..o....x.....x.', 1: '....X.......X... ....X.......X..o', 3: 'x.o.x.o.x.o.x.o. x.o.x.o.x.o.x.oo' } },
  dusty: { name: 'Dusty', swing: 0.34, pads: {
    0: 'X..x......x..... X.....x..x......', 1: '....X..o....X... ....X..o.o..X...', 3: 'x.x.x.x.x.x.x.x. x.x.x.x.x.xox.x.', 7: '..........o..... ................' } },
  machine: { name: 'Machine', swing: 0, pads: {
    0: 'X...X...X...X... X...X...X...X.x.', 2: '....X.......X... ....X.......X...', 3: 'o.xoo.xoo.xoo.xo o.xoo.xoo.xoo.xx', 8: '...o......o..... ...o......o..o..' } },
  heartbeat: { name: 'Heartbeat', swing: 0, pads: {
    0: 'X..x............ X..x............', 5: '........x....... ........x...x.x.', 9: 'o............... ................' } },
  soft: { name: 'Soft', swing: 0.1, pads: {
    0: 'x.......x....... x.......x..o....', 7: '....x.......x... ....x.......x...', 3: 'o...o...o...o... o...o...o...o.o.' } },
  gated: { name: 'Gated', swing: 0, pads: {
    0: 'X.......X.x..... X.......X.x...x.', 1: '....X.......X... ....X.......X...', 3: 'x.x.x.x.x.x.x.x. x.x.x.x.x.x.x...', 6: '................ .............xx.', 5: '................ ...............x' } },
  four: { name: 'Four on the floor', swing: 0, pads: {
    0: 'X...X...X...X... X...X...X...X...', 2: '....X.......X... ....X.......X..o', 4: '..x...x...x...x. ..x...x...x...x.', 3: 'o..oo..oo..oo..o o..oo..oo..oo..o' } },
  rock: { name: 'Rock', swing: 0, pads: {
    0: 'X.......X.x..... X.....x.X.x.....', 1: '....X.......X... ....X.......X.x.', 3: 'x.x.x.x.x.x.x.x. x.x.x.x.x.x.x.x.', 9: 'x............... ................' } },
};

/** Bass notes: [beat, note, length]. r is the root, 3 and 5 the chord, 8 the octave. */
type Step = [beat: number, note: 'r' | '3' | '5' | '8', length: number, velocity?: number];

export const BASSES: Record<string, { name: string; steps: Step[] }> = {
  none: { name: 'No bass', steps: [] },
  roots: { name: 'Roots', steps: [[0, 'r', 1.4], [2, 'r', 0.9], [3.5, '5', 0.4, 0.6]] },
  lazy: { name: 'Lazy', steps: [[0, 'r', 0.7], [0.75, 'r', 0.5, 0.6], [2.5, '5', 0.6], [3.5, '3', 0.4, 0.6]] },
  long: { name: 'Long', steps: [[0, 'r', 3.8]] },
  driving: { name: 'Driving', steps: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((b, i) => [b, i === 6 ? '8' : 'r', 0.35, i % 2 ? 0.6 : 0.85]) },
  octaves: { name: 'Octaves', steps: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((b, i) => [b, i % 2 ? '8' : 'r', 0.3, i % 2 ? 0.65 : 0.85]) },
  offbeat: { name: 'Offbeat', steps: [0.5, 1.5, 2.5, 3.5].map((b) => [b, 'r', 0.4]) },
};

export const PADS: Record<string, { name: string }> = {
  none: { name: 'No chords' },
  held: { name: 'Held' },
  pulse: { name: 'Pulse' },
  arp: { name: 'Arpeggio' },
  stabs: { name: 'Stabs' },
};

const note = (beat: number, length: number, key: number, midi: number, velocity: number): LayerEvent[] => [
  { beat, command: { type: 'noteOn', key, midi, velocity, brightness: 0.45 } },
  { beat: beat + length, command: { type: 'noteOff', key } },
];

const sorted = (events: LayerEvent[], beats: number) =>
  events
    .map((e) => ({ ...e, beat: e.beat % beats }))
    // A note that ends where the next begins must end first.
    .sort((a, b) => a.beat - b.beat || +(a.command.type === 'noteOn') - +(b.command.type === 'noteOn'));

function drumEvents(beat: Beat): LayerEvent[] {
  return Object.entries(beat.pads).flatMap(([pad, line]) =>
    [...line.replaceAll(' ', '')].flatMap((mark, i) => {
      if (mark === '.') return [];
      const at = (i + (i % 2 ? beat.swing : 0)) * SIXTEENTH;
      const velocity = mark === 'X' ? 1 : mark === 'x' ? 0.72 : 0.36;
      return note(at, 0.1, Number(pad), Number(pad), velocity);
    }),
  );
}

function bassEvents(steps: Step[], chords: Chord[]): LayerEvent[] {
  return chords.flatMap((chord, bar) =>
    steps.flatMap(([beat, which, length, velocity = 0.85]) => {
      const [r, third, fifth] = chord.notes;
      // Keep the root in the lowest octave the ladder uses.
      const down = r > 63 ? 12 : 0;
      const midi = { r, '3': third, '5': fifth, '8': r + 12 }[which] - down;
      return note(bar * BAR + beat, length, 0, midi, velocity);
    }),
  );
}

/** The chord's notes moved near the middle, so changes are small and smooth. */
export const voiced = (chord: Chord, centre = 62) =>
  chord.notes.map((n) => n + 12 * Math.round((centre - n) / 12)).sort((a, b) => a - b);

function padEvents(style: string, chords: Chord[]): LayerEvent[] {
  return chords.flatMap((chord, bar) => {
    const at = bar * BAR;
    const notes = voiced(chord);
    const all = (beat: number, length: number, velocity: number) =>
      notes.flatMap((n, i) => note(at + beat, length, i, n, velocity));
    if (style === 'held') return all(0, 3.9, 0.6);
    if (style === 'pulse') return [...all(0, 1.2, 0.65), ...all(1.5, 0.4, 0.4), ...all(2.5, 1.2, 0.55)];
    if (style === 'stabs') return [0.5, 1.5, 2.25, 3.5].flatMap((b) => all(b, 0.25, 0.6));
    if (style === 'arp') {
      const line = [...notes, notes[0] + 12];
      return Array.from({ length: 8 }, (_, i) => note(at + i / 2, 0.4, 0, line[[0, 1, 2, 3, 2, 1, 2, 3][i]], i % 4 ? 0.45 : 0.65)).flat();
    }
    return [];
  });
}

export interface BackingChoice {
  drums: string;
  bass: string;
  pad: string;
  kit: string;
  bassPatch: string;
  padPatch: string;
}

/** Ids of the parts made here. Recorded layers have other ids. */
export const BACKING = ['backing-drums', 'backing-bass', 'backing-pad'] as const;

export function backing(choice: BackingChoice, chords: Chord[]): Layer[] {
  const loop = chords.length * BAR;
  const part = (id: string, name: string, patch: string, beats: number, gain: number, events: LayerEvent[], effects?: Effects): Layer => ({
    id, name, patch, effects: effects ?? patchOf(patch).effects, beats, gain, muted: false, events: sorted(events, beats),
  });
  const [d, b, p] = BACKING;
  const drums = BEATS[choice.drums] ?? BEATS.none;
  const bass = BASSES[choice.bass] ?? BASSES.none;
  return [
    part(d, drums.name, choice.kit, 8, 0.85, drumEvents(drums)),
    part(b, bass.name, choice.bassPatch, loop, 0.75, bassEvents(bass.steps, chords)),
    part(p, (PADS[choice.pad] ?? PADS.none).name, choice.padPatch, loop, 0.5, padEvents(choice.pad, chords)),
  ];
}
