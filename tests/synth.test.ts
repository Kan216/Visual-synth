import { describe, expect, it } from 'vitest';
import { Band } from '../src/audio/band';
import { midiToHz } from '../src/audio/blocks';
import { DRUMS } from '../src/audio/drums';
import { EffectChain, NO_EFFECTS } from '../src/audio/effects';
import { patchOf, PATCHES } from '../src/audio/patches';

const RATE = 48000;

function render(synth: Band, seconds: number): Float32Array {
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

const play = (band: Band, key: number, midi: number, velocity: number, brightness: number) =>
  band.run({ type: 'noteOn', key, midi, velocity, brightness });
/** A band playing one sound, optionally with nothing but its own effects that shape tone. */
const make = (id: string, wet = true) => {
  const band = new Band(RATE);
  const { effects } = patchOf(id);
  band.run({ type: 'sound', patch: id, effects: wet ? effects : { ...effects, delay: 0, reverb: 0, chorus: 0, phaser: 0 } });
  render(band, 0.02);
  return band;
};

describe.each(['lead', 'guitar'])('%s', (instrument) => {
  it('is silent until played, and again after the tail', () => {
    const s = make(instrument);
    expect(rms(render(s, 0.2))).toBe(0);
    play(s, 0, 69, 0.8, 0.5);
    expect(rms(render(s, 0.5))).toBeGreaterThan(0.03);
    s.run({ type: 'noteOff', key: 0 });
    render(s, 8);
    expect(rms(render(s, 0.5))).toBeLessThan(1e-4);
  });

  it.each([57, 64, 69, 81])('plays MIDI %i in tune', (midi) => {
    const s = make(instrument);
    play(s, 0, midi, 0.8, 0.5);
    render(s, 0.05);
    const x = render(s, 0.3);
    const right = strength(x, midiToHz(midi));
    expect(right).toBeGreaterThan(4 * strength(x, midiToHz(midi + 1)));
    expect(right).toBeGreaterThan(4 * strength(x, midiToHz(midi - 1)));
  });

  it('is heard within 5 ms of the command', () => {
    const s = make(instrument);
    play(s, 0, 69, 0.8, 0.5);
    const first = render(s, 0.005);
    expect(Math.max(...first.map(Math.abs))).toBeGreaterThan(0.02);
  });

  it('glides to a new note', () => {
    const s = make(instrument);
    play(s, 0, 57, 0.8, 0.5);
    render(s, 0.3);
    s.run({ type: 'noteGlide', key: 0, midi: 64 });
    render(s, 1.5); // Let the old note's echo fade.
    const x = render(s, 0.3);
    expect(strength(x, midiToHz(64))).toBeGreaterThan(4 * strength(x, midiToHz(57)));
  });

  it('gets brighter to the right', () => {
    const high = (b: number) => {
      const s = make(instrument);
      play(s, 0, 57, 0.8, b);
      render(s, 0.5);
      const x = render(s, 0.2);
      // Several overtones: a string can lack any one, depending on where it is picked.
      return [7, 8, 10, 11, 12, 13].reduce((sum, n) => sum + strength(x, midiToHz(57) * n), 0);
    };
    expect(high(1)).toBeGreaterThan((instrument === 'lead' ? 8 : 2) * high(0));
  });

  it('does not click on release or when a note is replayed', () => {
    const s = make(instrument);
    play(s, 0, 57, 0.8, 0.3);
    render(s, 0.6);
    const steady = biggestJump(render(s, 0.2));
    s.run({ type: 'noteOff', key: 0 });
    expect(biggestJump(render(s, 0.02))).toBeLessThan(steady * 1.3);
  });

  it('never clips or breaks under far too many notes', () => {
    const s = make(instrument);
    const all: number[] = [];
    for (let i = 0; i < 60; i++) {
      play(s, i % 12, 45 + ((i * 7) % 48), 1, (i % 5) / 4);
      const x = render(s, 0.03);
      all.push(Math.max(...x.map(Math.abs)));
      expect(x.every(Number.isFinite)).toBe(true);
    }
    expect(Math.max(...all)).toBeLessThanOrEqual(1);
  });

  it('runs far faster than real time', () => {
    const s = make(instrument);
    for (let i = 0; i < 8; i++) play(s, i, 57 + i, 1, 1);
    render(s, 0.5);
    const start = performance.now();
    render(s, 2);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('guitar character', () => {
  it('has a pick attack, then sustains', () => {
    const s = make('guitar');
    play(s, 0, 69, 0.9, 0.5);
    const early = rms(render(s, 0.3));
    render(s, 1.7);
    const late = rms(render(s, 0.3));
    expect(late).toBeGreaterThan(early * 0.35);
    expect(late).toBeLessThan(early);
  });

  it('answers to how hard it is played', () => {
    const loud = (v: number) => {
      const s = make('guitar');
      play(s, 0, 69, v, 0.5);
      return rms(render(s, 0.25));
    };
    // Every pluck is a little different; it must hold for all of them.
    const soft = Array.from({ length: 12 }, () => loud(0.55));
    const hard = Array.from({ length: 12 }, () => loud(1));
    expect(Math.min(...hard)).toBeGreaterThan(Math.max(...soft) * 1.1);
  });

  it('is about as loud as the synth', () => {
    const loud = (i: string) => {
      const s = make(i);
      play(s, 0, 69, 0.8, 0.5);
      return rms(render(s, 0.6));
    };
    const ratio = loud('guitar') / loud('lead');
    expect(ratio).toBeGreaterThan(0.6);
    expect(ratio).toBeLessThan(1.6);
  });

  it('lets go of held notes when the instrument changes', () => {
    const s = make('guitar');
    play(s, 0, 69, 0.8, 0.5);
    s.run({ type: 'sound', patch: 'lead', effects: patchOf('lead').effects });
    expect(s.heldCount).toBe(0);
  });
});

const melodic = PATCHES.filter((p) => p.family !== 'drums');

describe.each(melodic.map((p) => [p.id, p] as const))('sound: %s', (id, patch) => {
  it('is in tune, at its own octave', () => {
    const band = make(id, false);
    play(band, 0, 69, 0.8, 0.5);
    render(band, 0.6);
    const x = render(band, 0.4);
    const at = (semitones: number) => {
      // An octave apart is still the right note.
      const f = [-12, 0, 12].map((o) => strength(x, midiToHz(69 + patch.shift + o + semitones)));
      return Math.max(...f);
    };
    expect(at(0)).toBeGreaterThan(3 * at(1));
    expect(at(0)).toBeGreaterThan(3 * at(-1));
  });

  it('is about as loud as the others, and falls silent', () => {
    const band = make(id);
    const parts = [57, 64, 69, 72].map((midi) => {
      play(band, 0, midi, 0.8, 0.5);
      return rms(render(band, 0.5));
    });
    const loud = Math.max(...parts);
    expect(loud).toBeGreaterThan(0.05);
    expect(loud).toBeLessThan(0.3);
    band.run({ type: 'noteOff', key: 0 });
    render(band, 14);
    expect(rms(render(band, 0.2))).toBeLessThan(2e-4);
  });
});

it('the eight instruments and guitars all sound different', () => {
  const print = (id: string) => {
    const band = make(id, false);
    play(band, 0, 69, 0.8, 0.5);
    const early = render(band, 0.15);
    render(band, 0.6);
    const late = render(band, 0.15);
    const shape = [1, 2, 3, 4, 5, 6, 8, 10].flatMap((h) => {
      const hz = midiToHz(69 + patchOf(id).shift) * h;
      return [strength(early, hz), strength(late, hz)];
    });
    const size = Math.hypot(...shape) || 1;
    return shape.map((v) => v / size);
  };
  const prints = melodic.map((p) => print(p.id));
  prints.forEach((a, i) =>
    prints.slice(i + 1).forEach((b, j) => {
      const gap = Math.hypot(...a.map((v, k) => v - b[k]));
      expect(gap, `${melodic[i].id} and ${melodic[i + 1 + j].id}`).toBeGreaterThan(0.02);
    }),
  );
});

describe('drums', () => {
  it.each(DRUMS.map((name, i) => [name, i] as const))('%s is heard at once and dies away', (_, pad) => {
    const band = make('drums');
    play(band, 0, pad, 0.9, 0.5);
    expect(rms(render(band, 0.03))).toBeGreaterThan(0.01);
    render(band, 6);
    expect(rms(render(band, 0.1))).toBeLessThan(1e-3);
  });
  it('a kick is low and a hat is high', () => {
    const centre = (pad: number) => {
      const band = make('drums', false);
      play(band, 0, pad, 0.9, 0.5);
      const x = render(band, 0.2);
      return strength(x, 55) / (strength(x, 9000) + 1e-9);
    };
    expect(centre(0)).toBeGreaterThan(20 * centre(3));
  });
});

describe('effects', () => {
  const NAMES = ['wah', 'filter', 'overdrive', 'distortion', 'amp', 'cabinet', 'phaser', 'chorus', 'delay', 'reverb'] as const;
  it.each(NAMES)('%s changes the sound, without breaking it', (name) => {
    const with_ = (amount: number) => {
      const band = new Band(RATE);
      const none = Object.fromEntries(NAMES.map((n) => [n, 0])) as Record<(typeof NAMES)[number], number>;
      band.run({ type: 'sound', patch: 'keys-tine', effects: { ...none, [name]: amount } });
      render(band, 0.3);
      play(band, 0, 57, 0.9, 0.7);
      const x = render(band, 0.8);
      band.run({ type: 'noteOff', key: 0 });
      render(band, 0.7);
      return [x, render(band, 0.6)];
    };
    const [dry, dryTail] = with_(0);
    const [wet, wetTail] = with_(1);
    expect(wet.every((v) => Number.isFinite(v) && Math.abs(v) <= 1)).toBe(true);
    expect(rms(wet.map((v, i) => v - dry[i]))).toBeGreaterThan(0.1 * rms(dry));
    // No effect may blast the player or make them vanish.
    expect(rms(wet)).toBeGreaterThan(0.2 * rms(dry));
    expect(rms(wet)).toBeLessThan(3 * rms(dry));
    if (name === 'delay' || name === 'reverb') expect(rms(wetTail)).toBeGreaterThan(3 * rms(dryTail));
  });
  it('do not start from silence under a ringing note', () => {
    // Chorus once did: its delay line was empty, so the note arrived in it 14 ms late, as a step.
    const chain = new EffectChain(RATE);
    const out = new Float32Array(RATE / 4);
    // At its peak when the effects come on, where a step is largest.
    const tone = (i: number) => 0.3 * Math.cos((2 * Math.PI * 110 * i) / RATE);
    for (let i = 0; i < RATE; i++) chain.next(tone(i));
    chain.set({ ...NO_EFFECTS, chorus: 1, filter: 0.5, phaser: 0.5 });
    for (let i = 0; i < out.length; i++) {
      chain.next(tone(RATE + i));
      out[i] = chain.outL;
    }
    // A 110 Hz tone at this level moves 0.0043 a sample. A little more is the filter's own peak.
    expect(biggestJump(out)).toBeLessThan(0.0043 * 2);
  });
  it('do not click when they change under a held note', () => {
    const band = make('lead');
    play(band, 0, 57, 0.8, 0.3);
    render(band, 0.5);
    // A second either side, as the detuned voices take that long to beat.
    const steady = biggestJump(render(band, 1));
    band.run({ type: 'effects', effects: { ...patchOf('lead').effects, filter: 0.5, chorus: 0.8, reverb: 1 } });
    const change = biggestJump(render(band, 0.2));
    // The new effects are brighter in themselves; a click would stand out from both.
    render(band, 0.5);
    const after = biggestJump(render(band, 1));
    expect(change).toBeLessThan(Math.max(steady, after) * 1.6);
  });
});
