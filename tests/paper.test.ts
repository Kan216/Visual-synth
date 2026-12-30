import { describe, expect, it } from 'vitest';
import type { AudioCommand } from '../src/core/types';
import { measureHand } from '../src/gesture/features';
import { isSheet, keyAt, keyBox, Sheet } from '../src/gesture/paper';
import { PaperTaps, type PaperTap } from '../src/gesture/paperTaps';
import { Performer } from '../src/gesture/performer';
import type { TrackedHand } from '../src/tracking/handTracker';
import { LADDER } from '../src/tracking/pipeline';
import { realHands } from './helpers';
import { hand, sheetOn, TABLE, type Pose, type Table } from './table';

const KEYS = 11;
const FLAT = [0, 0, 0, 0, 0];
/** Up over 120 ms, a moment there, down in `fall`. Returns height at `ms`, 0 to 1. */
const tapShape = (ms: number, rise: number, fall: number) =>
  ms < 0 ? 0 : ms < rise ? Math.sin((ms / rise) * Math.PI / 2) : ms < rise + fall ? Math.cos(((ms - rise) / fall) * Math.PI / 2) : 0;

function run(fps: number, ms: number, pose: (t: number) => Pose, o: { noise?: number; table?: Table; keys?: number; rows?: number; frame?: () => number } = {}) {
  const table = o.table ?? TABLE;
  const sheet = new Sheet(sheetOn(table), table.aspect);
  const taps = new PaperTaps();
  const out: (PaperTap & { t: number })[] = [];
  for (let t = -400; t < ms; t += o.frame?.() ?? 1000 / fps) {
    const p = pose(t);
    for (const tap of taps.update(hand(table, p, o.noise ?? 0.08), sheet, o.keys ?? KEYS, o.rows ?? 1, !!p.pointing, 1000 + t)) out.push({ ...tap, t });
  }
  return out;
}
const downs = (taps: PaperTap[]) => taps.filter((t) => t.kind === 'down');
/** One finger tapping, dragging its neighbours along as real ones do. */
const lifting = (finger: number, height: number) => FLAT.map((_, f) => (f === finger ? height : Math.abs(f - finger) === 1 && f && finger ? height * 0.35 : 0));

it('a sheet maps both ways, and knows its keys', () => {
  const s = new Sheet(sheetOn(TABLE), TABLE.aspect);
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.3, 0.8]]) {
    const [a, b] = s.toPaper(...s.toStage(u, v));
    expect(a).toBeCloseTo(u, 6);
    expect(b).toBeCloseTo(v, 6);
  }
  for (const [count, rows] of [[11, 1], [10, 2], [15, 1]]) {
    for (let step = 0; step < count; step++) {
      const [l, r, f, n] = keyBox(step, count, rows);
      expect(keyAt((l + r) / 2, (f + n) / 2, count, rows)).toBe(step);
    }
  }
  expect(keyAt(-0.2, 0.5, 11, 1)).toBe(-1);
  expect(isSheet(sheetOn(TABLE))).toBe(true);
  expect(isSheet([0, 0, 1, 0, 0, 1, 1, 1])).toBe(false);
  expect(isSheet([0, 0])).toBe(false);
});

describe.each([10, 15, 20, 30, 60])('taps on paper at %i fps', (fps) => {
  it('are heard once each, on the right key, from every finger', () => {
    let [hit, extra, wrong, late] = [0, 0, 0, 0];
    const tries = 200;
    for (let i = 0; i < tries; i++) {
      const finger = i % 5;
      const height = 1.4 + Math.random() * 1.8;
      const start = 200 + Math.random() * 70;
      const fall = 60 + Math.random() * 50;
      const x = Math.random() * 8 - 4;
      const all = downs(run(fps, 900, (t) => ({ x, y: 7, lift: lifting(finger, tapShape(t - start, 130, fall) * height) }))) as (PaperTap & { t: number })[];
      const right = all.filter((d) => d.finger === finger);
      hit += Math.min(1, right.length);
      extra += all.length - Math.min(1, right.length);
      const tipX = x + [-6.5, -3, 0, 2.6, 5][finger];
      if (right[0] && Math.abs(right[0].step - Math.floor(((tipX + 14) / 28) * KEYS)) > ((tipX + 14) / 28 * KEYS % 1 > 0.15 && (tipX + 14) / 28 * KEYS % 1 < 0.85 ? 0 : 1)) wrong++;
      if (right[0]) late += right[0].t - (start + 130 + fall);
    }
    console.info(`${fps} fps: heard ${hit}/${tries}, extra ${extra}, wrong key ${wrong}, ${(late / hit).toFixed(0)} ms after touching`);
    expect(hit / tries).toBeGreaterThan(0.93);
    expect(extra / tries).toBeLessThan(0.04);
    expect(wrong / tries).toBeLessThan(0.03);
  });

  it('stay silent for hands that rest, slide or arrive', () => {
    let false_ = 0;
    for (let i = 0; i < 30; i++) {
      false_ += downs(run(fps, 3000, () => ({ x: 0, y: 7, lift: FLAT }))).length;
      false_ += downs(run(fps, 1500, (t) => ({ x: -5 + Math.max(0, t) * 0.008, y: 7, lift: FLAT }))).length;
      // Towards the phone and back, along the table.
      false_ += downs(run(fps, 1600, (t) => ({ x: 0, y: 10 - 7 * Math.sin((Math.max(0, t) / 800) * Math.PI), lift: FLAT }))).length;
      // The whole hand set down.
      false_ += downs(run(fps, 1000, (t) => ({ x: 0, y: 7, lift: FLAT, arm: 5 * (1 - Math.min(1, Math.max(0, t - 200) / 220)) }))).length;
    }
    console.info(`${fps} fps: ${false_} false taps in 120 quiet scenes`);
    expect(false_).toBeLessThanOrEqual(3);
  });

  it('can be poked with one finger, by moving the whole hand', () => {
    let hit = 0;
    let other = 0;
    for (let i = 0; i < 60; i++) {
      const start = 200 + Math.random() * 70;
      const d = downs(run(fps, 1000, (t) => ({ x: 2, y: 6, lift: FLAT, pointing: true, arm: 3 * tapShape(t - start, 200, 110) })));
      hit += Math.min(1, d.filter((x) => x.finger === 1).length);
      other += d.length - Math.min(1, d.filter((x) => x.finger === 1).length);
    }
    expect(hit).toBeGreaterThan(55);
    expect(other).toBeLessThan(4);
  });

  it('hold for as long as the finger stays, and let go when it lifts', () => {
    const height = (t: number) => (t < 600 ? 2 * tapShape(t - 200, 130, 80) : t > 1500 ? Math.min(2, (t - 1500) / 40) : 0);
    const taps = run(fps, 2000, (t) => ({ x: 0, y: 7, lift: lifting(1, height(t)) })).filter((x) => x.finger === 1);
    expect(taps.map((x) => x.kind)).toEqual(['down', 'up']);
    expect(taps[1].t).toBeGreaterThan(1500);
    expect(taps[1].t).toBeLessThan(1650);
  });
});

