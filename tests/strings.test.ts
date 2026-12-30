import { describe, expect, it } from 'vitest';
import type { StageEvent } from '../src/core/types';
import { AIR, AirStrings } from '../src/gesture/airStrings';
import { PoseMachine } from '../src/gesture/poseMachine';
import type { Detection, TrackedHand } from '../src/tracking/handTracker';
import { fist } from './helpers';
import { cam, lerp, open, pinch, Rig, STAGE } from './rig';

const L = (d: Detection): Detection => ({ ...d, side: 'left' });
const strings = (rig: Rig) => rig.last.strings!;
const length = (s: { ax: number; ay: number; bx: number; by: number }) => Math.hypot((s.ax - s.bx) * STAGE, s.ay - s.by);

/** Pinches in the middle, pulls apart to `half` of the way on each side, and lets go. */
function pullOut(rig: Rig, half: number, y = 0.5) {
  rig.over(400, () => [L(open(0.4, y)), open(0.6, y)]);
  rig.over(200, () => [L(pinch(0.4, y)), pinch(0.6, y)]);
  rig.over(500, (k) => [L(pinch(lerp(0.4, 0.5 - half, k), y)), pinch(lerp(0.6, 0.5 + half, k), y)]);
  rig.over(200, () => [L(pinch(0.5 - half, y)), pinch(0.5 + half, y)]);
  rig.over(350, () => [L(open(0.5 - half, y)), open(0.5 + half, y)]);
}
/** Where the string's middle is, across. */
const middle = (rig: Rig, i = 0) => (strings(rig)[i].ax + strings(rig)[i].bx) / 2;
/** Where a pinched hand must be for its fingertips to touch a spot. */
const touching = (() => {
  const probe = new Rig();
  probe.over(400, () => [pinch(0.5)]);
  const { tip } = probe.last.hands[0];
  return (x: number, y: number) => [x - tip.x + 0.5, y - tip.y + 0.5] as const;
})();
/** One open hand, moved so that its index fingertip is where it is asked to be. */
function pointer(rig: Rig) {
  rig.over(500, () => [open(0.5, 0.8)]);
  const h = rig.last.hands[0];
  const off = { x: h.points[16] - 0.5, y: h.points[17] - 0.8 };
  return (x: number, y: number) => open(x - off.x, y - off.y);
}

