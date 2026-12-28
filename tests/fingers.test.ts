import { describe, expect, it } from 'vitest';
import type { AudioCommand } from '../src/core/types';
import { FINGER_STEPS, Performer } from '../src/gesture/performer';
import { SoloGuide } from '../src/music/solo';
import { HandTracker, type Detection } from '../src/tracking/handTracker';
import { LADDER } from '../src/tracking/pipeline';
import { bending, between, fist, pinching, VIDEO_ASPECT } from './helpers';

const UP = [0, 0, 0, 0, 0];
const only = (finger: number, k = 0.8) => UP.map((_, i) => (i === finger ? k : 0));

class Rig {
  t = 1000;
  sent: AudioCommand[] = [];
  readonly tracker = new HandTracker();
  readonly performer = new Performer(LADDER);
  last: ReturnType<Performer['update']> | null = null;
  constructor(readonly fps = 30) {
    this.tracker.setViewport({ aspect: 0.5 });
    this.performer.configure({ style: 'fingers' });
  }
  hold(ms: number, ...hands: Detection[]) {
    for (let e = this.t + ms; this.t < e; ) {
      this.t += 1000 / this.fps;
      this.last = this.performer.update(this.tracker.update(hands, VIDEO_ASPECT, this.t), this.t);
      this.sent.push(...this.last.commands);
    }
  }
  get played() {
    return this.sent.flatMap((c) => (c.type === 'noteOn' ? [LADDER.indexOf(c.midi)] : []));
  }
  get held() {
    const on = new Set<number>();
    for (const c of this.sent) {
      if (c.type === 'noteOn') on.add(c.key);
      else if (c.type === 'noteOff') on.delete(c.key);
      else if (c.type === 'allOff') on.clear();
    }
    return on.size;
  }
}

// The camera sees a mirror image, so a hand at 0.25 in the picture is on the right of the screen.
const LOW = 0.7;
const HIGH = 0.3;

describe.each([15, 30, 60])('finger keys at %i fps', (fps) => {
  it('gives each finger its own note, low to high from left to right', () => {
    const rig = new Rig(fps);
    rig.hold(500, bending(UP, LOW));
    for (let f = 0; f < 5; f++) {
      rig.hold(200, bending(only(f), LOW));
      rig.hold(200, bending(UP, LOW));
    }
    const up = [0, 1, 2, 3, 4];
    expect([up, [...up].reverse()]).toContainEqual(rig.played);
    expect(rig.held).toBe(0);
  });

  it('keeps left to right even for the other hand', () => {
    const [a, b] = [new Rig(fps), new Rig(fps)];
    a.hold(500, bending(UP, LOW));
    a.hold(200, bending(only(0), LOW));
    b.hold(500, bending(UP, LOW, 3, true));
    b.hold(200, bending(only(0), LOW, 3, true));
    expect(a.played[0] + b.played[0]).toBe(4);
  });

  it('plays the higher octave on the right half', () => {
    const rig = new Rig(fps);
    rig.hold(500, bending(UP, HIGH));
    rig.hold(200, bending(only(2), HIGH));
    expect(rig.played).toEqual([7]);
  });

  it('answers within 100 ms', () => {
    const rig = new Rig(fps);
    rig.hold(500, bending(UP, LOW));
    rig.hold(100, bending(only(2), LOW));
    expect(rig.played).toHaveLength(1);
  });

  it('holds two notes at once, and lets go of them one by one', () => {
    const rig = new Rig(fps);
    rig.hold(500, bending(UP, LOW));
    rig.hold(1500, bending([0, 0.8, 0, 0.8, 0], LOW));
    expect(rig.held).toBe(2);
    rig.hold(300, bending(only(1), LOW));
    expect(rig.held).toBe(1);
    rig.hold(300, bending(UP, LOW));
    expect(rig.held).toBe(0);
    expect(rig.played).toHaveLength(2);
  });
});

describe('finger keys', () => {
  it('ignores a neighbour that is only pulled along', () => {
    const rig = new Rig();
    rig.hold(500, bending(UP, LOW));
    rig.hold(400, bending([0, 0, 0.35, 0.9, 0.35], LOW));
    expect(rig.played).toHaveLength(1);
  });

  it('gives two hands an octave each', () => {
    const rig = new Rig();
    const [a, b] = [(k: number[]) => bending(k, LOW), (k: number[]) => bending(k, HIGH, 3, true)];
    rig.hold(500, a(UP), b(UP));
    rig.hold(300, a(only(2)), b(only(2)));
    expect([...rig.played].sort()).toEqual([2, 7]);
  });

  it('keeps the note when the hand crosses the middle while holding it', () => {
    const rig = new Rig();
    rig.hold(500, bending(UP, 0.7));
    for (let x = 0.7; x > 0.3; x -= 0.02) rig.hold(33, bending(only(2), x));
    expect(rig.played).toEqual([2]);
    rig.hold(300, bending(UP, 0.3));
    expect(rig.held).toBe(0);
  });

  it('a fist silences everything until a palm opens', () => {
    const rig = new Rig();
    rig.hold(500, bending(UP, LOW));
    rig.hold(300, bending(only(2), LOW));
    rig.hold(600, fist(LOW));
    expect(rig.last?.instrument).toBe('muted');
    expect(rig.held).toBe(0);
    const before = rig.played.length;
    rig.hold(600, bending(UP, LOW));
    expect(rig.last?.instrument).toBe('active');
    rig.hold(200, bending(only(2), LOW));
    expect(rig.played).toHaveLength(before + 1);
  });

  it('closing all fingers together plays nothing', () => {
    const rig = new Rig();
    rig.hold(500, bending(UP, LOW));
    for (let k = 0; k <= 1; k += 0.2) rig.hold(33, bending([k, k, k, k, k], LOW));
    expect(rig.played).toEqual([]);
  });

  it('reads real folded fingers: four, peace and rock signs', () => {
    const notes = (to: string) => {
      const rig = new Rig();
      rig.hold(500, between('palm', to, 0, 3, 0, LOW));
      rig.hold(300, between('palm', to, 1, 3, 0, LOW));
      return new Set(rig.played).size;
    };
    expect(notes('four')).toBe(1);
    expect(notes('peace')).toBe(3);
    expect(notes('rock')).toBeGreaterThanOrEqual(2);
  });

  it('lets go when the hand leaves or the style changes', () => {
    const rig = new Rig();
    rig.hold(500, bending(UP, LOW));
    rig.hold(200, bending(only(2), LOW));
    rig.hold(600);
    expect(rig.held).toBe(0);
    rig.hold(500, bending(UP, LOW));
    rig.hold(200, bending(only(2), LOW));
    rig.sent.push(...rig.performer.configure({ style: 'pinch' }));
    expect(rig.held).toBe(0);
    rig.hold(300, pinching(0));
    rig.hold(200, pinching(1));
    expect(rig.held).toBe(1);
  });
});

it('the guide accepts the note an octave down when a style cannot reach it', () => {
  const g = new SoloGuide([10, 2]);
  const reach = (s: number) => (s >= FINGER_STEPS ? s - 5 : s);
  expect(g.hear(4, reach)).toBe(false);
  expect(g.hear(5, reach)).toBe(true);
  expect(g.target).toBe(2);
});
