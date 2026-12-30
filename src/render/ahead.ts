/** Guessing further than this, in seconds, does more harm than good. */
const FURTHEST = 0.11;
/** Hands stop more suddenly than they start, so not all of the movement is carried on. */
const TRUST = 0.75;

/**
 * Where something seen `age` seconds ago is now, if it kept moving. Without
 * this the drawn hand trails the real one by the time it took to find it.
 */
export function ahead(seen: number, speed: number, age: number): number {
  return seen + speed * TRUST * Math.min(FURTHEST, Math.max(0, age));
}
