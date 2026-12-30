import { describe, expect, it } from 'vitest';
import { ahead } from '../src/render/ahead';
import type { Detection } from '../src/tracking/handTracker';
import { TwoModels } from '../src/tracking/twoModels';
import { pinching } from './helpers';

describe('two copies of the model', () => {
  /** What is really in front of the camera, and which copy looked at it. */
  const scene = () => {
    let hands: Detection[] = [];
    const used: string[] = [];
    const models = new TwoModels<null>(() => (used.push('two'), hands));
    models.one = () => (used.push('one'), hands.slice(0, 1));
    let t = 0;
    return {
      used, models,
      show: (...h: Detection[]) => (hands = h),
      run: (ms: number) => {
        used.length = 0;
        const found: number[] = [];
        for (const end = t + ms; t < end; t += 33) found.push(models.look(null, t).length);
        return found;
      },
    };
  };
  const [left, right] = [pinching(0, 0.25, 0.5, 'left'), pinching(0, 0.75, 0.5, 'right')];

  it('follow one hand with the quick one, and only now and then look for another', () => {
    const s = scene();
    s.show(left);
    s.run(3000);
    expect(s.run(3000).every((n) => n === 1)).toBe(true);
    expect(s.used.filter((u) => u === 'two').length / s.used.length).toBeLessThan(0.12);
  });
  it('see a second hand soon after it comes up, and then see both all the time', () => {
    const s = scene();
    s.show(left);
    s.run(3000);
    s.show(left, right);
    expect(s.run(400).at(-1)).toBe(2);
    expect(s.run(1000).every((n) => n === 2)).toBe(true);
  });
  it('do not give up on a second hand that drops out for a moment', () => {
    const s = scene();
    s.show(left, right);
    s.run(1000);
    s.show(left);
    s.run(1500);
    s.show(left, right);
    expect(s.run(100)).toEqual([2, 2, 2, 2]);
  });
  it('look everywhere in the same picture when the hand is lost', () => {
    const s = scene();
    s.show(left);
    s.run(3000);
    s.show();
    expect(s.run(200).every((n) => n === 0)).toBe(true);
    s.show(right);
    expect(s.run(40)[0]).toBe(1);
  });
  it('work with only the first, while the second is still loading', () => {
    const s = scene();
    s.models.one = null;
    s.show(left);
    expect(s.run(3000).every((n) => n === 1)).toBe(true);
  });
});

it('a drawn hand keeps up with a moving one, and rests with a resting one', () => {
  expect(ahead(0.5, 0, 0.08)).toBe(0.5);
  expect(ahead(0.5, 1, 0.08)).toBeCloseTo(0.56, 5);
  // Tracking that stalls must not send the hand off the screen.
  expect(ahead(0.5, 1, 3)).toBeLessThan(0.6);
});
