/** Movements, as opposed to poses: swipes across the screen and strums across strings. */

export const SWIPE = {
  /** Distance in stage widths, and the longest it may take. */
  reach: 0.26,
  within: 280,
  /** Up and down movement allowed, as a share of the sideways movement. */
  slant: 0.6,
  /** Rest between swipes, so that moving back does not count as another. */
  rest: 900,
  /** A hand arriving in view is moving fast too; ignore it at first. */
  settle: 350,
} as const;

/** A quick sideways sweep of an open hand. */
export class SwipeDetector {
  private trail: { x: number; y: number; t: number }[] = [];
  private quietUntil = -Infinity;
  private bornAt = -1;

  /** `aspect` is stage width / height. `ready` is false while the hand is doing something else. */
  update(x: number, y: number, aspect: number, ready: boolean, t: number): -1 | 0 | 1 {
    if (this.bornAt < 0) this.bornAt = t;
    if (!ready || t < this.quietUntil || t - this.bornAt < SWIPE.settle) {
      this.trail = [];
      return 0;
    }
    this.trail.push({ x, y, t });
    while (t - this.trail[0].t > SWIPE.within) this.trail.shift();
    const from = this.trail[0];
    const dx = x - from.x;
    const dy = (y - from.y) / aspect;
    if (Math.abs(dx) < SWIPE.reach || Math.abs(dy) > Math.abs(dx) * SWIPE.slant) return 0;
    this.trail = [];
    this.quietUntil = t + SWIPE.rest;
    return dx > 0 ? 1 : -1;
  }
}

export const STRUM = {
  /** Speed in stage heights per second, and how far the stroke must have come. */
  speed: 0.7,
  reach: 0.04,
  /** Slower than this for a moment is a rest, and arms the next stroke either way. */
  still: 0.14,
  /** No two strums closer than this, in milliseconds. */
  rest: 90,
  /** Speed at which a strum is as loud as it gets. */
  full: 3,
} as const;

export interface Strum {
  down: boolean;
  /** 0 to 1. */
  force: number;
}

/**
 * Fires once per stroke, as the hand sweeps up or down. The next one needs a
 * change of direction or a pause, so one movement can never strum twice.
 */
export class StrumDetector {
  private y = 0;
  private t = -1;
  private from = 0;
  private direction = 0;
  private armed = true;
  private slowSince = 0;
  private firedAt = -Infinity;
  /** Signed speed, in stage heights per second. */
  speed = 0;

  update(y: number, top: number, bottom: number, t: number): Strum | null {
    if (this.t < 0 || t - this.t > 400) {
      // First sight, or hidden for more than a missed picture or two.
      this.y = this.from = y;
      this.t = this.slowSince = t;
      this.speed = 0;
      this.armed = true;
      return null;
    }
    const dt = Math.max(0.001, (t - this.t) / 1000);
    const v = (this.speed = (y - this.y) / dt);
    const before = this.y;
    this.y = y;
    this.t = t;

    if (Math.abs(v) < STRUM.still) {
      if (t - this.slowSince > 70) {
        this.from = y;
        this.armed = true;
      }
      return null;
    }
    this.slowSince = t;
    const direction = Math.sign(v);
    if (direction !== this.direction && Math.abs(v) > STRUM.still * 1.5) {
      this.direction = direction;
      this.from = before;
      this.armed = true;
    }
    const over = y > top - 0.1 && y < bottom + 0.1;
    if (!this.armed || !over || Math.abs(v) < STRUM.speed || Math.abs(y - this.from) < STRUM.reach) return null;
    if (t - this.firedAt < STRUM.rest) return null;
    this.armed = false;
    this.firedAt = t;
    return { down: direction > 0, force: Math.min(1, (Math.abs(v) - STRUM.speed) / (STRUM.full - STRUM.speed)) };
  }
}
