import { describe, expect, it } from 'vitest';
import { fitToLadder, readNotes, SoloGuide } from '../src/music/solo';
import { LADDER } from '../src/tracking/pipeline';

const TAB = `
Some words about the riff
e|-----------------|
B|-----5-8-5-------|
G|-5-7-------7b9-5-|
D|-----------------|
A|-----------------|
E|-----------------|

e|--12--|
B|--13--|
G|------|
D|--57--|
A|------|
E|------|
`;

describe('reading a solo', () => {
  it('reads a tab left to right, across lines of music', () => {
    expect(readNotes(TAB)).toEqual([60, 62, 64, 67, 64, 62, 64, 60, 76, 57]);
  });
  it('reads a tab without string names or with slides and vibrato', () => {
    expect(readNotes('--5/7~~--\n---------\n---------\n---------\n---------\n---------')).toEqual([69, 71]);
  });
  it('reads note names, with and without octaves', () => {
    expect(readNotes('A4 C5, Bb4 F#4')).toEqual([69, 72, 70, 66]);
    expect(readNotes('a c d e g a g')).toEqual([69, 72, 74, 76, 79, 81, 79]);
    expect(readNotes('A - G - E')).toEqual([69, 67, 64]);
  });
  it.each(['', 'hello there', 'A C maybe D', '1 2 3', 'e|--5--|\nB|--5--|'])('rejects "%s"', (t) =>
    expect(readNotes(t)).toEqual([]),
  );
});

describe('fitting it to the ladder', () => {
  it('leaves notes that already fit alone', () => {
    expect(fitToLadder([57, 60, 81], LADDER)).toEqual({ steps: [0, 1, 10], shift: 0, bent: 0 });
  });
  it('prefers an octave, which keeps the key', () => {
    expect(fitToLadder([45, 48, 50], LADDER)).toMatchObject({ steps: [0, 1, 2], shift: 12, bent: 0 });
  });
  it('changes key when that makes it fit', () => {
    const inB = [59, 62, 64, 66, 69, 71];
    expect(fitToLadder(inB, LADDER)).toMatchObject({ steps: [0, 1, 2, 3, 4, 5], shift: -2, bent: 0 });
  });
  it('says how many notes had to be approximated, and stays in range', () => {
    const solo = fitToLadder([57, 58, 59, 60, 61, 110, 20], LADDER);
    expect(solo.bent).toBeGreaterThan(0);
    expect(solo.steps).toHaveLength(7);
    expect(solo.steps.every((s) => s >= 0 && s < LADDER.length)).toBe(true);
  });
});

it('the guide waits for the right note and then moves on', () => {
  const g = new SoloGuide([3, 3, 5]);
  expect(g.hear(4)).toBe(false);
  expect(g.hear(3)).toBe(true);
  expect(g.target).toBe(3);
  expect([g.hear(3), g.hear(5), g.target]).toEqual([true, true, null]);
  expect(g.hear(5)).toBe(false);
});
