import type { Calibration, Range } from '../core/types';
import { FULL_RANGE, rangeFor } from '../music/scale';
import type { TrackedHand } from '../tracking/handTracker';
import { LIMITS, type PoseMachine } from './poseMachine';

/** The widest and narrowest a touch may count as, whatever was learned. */
const CLOSEST = 0.22;
const WIDEST = 0.36;

/**
 * Fits the instrument to the player without asking them anything.
 *
 * - An open palm held still for half a second shows how far away they are, and
 *   the note ladder is resized to suit.
 * - Every pinch shows how close their fingertips measure when touching, and
 *   the threshold follows. Cameras and hands differ: a firm touch can read as
 *   anything from 0.05 to 0.3 palm lengths.
 */
export class Calibrator {
  range: Range = { ...FULL_RANGE };
  pinchEnter: number = LIMITS.pinchEnter;
  private learning = false;
  private fitted = false;
  private readonly watch = new Map<number, { openAt: number; closest: number; stillAt: number; from: number }>();

  /** A new performance: the player may sit somewhere else. */
  reset(): void {
    this.fitted = false;
    this.watch.clear();
  }

  load(c: Calibration | null): void {
    this.fitted = false;
    this.learning = c === null;
    this.pinchEnter = c ? limit(c.pinchEnter) : LIMITS.pinchEnter;
  }

  /** Watches one hand. Returns what was learned, when something was. */
  observe(hand: TrackedHand, poses: PoseMachine, playing: boolean, t: number): Calibration | null {
    let w = this.watch.get(hand.id);
    if (!w) this.watch.set(hand.id, (w = { openAt: -1, closest: 1, stillAt: t, from: 1 }));
    const flat = hand.shape.pinchFlat;

    if (poses.pose !== 'open') w.openAt = -1;
    else if (w.openAt < 0) w.openAt = t;
    else if (!this.fitted && !playing && t - w.openAt > 500) {
      this.range = rangeFor(hand.size);
      this.fitted = true;
    }

    if (poses.pose === 'pinch') {
      w.closest = Math.min(w.closest, flat);
      return null;
    }
    if (w.closest < 1) {
      const seen = w.closest;
      w.closest = 1;
      return this.learn(seen, 0.25);
    }
    // While learning, fingers held almost together are taken to be touching,
    // for people whose touch never measures close enough.
    if (this.learning && flat < WIDEST && hand.shape.indexReach > LIMITS.pinchReachEnter) {
      if (Math.abs(flat - w.from) > 0.04) {
        w.from = flat;
        w.stillAt = t;
      } else if (t - w.stillAt > 300) return this.learn(flat, 1);
    }
    return null;
  }

  private learn(touch: number, weight: number): Calibration | null {
    const next = limit(this.pinchEnter + (Math.max(LIMITS.pinchEnter, touch + 0.08) - this.pinchEnter) * weight);
    const news = this.learning || Math.abs(next - this.pinchEnter) > 0.005;
    this.pinchEnter = next;
    this.learning = false;
    return news ? { pinchEnter: next } : null;
  }
}

const limit = (v: number) => Math.min(WIDEST, Math.max(CLOSEST, v));
