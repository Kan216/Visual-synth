/**
 * A table, a sheet of paper and hands in centimetres, seen by a phone's camera
 * that stands facing the player. x is to the right on screen, y away from the
 * phone, z up. This is how taps look to the app, perspective and all.
 */
export interface Table { cameraHeight: number; near: number; aspect: number }
export const TABLE: Table = { cameraHeight: 22, near: 38, aspect: 0.462 };
const SHEET = { width: 28, depth: 20 };
/** Half the picture's height at a distance of one, for a 67 degree view. */
const VIEW = Math.tan((33.5 * Math.PI) / 180);

export function see(t: Table, x: number, y: number, z: number): [number, number] {
  // The phone leans back a little on its stand... towards the table, on a stack of books.
  const down = t.cameraHeight - z;
  return [0.5 + x / y / VIEW / 2 / t.aspect, 0.5 + down / y / VIEW / 2];
}
/** Corners as the app wants them: far left, far right, near right, near left. */
export function sheetOn(t: Table): number[] {
  const [l, r, f, n] = [-SHEET.width / 2, SHEET.width / 2, t.near + SHEET.depth, t.near];
  return [...see(t, l, f, 0), ...see(t, r, f, 0), ...see(t, r, n, 0), ...see(t, l, n, 0)];
}

export interface Pose {
  /** Where the middle finger rests across the paper, and how far in from the phone's side, in cm. */
  x: number; y: number;
  /** How high each fingertip is, thumb first. */
  lift: number[];
  /** How high the whole hand is raised. */
  arm?: number;
  /** Fingers other than the first folded away. */
  pointing?: boolean;
}
/** 21 landmarks on the stage. `noise` is in cm. */
export function hand(t: Table, p: Pose, noise = 0): number[] {
  const out: number[] = [];
  const put = (x: number, y: number, z: number) => {
    const j = () => (Math.random() + Math.random() + Math.random() - 1.5) * noise * 1.15;
    out.push(...see(t, x + j(), y + j(), Math.max(0, z) + j()));
  };
  const arm = p.arm ?? 0;
  const base = t.near + p.y;
  put(p.x, base + 15, 5 + arm);
  const across = [-6.5, -3, 0, 2.6, 5];
  for (let f = 0; f < 5; f++) {
    const folded = p.pointing && f !== 1;
    const tipY = base + (f === 0 ? 5 : f === 4 ? 2 : 0) + (folded ? 5 : 0);
    const tipZ = arm + p.lift[f] + (folded ? 2.5 : 0);
    const knuckle = [p.x + across[f] * 0.8, base + (f === 0 ? 11 : 7.5), 5 + arm];
    for (let j = 0; j < 4; j++) {
      const k = j / 3;
      put(knuckle[0] + (p.x + across[f] - knuckle[0]) * k, knuckle[1] + (tipY - knuckle[1]) * k, knuckle[2] + (tipZ - knuckle[2]) * k);
    }
  }
  return out;
}
