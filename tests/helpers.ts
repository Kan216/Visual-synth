import { readFileSync } from 'node:fs';
import type { Vec3 } from '../src/gesture/features';
import type { Detection } from '../src/tracking/handTracker';

interface Sample {
  aspect: number;
  image: Vec3[];
  world: Vec3[];
}

const vectors = (flat: number[]): Vec3[] =>
  Array.from({ length: flat.length / 3 }, (_, i) => ({
    x: flat[i * 3],
    y: flat[i * 3 + 1],
    z: flat[i * 3 + 2],
  }));

/** Landmarks the real model produced from real photos, grouped by gesture. */
export const realHands: Record<string, Sample[]> = Object.fromEntries(
  Object.entries(
    JSON.parse(readFileSync(new URL('./fixtures/real-hands.json', import.meta.url), 'utf8')) as Record<
      string,
      { aspect: number; image: number[]; world: number[] }[]
    >,
  ).map(([name, list]) => [
    name,
    list.map((s) => ({ aspect: s.aspect, image: vectors(s.image), world: vectors(s.world) })),
  ]),
);

const mix = (a: Vec3[], b: Vec3[], k: number) =>
  a.map((p, i) => ({
    x: p.x + (b[i].x - p.x) * k,
    y: p.y + (b[i].y - p.y) * k,
    z: p.z + (b[i].z - p.z) * k,
  }));

/** Re-centres a real hand at (x, y) in the camera image at a chosen palm height. */
function place(s: Sample, x: number, y: number, size: number, aspect: number): Vec3[] {
  const c = s.image[9];
  const w = s.image[0];
  const k = size / Math.hypot((c.x - w.x) * s.aspect, c.y - w.y);
  return s.image.map((p) => ({
    x: x + ((p.x - c.x) * s.aspect * k) / aspect,
    y: y + (p.y - c.y) * k,
    z: p.z,
  }));
}

export const VIDEO_ASPECT = 3 / 4;

/** Clear examples of each pose, picked from the real data. */
const pick = { palm: realHands.palm[3], ok: realHands.ok[2], fist: realHands.fist[1] };

/** A detection part-way (`k`) between an open palm and a pinch. */
export function pinching(k: number, x = 0.5, y = 0.5, side: 'left' | 'right' = 'right'): Detection {
  return {
    image: mix(place(pick.palm, x, y, 0.15, VIDEO_ASPECT), place(pick.ok, x, y, 0.15, VIDEO_ASPECT), k),
    world: mix(pick.palm.world, pick.ok.world, k),
    side,
    score: 0.95,
  };
}

export function fist(x = 0.5, y = 0.5): Detection {
  return {
    image: place(pick.fist, x, y, 0.15, VIDEO_ASPECT),
    world: pick.fist.world,
    side: 'right',
    score: 0.95,
  };
}
