import { describe, expect, it } from 'vitest';
import type { AudioCommand } from '../src/core/types';
import { measureHand } from '../src/gesture/features';
import { Performer } from '../src/gesture/performer';
import { classify } from '../src/gesture/poseMachine';
import { HandTracker, HOLD_MS, type Detection } from '../src/tracking/handTracker';
import { LADDER } from '../src/tracking/pipeline';
import { fist, pinching, realHands, VIDEO_ASPECT } from './helpers';

const share = (name: string, pose: string) => {
  const list = realHands[name];
  const hits = list.filter((s) => classify(measureHand(s.image, s.world, s.aspect), 'neutral') === pose);
  return hits.length / list.length;
};

describe('poses on real hands', () => {
  it('recognises pinches', () => expect(share('ok', 'pinch')).toBeGreaterThan(0.85));
  it('recognises fists', () => expect(share('fist', 'fist')).toBeGreaterThan(0.9));
  it.each(['palm', 'stop', 'four'])('recognises an open hand (%s)', (name) =>
    expect(share(name, 'open')).toBeGreaterThan(0.95),
  );
  it.each(['palm', 'stop', 'four', 'peace', 'one', 'rock', 'like', 'three_gun'])(
    'never mistakes "%s" for a pinch or a fist',
    (name) => {
      expect(share(name, 'pinch')).toBeLessThanOrEqual(0.03);
      expect(share(name, 'fist')).toBeLessThanOrEqual(0.03);
    },
  );
});

/** Plays a script of frames at a given rate through the real tracker and performer. */
class Rig {
  t = 1000;
  sent: AudioCommand[] = [];
  readonly tracker = new HandTracker();
  readonly performer = new Performer(LADDER);
  last: ReturnType<Performer['update']> | null = null;
  constructor(readonly fps = 30) {
    this.tracker.setViewport({ aspect: 0.5 });
  }
  frame(...hands: Detection[]) {
    this.t += 1000 / this.fps;
    const out = this.performer.update(this.tracker.update(hands, VIDEO_ASPECT, this.t), this.t);
    this.sent.push(...out.commands);
    this.last = out;
    return out;
  }
  hold(ms: number, make: () => Detection[]) {
    for (let e = this.t + ms; this.t < e; ) this.frame(...make());
  }
  count = (type: AudioCommand['type']) => this.sent.filter((c) => c.type === type).length;
}

describe.each([15, 30, 60])('playing at %i fps', (fps) => {
  it('plays one note per pinch and releases it', () => {
    const rig = new Rig(fps);
    rig.hold(400, () => [pinching(0)]);
    expect(rig.last?.instrument).toBe('active');
    expect(rig.count('noteOn')).toBe(0);
    for (let i = 0; i < 5; i++) {
      rig.hold(250, () => [pinching(1)]);
      rig.hold(250, () => [pinching(0)]);
    }
    expect(rig.count('noteOn')).toBe(5);
    expect(rig.count('noteOff')).toBe(5);
  });

  it('answers a pinch quickly', () => {
    const rig = new Rig(fps);
    rig.hold(400, () => [pinching(0)]);
    let frames = 0;
    while (rig.count('noteOn') === 0 && frames < 20) {
      rig.frame(pinching(1));
      frames++;
    }
    expect((frames * 1000) / fps).toBeLessThanOrEqual(fps === 15 ? 135 : 70);
  });
});

describe('robustness', () => {
  it('does not retrigger when the fingers hover and shake near the threshold', () => {
    const rig = new Rig();
    rig.hold(400, () => [pinching(0)]);
    rig.hold(300, () => [pinching(1)]);
    // This sweeps back and forth across the "enter" limit, inside the "exit" one.
    let n = 0;
    rig.hold(3000, () => [pinching(0.76 + 0.07 * Math.sin(n++ * 2.1))]);
    expect(rig.count('noteOn')).toBe(1);
  });

  it('keeps a note through a short tracking dropout, and ends it after a long one', () => {
    const rig = new Rig();
    rig.hold(400, () => [pinching(0)]);
    rig.hold(300, () => [pinching(1)]);
    rig.hold(HOLD_MS - 100, () => []);
    rig.hold(300, () => [pinching(1)]);
    expect(rig.count('noteOn')).toBe(1);
    expect(rig.count('noteOff')).toBe(0);
    rig.hold(HOLD_MS + 100, () => []);
    expect(rig.count('noteOff')).toBe(1);
    expect(rig.last?.hands).toHaveLength(0);
  });

  it('goes up the scale as the hand rises, and never leaves the scale', () => {
    const rig = new Rig();
    rig.hold(300, () => [pinching(0, 0.5, 0.85)]);
    let y = 0.85;
    rig.hold(4000, () => [pinching(1, 0.5, (y -= 0.006))]);
    const notes = rig.sent.flatMap((c) => (c.type === 'noteOn' || c.type === 'noteGlide' ? [c.midi] : []));
    expect(notes.length).toBeGreaterThan(8);
    expect(notes).toEqual([...notes].sort((a, b) => a - b));
    expect(notes.every((n) => LADDER.includes(n))).toBe(true);
  });

  it('holds a steady note on a trembling hand, even on a boundary', () => {
    for (let y = 0.4; y < 0.5; y += 0.01) {
      const rig = new Rig();
      let n = 0;
      const shake = () => 0.004 * Math.sin(n++ * 1.7);
      rig.hold(400, () => [pinching(0, 0.5, y)]);
      rig.hold(400, () => [pinching(1, 0.5, y)]);
      const before = rig.count('noteGlide');
      rig.hold(2000, () => [pinching(1, 0.5 + shake(), y + shake())]);
      expect(rig.count('noteGlide') - before).toBeLessThanOrEqual(1);
    }
  });

  it('mutes on a fist and stays silent until a palm opens', () => {
    const rig = new Rig();
    rig.hold(400, () => [pinching(0)]);
    rig.hold(300, () => [pinching(1)]);
    rig.hold(500, () => [fist()]);
    expect(rig.last?.instrument).toBe('muted');
    expect(rig.sent.at(-1)?.type).toBe('allOff');
    rig.hold(400, () => [pinching(1)]);
    expect(rig.count('noteOn')).toBe(1);
    rig.hold(400, () => [pinching(0)]);
    rig.hold(400, () => [pinching(1)]);
    expect(rig.count('noteOn')).toBe(2);
  });

  it('plays two hands independently, whatever order the model lists them in', () => {
    const rig = new Rig();
    let n = 0;
    const both = (a: number, b: number) => () => {
      const pair = [pinching(a, 0.25, 0.35, 'right'), pinching(b, 0.75, 0.65, 'left')];
      return n++ % 2 ? pair : pair.reverse();
    };
    rig.hold(400, both(0, 0));
    rig.hold(400, both(1, 0));
    expect(rig.count('noteOn')).toBe(1);
    rig.hold(400, both(1, 1));
    rig.hold(400, both(0, 1));
    const on = rig.sent.flatMap((c) => (c.type === 'noteOn' ? [c.key] : []));
    const off = rig.sent.flatMap((c) => (c.type === 'noteOff' ? [c.key] : []));
    expect(new Set(on).size).toBe(2);
    expect(off).toEqual([on[0]]);
  });

  it('ignores a duplicate detection of the same hand', () => {
    const rig = new Rig();
    rig.hold(400, () => [pinching(0), { ...pinching(0, 0.51), score: 0.6 }]);
    expect(rig.last?.hands).toHaveLength(1);
  });
});
