import { describe, expect, it } from 'vitest';
import { findPaper, SEARCH_WIDTH } from '../src/tracking/findPaper';
import { Sheet } from '../src/gesture/paper';

const [W, H] = [SEARCH_WIDTH, 346];
/** A picture of a table with a sheet on it, `paint` choosing the brightness on the paper. */
function picture(quad: number[] | null, o: { table?: number; paint?: (u: number, v: number) => number; wall?: boolean } = {}) {
  const px = new Uint8ClampedArray(W * H * 4);
  const sheet = quad && new Sheet(quad, W / H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [u, v] = sheet ? sheet.toPaper((x + 0.5) / W, (y + 0.5) / H) : [-1, -1];
    let k = (o.table ?? 90) + 20 * Math.sin(x / 9) + Math.random() * 14;
    if (o.wall && y < H * 0.35) k = 235;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) k = (o.paint?.(u, v) ?? 225) + Math.random() * 12;
    px.set([k, k * 0.98, k * (u >= 0 && u <= 1 ? 0.96 : 0.75), 255], (y * W + x) * 4);
  }
  return px;
}
const far = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]) * (i % 2 ? 1 : W / H)));

describe('finding the paper', () => {
  const quads = [[0.2, 0.5, 0.8, 0.5, 0.95, 0.72, 0.05, 0.72], [0.3, 0.6, 0.75, 0.62, 0.85, 0.85, 0.15, 0.8], [0.1, 0.55, 0.9, 0.55, 0.97, 0.65, 0.03, 0.65]];
  it.each(quads.map((q) => [q]))('blank, at %j', (quad) => {
    expect(far(findPaper(picture(quad), W, H)!, quad)).toBeLessThan(0.015);
  });
  it('with keys drawn on it', () => {
    const paint = (u: number) => (Math.abs(((u * 11) % 1) - 0.5) > 0.47 ? 40 : 225);
    expect(far(findPaper(picture(quads[0], { paint }), W, H)!, quads[0])).toBeLessThan(0.02);
  });
  it('in uneven light, below a white wall', () => {
    const paint = (u: number) => 170 + 60 * u;
    expect(far(findPaper(picture(quads[1], { paint, wall: true, table: 60 }), W, H)!, quads[1])).toBeLessThan(0.02);
  });
  it('finds nothing where there is none', () => {
    expect(findPaper(picture(null), W, H)).toBeNull();
    expect(findPaper(picture(null, { wall: true }), W, H)).toBeNull();
  });
});
