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

/** Folds one finger of a hand by turning its joints, as tendons do. Units must be square. */
function fold(hand: Vec3[], finger: number, k: number): Vec3[] {
  const p = hand.map((v) => ({ ...v }));
  const sub = (a: Vec3, b: Vec3) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
  if (finger === 0) {
    // A thumb swings sideways, towards the ring finger's knuckle.
    for (const [i, part] of [[2, 0.15], [3, 0.5], [4, 0.85]] as const) {
      const d = sub(hand[13], hand[i]);
      p[i] = { x: hand[i].x + d.x * part * k, y: hand[i].y + d.y * part * k, z: hand[i].z + d.z * part * k };
    }
    return p;
  }
  const base = 1 + finger * 4;
  const a = sub(hand[17], hand[5]);
  const l = Math.hypot(a.x, a.y, a.z);
  const u = { x: a.x / l, y: a.y / l, z: a.z / l };
  const turn = (v: Vec3, t: number): Vec3 => {
    const [c, s] = [Math.cos(t), Math.sin(t)];
    const dot = (u.x * v.x + u.y * v.y + u.z * v.z) * (1 - c);
    return {
      x: v.x * c + (u.y * v.z - u.z * v.y) * s + u.x * dot,
      y: v.y * c + (u.z * v.x - u.x * v.z) * s + u.y * dot,
      z: v.z * c + (u.x * v.y - u.y * v.x) * s + u.z * dot,
    };
  };
  // Turn towards the palm, which faces the camera: nearer is a smaller z.
  const along = sub(hand[base + 3], hand[base]);
  const way = turn(along, 0.5).z < along.z ? 1 : -1;
  let angle = 0;
  for (let j = 1; j <= 3; j++) {
    angle += way * k * [0.9, 1.4, 0.9][j - 1];
    const bone = turn(sub(hand[base + j], hand[base + j - 1]), angle);
    p[base + j] = { x: p[base + j - 1].x + bone.x, y: p[base + j - 1].y + bone.y, z: p[base + j - 1].z + bone.z };
  }
  return p;
}

/** A real open palm with each finger bent by 0 to 1, thumb first. */
export function bending(bend: readonly number[], x = 0.5, sample = 3, mirrored = false): Detection {
  const palm = realHands.palm[sample];
  const apply = (h: Vec3[]) => bend.reduce((hand, k, f) => (k ? fold(hand, f, k) : hand), h);
  const aspect = VIDEO_ASPECT;
  const flip = mirrored ? -1 : 1;
  const image = place(palm, 0, 0.5, 0.15, aspect).map((p) => ({ x: p.x * aspect * flip, y: p.y, z: p.z * aspect }));
  return {
    image: apply(image).map((p) => ({ x: x + p.x / aspect, y: p.y, z: p.z / aspect })),
    world: apply(palm.world.map((p) => ({ ...p, x: p.x * flip }))),
    side: mirrored ? 'left' : 'right',
    score: 0.95,
  };
}

/** Part-way between two real photos' hands. */
export function between(from: string, to: string, k: number, i = 0, j = 0, x = 0.5): Detection {
  const [a, b] = [realHands[from][i], realHands[to][j]];
  return {
    image: mix(place(a, x, 0.5, 0.15, VIDEO_ASPECT), place(b, x, 0.5, 0.15, VIDEO_ASPECT), k),
    world: mix(a.world, b.world, k),
    side: 'right',
    score: 0.95,
  };
}
