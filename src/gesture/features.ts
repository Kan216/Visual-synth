/**
 * Turns 21 raw MediaPipe landmarks into a few numbers that describe the shape
 * of the hand. Everything here is a ratio of hand size, so it does not depend
 * on how big the hand is or how far it is from the camera.
 *
 * Shape is measured on MediaPipe's "world" landmarks (metric 3D), which stay
 * stable when the hand tilts. Position is measured on the image landmarks.
 */

export type Vec3 = { x: number; y: number; z: number };

export const LM = {
  WRIST: 0,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  RING_MCP: 13,
  PINKY_MCP: 17,
} as const;

/** MCP landmark of the index, middle, ring and little finger. */
const FINGER_BASES = [5, 9, 13, 17] as const;

export interface HandShape {
  /** Thumb tip to index tip, in palm lengths, in 3D. Touching is about 0.1 to 0.3. */
  pinch: number;
  /** Same distance measured in the image plane. A real pinch is small in both. */
  pinchFlat: number;
  /** Straightness of index, middle, ring, little finger: 1 is straight, 0.4 is curled. */
  fingers: [number, number, number, number];
  /** Average distance from the four fingertips to the palm centre, in palm lengths. */
  spread: number;
  /** Index tip to its own knuckle, in palm lengths. Collapses in a fist, not in a pinch. */
  indexReach: number;
  /** Thumb to little finger: about 1 when stretched out, 0.5 when folded in. */
  extension: [number, number, number, number, number];
}

const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function palmLength(w: Vec3[]): number {
  return (dist3(w[0], w[5]) + dist3(w[0], w[17]) + dist3(w[0], w[9])) / 3 || 1e-6;
}

function straightness(w: Vec3[], base: number): number {
  const chain = dist3(w[base], w[base + 1]) + dist3(w[base + 1], w[base + 2]) + dist3(w[base + 2], w[base + 3]);
  return dist3(w[base], w[base + 3]) / (chain || 1e-6);
}

/** Tip to wrist, against the longest it could be. Falls whichever joint bends. */
function extension(w: Vec3[], base: number): number {
  const chain = dist3(w[base], w[base + 1]) + dist3(w[base + 1], w[base + 2]) + dist3(w[base + 2], w[base + 3]);
  return dist3(w[base + 3], w[0]) / (dist3(w[base], w[0]) + chain || 1e-6);
}

/** Palm size in the image, in units of frame height. `aspect` is frame width / height. */
export function palmSize(image: Vec3[], aspect: number): number {
  const d = (a: number, b: number) =>
    Math.hypot((image[a].x - image[b].x) * aspect, image[a].y - image[b].y);
  // Length collapses when the hand points at the lens, width when it turns
  // edge-on. Taking the larger one keeps the scale steady through both.
  return Math.max(d(0, 9), d(5, 17) * 1.35, 1e-4);
}

export function measureHand(image: Vec3[], world: Vec3[], aspect: number): HandShape {
  const palm = palmLength(world);
  const centre: Vec3 = { x: 0, y: 0, z: 0 };
  for (const i of [0, 5, 9, 13, 17]) {
    centre.x += world[i].x / 5;
    centre.y += world[i].y / 5;
    centre.z += world[i].z / 5;
  }
  // A thumb folds sideways across the palm, so its length says little. Its
  // distance from the little finger's knuckle does. Scaled to match the others.
  const across =
    (dist3(world[4], world[17]) / palm +
      Math.hypot((image[4].x - image[17].x) * aspect, image[4].y - image[17].y) / palmSize(image, aspect)) / 2;
  const flat = Math.hypot((image[4].x - image[8].x) * aspect, image[4].y - image[8].y);
  return {
    pinch: dist3(world[4], world[8]) / palm,
    pinchFlat: flat / palmSize(image, aspect),
    fingers: FINGER_BASES.map((b) => straightness(world, b)) as HandShape['fingers'],
    spread: FINGER_BASES.reduce((s, b) => s + dist3(world[b + 3], centre), 0) / 4 / palm,
    indexReach: dist3(world[5], world[8]) / palm,
    extension: [0.1 + 0.68 * across, ...FINGER_BASES.map((b) => extension(world, b))] as HandShape['extension'],
  };
}
