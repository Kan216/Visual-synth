import { describe, expect, it } from 'vitest';
import type { AudioCommand, Calibration, PlayConfig, StageEvent } from '../src/core/types';
import { fretX, NECK, padAt, stringY } from '../src/gesture/neck';
import { Performer } from '../src/gesture/performer';
import { COMMON_CHORDS, fretsIn } from '../src/music/fretboard';
import { harmony, rangeFor } from '../src/music/scale';
import { HandTracker, type Detection } from '../src/tracking/handTracker';
import { LADDER } from '../src/tracking/pipeline';
import { bending, fist, pinching, VIDEO_ASPECT } from './helpers';

const STAGE = 0.5;
/** Where in the (mirrored, wider) camera picture a place on the stage is. */
const cam = (x: number) => 0.5 - ((x - 0.5) * STAGE) / VIDEO_ASPECT;

class Rig {
  t = 1000;
  sent: AudioCommand[] = [];
  events: StageEvent[] = [];
  readonly tracker = new HandTracker();
  readonly performer = new Performer(LADDER);
  last!: ReturnType<Performer['update']>;
  constructor(config: Partial<PlayConfig> = {}, readonly fps = 30) {
    this.tracker.setViewport({ aspect: STAGE });
    this.performer.setAspect(STAGE);
    this.performer.configure(config);
  }
  frame(...hands: Detection[]) {
    this.t += 1000 / this.fps;
    this.last = this.performer.update(this.tracker.update(hands, VIDEO_ASPECT, this.t), this.t);
    this.sent.push(...this.last.commands);
    this.events.push(...this.last.events);
  }
  /** `make` gets progress from 0 to 1. */
  over(ms: number, make: (k: number) => Detection[]) {
    const n = Math.max(1, Math.round((ms * this.fps) / 1000));
    for (let i = 1; i <= n; i++) this.frame(...make(i / n));
  }
  of<T extends AudioCommand['type']>(type: T) {
    return this.sent.filter((c): c is Extract<AudioCommand, { type: T }> => c.type === type);
  }
  saw = (type: StageEvent['type']) => this.events.filter((e) => e.type === type);
  clear() {
    this.sent = [];
    this.events = [];
  }
}

const open = (x: number, y = 0.5, side: 'left' | 'right' = 'right') => pinching(0, cam(x), y, side);
const pinch = (x: number, y = 0.5, side: 'left' | 'right' = 'right') => pinching(1, cam(x), y, side);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

describe.each([15, 30, 60])('volume from the distance between hands, at %i fps', (fps) => {
  it('gets louder as they part and quieter as they meet', () => {
    const rig = new Rig({}, fps);
    rig.over(600, () => [open(0.4), pinch(0.72)]);
    rig.over(800, (k) => [open(lerp(0.4, 0.1, k)), pinch(lerp(0.72, 0.9, k))]);
    const far = rig.last.volume!;
    rig.over(800, (k) => [open(lerp(0.1, 0.4, k)), pinch(lerp(0.9, 0.62, k))]);
    rig.over(300, () => [open(0.4), pinch(0.62)]);
    const near = rig.last.volume!;
    expect(far).toBeGreaterThan(0.95);
    expect(near).toBeLessThan(0.3);
    expect(rig.of('noteOff')).toHaveLength(0);
  });
  it('is full again when one hand leaves', () => {
    const rig = new Rig({}, fps);
    rig.over(700, () => [open(0.4), pinch(0.65)]);
    expect(rig.last.volume).toBeLessThan(0.5);
    rig.over(600, () => [pinch(0.65)]);
    expect(rig.last.volume).toBeNull();
    expect(rig.of('volume').at(-1)!.value).toBe(1);
  });
});

it('volume stays put while both hands play notes', () => {
  const rig = new Rig();
  rig.over(500, () => [open(0.15), open(0.85)]);
  rig.over(300, () => [pinch(0.15), pinch(0.85)]);
  rig.clear();
  rig.over(600, (k) => [pinch(lerp(0.15, 0.4, k)), pinch(lerp(0.85, 0.6, k))]);
  expect(rig.of('volume')).toEqual([]);
});

