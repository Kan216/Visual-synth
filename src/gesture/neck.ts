/**
 * Where the air guitar hangs on the stage. The performer reads hands against
 * it and the renderer draws it, so what you see is exactly what you touch.
 *
 * It is laid out as you would see yourself in a mirror: the neck points to the
 * left, the thickest string is on top, and a down stroke goes low to high.
 */
export const NECK = { left: 0.06, right: 0.6, top: 0.28, bottom: 0.6 } as const;
/** Beyond this the hand is over the strings' picking end. */
export const PICK_SIDE = 0.6;
export const STRINGS = 6;

export const stringY = (string: number) => NECK.top + (string / (STRINGS - 1)) * (NECK.bottom - NECK.top);

/** Sideways places swap for left-handed players. */
export const side = (x: number, swapped: boolean) => (swapped ? 1 - x : x);

/** Middle of a fret. Fret 0 is the open string, at the nut. */
export const fretX = (fret: number, frets = 12) => NECK.left + ((fret + 0.5) / (frets + 1)) * (NECK.right - NECK.left);

/** Chords sit on the neck as pads: one row for a song's few, a grid for many. */
export function pads(count: number): { columns: number; rows: number } {
  return count > 4 ? { columns: 3, rows: Math.ceil(count / 3) } : { columns: Math.max(1, count), rows: 1 };
}

export function padAt(index: number, count: number): { x: number; y: number; w: number; h: number } {
  const { columns, rows } = pads(count);
  const w = (NECK.right - NECK.left) / columns;
  const h = (NECK.bottom - NECK.top) / rows;
  return { x: NECK.left + w * ((index % columns) + 0.5), y: NECK.top + h * (Math.floor(index / columns) + 0.5), w, h };
}

/** Nearest of several spots, holding on to the current one until clearly past halfway. */
export function stick(spots: readonly number[], at: number, current: number, hold: number): number {
  let best = 0;
  for (let i = 1; i < spots.length; i++) if (Math.abs(spots[i] - at) < Math.abs(spots[best] - at)) best = i;
  if (current < 0 || current >= spots.length || best === current) return best;
  const gap = Math.abs(spots[best] - spots[current]);
  return Math.abs(spots[current] - at) > gap * (0.5 + hold) ? best : current;
}
