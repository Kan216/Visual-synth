import { describe, expect, it } from 'vitest';
import { Director, MOST_LOOPS, transposed } from '../src/app/director';
import { Band } from '../src/audio/band';
import type { AudioCommand, AudioReport, PlayConfig } from '../src/core/types';
import { MOODS } from '../src/music/moods';

const RATE = 16000;

/** A director with a real band behind it, as in the app. */
function rig(setup = {}) {
  const sent: AudioCommand[] = [];
  const configs: PlayConfig[] = [];
  const reports: AudioReport[] = [];
  const band = new Band(RATE);
  const d = new Director((c) => { sent.push(c); band.run(c); }, (c) => configs.push(c), setup);
  band.onReport = (r) => { reports.push(r); if (r.type === 'recorded') d.recorded(r.layer); };
  d.sync();
  const block = () => new Float32Array(1024);
  const listen = (seconds: number) => {
    let sum = 0, n = 0;
    for (let i = 0; i < (seconds * RATE) / 1024; i++) {
      const l = block();
      band.render(l, block());
      for (const v of l) sum += v * v;
      n += l.length;
    }
    return Math.sqrt(sum / n);
  };
  const loop = () => {
    d.play(true);
    listen(0.1);
    d.record();
    const wait = () => reports.filter((r) => r.type === 'recording').at(-1);
    for (let i = 0; i < 400 && (wait() as { state: string } | undefined)?.state !== 'on'; i++) listen(0.05);
    band.run({ type: 'noteOn', key: 0, midi: 60, velocity: 0.8, brightness: 0.5 });
    listen(0.3);
    band.run({ type: 'noteOff', key: 0 });
    for (let i = 0; i < 400 && (wait() as { state: string }).state !== 'off'; i++) listen(0.05);
  };
  return { d, sent, configs, reports, band, listen, loop, clear: () => { sent.length = 0; configs.length = 0; } };
}

