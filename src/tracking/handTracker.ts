import { OneEuro } from '../core/oneEuro';
import type { Viewport } from '../core/types';
import { measureHand, palmSize, type HandShape, type Vec3 } from '../gesture/features';

/** One hand as the model reports it for one frame. */
export interface Detection {
  image: Vec3[];
  world: Vec3[];
  side: 'left' | 'right';
  /** Confidence in left versus right, not in there being a hand. */
  score: number;
}

/** A hand followed over time, in stage coordinates. */
export interface TrackedHand {
  id: number;
  side: 'left' | 'right';
  visible: boolean;
  points: number[];
  /** The same, unsmoothed, for what cannot wait. */
  raw: number[];
  palm: { x: number; y: number };
  tip: { x: number; y: number };
  size: number;
  shape: HandShape;
}

/** Keep a vanished hand (and its note) alive this long, to ride out occlusion. */
export const HOLD_MS = 280;
/**
 * When a hand moves fast the model can briefly report it twice: a leftover at
 * the old place, which keeps the hand's identity, and the real one, which looks
 * new. If the old one vanishes within this time, they were one hand.
 */
const HANDOVER_MS = 260;
/** A new hand must be seen for this long before it can play, to reject flashes. */
const CONFIRM_MS = 30;

interface Track extends TrackedHand {
  bornAt: number;
  seenAt: number;
  sideVotes: number;
  filters: OneEuro[];
  shapeFilters: OneEuro[];
  fingerFilters: OneEuro[];
}

const newFingerFilters = () => Array.from({ length: 5 }, () => new OneEuro(3, 6));

/**
 * Gives hands a stable identity. The model returns hands in arbitrary order and
 * sometimes swaps left and right between frames; without this, two held notes
 * would jump between hands.
 */
export class HandTracker {
  private tracks: Track[] = [];
  private viewport: Viewport = { aspect: 9 / 19.5 };