describe.each([15, 30, 60])('swipes at %i fps', (fps) => {
  it('counts one quick sweep once, with its direction', () => {
    const rig = new Rig({}, fps);
    rig.over(600, () => [open(0.25)]);
    rig.over(220, (k) => [open(lerp(0.25, 0.8, k))]);
    rig.over(300, () => [open(0.8)]);
    expect(rig.saw('swipe')).toMatchObject([{ direction: 1 }]);
    rig.over(900, () => [open(0.8)]);
    rig.over(220, (k) => [open(lerp(0.8, 0.25, k))]);
    rig.over(400, () => [open(0.25)]);
    expect(rig.saw('swipe')).toMatchObject([{ direction: 1 }, { direction: -1 }]);
  });
  it('survives the model reporting a leftover of the hand halfway', () => {
    const rig = new Rig({}, fps);
    rig.over(600, () => [open(0.2)]);
    rig.over(100, (k) => [open(lerp(0.2, 0.4, k))]);
    // The real hand is already far ahead while a ghost stays behind for a frame or two.
    rig.over(1000 / fps, () => [open(0.42), open(0.75, 0.5, 'left')]);
    rig.over(400, () => [open(0.76)]);
    expect(rig.last.hands.map((h) => h.id)).toEqual([0]);
    expect(rig.saw('swipe')).toMatchObject([{ direction: 1 }]);
  });
  it('ignores slow moves, falls, arrivals and hands that are playing', () => {
    const rig = new Rig({}, fps);
    rig.over(200, (k) => [open(lerp(0.05, 0.7, k))]); // arriving
    rig.over(1600, (k) => [open(lerp(0.7, 0.2, k))]); // slowly
    rig.over(250, (k) => [open(0.2, lerp(0.25, 0.75, k))]); // downwards
    rig.over(400, () => [pinch(0.25)]);
    rig.over(250, (k) => [pinch(lerp(0.25, 0.8, k))]); // while playing
    expect(rig.saw('swipe')).toEqual([]);
  });
});

describe('split hands', () => {
  it('takes the note from the left hand and the moment from the right', () => {
    const rig = new Rig({ hands: 'split' });
    rig.over(500, () => [open(0.2, 0.3), open(0.8, 0.5)]);
    rig.over(300, () => [open(0.2, 0.3), pinch(0.8, 0.5)]);
    const high = rig.of('noteOn')[0].midi;
    rig.over(300, () => [open(0.2, 0.3), open(0.8, 0.5)]);
    rig.over(400, () => [open(0.2, 0.65), open(0.8, 0.5)]);
    rig.over(300, () => [open(0.2, 0.65), pinch(0.8, 0.5)]);
    const low = rig.of('noteOn')[1].midi;
    expect(high).toBeGreaterThan(low + 7);
    rig.clear();
    rig.over(600, (k) => [open(0.2, lerp(0.65, 0.3, k)), pinch(0.8, 0.5)]);
    // Coming from below, the hand may rest just short of the same step.
    expect(rig.of('noteGlide').at(-1)!.midi).toBeGreaterThanOrEqual(high - 3);
  });
  it('a pinch of the choosing hand plays nothing, and height of the other sets the effect', () => {
    const rig = new Rig({ hands: 'split' });
    rig.over(500, () => [open(0.2), open(0.8)]);
    rig.over(400, () => [pinch(0.2), open(0.8)]);
    expect(rig.of('noteOn')).toEqual([]);
    rig.over(500, (k) => [open(0.2), open(0.8, lerp(0.5, 0.3, k))]);
    const up = rig.of('depth').at(-1)!.value;
    rig.over(500, (k) => [open(0.2), open(0.8, lerp(0.3, 0.75, k))]);
    expect(up).toBeGreaterThan(rig.of('depth').at(-1)!.value + 0.4);
  });
  it('can be swapped for left-handed players, and one hand alone still plays', () => {
    const rig = new Rig({ hands: 'split', swapped: true });
    rig.over(500, () => [open(0.2), open(0.8)]);
    rig.over(300, () => [pinch(0.2), open(0.8)]);
    expect(rig.of('noteOn')).toHaveLength(1);
    const alone = new Rig({ hands: 'split' });
    alone.over(500, () => [open(0.3)]);
    alone.over(300, () => [pinch(0.3)]);
    expect(alone.of('noteOn')).toHaveLength(1);
  });
});