it('pokes are heard after hovering, on a phone that stutters', () => {
  let hit = 0;
  let other = 0;
  for (let i = 0; i < 100; i++) {
    const start = 100 + Math.random() * 150;
    const hover = 300 + Math.random() * 900;
    const arm = (t: number) => 3.2 * tapShape(t < start + 200 ? t - start : Math.max(200, t - start - hover), 200, 100);
    const d = downs(run(0, start + hover + 900, (t) => ({ x: 2, y: 6, lift: FLAT, pointing: true, arm: arm(t) }), { frame: () => 70 + Math.random() * 140 }));
    hit += Math.min(1, d.length);
    other += Math.max(0, d.length - 1);
  }
  console.info(`stutter: heard ${hit}/100, extra ${other}`);
  expect(hit).toBeGreaterThan(85);
  expect(other).toBeLessThan(4);
});

it('chords are several fingers landing together', () => {
  let whole = 0;
  for (let i = 0; i < 60; i++) {
    const d = downs(run(30, 900, (t) => {
      const h = (late: number) => 2 * tapShape(t - 200 - late, 130, 80);
      return { x: 0, y: 7, lift: [0, h(0), 0, h(12), h(20)] };
    }));
    if ([1, 3, 4].every((f) => d.some((x) => x.finger === f))) whole++;
  }
  expect(whole).toBeGreaterThan(52);
});

it('a hard tap is louder than a gentle one', () => {
  const force = (height: number, fall: number) => downs(run(30, 900, (t) => ({ x: 0, y: 7, lift: lifting(1, height * tapShape(t - 200, 130, fall)) }), { noise: 0 }))[0].force;
  expect(force(3, 60)).toBeGreaterThan(force(1.3, 100) + 0.15);
});

it.each([[14, 45], [22, 30], [35, 40], [45, 35]])('works with the phone %i cm up and the paper %i cm away', (cameraHeight, near) => {
  let hit = 0;
  const table = { ...TABLE, cameraHeight, near };
  for (let i = 0; i < 60; i++) {
    const start = 200 + Math.random() * 60;
    if (downs(run(30, 900, (t) => ({ x: 0, y: 7, lift: lifting(1 + (i % 4), 2 * tapShape(t - start, 130, 80)) }), { table })).length === 1) hit++;
  }
  expect(hit).toBeGreaterThan(52);
});

it('a tap starts one note, and taking the hand away ends it', () => {
  const performer = new Performer(LADDER);
  performer.setAspect(TABLE.aspect);
  performer.configure({ style: 'paper', paper: sheetOn(TABLE) });
  const sent: AudioCommand[] = [];
  const [fist] = realHands.fist;
  const seen = (t: number, visible: boolean): TrackedHand => {
    const points = hand(TABLE, { x: 0, y: 7, lift: lifting(2, 2 * tapShape(t - 1500, 130, 80)) });
    // As folded as a hand can look from the front: that must not mute it.
    const shape = { ...measureHand(fist.image, fist.world, fist.aspect), fingers: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number] };
    return { id: 0, side: 'right', visible, points, raw: points, palm: { x: 0.5, y: 0.5 }, tip: { x: 0.5, y: 0.5 }, size: 0.2, shape };
  };
  for (let t = 1000; t < 2200; t += 33) sent.push(...performer.update([seen(t, true)], t).commands);
  const on = sent.filter((c) => c.type === 'noteOn');
  expect(on).toHaveLength(1);
  expect(LADDER).toContain((on[0] as { midi: number }).midi);
  expect(sent.some((c) => c.type === 'noteOff')).toBe(false);
  for (let t = 2200; t < 2400; t += 33) sent.push(...performer.update([], t).commands);
  expect(sent).toContainEqual({ type: 'noteOff', key: (on[0] as { key: number }).key });
});
