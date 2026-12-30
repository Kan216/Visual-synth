import { isSheet, type Quad } from '../gesture/paper';

/** Width of the picture that is searched. Small, so that lines drawn on the paper blur away. */
export const SEARCH_WIDTH = 160;

/**
 * Finds a sheet of white paper in a picture: a bright, colourless patch with
 * four straight sides. `rgba` is what the stage shows, so the corners come
 * back as places on the stage. Null when nothing looks enough like paper.
 */
export function findPaper(rgba: ArrayLike<number>, w: number, h: number): Quad | null {
  // Paper is bright in every colour, so its darkest one counts.
  const white = new Uint8Array(w * h);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < white.length; i++) {
    white[i] = Math.min(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    histogram[white[i]]++;
  }
  let best: { quad: Quad; score: number } | null = null;
  const start = split(histogram, white.length);
  // Light is rarely even, so a few levels are tried and the squarest result wins.
  for (const level of [start, start + (255 - start) * 0.2, start + (255 - start) * 0.4, start * 0.85]) {
    for (const patch of patches(white, w, h, level)) {
      const found = corners(patch, w, h);
      if (found && (!best || found.score > best.score)) best = found;
    }
  }
  return best?.quad ?? null;
}

/** The brightness that best parts light from dark (Otsu, 1979). */
function split(histogram: Uint32Array, total: number): number {
  let sum = 0;
  histogram.forEach((n, v) => (sum += n * v));
  let [below, belowSum, most, level] = [0, 0, -1, 128];
  for (let v = 0; v < 256; v++) {
    below += histogram[v];
    belowSum += histogram[v] * v;
    const above = total - below;
    if (!below || !above) continue;
    const gap = belowSum / below - (sum - belowSum) / above;
    const spread = below * above * gap * gap;
    if (spread > most) [most, level] = [spread, v];
  }
  return level;
}

/** Connected bright areas, after closing thin dark lines such as drawn keys. */
function* patches(white: Uint8Array, w: number, h: number, level: number): Generator<number[]> {
  const bright = Uint8Array.from(white, (v) => +(v > level));
  const grown = around(around(bright, w, h, 1), w, h, 1);
  const closed = around(around(grown, w, h, 0), w, h, 0);
  const seen = new Uint8Array(closed.length);
  for (let i = 0; i < closed.length; i++) {
    if (!closed[i] || seen[i]) continue;
    const patch = [i];
    seen[i] = 1;
    for (let k = 0; k < patch.length; k++) {
      const at = patch[k];
      const x = at % w;
      for (const [next, ok] of [[at - 1, x > 0], [at + 1, x < w - 1], [at - w, at >= w], [at + w, at < closed.length - w]] as const) {
        if (ok && closed[next] && !seen[next]) {
          seen[next] = 1;
          patch.push(next);
        }
      }
    }
    if (patch.length > closed.length * 0.015) yield patch;
  }
}

/** Every pixel takes on `value` if it or one of its neighbours has it. */
function around(from: Uint8Array, w: number, h: number, value: 0 | 1): Uint8Array {
  const to = Uint8Array.from(from);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (from[i] !== value) continue;
    if (x > 0) to[i - 1] = value;
    if (x < w - 1) to[i + 1] = value;
    if (y > 0) to[i - w] = value;
    if (y < h - 1) to[i + w] = value;
  }
  return to;
}

function corners(patch: number[], w: number, h: number): { quad: Quad; score: number } | null {
  if (patch.length > w * h * 0.55) return null;
  const xs = patch.map((i) => i % w);
  const ys = patch.map((i) => Math.floor(i / w));
  const [left, right, top, bottom] = [xs, ys].flatMap((v) => [v.reduce((a, b) => Math.min(a, b)), v.reduce((a, b) => Math.max(a, b))]);
  const [wide, tall] = [right - left + 1, bottom - top + 1];
  // A window or a wall runs off the picture. Paper lies in it.
  if (wide < w * 0.2 || tall < 5 || top === 0 || (left === 0 && right === w - 1)) return null;
  // The corners reach furthest along the diagonals of the box around it.
  const reach = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => {
    let far = 0;
    let most = -Infinity;
    for (let k = 0; k < patch.length; k++) {
      const d = (dx * (xs[k] - left)) / wide + (dy * (ys[k] - top)) / tall;
      if (d > most) [most, far] = [d, k];
    }
    return [xs[far] + (dx > 0 ? 1 : 0), ys[far] + (dy > 0 ? 1 : 0)];
  });
  const quad = reach.flatMap(([x, y]) => [x / w, y / h]);
  if (!isSheet(quad)) return null;
  // Lying in front of a phone, its far side looks shorter, but not by this much.
  const side = (i: number) => Math.hypot(reach[i][0] - reach[(i + 1) % 4][0], reach[i][1] - reach[(i + 1) % 4][1]);
  if (Math.min(side(0), side(2)) < Math.max(side(0), side(2)) * 0.4) return null;
  const area = Math.abs(reach.reduce((s, [x, y], i) => {
    const [x2, y2] = reach[(i + 1) % 4];
    return s + x * y2 - x2 * y;
  }, 0)) / 2;
  const fit = Math.min(patch.length / area, area / patch.length);
  return fit < 0.86 ? null : { quad, score: fit * Math.sqrt(patch.length / (w * h)) };
}

/** What the stage shows of the camera, small: cropped and mirrored the same way. */
export function lookForPaper(video: HTMLVideoElement, aspect: number): Quad | null {
  if (video.readyState < 2) return null;
  const canvas = document.createElement('canvas');
  const [w, h] = [SEARCH_WIDTH, Math.round(SEARCH_WIDTH / aspect)];
  [canvas.width, canvas.height] = [w, h];
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
  g.translate(w / 2, h / 2);
  g.scale(-scale, scale);
  g.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2);
  return findPaper(g.getImageData(0, 0, w, h).data, w, h);
}