describe('chords from single notes', () => {
  const config = { harmony: LADDER.map((n) => harmony(n, 9, 'minorPentatonic')) };
  it('plays three notes per pinch and lets go of all of them', () => {
    const rig = new Rig(config);
    rig.over(400, () => [open(0.5)]);
    rig.over(300, () => [pinch(0.5)]);
    expect(rig.of('noteOn')).toHaveLength(3);
    rig.over(300, () => [open(0.5)]);
    expect(rig.of('noteOff').map((c) => c.key).sort()).toEqual(rig.of('noteOn').map((c) => c.key).sort());
  });
  it('works with fingers too', () => {
    const rig = new Rig({ ...config, style: 'fingers' });
    rig.over(500, () => [bending([0, 0, 0, 0, 0], cam(0.25))]);
    rig.over(250, () => [bending([0, 0, 0.8, 0, 0], cam(0.25))]);
    expect(rig.of('noteOn')).toHaveLength(3);
  });
});

describe('calibration', () => {
  it('fits the ladder to near and far hands, always leaving a usable range', () => {
    for (let palm = 0.03; palm < 0.45; palm += 0.01) {
      const { top, bottom } = rangeFor(palm);
      expect(top).toBeGreaterThan(0.1);
      expect(bottom).toBeLessThan(0.8);
      expect(bottom - top).toBeGreaterThan(0.35);
    }
    expect(rangeFor(0.08).bottom).toBeGreaterThan(rangeFor(0.22).bottom);
  });
  it('happens by itself when an open palm is first shown', () => {
    const rig = new Rig();
    const before = rig.performer.update([], 0).range;
    rig.over(800, () => [open(0.5)]);
    expect(rig.last.range).not.toEqual(before);
    const fitted = rig.last.range;
    rig.over(800, () => [pinch(0.5)]);
    expect(rig.last.range).toEqual(fitted);
  });
  it('learns a player whose touch never measures as closed', () => {
    const rig = new Rig();
    const almost = () => [pinching(0.78, cam(0.5))];
    rig.over(500, () => [open(0.5)]);
    rig.over(700, almost);
    if (rig.of('noteOn').length) return; // This hand reads as touching anyway.
    rig.performer.calibrate(null);
    rig.over(500, () => [open(0.5)]);
    let learned: Calibration | null = null;
    rig.over(700, () => {
      learned = rig.last.learned ?? learned;
      return almost();
    });
    expect(learned).not.toBeNull();
    expect(rig.of('noteOn')).toHaveLength(1);
  });
  it('never learns so much that a flat palm plays', () => {
    const rig = new Rig();
    rig.performer.calibrate({ pinchEnter: 5 });
    rig.over(1500, () => [open(0.5)]);
    expect(rig.of('noteOn')).toEqual([]);
  });
});

/* ---------- Guitar ---------- */

const NECK_X = (NECK.left + NECK.right) / 2;
const guitarConfig = (mode: 'easy' | 'chord' | 'lead', swapped = false): Partial<PlayConfig> => ({
  swapped,
  guitar: {
    mode,
    chords: mode === 'chord' ? COMMON_CHORDS : COMMON_CHORDS.slice(0, 4),
    frets: Array.from({ length: 6 }, (_, s) => fretsIn(s, new Set(LADDER.map((n) => n % 12)))),
  },
});
/** The offset from where a detection is placed (its middle knuckle) to its fingertips. */
const tipOffset = (() => {
  const rig = new Rig();
  rig.over(500, () => [pinch(0.5, 0.5)]);
  const { x, y } = rig.last.hands[0].tip;
  return { x: x - 0.5, y: y - 0.5 };
})();
const pinchAt = (x: number, y: number) => pinch(x - tipOffset.x, y - tipOffset.y);

