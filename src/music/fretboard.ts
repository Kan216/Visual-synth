import type { Chord } from './scale';

/** Standard tuning, thickest string first. */
export const TUNING = [40, 45, 50, 55, 59, 64];
export const FRETS = 12;

/** Frets per string, thickest first. -1 is not played. */
type Shape = readonly number[];

/** The open chords every guitarist learns first. */
const OPEN: Record<string, Shape> = {
  C: [-1, 3, 2, 0, 1, 0],
  D: [-1, -1, 0, 2, 3, 2],
  E: [0, 2, 2, 1, 0, 0],
  F: [1, 3, 3, 2, 1, 1],
  G: [3, 2, 0, 0, 0, 3],
  A: [-1, 0, 2, 2, 2, 0],
  Am: [-1, 0, 2, 2, 1, 0],
  Em: [0, 2, 2, 0, 0, 0],
  Dm: [-1, -1, 0, 2, 3, 1],
};

/** Shapes that slide anywhere, relative to the root on the E or A string. */
const E_SHAPE = { major: [0, 2, 2, 1, 0, 0], minor: [0, 2, 2, 0, 0, 0], dim: [0, 1, 2, 0, -1, -1], aug: [0, -1, 2, 1, 1, 0] };
const A_SHAPE = { major: [-1, 0, 2, 2, 2, 0], minor: [-1, 0, 2, 2, 1, 0], dim: [-1, 0, 1, 2, 1, -1], aug: [-1, 0, -1, 2, 2, 1] };

export interface GuitarChord {
  name: string;
  frets: Shape;
  /** Sounding notes, thickest string first, without the silent strings. */
  midis: number[];
}

const sounding = (frets: Shape) => frets.flatMap((f, s) => (f < 0 ? [] : [TUNING[s] + f]));

/** The nine chords from the brief, in an order where neighbours sound good together. */
export const COMMON_CHORDS: GuitarChord[] = ['C', 'G', 'Am', 'F', 'D', 'Em', 'A', 'E', 'Dm'].map((name) => ({
  name,
  frets: OPEN[name],
  midis: sounding(OPEN[name]),
}));

/** How a guitarist would play any chord: open if there is one, or the lower barre shape. */
export function onGuitar(chord: Chord): GuitarChord {
  let frets: Shape | undefined = OPEN[chord.name];
  if (!frets) {
    const e = (chord.root - 4 + 12) % 12;
    const a = (chord.root - 9 + 12) % 12;
    const [fret, shape] = e <= a ? [e, E_SHAPE[chord.quality]] : [a, A_SHAPE[chord.quality]];
    frets = shape.map((f) => (f < 0 ? f : f + fret));
  }
  return { name: chord.name, frets, midis: sounding(frets) };
}

/** Frets on a string that belong to a set of pitch classes. */
export const fretsIn = (string: number, classes: ReadonlySet<number>) =>
  Array.from({ length: FRETS + 1 }, (_, f) => f).filter((f) => classes.has((TUNING[string] + f) % 12));
