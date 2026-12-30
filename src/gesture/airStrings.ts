import type { StageEvent, StringSpot, StringView } from '../core/types';
import type { TrackedHand } from '../tracking/handTracker';
import { PINCH_GAP, type PoseMachine } from './poseMachine';

/** Lengths and distances are in stage heights, speeds in stage heights per second. */
export const AIR = {
  most: 8,
  /** Shorter than this is no string: letting go of one makes it vanish. */
  shortest: 0.07,
  /** How near an end a pinch must be to take hold of it. */
  reach: 0.055,
  /** A finger moving slower than this passes through without a sound. */
  flick: 0.5,
  /** Speed at which a string is as loud as it gets. */
  full: 4,
  /** Faster than any hand: the tracker has mixed something up. */
  impossible: 14,
  /** Rest before the same string can be plucked again, in milliseconds. */
  rest: 90,
  /** Opening the fingers after letting go is not a pluck. */
  settle: 200,
  /** A finger last seen longer ago than this could have been anywhere since. */
  memory: 250,
} as const;

/** What the strings can ask of the sound. `slot` is 0 to 7, one for each string. */
export interface AirSound {
  on(slot: number, step: number, velocity: number, brightness: number): void;
  glide(slot: number, step: number): void;
  off(slot: number): void;
}

export interface AirHand {
  hand: TrackedHand;
  poses: PoseMachine;
  /** The pose just left, when it changed this frame. */
  left: string | null;
}

type Point = { x: number; y: number };

interface AirString {
  id: number;
  ends: [Point, Point];
  /** The hand on each end, or -1. */
  held: [number, number];
  step: number;
  /** Not let go yet since it was made. */
  fresh: boolean;
  /** Its note when it was last taken hold of. */
  from: number;
  /** When its note is let go, or 0 when silent. */
  until: number;
  struckAt: number;
}

interface Finger {
  tip: Point;
  t: number;
  quietUntil: number;
  /** Pinching, but not holding anything yet. */
  empty: boolean;
}

/**
 * Strings made of nothing. Pinch with both hands and pull, and there is a
 * string between them. Let go and it stays there. Flick a finger through it
 * and it sounds: longer is lower, as on a harp. Pinch an end to stretch it to
 * another note, or push its ends together to put it away.
 */
export class AirStrings {
  private strings: AirString[] = [];
  private readonly fingers = new Map<number, Finger>();
  private steps = 11;
  private aspect = 0.5;
  /** How long a plucked note is held, in milliseconds. */
  private ring = 1200;

  setAspect(aspect: number): void {
    this.aspect = aspect;
  }

  /** The notes to choose from. Strings keep their places and take the nearest new note. */
  tune(steps: number, ring: number): void {
    this.steps = steps;
    this.ring = ring;
    for (const s of this.strings) s.step = this.stepFor(s, -1);
    this.rest();
  }

  load(spots: readonly StringSpot[]): void {
    this.strings = spots.slice(0, AIR.most).map((p, id) => ({
      id, ends: [{ x: p.ax, y: p.ay }, { x: p.bx, y: p.by }], held: [-1, -1], step: 0, fresh: false, from: 0, until: 0, struckAt: -Infinity,
    }));
    for (const s of this.strings) s.step = this.stepFor(s, -1);
  }

  /** Every hand is gone and every note has been let go. The strings stay. */
  rest(): void {
    this.fingers.clear();
    for (const s of this.strings) {
      s.held = [-1, -1];
      s.until = 0;
      s.fresh = false;
    }
    this.strings = this.strings.filter((s) => this.length(s) >= AIR.shortest);
  }

  get view(): StringView[] {
    return this.strings.map((s) => ({
      id: s.id, ax: s.ends[0].x, ay: s.ends[0].y, bx: s.ends[1].x, by: s.ends[1].y,
      step: s.step, held: s.held[0] >= 0 || s.held[1] >= 0,
    }));
  }