describe.each([15, 30, 60])('strumming at %i fps', (fps) => {
  const strum = (rig: Rig, from: number, to: number, ms = 170, neck: Detection[] = []) => {
    rig.over(ms, (k) => [...neck, pinch(0.82, lerp(from, to, k))]);
    rig.over(230, () => [...neck, pinch(0.82, to)]);
  };
  it('sounds once per stroke, down and up, harder when faster', () => {
    const rig = new Rig(guitarConfig('chord'), fps);
    rig.over(600, () => [pinch(0.82, 0.3)]);
    rig.clear();
    strum(rig, 0.3, 0.6);
    strum(rig, 0.6, 0.3);
    strum(rig, 0.3, 0.6, 330);
    const strums = rig.of('strum');
    expect(strums.map((s) => s.down)).toEqual([true, false, true]);
    expect(strums[0].velocity).toBeGreaterThan(strums[2].velocity);
    expect(rig.saw('strum')).toHaveLength(3);
  });
  it('counts a stroke even when the camera misses the middle of it', () => {
    const rig = new Rig(guitarConfig('chord'), fps);
    rig.over(500, () => [pinch(0.82, 0.3)]);
    rig.clear();
    rig.over(150, () => []);
    rig.over(400, () => [pinch(0.82, 0.58)]);
    expect(rig.of('strum').map((s) => s.down)).toEqual([true]);
  });
  it('does not pick when a pinching hand comes into view', () => {
    const rig = new Rig(guitarConfig('chord'), fps);
    rig.over(700, () => [pinch(0.82, 0.4)]);
    expect(rig.of('noteOn')).toEqual([]);
  });
  it('ignores drifting and trembling', () => {
    const rig = new Rig(guitarConfig('chord'), fps);
    rig.over(400, () => [pinch(0.82, 0.3)]);
    rig.clear();
    rig.over(1800, (k) => [pinch(0.82, lerp(0.3, 0.6, k))]);
    let flip = 1;
    rig.over(1000, () => [pinch(0.82, 0.6 + (flip = -flip) * 0.004)]);
    expect(rig.of('strum')).toEqual([]);
  });
  it('follows continuous strumming back and forth', () => {
    const rig = new Rig(guitarConfig('chord'), fps);
    rig.over(500, () => [pinch(0.82, 0.32)]);
    rig.clear();
    // Eight strokes at a relaxed two a second each way.
    rig.over(2000, (k) => [pinch(0.82, 0.45 - 0.13 * Math.cos(k * Math.PI * 8))]);
    expect(rig.of('strum')).toHaveLength(8);
  });
});

describe('chord guitar', () => {
  it('holds the chord under the neck hand, and keeps it when that hand leaves', () => {
    const rig = new Rig(guitarConfig('chord'));
    COMMON_CHORDS.forEach((chord, i) => {
      const pad = padAt(i, COMMON_CHORDS.length);
      rig.over(350, () => [open(0.85)]);
      // The middle of the palm has to be on the pad.
      const probe = rig.last.hands[0];
      const off = { x: probe.palm.x - 0.85, y: probe.palm.y - 0.5 };
      const neck = () => [open(pad.x - off.x, pad.y - off.y), open(0.85)];
      rig.over(500, neck);
      expect(COMMON_CHORDS[rig.last.guitar!.chord].name).toBe(chord.name);
      expect(rig.of('chord').at(-1)!.midis).toEqual(chord.midis);
    });
    rig.over(600, () => [open(0.85)]);
    expect(rig.last.guitar!.chord).toBe(8);
    expect(rig.of('chord').at(-1)!.midis).toBeNull();
  });
  it('picks single strings with a pinch', () => {
    const rig = new Rig(guitarConfig('chord'));
    rig.over(400, () => [open(0.82, 0.35)]);
    rig.over(300, () => [pinch(0.82, 0.35)]);
    expect(rig.of('noteOn')).toHaveLength(1);
    expect(COMMON_CHORDS[0].midis).toContain(rig.of('noteOn')[0].midi);
  });
  it('mirrors for left-handed players', () => {
    const rig = new Rig(guitarConfig('chord', true));
    rig.over(500, () => [open(1 - NECK_X), pinch(0.15, 0.3)]);
    expect(rig.last.guitar).toMatchObject({ fretting: true, picking: true, swapped: true });
    const palms = rig.last.hands.map((h) => h.palm.x);
    expect(Math.max(...palms)).toBeGreaterThan(0.5);
    rig.clear();
    rig.over(160, (k) => [open(1 - NECK_X), pinch(0.15, lerp(0.3, 0.6, k))]);
    expect(rig.of('strum')).toHaveLength(1);
  });
});

