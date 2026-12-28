import type { Family } from '../audio/patches';

type Note = { at: number; midi: number; length: number };

const line = (midis: number[], gap: number, length: number): Note[] => midis.map((midi, i) => ({ at: i * gap, midi, length }));
const chord = (midis: number[], at: number, length: number, spread = 0): Note[] =>
  midis.map((midi, i) => ({ at: at + i * spread, midi, length }));

/** A few seconds that show each instrument at its best. All in A minor. */
export const PHRASES: Record<Family, Note[]> = {
  lead: line([69, 72, 74, 76, 79, 76], 0.2, 0.26),
  keys: [...chord([57, 64, 67, 72], 0, 0.9, 0.012), ...chord([53, 60, 64, 69], 1.05, 1.3, 0.012)],
  pad: chord([57, 64, 67, 72], 0, 2.4),
  bass: line([57, 57, 69, 57, 60, 62], 0.23, 0.19),
  drums: [0, 3, 1, 3, 0, 0, 1, 4].map((midi, i) => ({ at: i * 0.2, midi, length: 0.1 })),
  pluck: line([57, 64, 69, 72, 76, 72, 69, 64], 0.13, 0.12),
  bell: line([69, 76, 72, 81], 0.32, 0.3),
  air: chord([57, 64, 72], 0, 2.6),
  guitar: [...chord([45, 52, 57, 60, 64], 0, 1.1, 0.016), ...line([69, 72, 74, 72, 69], 0.2, 0.22).map((n) => ({ ...n, at: n.at + 1.15 }))],
};
