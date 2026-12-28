import type { Pose } from '../core/types';
import type { HandShape } from './features';

/**
 * Thresholds, in palm lengths. They were set from landmarks of 3,400 real
 * photos (see docs/GESTURES.md), not by feel. Each gesture has a stricter
 * limit to enter than to stay, so a hand near the edge does not flicker.
 */
export const LIMITS = {
  pinchCertain: 0.18,
  pinchEnter: 0.27,
  pinchExit: 0.42,
  pinchGone: 0.6,
  /** Depth check: fingers that only overlap from the camera's view are not a pinch. */
  pinchDepthEnter: 1.1,
  pinchDepthExit: 1.4,
  /** Below this the index finger is folded into the palm: a fist, not a pinch. */
  pinchReachEnter: 0.44,
  pinchReachExit: 0.3,
  fistSpreadEnter: 0.41,
  fistSpreadExit: 0.52,
  fistFingersEnter: 0.6,
  fistFingersExit: 0.72,
  openSpreadEnter: 0.88,
  openSpreadExit: 0.76,
  openFingersEnter: 0.84,
  openFingersExit: 0.74,
} as const;

/** How much further apart fingers must be to end a pinch than to start one. */
export const PINCH_GAP = LIMITS.pinchExit - LIMITS.pinchEnter;

/** How long a pose must hold before we believe it, in milliseconds. */
export const DWELL = {
  pinchIn: 25,
  pinchOut: 25,
  open: 100,
  fist: 170,
  neutral: 90,
  /** Shortest gap between letting go and pinching again. */
  retrigger: 70,
} as const;

export function classify(s: HandShape, current: Pose, pinchEnter: number = LIMITS.pinchEnter): Pose {
  const pinching = current === 'pinch';
  const isPinch = pinching
    ? s.pinchFlat < pinchEnter + PINCH_GAP &&
      s.pinch < LIMITS.pinchDepthExit &&
      s.indexReach > LIMITS.pinchReachExit
    : s.pinchFlat < pinchEnter &&
      s.pinch < LIMITS.pinchDepthEnter &&
      s.indexReach > LIMITS.pinchReachEnter;
  if (isPinch) return 'pinch';

  const fisted = current === 'fist';
  const straightest = Math.max(...s.fingers);
  if (
    s.spread < (fisted ? LIMITS.fistSpreadExit : LIMITS.fistSpreadEnter) &&
    straightest < (fisted ? LIMITS.fistFingersExit : LIMITS.fistFingersEnter)
  ) {
    return 'fist';
  }

  const opened = current === 'open';
  const average = s.fingers.reduce((a, b) => a + b, 0) / 4;
  if (
    s.spread > (opened ? LIMITS.openSpreadExit : LIMITS.openSpreadEnter) &&
    average > (opened ? LIMITS.openFingersExit : LIMITS.openFingersEnter) &&
    s.pinchFlat > LIMITS.pinchExit
  ) {
    return 'open';
  }
  return 'neutral';
}

/** Debounced hand pose. Exactly one pose is active at a time. */
export class PoseMachine {
  pose: Pose = 'none';
  /** Set for each player by calibration. */
  pinchEnter: number = LIMITS.pinchEnter;
  private candidate: Pose = 'none';
  private since = 0;
  private pinchEndedAt = -Infinity;

  /** Returns the pose that was just left when it changes, otherwise null. */
  update(shape: HandShape, t: number): Pose | null {
    const seen = classify(shape, this.pose, this.pinchEnter);
    if (seen === this.pose) {
      this.candidate = seen;
      return null;
    }
    if (seen !== this.candidate) {
      this.candidate = seen;
      this.since = t;
    }
    if (t - this.since < this.dwell(seen, shape)) return null;
    if (seen === 'pinch' && t - this.pinchEndedAt < DWELL.retrigger) return null;
    return this.change(seen, t);
  }

  reset(t: number): Pose | null {
    return this.pose === 'none' ? null : this.change('none', t);
  }

  private change(next: Pose, t: number): Pose {
    const previous = this.pose;
    if (previous === 'pinch') this.pinchEndedAt = t;
    this.pose = next;
    this.candidate = next;
    this.since = t;
    return previous;
  }

  private dwell(next: Pose, s: HandShape): number {
    if (next === 'pinch') return s.pinchFlat < LIMITS.pinchCertain ? 0 : DWELL.pinchIn;
    if (this.pose === 'pinch' && next !== 'fist') {
      return s.pinchFlat > LIMITS.pinchGone ? 0 : DWELL.pinchOut;
    }
    if (next === 'open') return DWELL.open;
    if (next === 'fist') return DWELL.fist;
    return DWELL.neutral;
  }
}