describe('easy guitar', () => {
  it('lets the song choose the chord for one hand', () => {
    const rig = new Rig(guitarConfig('easy'));
    rig.over(500, () => [open(0.5, 0.3)]);
    rig.over(160, (k) => [open(0.5, lerp(0.3, 0.6, k))]);
    expect(rig.of('strum')).toMatchObject([{ midis: null, down: true }]);
  });
  it('plays melody notes from the scale with a pinch', () => {
    const rig = new Rig(guitarConfig('easy'));
    rig.over(500, () => [open(0.6)]);
    rig.over(300, () => [pinch(0.6)]);
    rig.over(900, (k) => [pinch(0.6, lerp(0.5, 0.3, k))]);
    rig.over(300, () => [open(0.6, 0.3)]);
    expect(rig.of('noteOn')).toHaveLength(1);
    expect(LADDER).toContain(rig.of('noteOn')[0].midi);
    expect(rig.of('noteGlide').length).toBeGreaterThan(1);
    expect(rig.of('noteOff')).toHaveLength(1);
  });
});

describe('lead guitar', () => {
  const start = (string: number, fretSpot: number) => {
    const rig = new Rig(guitarConfig('lead'));
    const frets = fretsIn(string, new Set(LADDER.map((n) => n % 12)));
    const x = fretX(frets[fretSpot]);
    const y = stringY(string);
    // An open hand's fingertips sit elsewhere than a pinching one's.
    rig.over(400, () => [open(0.3), open(0.85)]);
    const tip = rig.last.hands.find((h) => h.palm.x < 0.5)!.tip;
    const hover = () => open(x - (tip.x - 0.3), y - (tip.y - 0.5));
    rig.over(500, () => [hover(), open(0.85, 0.35)]);
    rig.clear();
    const midi = [40, 45, 50, 55, 59, 64][string] + frets[fretSpot];
    return { rig, frets, x, y, hover, midi };
  };
  it('finds every string', () => {
    for (let s = 0; s < 6; s++) expect(start(s, 2).rig.last.guitar!.string).toBe(s);
  });
  it('sounds the note under the neck hand when picked', () => {
    const { rig, hover, midi } = start(3, 2);
    rig.over(160, (k) => [hover(), open(0.85, lerp(0.35, 0.6, k))]);
    expect(rig.of('noteOn')).toMatchObject([{ midi }]);
  });
  it('hammers on, slides and bends without another pick', () => {
    const { rig, x, y, frets, hover, midi } = start(3, 2);
    rig.over(160, (k) => [hover(), open(0.85, lerp(0.35, 0.6, k))]);
    const pick = open(0.85, 0.6);
    rig.over(300, () => [pinchAt(x, y), pick]);
    rig.clear();
    const next = fretX(frets[3]);
    rig.over(400, (k) => [pinchAt(lerp(x, next, k), y), pick]);
    rig.over(150, () => [pinchAt(next, y), pick]);
    expect(rig.of('noteGlide').at(-1)!.midi).toBe(midi + frets[3] - frets[2]);
    expect(rig.of('noteOn')).toEqual([]);
    rig.over(500, (k) => [pinchAt(next, y - 0.13 * k), pick]);
    expect(rig.of('noteBend').at(-1)!.by).toBeCloseTo(2, 0);
    rig.over(500, (k) => [pinchAt(next, y - 0.13 * (1 - k)), pick]);
    expect(rig.of('noteBend').at(-1)!.by).toBeLessThan(0.3);
    expect(rig.last.guitar!.string).toBe(3);
  });
  it('goes quiet when both hands leave, and mutes on two fists', () => {
    const { rig, hover } = start(2, 1);
    rig.over(160, (k) => [hover(), open(0.85, lerp(0.35, 0.6, k))]);
    rig.clear();
    rig.over(600, () => []);
    expect(rig.of('allOff').length).toBeGreaterThan(0);
    rig.over(400, () => [open(0.3), open(0.85)]);
    rig.over(600, () => [fist(cam(0.3)), fist(cam(0.85))]);
    expect(rig.last.instrument).toBe('muted');
  });
});