  /** `hands` are those in sight now. `here` are all that are still being followed. */
  update(hands: AirHand[], here: readonly number[], t: number, sound: AirSound, events: StageEvent[]): void {
    for (const s of this.strings) {
      if (s.until && t > s.until) {
        s.until = 0;
        sound.off(s.id);
      }
    }
    for (const id of [...this.fingers.keys()]) {
      if (here.includes(id)) continue;
      this.fingers.delete(id);
      this.release(id, t, sound, events);
    }

    for (const h of hands) this.grip(h, t, sound, events);
    this.pull(hands, t);
    for (const h of hands) this.move(h, sound);
    for (const h of hands) this.flick(h, t, sound, events);
  }

  /** What a hand has hold of, for drawing. */
  heldBy(id: number): number | null {
    return this.strings.find((s) => s.held.includes(id))?.step ?? null;
  }

  /** Stops every string from sounding. */
  hush(sound: AirSound): void {
    for (const s of this.strings) {
      if (s.until) sound.off(s.id);
      s.until = 0;
    }
  }

  /* ---------- Holding ---------- */

  private grip({ hand, poses, left }: AirHand, t: number, sound: AirSound, events: StageEvent[]): void {
    const tip = { x: hand.points[16], y: hand.points[17] };
    let f = this.fingers.get(hand.id);
    if (!f) this.fingers.set(hand.id, (f = { tip, t, quietUntil: 0, empty: false }));
    if (left === null) return;
    if (poses.pose !== 'pinch') {
      if (left === 'pinch') f.quietUntil = t + AIR.settle;
      f.empty = false;
      return this.release(hand.id, t, sound, events);
    }
    // Take the nearest free end within reach, or wait for the other hand.
    let best: { s: AirString; end: 0 | 1; gap: number } | null = null;
    for (const s of this.strings) for (const end of [0, 1] as const) {
      const gap = this.gap(hand.tip, s.ends[end]);
      if (s.held[end] < 0 && gap < Math.max(AIR.reach, hand.size * 0.5) && gap < (best?.gap ?? Infinity)) best = { s, end, gap };
    }
    f.empty = !best;
    if (!best) return;
    if (best.s.held[0] < 0 && best.s.held[1] < 0) best.s.from = best.s.step;
    best.s.held[best.end] = hand.id;
  }

  /** Two hands pinching nothing have a new string between them. */
  private pull(hands: AirHand[], t: number): void {
    const free = hands.filter((h) => h.poses.pose === 'pinch' && this.fingers.get(h.hand.id)?.empty);
    if (free.length < 2) return;
    if (this.strings.length >= AIR.most) {
      // The oldest makes way.
      const old = this.strings.findIndex((s) => s.held[0] < 0 && s.held[1] < 0);
      if (old < 0) return;
      this.strings.splice(old, 1);
    }
    const used = this.strings.map((s) => s.id);
    let id = 0;
    while (used.includes(id)) id++;
    const [a, b] = free.map((h) => h.hand);
    const s: AirString = {
      id, ends: [{ ...a.tip }, { ...b.tip }], held: [a.id, b.id], step: 0, fresh: true, from: -1, until: 0, struckAt: t,
    };
    s.step = this.stepFor(s, -1);
    this.strings.push(s);
    for (const h of free) this.fingers.get(h.hand.id)!.empty = false;
  }

  private move({ hand, poses }: AirHand, sound: AirSound): void {
    // Fingers about to let go drift apart, and must not take the end with them.
    if (hand.shape.pinchFlat > poses.pinchEnter + 0.07) return;
    for (const s of this.strings) for (const end of [0, 1] as const) {
      if (s.held[end] !== hand.id) continue;
      s.ends[end] = { ...hand.tip };
      const step = this.stepFor(s, s.step);
      if (step !== s.step && s.until) sound.glide(s.id, step);
      s.step = step;
    }
  }

  private release(hand: number, t: number, sound: AirSound, events: StageEvent[]): void {
    for (const s of [...this.strings]) {
      const end = s.held.indexOf(hand);
      if (end < 0) continue;
      s.held[end] = -1;
      if (s.held[0] >= 0 || s.held[1] >= 0) continue;
      const middle = { x: (s.ends[0].x + s.ends[1].x) / 2, y: (s.ends[0].y + s.ends[1].y) / 2 };
      if (this.length(s) < AIR.shortest) {
        if (s.until) sound.off(s.id);
        this.strings = this.strings.filter((o) => o !== s);
        // One that was never pulled out was never there.
        if (!s.fresh) events.push({ type: 'stringGone', ...middle, step: s.step });
        continue;
      }
      // Let go under tension it sounds softly, so you hear which note it is.
      if (s.fresh || s.step !== s.from) {
        const velocity = 0.45;
        this.sound(s, velocity, 0.4, t, sound);
        events.push({ type: 'string', ...middle, string: s.id, step: s.step, velocity, fresh: s.fresh });
      }
      s.fresh = false;
    }
  }