describe.each([15, 30, 60])('air strings at %i fps', (fps) => {
  const rigged = () => new Rig({ style: 'strings' }, fps);

  it('are pulled out between two pinches, and stay when let go', () => {
    const rig = rigged();
    pullOut(rig, 0.3);
    rig.over(900, () => []);
    expect(strings(rig)).toHaveLength(1);
    const [s] = strings(rig);
    expect(s.held).toBe(false);
    expect(length(s)).toBeGreaterThan(0.2);
    expect(rig.saw('string')).toMatchObject([{ fresh: true, step: s.step }]);
    expect(rig.of('noteOn')).toHaveLength(1);
    // Nothing keeps sounding for good.
    rig.over(1000, () => []);
    expect(rig.of('noteOff').length).toBeGreaterThanOrEqual(1);
  });

  it('are lower the longer they are', () => {
    const steps = [0.18, 0.26, 0.38].map((half) => {
      const rig = rigged();
      pullOut(rig, half);
      return strings(rig)[0].step;
    });
    expect(steps[0]).toBeGreaterThan(steps[1]);
    expect(steps[1]).toBeGreaterThan(steps[2]);
  });

  it('sound once for each flick through them, louder when faster', () => {
    const rig = rigged();
    pullOut(rig, 0.3);
    rig.over(700, () => []);
    const [s] = strings(rig);
    const at = pointer(rig);
    const y = (s.ay + s.by) / 2;
    const x = middle(rig);
    rig.over(500, () => [at(x, y + 0.15)]);
    rig.clear();
    const flick = (ms: number, down: boolean) => {
      rig.over(ms, (k) => [at(x, y + lerp(down ? -0.15 : 0.15, down ? 0.15 : -0.15, k))]);
      rig.over(350, () => [at(x, y + (down ? 0.15 : -0.15))]);
    };
    flick(400, false);
    expect(rig.saw('pluck')).toHaveLength(1);
    flick(100, true);
    const plucks = rig.saw('pluck');
    expect(plucks).toHaveLength(2);
    expect(plucks).toMatchObject([{ step: s.step }, { step: s.step }]);
    const [slow, fast] = rig.of('noteOn').map((n) => n.velocity);
    expect(fast).toBeGreaterThan(slow + 0.1);
  });

  it('are silent under a finger that only drifts, trembles or passes beside them', () => {
    const rig = rigged();
    pullOut(rig, 0.2);
    rig.over(700, () => []);
    const at = pointer(rig);
    const y = strings(rig)[0].ay;
    const x = middle(rig);
    rig.over(400, () => [at(x, y + 0.06)]);
    rig.clear();
    rig.over(1500, (k) => [at(x, y + 0.06 - 0.12 * k)]);
    rig.over(900, (k) => [at(x, y - 0.06 + 0.06 * k)]);
    rig.over(1000, () => [at(x + (Math.random() - 0.5) * 0.004, y + (Math.random() - 0.5) * 0.004)]);
    rig.over(1500, (k) => [at(lerp(x, 0.9, k), y + 0.15 * k)]);
    rig.over(400, () => [at(0.9, y + 0.15)]);
    rig.over(120, (k) => [at(0.9, y + 0.15 - 0.3 * k)]);
    expect(rig.saw('pluck')).toEqual([]);
  });

  it('ring in turn when a finger sweeps across several', () => {
    const rig = rigged();
    pullOut(rig, 0.36, 0.35);
    pullOut(rig, 0.28, 0.5);
    pullOut(rig, 0.2, 0.65);
    rig.over(700, () => []);
    expect(strings(rig)).toHaveLength(3);
    const at = pointer(rig);
    const x = middle(rig, 2);
    const top = Math.min(...strings(rig).map((s) => s.ay));
    const bottom = Math.max(...strings(rig).map((s) => s.ay));
    rig.over(500, () => [at(x, top - 0.1)]);
    rig.clear();
    rig.over(260, (k) => [at(x, lerp(top - 0.1, bottom + 0.1, k))]);
    rig.over(300, () => [at(x, bottom + 0.1)]);
    const played = rig.saw('pluck').map((e) => ('step' in e ? e.step : -1));
    expect(played).toHaveLength(3);
    expect(played).toEqual([...played].sort((a, b) => a - b));
    // Each on a voice of its own, so that they ring together.
    expect(new Set(rig.of('noteOn').map((n) => n.key)).size).toBe(3);
  });

  it('change note when an end is taken and stretched', () => {
    const rig = rigged();
    pullOut(rig, 0.2);
    rig.over(700, () => []);
    const [was] = strings(rig);
    // Take whichever end is on the right.
    const right = was.ax > was.bx ? { x: was.ax, y: was.ay } : { x: was.bx, y: was.by };
    const [x, y] = touching(right.x, right.y);
    rig.over(400, () => [open(x, y)]);
    rig.clear();
    rig.over(300, () => [pinch(x, y)]);
    expect(strings(rig)[0].held).toBe(true);
    rig.over(500, (k) => [pinch(x + 0.2 * k, y)]);
    rig.over(300, () => [open(x + 0.2, y)]);
    const [now] = strings(rig);
    expect(strings(rig)).toHaveLength(1);
    expect(now.step).toBeLessThan(was.step);
    expect(rig.saw('string')).toMatchObject([{ fresh: false, step: now.step }]);
  });

  it('vanish when their ends are pushed together', () => {
    const rig = rigged();
    pullOut(rig, 0.25);
    const y = 0.5;
    rig.over(300, () => [L(open(0.25, y)), open(0.75, y)]);
    rig.over(250, () => [L(pinch(0.25, y)), pinch(0.75, y)]);
    expect(strings(rig)).toHaveLength(1);
    expect(strings(rig)[0].held).toBe(true);
    // Hands of a real size cannot be on the same spot, so one goes under the other.
    rig.over(600, (k) => [L(pinch(lerp(0.25, 0.44, k), y)), pinch(lerp(0.75, 0.56, k), y)]);
    rig.over(300, () => [L(pinch(0.44, y)), pinch(0.56, y)]);
    rig.over(400, () => [L(open(0.44, y)), open(0.56, y)]);
    expect(length(strings(rig)[0] ?? { ax: 0, ay: 0, bx: 0, by: 0 })).toBeLessThan(AIR.shortest);
    expect(strings(rig)).toHaveLength(0);
    expect(rig.saw('stringGone')).toHaveLength(1);
  });

  it('go quiet for a fist, which mutes nothing that comes after', () => {
    const rig = rigged();
    pullOut(rig, 0.3);
    rig.clear();
    rig.over(500, () => [fist(cam(0.2), 0.75)]);
    expect(rig.of('noteOff').length).toBeGreaterThanOrEqual(1);
    expect(rig.last.instrument).toBe('active');
    expect(strings(rig)).toHaveLength(1);
  });

  it('do not swipe, change the volume or leave a note behind when hands leave', () => {
    const rig = rigged();
    pullOut(rig, 0.3);
    rig.over(300, () => [open(0.2)]);
    rig.over(200, (k) => [open(lerp(0.2, 0.8, k))]);
    rig.over(5000, () => []);
    expect(rig.saw('swipe')).toEqual([]);
    expect(rig.last.volume).toBeNull();
    const on = rig.of('noteOn').map((c) => c.key);
    const off = rig.of('noteOff').map((c) => c.key);
    for (const key of on) expect(off).toContain(key);
  });
});