describe('director', () => {
  it('starts with the instrument the app always had, and no beat', () => {
    const { d, listen, configs } = rig();
    expect(d.setup.patch).toBe('lead');
    expect(listen(1)).toBe(0);
    expect(configs.at(-1)!.ladder).toHaveLength(11);
  });

  it('plays the backing when the beat starts, and falls silent when it stops', () => {
    const { d, listen } = rig();
    d.play(true);
    expect(listen(3)).toBeGreaterThan(0.02);
    d.play(false);
    listen(4);
    expect(listen(1)).toBeLessThan(0.003);
  });

  it.each(MOODS.map((m) => m.id))('mood %s sounds like music at a sane level', (id) => {
    const { d, listen } = rig();
    d.setMood(id);
    d.play(true);
    listen(1);
    const level = listen(8);
    expect(level).toBeGreaterThan(0.012);
    expect(level).toBeLessThan(0.35);
    expect(d.setup.mood).toBe(id);
  });

  it('only sends what changed', () => {
    const { d, sent, configs, clear } = rig();
    clear();
    d.change({ bpm: 120 });
    expect(sent).toEqual([{ type: 'tempo', bpm: 120 }]);
    expect(configs).toEqual([]);
    clear();
    d.setPatch('keys');
    expect(sent.map((c) => c.type)).toEqual(['sound']);
  });

  it('never stops the beat when the instrument changes', () => {
    const { d, sent, clear, listen } = rig();
    d.play(true);
    listen(2);
    clear();
    d.setPatch('guitar');
    d.setPatch('pad');
    expect(sent.some((c) => c.type === 'transport' || c.type === 'layer')).toBe(false);
    expect(listen(2)).toBeGreaterThan(0.02);
  });

  it('records a loop, plays it, undoes it and clears it', () => {
    const { d, loop, sent, band, listen, clear } = rig({ drums: 'none', bass: 'none', pad: 'none', bars: 1 });
    loop();
    expect(d.loops).toHaveLength(1);
    // The loop goes round by itself.
    expect(listen(3)).toBeGreaterThan(0.005);
    loop();
    expect(d.loops).toHaveLength(2);
    expect(new Set(d.loops.map((l) => l.id)).size).toBe(2);
    d.undo();
    expect(d.loops).toHaveLength(1);
    d.clear();
    expect(d.loops).toHaveLength(0);
    listen(4);
    expect(listen(2)).toBeLessThan(0.003);
    clear();
    d.undo();
    expect(d.loops).toHaveLength(1);
    expect(sent.map((c) => c.type)).toEqual(['layer']);
    expect(listen(3)).toBeGreaterThan(0.005);
    expect(band.heldCount).toBe(0);
  });

  it('stops offering to record when there are enough loops for a phone', () => {
    const { d } = rig();
    const layer = (i: number) => ({ id: `loop-${i}`, name: '', patch: 'lead', effects: d.setup.effects, beats: 4, gain: 1, muted: false, events: [{ beat: 0, command: { type: 'noteOn', key: 1, midi: 60, velocity: 1, brightness: 1 } as const }] });
    for (let i = 0; i < MOST_LOOPS; i++) d.recorded(layer(i + 1));
    expect(d.canRecord).toBe(false);
  });

  it('moves loops along with the key, but not drums', () => {
    const { d, loop } = rig({ drums: 'none', bass: 'none', pad: 'none', bars: 1 });
    loop();
    const first = () => d.loops[0].events.find((e) => e.command.type === 'noteOn')!.command as { midi: number };
    const before = first().midi;
    d.change({ key: 11 });
    expect(first().midi).toBe(before + 2);
    d.change({ key: 2 });
    expect(first().midi).toBe(before + 5);
    d.undo();
    expect(first().midi).toBe(before + 2);
    expect(transposed(d.loops[0], 0)).toEqual(d.loops[0]);
  });

  it('keeps beginners on notes that always fit', () => {
    const { d } = rig();
    d.setMood('cinematic');
    expect(d.setup.scale).toBe('minorPentatonic');
    d.change({ easy: false, scale: 'chromatic' });
    expect(d.plan.ladder).toHaveLength(13);
    d.change({ easy: true });
    expect(d.setup.scale).toBe('majorPentatonic');
  });

  it('steps through effects both ways and comes round', () => {
    const { d } = rig();
    const names = d.presets.map(() => d.stepEffect(1));
    expect(names).toEqual(['Dry', 'Reverb', 'Delay', 'Distortion', 'Chorus', 'Filter', 'Original']);
    expect(d.stepEffect(-1)).toBe('Filter');
    d.setPatch('guitar');
    expect(d.presets.map((p) => p.name)).toContain('Blues Lead');
  });

  it('gives a guitar its modes, and a solo plain notes', () => {
    const { d, configs } = rig({ patch: 'guitar', guitarMode: 'chord' });
    expect(configs.at(-1)!.guitar!.chords.map((c) => c.name)).toHaveLength(9);
    d.change({ guitarMode: 'lead' });
    expect(configs.at(-1)!.guitar!.frets[0]).toEqual([0, 3, 5, 8, 10, 12]);
    d.change({ easy: false, allFrets: true });
    expect(configs.at(-1)!.guitar!.frets[0]).toHaveLength(13);
    d.setSoloing(true);
    expect(configs.at(-1)!.guitar).toBeNull();
    d.setSoloing(false);
    d.setPatch('lead');
    expect(configs.at(-1)!.guitar).toBeNull();
  });

  it('strums by itself, in time, while a chord is held', () => {
    const { d, band, listen } = rig({ patch: 'guitar', guitarMode: 'chord', autoStrum: true, drums: 'none', bass: 'none', pad: 'none' });
    band.run({ type: 'chord', midis: [45, 52, 57, 60, 64] });
    d.play(true);
    listen(0.5);
    expect(listen(2)).toBeGreaterThan(0.03);
  });

  it('moves through the chords as you strum, with or without the beat', () => {
    const { band, reports } = rig({ patch: 'guitar', guitarMode: 'easy' });
    reports.length = 0;
    for (let i = 0; i < 9; i++) band.run({ type: 'strum', midis: null, down: true, velocity: 0.8 });
    expect(reports.filter((r) => r.type === 'chord').map((r) => (r as { index: number }).index)).toEqual([1, 2]);
  });

  it('opens a saved session exactly', () => {
    const a = rig();
    a.d.setMood('retro');
    a.d.setMix('backing-drums', { muted: true });
    const saved = JSON.parse(JSON.stringify({ setup: a.d.setup, loops: a.d.loops, mix: a.d.mix }));
    const b = rig();
    b.d.open(saved.setup, saved.loops, saved.mix);
    expect(b.d.setup).toEqual(a.d.setup);
    expect(b.sent.filter((c) => c.type === 'layer').at(-3)).toMatchObject({ layer: { id: 'backing-drums', muted: true } });
  });
});
