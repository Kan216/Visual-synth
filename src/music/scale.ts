export const SCALES = {
  minorPentatonic: [0, 3, 5, 7, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
} as const;

export type ScaleName = keyof typeof SCALES;

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const noteName = (midi: number) => NAMES[((midi % 12) + 12) % 12];

/** Ascending MIDI notes of a scale from `root`, covering `octaves` and the top root. */
export function buildLadder(root: number, scale: ScaleName, octaves: number): number[] {
  const notes: number[] = [];
  for (let o = 0; o < octaves; o++) for (const step of SCALES[scale]) notes.push(root + o * 12 + step);
  notes.push(root + octaves * 12);
  return notes;
}

/**
 * The part of the screen that plays notes. It stops well above the bottom edge
 * because a low fingertip puts the palm out of frame, and without a palm there
 * is nothing to track.
 */
export const LADDER_TOP = 0.13;
export const LADDER_BOTTOM = 0.76;

/** Centre of a step on the stage, 0 at the top of the screen. */
export function stepY(step: number, count: number): number {
  return LADDER_BOTTOM - ((step + 0.5) / count) * (LADDER_BOTTOM - LADDER_TOP);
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

  pick(y: number): number {
    const raw = ((LADDER_BOTTOM - y) / (LADDER_BOTTOM - LADDER_TOP)) * this.count;
    const nearest = Math.min(this.count - 1, Math.max(0, Math.floor(raw)));
    const past = raw < this.step ? this.step - raw : raw - (this.step + 1);
    if (this.step < 0 || (nearest !== this.step && past > this.stick)) this.step = nearest;
    return this.step;
  }

  reset(): void {
    this.step = -1;
  }
}
