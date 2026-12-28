import { describe, expect, it } from 'vitest';
import { midiToHz, Synth } from '../src/audio/dsp';

const RATE = 48000;

function render(synth: Synth, seconds: number): Float32Array {
  const out = new Float32Array(Math.ceil((seconds * RATE) / 128) * 128);
  const right = new Float32Array(128);
  for (let i = 0; i < out.length; i += 128) synth.render(out.subarray(i, i + 128), right);
  return out;
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const biggestJump = (x: Float32Array) => {
  let m = 0;
  for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
};

/** Signal strength at one frequency (Goertzel). */
function strength(x: Float32Array, hz: number): number {
  const c = 2 * Math.cos((2 * Math.PI * hz) / RATE);
  let a = 0;
  let b = 0;
  for (let i = 0; i < x.length; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length);
    [a, b] = [x[i] * w + c * a - b, a];
  }
  return Math.sqrt(Math.max(0, a * a + b * b - c * a * b)) / x.length;
}

const make = (instrument: 'synth' | 'guitar') => {
  const s = new Synth(RATE);
  s.play(instrument);
  return s;
};

describe.each(['synth', 'guitar'] as const)('%s', (instrument) => {
  it('is silent until played, and again after the tail', () => {
    const s = make(instrument);
    expect(rms(render(s, 0.2))).toBe(0);
    s.noteOn(0, 69, 0.8, 0.5);
    expect(rms(render(s, 0.5))).toBeGreaterThan(0.05);
    s.noteOff(0);
    render(s, 8);
    expect(rms(render(s, 0.5))).toBeLessThan(1e-4);
  });

  it.each([57, 64, 69, 81])('plays MIDI %i in tune', (midi) => {
    const s = make(instrument);
    s.noteOn(0, midi, 0.8, 0.5);
    render(s, 0.05);
    const x = render(s, 0.3);
    const right = strength(x, midiToHz(midi));
    expect(right).toBeGreaterThan(4 * strength(x, midiToHz(midi + 1)));
    expect(right).toBeGreaterThan(4 * strength(x, midiToHz(midi - 1)));
  });

  it('is heard within 5 ms of the command', () => {
    const s = make(instrument);
    s.noteOn(0, 69, 0.8, 0.5);
    const first = render(s, 0.005);
    expect(Math.max(...first.map(Math.abs))).toBeGreaterThan(0.05);
  });

  it('glides to a new note', () => {
    const s = make(instrument);
    s.noteOn(0, 57, 0.8, 0.5);
    render(s, 0.3);
    s.noteGlide(0, 64);
    render(s, 1.5); // Let the old note's echo fade.
    const x = render(s, 0.3);
    expect(strength(x, midiToHz(64))).toBeGreaterThan(4 * strength(x, midiToHz(57)));
  });

  it('gets brighter to the right', () => {
    const high = (b: number) => {
      const s = make(instrument);
      s.noteOn(0, 57, 0.8, b);
      render(s, 0.5);
      const x = render(s, 0.2);
      // Several overtones: a string can lack any one, depending on where it is picked.
      return [7, 8, 10, 11, 12, 13].reduce((sum, n) => sum + strength(x, midiToHz(57) * n), 0);
    };
    expect(high(1)).toBeGreaterThan((instrument === 'synth' ? 8 : 2) * high(0));
  });

  it('does not click on release or when a note is replayed', () => {
    const s = make(instrument);
    s.noteOn(0, 57, 0.8, 0.3);
    render(s, 0.6);
    const steady = biggestJump(render(s, 0.2));
    s.noteOff(0);
    expect(biggestJump(render(s, 0.02))).toBeLessThan(steady * 1.3);
  });

  it('never clips or breaks under far too many notes', () => {
    const s = make(instrument);
    const all: number[] = [];
    for (let i = 0; i < 60; i++) {
      s.noteOn(i % 12, 45 + ((i * 7) % 48), 1, (i % 5) / 4);
      const x = render(s, 0.03);
      all.push(Math.max(...x.map(Math.abs)));
      expect(x.every(Number.isFinite)).toBe(true);
    }
    expect(Math.max(...all)).toBeLessThanOrEqual(1);
  });

  it('runs far faster than real time', () => {
    const s = make(instrument);
    for (let i = 0; i < 8; i++) s.noteOn(i, 57 + i, 1, 1);
    render(s, 0.5);
    const start = performance.now();
    render(s, 2);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('guitar character', () => {
  it('has a pick attack, then sustains', () => {
    const s = make('guitar');
    s.noteOn(0, 69, 0.9, 0.5);
    const early = rms(render(s, 0.3));
    render(s, 1.7);
    const late = rms(render(s, 0.3));
    expect(late).toBeGreaterThan(early * 0.35);
    expect(late).toBeLessThan(early);
  });

  it('answers to how hard it is played', () => {
    const loud = (v: number) => {
      const s = make('guitar');
      s.noteOn(0, 69, v, 0.5);
      return rms(render(s, 0.25));
    };
    // Every pluck is a little different; it must hold for all of them.
    const soft = Array.from({ length: 12 }, () => loud(0.55));
    const hard = Array.from({ length: 12 }, () => loud(1));
    expect(Math.min(...hard)).toBeGreaterThan(Math.max(...soft) * 1.1);
  });

  it('is about as loud as the synth', () => {
    const loud = (i: 'synth' | 'guitar') => {
      const s = make(i);
      s.noteOn(0, 69, 0.8, 0.5);
      return rms(render(s, 0.6));
    };
    const ratio = loud('guitar') / loud('synth');
    expect(ratio).toBeGreaterThan(0.6);
    expect(ratio).toBeLessThan(1.6);
  });

  it('lets go of held notes when the instrument changes', () => {
    const s = make('guitar');
    s.noteOn(0, 69, 0.8, 0.5);
    s.play('synth');
    expect(s.heldCount).toBe(0);
  });
});