  /* ---------- Playing ---------- */

  private flick({ hand, poses }: AirHand, t: number, sound: AirSound, events: StageEvent[]): void {
    const f = this.fingers.get(hand.id)!;
    const [from, since] = [f.tip, f.t];
    const to = { x: hand.points[16], y: hand.points[17] };
    f.tip = to;
    f.t = t;
    const seconds = (t - since) / 1000;
    if (seconds <= 0 || t - since > AIR.memory || t < f.quietUntil) return;
    if (poses.pose === 'pinch' || poses.pose === 'fist' || hand.shape.pinchFlat < poses.pinchEnter + PINCH_GAP / 2) return;
    const speed = this.gap(from, to) / seconds;
    if (speed < AIR.flick || speed > AIR.impossible) return;

    const crossed: { s: AirString; along: number; at: number }[] = [];
    for (const s of this.strings) {
      if (s.held.includes(hand.id) || (s.fresh && s.held[0] >= 0 && s.held[1] >= 0) || t - s.struckAt < AIR.rest) continue;
      const hit = this.crossing(from, to, s.ends[0], s.ends[1]);
      if (hit) crossed.push({ s, ...hit });
    }
    crossed.sort((a, b) => a.along - b.along);
    const force = Math.min(1, (speed - AIR.flick) / (AIR.full - AIR.flick));
    for (const { s, at } of crossed) {
      const velocity = 0.45 + 0.55 * force;
      // Near an end a string sounds thinner and brighter.
      this.sound(s, velocity, 0.3 + Math.abs(at - 0.5), t, sound);
      const [a, b] = s.ends;
      events.push({ type: 'pluck', x: a.x + (b.x - a.x) * at, y: a.y + (b.y - a.y) * at, string: s.id, step: s.step, velocity });
    }
  }

  private sound(s: AirString, velocity: number, brightness: number, t: number, sound: AirSound): void {
    s.struckAt = t;
    s.until = t + this.ring;
    sound.on(s.id, s.step, velocity, brightness);
  }

  /* ---------- Measuring ---------- */

  private gap(a: Point, b: Point): number {
    return Math.hypot((a.x - b.x) * this.aspect, a.y - b.y);
  }

  private length(s: AirString): number {
    return this.gap(s.ends[0], s.ends[1]);
  }

  /** The longest string is the lowest note, and as wide as arms comfortably reach. */
  private stepFor(s: AirString, current: number): number {
    const longest = Math.min(0.75, this.aspect * 0.82);
    const k = (this.length(s) - AIR.shortest) / (longest - AIR.shortest);
    const top = this.steps - 1;
    const at = (1 - Math.min(1, Math.max(0, k))) * top;
    // Hold on to a note until clearly inside the next one.
    return current >= 0 && Math.abs(at - current) < 0.68 ? current : Math.round(at);
  }

  /** Where the way from `p` to `q` crosses the string `a` to `b`, each from 0 to 1. */
  private crossing(p: Point, q: Point, a: Point, b: Point): { along: number; at: number } | null {
    const k = this.aspect;
    const [rx, ry] = [(q.x - p.x) * k, q.y - p.y];
    const [sx, sy] = [(b.x - a.x) * k, b.y - a.y];
    const cross = rx * sy - ry * sx;
    if (Math.abs(cross) < 1e-9) return null;
    const [dx, dy] = [(a.x - p.x) * k, a.y - p.y];
    const along = (dx * sy - dy * sx) / cross;
    const at = (dx * ry - dy * rx) / cross;
    return along > 0 && along <= 1 && at >= 0 && at <= 1 ? { along, at } : null;
  }
}
