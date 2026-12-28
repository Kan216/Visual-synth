/**
 * Turns a guitar tab or a list of note names into something that can be
 * followed on the note ladder, one note at a time.
 */

export interface Solo {
  /** Steps on the ladder, in playing order. */
  steps: number[];
  /** Semitones everything was moved by to suit the ladder. */
  shift: number;
  /** How many notes are not on the ladder and use the nearest step instead. */
  bent: number;
}

/** Standard tuning, thinnest string first, as tabs are written. */
const STRINGS = [64, 59, 55, 50, 45, 40];
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** MIDI notes from a tab, or failing that from note names. Empty if it is neither. */
export function readNotes(text: string): number[] {
  const tab = readTab(text);
  return tab.length ? tab : readNames(text);
}

const isTabLine = (line: string) =>
  (line.match(/-/g)?.length ?? 0) >= 4 && /^\s*[A-Ga-g]?[#b♯♭]?\d?\s*[|:]?[-\d\shpbrtvxXsS/\\~|()<>.*=^+]+$/.test(line);

function readTab(text: string): number[] {
  const notes: number[] = [];
  let block: string[] = [];
  // The extra empty line closes a tab that ends without one.
  for (const line of [...text.split(/\r?\n/), '']) {
    if (isTabLine(line)) block.push(line);
    else block = [];
    if (block.length === STRINGS.length) {
      notes.push(...readBlock(block));
      block = [];
    }
  }
  return notes;
}

function readBlock(lines: string[]): number[] {
  // Drop the string names, so that columns line up even if some have none.
  const rows = lines.map((l) => l.replace(/^\s*[A-Ga-g]?[#b♯♭]?\d?\s*(?=[|:-])/, ''));
  const found: { column: number; string: number; midi: number }[] = [];
  rows.forEach((row, string) => {
    for (const m of row.matchAll(/\d+/g)) {
      // "12" is the twelfth fret, but "57" can only be frets 5 and 7.
      const frets = Number(m[0]) <= 24 ? [m[0]] : [...m[0]];
      frets.forEach((fret, i) =>
        found.push({ column: m.index + i, string, midi: STRINGS[string] + Number(fret) }),
      );
    }
  });
  found.sort((a, b) => a.column - b.column || a.string - b.string);
  // The guide follows a melody, so a chord counts as its thinnest string.
  return found.filter((n, i) => i === 0 || n.column !== found[i - 1].column).map((n) => n.midi);
}

function readNames(text: string): number[] {
  const notes: number[] = [];
  for (const word of text.split(/[\s,;>|–—-]+/).filter(Boolean)) {
    const m = /^([A-Ga-g])([#♯b♭]?)(\d?)$/.exec(word);
    if (!m) return [];
    const pitch = LETTERS[m[1].toUpperCase()] + (/[#♯]/.test(m[2]) ? 1 : m[2] ? -1 : 0);
    if (m[3]) notes.push(pitch + (Number(m[3]) + 1) * 12);
    else {
      // Without an octave, take the one closest to the note before.
      const near = notes.at(-1) ?? 69;
      notes.push(pitch + 12 * Math.round((near - pitch) / 12));
    }
  }
  return notes;
}

/**
 * Finds the move that puts the most notes exactly on the ladder. When it is a
 * tie, staying put wins, then whole octaves, which keep the song's own key.
 */
export function fitToLadder(notes: readonly number[], ladder: readonly number[]): Solo {
  let best: Solo & { cost: number } = { steps: [], shift: 0, bent: 0, cost: Infinity };
  for (let shift = -36; shift <= 36; shift++) {
    const bent = notes.filter((n) => !ladder.includes(n + shift)).length;
    const cost = bent * 100 + (shift % 12 ? 40 : 0) + Math.abs(shift);
    if (cost < best.cost) best = { steps: [], shift, bent, cost };
  }
  const steps = notes.map((n) => nearest(n + best.shift, ladder));
  return { steps, shift: best.shift, bent: best.bent };
}

function nearest(midi: number, ladder: readonly number[]): number {
  // Fold runaway notes back by octaves before settling for a neighbour.
  while (midi > ladder[ladder.length - 1] + 1) midi -= 12;
  while (midi < ladder[0] - 1) midi += 12;
  let step = 0;
  ladder.forEach((n, i) => {
    if (Math.abs(n - midi) < Math.abs(ladder[step] - midi)) step = i;
  });
  return step;
}

/** Walks through a solo, waiting for each note however long it takes. */
export class SoloGuide {
  position = 0;
  constructor(readonly steps: readonly number[]) {}

  get target(): number | null {
    return this.steps[this.position] ?? null;
  }

  /**
   * Call for every note played or slid to. True if it was the one wanted.
   * `reach` says which step stands in for one the current style cannot play.
   */
  hear(step: number, reach: (step: number) => number = (s) => s): boolean {
    if (this.target === null || step !== reach(this.target)) return false;
    this.position++;
    return true;
  }
}
