/** Four corners on the stage, x then y: far left, far right, near right, near left as the picture shows them. */
export type Quad = readonly number[];

/** A sheet on a table seen by a phone that stands facing the player. */
export const FIRST_QUAD: Quad = [0.2, 0.5, 0.8, 0.5, 0.94, 0.72, 0.06, 0.72];

/** A long side of A4 or Letter, roughly, in centimetres. Only used to know how big a centimetre looks. */
const SHEET_CM = 28;

type Matrix = [number, number, number, number, number, number, number, number, number];

/** A flat sheet as the camera sees it. Turns places on the stage into places on the paper, and back. */
export class Sheet {
  private readonly m: Matrix;
  private readonly inverse: Matrix;

  constructor(readonly quad: Quad, private readonly aspect: number) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = quad;
    const [dx1, dx2, sx] = [x1 - x2, x3 - x2, x0 - x1 + x2 - x3];
    const [dy1, dy2, sy] = [y1 - y2, y3 - y2, y0 - y1 + y2 - y3];
    const d = dx1 * dy2 - dx2 * dy1 || 1e-9;
    const g = (sx * dy2 - dx2 * sy) / d;
    const h = (dx1 * sy - sx * dy1) / d;
    const m: Matrix = [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
    this.m = m;
    const [a, b, c, e, f, i, j, k, l] = m;
    this.inverse = [f * l - i * k, c * k - b * l, b * i - c * f, i * j - e * l, a * l - c * j, c * e - a * i, e * k - f * j, b * j - a * k, a * f - b * e];
  }

  /** From the paper, 0 to 1 across and 0 to 1 towards the phone, to the stage. */
  toStage(u: number, v: number): [number, number] {
    return through(this.m, u, v);
  }

  toPaper(x: number, y: number): [number, number] {
    return through(this.inverse, x, y);
  }

  /** How long a centimetre is at this depth, in stage heights. */
  centimetre(v: number): number {
    const at = Math.min(1.1, Math.max(-0.1, v));
    const [x0, y0] = this.toStage(0, at);
    const [x1, y1] = this.toStage(1, at);
    return Math.max(1e-4, Math.hypot((x1 - x0) * this.aspect, y1 - y0) / SHEET_CM);
  }
}

function through(m: Matrix, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8] || 1e-9;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** True for a shape that a sheet of paper can have: no corner turned inside out, and not a sliver. */
export function isSheet(quad: unknown): quad is Quad {
  if (!Array.isArray(quad) || quad.length !== 8 || !quad.every((v) => Number.isFinite(v))) return false;
  for (let i = 0; i < 4; i++) {
    const at = (k: number) => [quad[((i + k) % 4) * 2], quad[((i + k) % 4) * 2 + 1]];
    const [a, b, c] = [at(0), at(1), at(2)];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < 0.002) return false;
  }
  return true;
}

/** Keys side by side, in one row for notes and two for drums. */
export const paperRows = (drumming: boolean) => (drumming ? 2 : 1);

/** The left, right, far and near edge of a key on the paper. */
export function keyBox(step: number, count: number, rows: number): [number, number, number, number] {
  const across = Math.ceil(count / rows);
  const [col, row] = [step % across, Math.floor(step / across)];
  return [col / across, (col + 1) / across, row / rows, (row + 1) / rows];
}

/** How far fingertips may be off the sheet and still mean its outer keys. */
const EDGE = { side: 0.02, far: 0.25, near: 0.2 } as const;

/** The key under a place on the paper, or -1. */
export function keyAt(u: number, v: number, count: number, rows: number): number {
  if (u < -EDGE.side || u > 1 + EDGE.side || v < -EDGE.far || v > 1 + EDGE.near) return -1;
  const across = Math.ceil(count / rows);
  const col = Math.min(across - 1, Math.max(0, Math.floor(u * across)));
  const row = Math.min(rows - 1, Math.max(0, Math.floor(v * rows)));
  const step = row * across + col;
  return step < count ? step : -1;
}
