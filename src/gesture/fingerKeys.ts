/**
 * Playing with single fingers, like keys: bending a finger presses it, and
 * straightening it lets go. Works on five numbers per frame (thumb first), each
 * about 1 for a straight finger and 0.5 for a bent one.
 *
 * Every finger is compared with its own resting position, not a fixed limit, so
 * naturally curved fingers work as well as straight ones.
 */

export const PRESS = {
  /** How far a finger must bend to press. A full bend is about 0.45. */
  down: 0.12,
  /** The thumb moves less cleanly, so it needs a little more. */
  thumbDown: 0.15,
  /** Fingers pull their neighbours along; a neighbour must be clearly leading. */
  versusNeighbour: 0.55,
  /** All four fingers bending at least this much is a fist closing: press nothing. */
  closing: 0.1,
  /** Let go once this share of the bend is undone, so quick taps repeat well. */
  release: 0.55,
  /** Ignored after a hand appears, while its resting position is learned. */
  settleMs: 200,
  /** Shortest gap between letting go and pressing the same finger again. */
  againMs: 60,
} as const;

export interface FingerPress {
  finger: number;
  down: boolean;
  /** Bending speed, 0 to 1. */
  force: number;
}

interface Finger {
  rest: number;
  bend: number;
  before: number;
  speed: number;
  down: boolean;
  deepest: number;
  upAt: number;
}

export class FingerKeys {
  readonly fingers: Finger[] = Array.from({ length: 5 }, () => ({
    rest: 0, bend: 0, before: 0, speed: 0, down: false, deepest: 0, upAt: -Infinity,
  }));
  private bornAt = -1;
  private last = 0;

  update(extension: readonly number[], t: number): FingerPress[] {
    if (this.bornAt < 0) {
      this.bornAt = this.last = t;
      this.fingers.forEach((f, i) => (f.rest = extension[i]));
      return [];
    }
    const dt = Math.min(0.2, Math.max(0.001, (t - this.last) / 1000));
    this.last = t;

    const drops = this.fingers.map((f, i) => {
      const v = extension[i];
      // Rest follows a straightening finger quickly and a bent one very slowly.
      const seconds = v > f.rest ? 0.12 : f.down ? 12 : 2.5;
      f.rest += (v - f.rest) * (1 - Math.exp(-dt / seconds));
      return Math.max(0, f.rest - v);
    });
    // What all four fingers do together is the hand tilting or closing, not playing.
    const shared = Math.min(drops[1], drops[2], drops[3], drops[4]);
    this.fingers.forEach((f, i) => {
      f.before = f.bend;
      f.bend = i === 0 ? drops[0] : drops[i] - shared;
      f.speed = Math.max((f.bend - f.before) / dt, f.speed * Math.exp(-dt / 0.06));
    });

    const changes: FingerPress[] = [];
    this.fingers.forEach((f, i) => {
      if (f.down) {
        f.deepest = Math.max(f.deepest, f.bend);
        if (f.bend < f.deepest * (1 - PRESS.release) || f.bend < 0.05) {
          f.down = false;
          f.upAt = t;
          changes.push({ finger: i, down: false, force: 0 });
        }
        return;
      }
      if (shared > PRESS.closing || t - this.bornAt < PRESS.settleMs || t - f.upAt < PRESS.againMs) return;
      const beside = i === 0 ? 0 : Math.max(i > 1 ? this.fingers[i - 1].bend : 0, this.fingers[i + 1]?.bend ?? 0);
      const needed = Math.max(i === 0 ? PRESS.thumbDown : PRESS.down, beside * PRESS.versusNeighbour);
      if (f.bend > needed) {
        f.down = true;
        f.deepest = f.bend;
        changes.push({ finger: i, down: true, force: Math.min(1, f.speed / 4) });
      }
    });
    return changes;
  }

  /** How far each finger is pressed, 0 to 1, for drawing. */
  depth(finger: number): number {
    return Math.min(1, this.fingers[finger].bend / 0.35);
  }
}
