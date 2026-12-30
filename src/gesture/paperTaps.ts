import { OneEuro } from '../core/oneEuro';
import { keyAt, type Sheet } from './paper';

/**
 * Limits in centimetres and seconds. One camera cannot see a finger touch
 * paper. What it can see is a fingertip that comes down and stops dead.
 */
export const TAP = {
  /** How far a fingertip must come down. */
  drop: 0.7,
  /** ...and how much of that must be its own movement, not the whole hand's. */
  own: 0.45,
  /** ...and that must be this share of it. Perspective makes near fingers seem to move by themselves. */
  mostly: 0.4,
  /** Slowest way down that counts as a tap. */
  speed: 7,
  /** As fast as it gets. */
  full: 55,
  /** It has landed once it is slower than this share of its fastest. */
  stopped: 0.4,
  /** A landing comes this soon after the finger was still falling, in milliseconds. Later is only a finger lying still. */
  fresh: 135,
  /** The way down takes no longer than this, in milliseconds. */
  time: 330,
  /** Someone may hover this long before a poke, in milliseconds. */
  hover: 2000,
  /** Fingers come along with their neighbours. They must do this share of the work to count. */
  share: 0.55,
  /** Fingers that move within this time, in milliseconds, move together. */
  together: 140,
  /** A finger this far above where it landed has let go. */
  lift: 0.55,
  /** Rest before the same finger can tap again. */
  rest: 70,
  /** Out of sight for longer than this, a hand starts afresh. Slow phones leave short gaps too. */
  gap: 320,
  /** A hand that has just come into view is still finding its place. */
  settle: 180,
} as const;

export interface PaperTap {
  finger: number;
  kind: 'down' | 'up' | 'slide';
  step: number;
  /** 0 to 1. */
  force: number;
}

/** Heights in the picture, in stage heights. Up is up. */
interface Sample { t: number; tip: number; knuckles: number }

interface Finger {
  smooth: [OneEuro, OneEuro];
  past: Sample[];
  /** Where it landed, or null while it is up. */
  landed: number | null;
  step: number;
  /** The key it is over. */
  over: number;
  freeAt: number;
  /** Movements up to here have been dealt with. */
  judgedAt: number;
}

const KNUCKLES = [5, 9, 13, 17];

/** Finds the taps of one hand's five fingers on a sheet of paper. */
export class PaperTaps {
  private readonly fingers: Finger[] = Array.from({ length: 5 }, () => ({
    // Taps are small and quick, so this follows faster than the drawn hand does.
    smooth: [new OneEuro(5, 60), new OneEuro(5, 60)], past: [], landed: null, step: -1, over: -1, freeAt: 0, judgedAt: 0,
  }));
  private bornAt = -1;
  private seenAt = -1;
  /** What fingers have just done, to tell the tapping one from its neighbours. */
  private lately: { t: number; own: number }[] = [];

  over(finger: number): number {
    const f = this.fingers[finger];
    return f.landed === null ? f.over : f.step;
  }