  constructor(private readonly maxHands = 2) {}

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
  }

  reset(): void {
    this.tracks = [];
  }

  update(detections: Detection[], videoAspect: number, t: number): TrackedHand[] {
    const hands = this.withoutGhosts(detections, videoAspect).map((d) => {
      const points = toStage(d.image, videoAspect, this.viewport.aspect);
      return { d, points, palm: palmCentre(points) };
    });

    // Match each hand to the nearest known one, closest pairs first.
    const pairs: { track: Track; hand: (typeof hands)[number]; gap: number }[] = [];
    for (const track of this.tracks) {
      for (const hand of hands) {
        const gap = this.gap(track.palm, hand.palm);
        const wrongSide = hand.d.side === track.side ? 0 : 0.06;
        if (gap < 0.35) pairs.push({ track, hand, gap: gap + wrongSide });
      }
    }
    pairs.sort((a, b) => a.gap - b.gap);
    const usedTracks = new Set<Track>();
    const usedHands = new Set<(typeof hands)[number]>();
    for (const { track, hand } of pairs) {
      if (usedTracks.has(track) || usedHands.has(hand)) continue;
      usedTracks.add(track);
      usedHands.add(hand);
      this.follow(track, hand.d, hand.points, videoAspect, t);
    }

    for (const track of this.tracks) if (!usedTracks.has(track)) track.visible = false;
    this.handOver(t);
    this.tracks = this.tracks.filter((k) => k.visible || t - k.seenAt < HOLD_MS);

    for (const hand of hands) {
      if (usedHands.has(hand) || this.tracks.length >= this.maxHands) continue;
      const ids = this.tracks.map((k) => k.id);
      let id = 0;
      while (ids.includes(id)) id++;
      const track: Track = {
        id,
        side: hand.d.side,
        visible: true,
        points: [],
        raw: [],
        palm: hand.palm,
        tip: hand.palm,
        size: 0,
        shape: measureHand(hand.d.image, hand.d.world, videoAspect),
        bornAt: t,
        seenAt: t,
        sideVotes: 0,
        filters: hand.points.map(() => new OneEuro(1.6, 14)),
        shapeFilters: [new OneEuro(5, 4), new OneEuro(5, 4)],
        fingerFilters: newFingerFilters(),
      };
      this.follow(track, hand.d, hand.points, videoAspect, t);
      this.tracks.push(track);
    }

    return this.tracks.filter((k) => t - k.bornAt >= CONFIRM_MS).sort((a, b) => a.id - b.id);
  }

  private handOver(t: number): void {
    const [a, b] = this.tracks;
    if (!b || a.visible === b.visible) return;
    const [gone, real] = a.visible ? [b, a] : [a, b];
    if (t - real.bornAt > HANDOVER_MS || gone.bornAt >= real.bornAt || this.gap(gone.palm, real.palm) > 0.35) return;
    real.id = gone.id;
    real.bornAt = gone.bornAt;
    this.tracks = [real];
  }

  private follow(k: Track, d: Detection, points: number[], videoAspect: number, t: number): void {
    // After a gap the old velocity is meaningless; start smoothing afresh.
    if (t - k.seenAt > 120) for (const f of [...k.filters, ...k.shapeFilters, ...k.fingerFilters]) f.reset();
    k.visible = true;
    k.seenAt = t;
    k.raw = points;
    k.points = points.map((v, i) => k.filters[i].next(v, t));
    k.palm = palmCentre(k.points);
    k.tip = { x: (k.points[8] + k.points[16]) / 2, y: (k.points[9] + k.points[17]) / 2 };
    k.size = palmSize(d.image, videoAspect) * stageScale(videoAspect, this.viewport.aspect);
    const shape = measureHand(d.image, d.world, videoAspect);
    shape.pinchFlat = k.shapeFilters[0].next(shape.pinchFlat, t);
    shape.pinch = k.shapeFilters[1].next(shape.pinch, t);
    shape.extension = shape.extension.map((v, i) => k.fingerFilters[i].next(v, t)) as HandShape['extension'];
    k.shape = shape;
    // Left/right is only changed after several frames agree.
    k.sideVotes = d.side === k.side ? 0 : k.sideVotes + 1;
    if (k.sideVotes > 8) {
      k.side = d.side;
      k.sideVotes = 0;
    }
  }

  /** The model occasionally reports the same hand twice. Keep the surer one. */
  private withoutGhosts(detections: Detection[], videoAspect: number): Detection[] {
    const kept: Detection[] = [];
    for (const d of [...detections].sort((a, b) => b.score - a.score)) {
      const size = palmSize(d.image, videoAspect);
      const c = d.image[9];
      const twin = kept.some(
        (o) => Math.hypot((o.image[9].x - c.x) * videoAspect, o.image[9].y - c.y) < size * 0.4,
      );
      if (!twin) kept.push(d);
    }
    return kept;
  }

  private gap(a: { x: number; y: number }, b: { x: number; y: number }): number {
    return Math.hypot((a.x - b.x) * this.viewport.aspect, a.y - b.y);
  }
}

function palmCentre(p: number[]): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const i of [0, 5, 9, 13, 17]) {
    x += p[i * 2] / 5;
    y += p[i * 2 + 1] / 5;
  }
  return { x, y };
}

/** Stage heights per video height when the video covers the stage. */
function stageScale(videoAspect: number, stageAspect: number): number {
  return Math.max(1, stageAspect / videoAspect);
}

/** Camera image to stage: scale to cover, crop the overflow, mirror like a selfie. */
export function toStage(image: Vec3[], videoAspect: number, stageAspect: number): number[] {
  const scale = stageScale(videoAspect, stageAspect);
  const width = (videoAspect * scale) / stageAspect;
  const out: number[] = [];
  for (const p of image) {
    out.push(0.5 - (p.x - 0.5) * width, 0.5 + (p.y - 0.5) * scale);
  }
  return out;
}