it('strings come back after a rest, and follow a new scale', () => {
  const rig = new Rig({ style: 'strings' });
  pullOut(rig, 0.36, 0.4);
  pullOut(rig, 0.2, 0.6);
  const saved = strings(rig).map(({ ax, ay, bx, by }) => ({ ax, ay, bx, by }));
  rig.performer.reset();
  rig.over(200, () => []);
  expect(strings(rig)).toHaveLength(2);
  const other = new Rig({ style: 'strings' });
  other.performer.hang(saved);
  other.over(100, () => []);
  expect(strings(other).map((s) => s.step)).toEqual(strings(rig).map((s) => s.step));
  other.performer.configure({ ladder: Array.from({ length: 22 }, (_, i) => 57 + i) });
  other.over(100, () => []);
  expect(strings(other)[1].step).toBeGreaterThan(strings(rig)[1].step);
});

it('a ninth string takes the place of the oldest', () => {
  const rig = new Rig({ style: 'strings' });
  for (let i = 0; i < AIR.most + 1; i++) pullOut(rig, 0.3, 0.3 + i * 0.055);
  expect(strings(rig)).toHaveLength(AIR.most);
  expect(new Set(strings(rig).map((s) => s.id)).size).toBe(AIR.most);
});

it.each([0.46, 1, 2.16])('are played the same on a screen %f times as wide as it is tall', (aspect) => {
  const air = new AirStrings();
  air.setAspect(aspect);
  air.load([{ ax: 0.5 - 0.15 / aspect, ay: 0.5, bx: 0.5 + 0.15 / aspect, by: 0.5 }]);
  const poses = new PoseMachine();
  const events: StageEvent[] = [];
  const played: number[] = [];
  const sound = { on: (_: number, step: number) => played.push(step), glide() {}, off() {} };
  const at = (x: number, y: number) => ({
    id: 1, size: 0.15, tip: { x, y }, shape: { pinchFlat: 1 }, points: Array.from({ length: 42 }, (_, i) => (i % 2 ? y : x)),
  }) as unknown as TrackedHand;
  // A slanting flick, quick enough to jump over the string between two frames.
  [[-0.05, 0.4], [0.05, 0.6], [0.05, 0.6]].forEach(([dx, y], i) =>
    air.update([{ hand: at(0.5 + dx / aspect, y), poses, left: null }], [1], 1000 + i * 40, sound, events));
  expect(events).toMatchObject([{ type: 'pluck', x: expect.closeTo(0.5), y: expect.closeTo(0.5) }]);
  expect(played).toHaveLength(1);
});