  /** `points` are the hand's landmarks on the stage, as fresh as they come. `pointing` is one finger out of a closed hand. */
  update(points: readonly number[], sheet: Sheet, count: number, rows: number, pointing: boolean, t: number): PaperTap[] {
    if (this.bornAt < 0) this.bornAt = t;
    if (t - this.seenAt > TAP.gap) for (const f of this.fingers) {
      f.past = [];
      f.smooth.forEach((s) => s.reset());
    }
    this.seenAt = t;

    const taps: PaperTap[] = [];
    const cms = this.fingers.map((f, finger) => {
      const at = (finger * 4 + 4) * 2;
      const x = f.smooth[0].next(points[at], t);
      const y = f.smooth[1].next(points[at + 1], t);
      const [u, v] = sheet.toPaper(x, y);
      const cm = sheet.centimetre(v);
      f.over = keyAt(u, v, count, rows);
      f.past = [...f.past.filter((p) => t - p.t <= TAP.hover), { t, tip: -y, knuckles: -KNUCKLES.reduce((s, k) => s + points[k * 2 + 1], 0) / 4 }];
      if (f.landed !== null) {
        // Slowly sliding along keeps the note. So does pressing on.
        f.landed = Math.min(f.landed, -y);
        if (-y - f.landed > TAP.lift * cm || f.over < 0) {
          f.landed = null;
          f.freeAt = t + TAP.rest;
          taps.push({ finger, kind: 'up', step: f.step, force: 0 });
        } else if (f.over !== f.step && clearly(u, v, f.over, f.step, count, rows)) {
          f.step = f.over;
          taps.push({ finger, kind: 'slide', step: f.step, force: 0 });
        }
      }
      return cm;
    });

    // What every finger is doing, landed or not, to tell the tapping one from
    // those that come along.
    const falls = this.fingers.map((f, i) => fall(f.past.filter((p) => p.t >= f.judgedAt), cms[i]));
    const down = falls.map((d) => (d ? this.own(d, cms) : 0));
    this.lately = [...this.lately.filter((l) => t - l.t < TAP.together), { t, own: Math.max(...down) }];
    const best = Math.max(...this.lately.map((l) => l.own));
    if (t - this.bornAt < TAP.settle) return taps;

    this.fingers.forEach((f, finger) => {
      const d = falls[finger];
      if (!d || f.landed !== null || f.over < 0 || t < f.freeAt) return;
      if (d.drop < TAP.drop || d.fastest < TAP.speed || d.speed > d.fastest * TAP.stopped || d.ago > TAP.fresh) return;
      // A finger that pokes is carried by the arm. It goes up first and comes
      // down after, unlike a hand that only slides along the table.
      const ok = pointing
        ? finger === 1 && d.rise > TAP.drop * 0.7
        : down[finger] >= TAP.own && down[finger] >= d.drop * TAP.mostly && down[finger] >= best * TAP.share;
      // Either way this movement is over, and must not be judged again.
      f.judgedAt = t;
      if (!ok) return;
      f.landed = f.past[f.past.length - 1].tip;
      f.step = f.over;
      taps.push({ finger, kind: 'down', step: f.step, force: Math.min(1, Math.max(0, (d.fastest - TAP.speed) / (TAP.full - TAP.speed))) });
    });
    return taps;
  }

  /** The part of a fall that is the finger's own: more than the knuckles, and more than the stillest finger. */
  private own(d: Fall, cms: number[]): number {
    const others = this.fingers.map((f, i) => {
      const then = f.past.find((p) => p.t >= d.from) ?? f.past[0];
      return (then.tip - f.past[f.past.length - 1].tip) / cms[i];
    });
    return d.drop - Math.max(0, d.hand, Math.min(...others));
  }
}

/** A way down, in centimetres and seconds. */
interface Fall {
  /** When it began. */
  from: number;
  drop: number;
  /** How far the knuckles came down meanwhile. */
  hand: number;
  /** How far it had gone up before. */
  rise: number;
  fastest: number;
  /** Milliseconds since it was still going down fast. */
  ago: number;
  /** Now. */
  speed: number;
}

/** From the last high point to this moment. `cm` is how big a centimetre looks there. */
function fall(past: Sample[], cm: number): Fall | null {
  const n = past.length - 1;
  if (n < 2) return null;
  const now = past[n];
  let top = n;
  // Two frames back always counts: slow phones take that long.
  for (let i = n - 1; i >= 0 && (now.t - past[i].t <= TAP.time || i >= n - 2); i--) if (past[i].tip > past[top].tip) top = i;
  if (top === n) return null;
  const speed = (i: number) => ((past[i - 1].tip - past[i].tip) * 1000) / (past[i].t - past[i - 1].t) / cm;
  let fastest = 0;
  for (let i = top + 1; i <= n; i++) fastest = Math.max(fastest, speed(i));
  let moving = n;
  while (moving > top + 1 && speed(moving) <= fastest * TAP.stopped) moving--;
  return {
    from: past[top].t, fastest,
    // On a slow phone one frame can take longer than that, so the frame after always counts.
    ago: moving >= n - 1 ? 0 : now.t - past[moving].t,
    speed: speed(n),
    drop: (past[top].tip - now.tip) / cm,
    hand: (past[top].knuckles - now.knuckles) / cm,
    rise: (past[top].tip - Math.min(...past.slice(0, top + 1).map((p) => p.tip))) / cm,
  };
}

/** A finger between two keys must be well into the next before it changes. */
function clearly(u: number, v: number, to: number, from: number, count: number, rows: number): boolean {
  const across = Math.ceil(count / rows);
  const margin = 0.22;
  const col = to % across;
  if (col !== from % across) {
    const into = u * across - col;
    return into > margin && into < 1 - margin;
  }
  const into = v * rows - Math.floor(to / across);
  return into > margin && into < 1 - margin;
}
