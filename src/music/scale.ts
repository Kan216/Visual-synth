import type { Range } from '../core/types';

/** Notes as semitones above the key. */
export const SCALES = {
  minorPentatonic: [0, 3, 5, 7, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  hirajoshi: [0, 2, 3, 7, 8],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
} as const satisfies Record<string, readonly number[]>;

export type ScaleName = keyof typeof SCALES;

export const SCALE_LABELS: Record<ScaleName, string> = {
  minorPentatonic: 'Minor pentatonic',
  majorPentatonic: 'Major pentatonic',
  blues: 'Blues',
  major: 'Major',
  minor: 'Minor',
  dorian: 'Dorian',
  harmonicMinor: 'Harmonic minor',
  hirajoshi: 'Hirajoshi',
  chromatic: 'All twelve notes',
};

/** The seven-note scale that chords are built from. */
const PARENT: Record<ScaleName, ScaleName> = {
  minorPentatonic: 'minor', majorPentatonic: 'major', blues: 'minor', major: 'major', minor: 'minor',
  dorian: 'dorian', harmonicMinor: 'harmonicMinor', hirajoshi: 'minor', chromatic: 'major',
};

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const noteName = (midi: number) => NAMES[((midi % 12) + 12) % 12];
/** With its octave, as C4 for the middle of a piano. */
export const fullName = (midi: number) => `${noteName(midi)}${Math.floor(midi / 12) - 1}`;

/** Ascending MIDI notes of a scale from `root`, covering `octaves` and the top root. */
export function buildLadder(root: number, scale: ScaleName, octaves: number): number[] {
  const notes: number[] = [];
  for (let o = 0; o < octaves; o++) for (const step of SCALES[scale]) notes.push(root + o * 12 + step);
  notes.push(root + octaves * 12);
  return notes;
}

/** Lowest note for a key, 0 (C) to 11 (B): always within E3 to D sharp 4. */
export const baseOf = (key: number) => 52 + ((key + 8) % 12);

/** The notes under the hands for a key and scale. */
export const ladderFor = (key: number, scale: ScaleName) =>
  buildLadder(baseOf(key), scale, scale === 'chromatic' ? 1 : 2);

export interface Chord {
  name: string;
  /** Root as a pitch class, 0 to 11. */
  root: number;
  quality: 'major' | 'minor' | 'dim' | 'aug';
  /** The three notes, close together from the root up. */
  notes: number[];
}

/** The chord on a degree of the scale, 1 to 7. */
export function chordOn(degree: number, key: number, scale: ScaleName): Chord {
  const steps = SCALES[PARENT[scale]];
  const at = (n: number) => baseOf(key) + steps[n % 7] + 12 * Math.floor(n / 7);
  const notes = [at(degree - 1), at(degree + 1), at(degree + 3)];
  const [third, fifth] = [notes[1] - notes[0], notes[2] - notes[0]];
  const quality = fifth === 6 ? 'dim' : fifth === 8 ? 'aug' : third === 4 ? 'major' : 'minor';
  const mark = { major: '', minor: 'm', dim: '°', aug: '+' }[quality];
  return { name: noteName(notes[0]) + mark, root: notes[0] % 12, quality, notes };
}

/** The two notes above one that make it a chord within the key. */
export function harmony(midi: number, key: number, scale: ScaleName): number[] {
  const steps: readonly number[] = SCALES[PARENT[scale]];
  const above = (((midi - baseOf(key)) % 12) + 12) % 12;
  const degree = steps.indexOf(above);
  // A note outside the scale gets a plain fifth, which suits anything.
  if (degree < 0) return [7];
  return [2, 4].map((n) => steps[(degree + n) % 7] + (degree + n >= 7 ? 12 : 0) - above);
}

/**
 * The part of the screen that plays notes. It stops well above the bottom edge
 * because a low fingertip puts the palm out of frame, and without a palm there
 * is nothing to track.
 */
export const FULL_RANGE: Range = { top: 0.13, bottom: 0.76 };

/**
 * Fits the ladder to a hand. A big (close) hand needs more room below for the
 * palm and above for the fingers; a small (distant) one can use more of the screen.
 */
export const rangeFor = (palm: number): Range => ({
  top: Math.min(0.22, Math.max(0.11, 0.02 + 0.75 * palm)),
  bottom: Math.min(0.78, Math.max(0.6, 1.0 - 1.6 * palm)),
});

/** Centre of a step on the stage, 0 at the top of the screen. */
export function stepY(step: number, count: number, range: Range = FULL_RANGE): number {
  return range.bottom - ((step + 0.5) / count) * (range.bottom - range.top);
}

/**
 * Hand height to scale step. `stick` is how far past a boundary, as a fraction
 * of one step, the hand must go before the note changes.
 */
export class StepPicker {
  private step = -1;
  constructor(
    private readonly count: number,
    private readonly stick = 0.22,
  ) {}

  pick(y: number, range: Range = FULL_RANGE): number {
    const raw = ((range.bottom - y) / (range.bottom - range.top)) * this.count;
    const nearest = Math.min(this.count - 1, Math.max(0, Math.floor(raw)));
    const past = raw < this.step ? this.step - raw : raw - (this.step + 1);
    if (this.step < 0 || (nearest !== this.step && past > this.stick)) this.step = nearest;
    return this.step;
  }

  reset(): void {
    this.step = -1;
  }
}
