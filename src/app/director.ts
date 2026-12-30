import { EFFECT_PRESETS, patchOf, type Family } from '../audio/patches';
import type { AudioCommand, Effects, Layer, PlayConfig, PlayStyle, StringSpot } from '../core/types';
import { FIRST_QUAD, isSheet, paperRows, type Quad } from '../gesture/paper';
import { BACKING } from '../music/backing';
import { fretsIn, onGuitar } from '../music/fretboard';
import { fullName, harmony, SCALES, type ScaleName } from '../music/scale';
import { FIRST_SETUP, planFor, withMood, type Plan, type Setup } from '../music/setup';

/** How the hands are used. Belongs to the player, not to the music. */
export interface Hands {
  style: PlayStyle;
  hands: 'both' | 'split';
  swapped: boolean;
  /** Corners of the sheet of paper on the stage. */
  paper: Quad;
}

export interface Mix {
  gain: number;
  muted: boolean;
}

/** More loops than this and slower phones run out of time to play them. */
export const MOST_LOOPS = 6;
const HISTORY = 20;
/** Sounds that go on for as long as they are held. */
const SUSTAINED = new Set<Family>(['lead', 'pad', 'air', 'bass']);

/** The five-note scale that cannot sound wrong, for each fuller one. */
const EASY: Record<ScaleName, ScaleName> = {
  minorPentatonic: 'minorPentatonic', majorPentatonic: 'majorPentatonic', blues: 'minorPentatonic',
  major: 'majorPentatonic', minor: 'minorPentatonic', dorian: 'minorPentatonic',
  harmonicMinor: 'minorPentatonic', hirajoshi: 'hirajoshi', chromatic: 'majorPentatonic',
};

/**
 * Knows what the player has chosen, and tells the audio thread and the gesture
 * layer about it. Everything on screen reads from here, so nothing can show
 * one thing and play another.
 */
export class Director {
  setup: Setup;
  plan: Plan;
  hands: Hands = { style: 'pinch', hands: 'both', swapped: false, paper: FIRST_QUAD };
  /** Recorded loops, oldest first. */
  loops: Layer[] = [];
  /** Faders of the parts the app plays. */
  mix: Record<string, Mix> = Object.fromEntries(BACKING.map((id) => [id, { gain: 1, muted: false }]));
  playing = false;
  recording: { state: 'waiting' | 'on'; beatsLeft: number } | null = null;
  /** A solo is being followed, which needs plain notes. */
  soloing = false;
  /** Which chord of the progression the song is on. */
  chordAt = 0;
  onChange: () => void = () => {};

  private past: Layer[][] = [];
  private takes = 0;

  constructor(
    private readonly audio: (command: AudioCommand) => void,
    private readonly track: (config: PlayConfig) => void,
    setup: Partial<Setup> = {},
  ) {
    this.setup = { ...FIRST_SETUP, ...setup };
    this.plan = planFor(this.setup);
  }

  /** Tells a freshly started audio engine and tracker everything. */
  sync(): void {
    const { setup, plan } = this;
    this.audio({ type: 'sound', patch: setup.patch, effects: setup.effects });
    this.audio({ type: 'tempo', bpm: setup.bpm });
    this.audio({ type: 'snap', grid: this.grid });
    this.audio({ type: 'autoStrum', on: this.strumsAlone });
    this.sendProgression();
    for (const l of [...plan.layers.map(this.mixed), ...this.loops]) this.audio({ type: 'layer', layer: l });
    this.sendHands();
  }

  /** The one way to change the music. Sends only what is different. */
  change(change: Partial<Setup>): void {
    const [was, planned, grid, alone] = [this.setup, this.plan, this.grid, this.strumsAlone];
    this.setup = { ...was, ...change };
    // An easy player always has a scale that cannot go wrong.
    if (this.setup.easy) this.setup.scale = EASY[this.setup.scale];
    const now = this.setup;
    this.plan = planFor(now);
    if (now.patch !== was.patch) this.audio({ type: 'sound', patch: now.patch, effects: now.effects });
    else if (!same(now.effects, was.effects)) this.audio({ type: 'effects', effects: now.effects });
    if (now.bpm !== was.bpm) this.audio({ type: 'tempo', bpm: now.bpm });
    if (this.grid !== grid) this.audio({ type: 'snap', grid: this.grid });
    if (this.strumsAlone !== alone) this.audio({ type: 'autoStrum', on: this.strumsAlone });
    if (!same(this.plan.progression, planned.progression)) this.sendProgression();
    this.plan.layers.forEach((l, i) => {
      if (!same(l, planned.layers[i])) this.audio({ type: 'layer', layer: this.mixed(l) });
    });
    // Loops follow the key, by the shortest way, so they still belong to the song.
    const step = ((now.key - was.key + 18) % 12) - 6;
    if (step && this.loops.length) {
      this.remember();
      this.loops = this.loops.map((l) => (patchOf(l.patch).family === 'drums' ? l : transposed(l, step)));
      for (const layer of this.loops) this.audio({ type: 'layer', layer });
    }
    this.sendHands();
    this.onChange();
  }

  /** Something the player changed by hand no longer belongs to a mood. */
  tweak(change: Partial<Setup>): void {
    this.change({ ...change, mood: null });
  }

  setMood(id: string): void {
    this.change(withMood(this.setup, id));
  }

  /** A new instrument brings its own effects. */
  setPatch(id: string): void {
    this.change({ patch: id, effects: patchOf(id).effects });
  }

  setHands(hands: Partial<Hands>): void {
    const was = this.hands;
    this.hands = { ...was, ...hands };
    if (!isSheet(this.hands.paper)) this.hands.paper = was.paper;
    // Strings want a sound that rings by itself. A held one would drone.
    if (this.hands.style === 'strings' && was.style !== 'strings' && SUSTAINED.has(patchOf(this.setup.patch).family)) this.setPatch('pluck-harp');
    this.sendHands();
    this.onChange();
  }

  setSoloing(on: boolean): void {
    this.soloing = on;
    if (on && patchOf(this.setup.patch).family !== 'guitar') this.setPatch('guitar');
    this.sendHands();
    this.onChange();
  }

  get isGuitar(): boolean {
    return patchOf(this.setup.patch).family === 'guitar';
  }

  /** The playing style in use, or null while the guitar has its own. */
  get style(): PlayStyle | null {
    if (this.guitarMode) return null;
    // A solo is followed on the ladder or the fingers.
    return this.soloing && this.hands.style === 'strings' ? 'pinch' : this.hands.style;
  }

  /** What an air string is called. Two can share a letter, so they say which octave. */
  stringName(step: number): string {
    const { drumming, labels, ladder } = this.plan;
    if (step >= ladder.length) return '';
    return drumming ? labels[step] : fullName(ladder[step] + patchOf(this.setup.patch).shift);
  }

  /** Remembers where the air strings hang. Quiet, since it comes from the strings themselves. */
  keepStrings(strings: StringSpot[]): void {
    this.setup = { ...this.setup, strings };
  }

  /** The guitar mode in use, or null when hands play single notes. */
  get guitarMode(): 'easy' | 'chord' | 'lead' | null {
    const mode = this.setup.guitarMode;
    return this.isGuitar && !this.soloing && mode !== 'notes' ? mode : null;
  }

  private get strumsAlone(): boolean {
    return this.setup.autoStrum && this.isGuitar && this.setup.guitarMode === 'chord';
  }

  private get grid(): number {
    // While following a solo the player sets the pace.
    if (this.soloing || !(this.setup.easy || this.setup.snap)) return 0;
    return 0.25;
  }

  /** What the gesture layer needs to know. */
  playConfig(): PlayConfig {
    const { setup, plan, hands } = this;
    const mode = this.guitarMode;
    const inKey = new Set(plan.ladder.map((n) => n % 12));
    const every = new Set(SCALES.chromatic);
    return {
      ...hands,
      style: this.style ?? hands.style,
      rows: paperRows(plan.drumming),
      ring: SUSTAINED.has(patchOf(setup.patch).family) ? 900 : 3000,
      ladder: plan.ladder,
      harmony: setup.chords && !plan.drumming && !this.soloing && !mode
        ? plan.ladder.map((n) => harmony(n, setup.key, setup.scale))
        : [],
      guitar: mode && {
        mode,
        chords: plan.guitarChords.map(({ name, midis }) => ({ name, midis })),
        frets: Array.from({ length: 6 }, (_, s) => fretsIn(s, mode === 'lead' && setup.allFrets && !setup.easy ? every : inKey)),
      },
    };
  }

  private sentHands = '';
  private sendHands(): void {
    // Hands let go of their notes when this changes, so only send news.
    const config = this.playConfig();
    const text = JSON.stringify(config);
    if (text !== this.sentHands) this.track(config);
    this.sentHands = text;
  }

  /** The tracker was restarted and knows nothing. */
  briefTracker(): void {
    this.sentHands = '';
    this.sendHands();
  }

  private sendProgression(): void {
    this.audio({ type: 'progression', chords: this.plan.progression.map((c) => onGuitar(c).midis) });
  }

  /* ---------- Effects ---------- */

  get presets(): typeof EFFECT_PRESETS {
    const own = { name: 'Original', effects: patchOf(this.setup.patch).effects };
    return [own, ...EFFECT_PRESETS.filter((p) => !p.guitar || this.isGuitar)];
  }

  get presetIndex(): number {
    return this.presets.findIndex((p) => same(p.effects, this.setup.effects));
  }

  setEffects(effects: Effects): void {
    this.change({ effects });
  }

  /** The next or previous preset, going round. Returns its name. */
  stepEffect(direction: -1 | 1): string {
    const list = this.presets;
    const at = Math.max(0, this.presetIndex);
    const next = list[(at + direction + list.length) % list.length];
    this.setEffects(next.effects);
    return next.name;
  }

  /* ---------- The beat and loops ---------- */

  play(on: boolean): void {
    this.playing = on;
    this.audio({ type: 'transport', playing: on });
    this.onChange();
  }

  setMix(id: string, change: Partial<Mix>): void {
    const loop = this.loops.find((l) => l.id === id);
    if (loop) this.loops = this.loops.map((l) => (l.id === id ? { ...l, ...change } : l));
    else this.mix[id] = { ...this.mix[id], ...change };
    const layer = loop ? this.loops.find((l) => l.id === id)! : this.mixed(this.plan.layers.find((l) => l.id === id)!);
    this.audio({ type: 'mixLayer', id, gain: layer.gain, muted: layer.muted });
    this.onChange();
  }

  private mixed = (layer: Layer): Layer => {
    const m = this.mix[layer.id];
    return m ? { ...layer, gain: layer.gain * m.gain, muted: m.muted } : layer;
  };

  get canRecord(): boolean {
    return this.loops.length < MOST_LOOPS;
  }

  record(): void {
    if (this.recording) return this.audio({ type: 'cancelRecord' });
    if (!this.canRecord) return;
    this.takes = Math.max(this.takes, ...this.loops.map((l) => Number(/\d+$/.exec(l.id)?.[0] ?? 0))) + 1;
    this.playing = true;
    this.audio({ type: 'record', id: `loop-${this.takes}`, name: patchOf(this.setup.patch).name, beats: this.setup.bars * 4 });
  }

  /** The audio thread finished a recording, and is already playing it. */
  recorded(layer: Layer): boolean {
    if (!layer.events.length) return false;
    this.remember();
    this.loops = [...this.loops, layer];
    this.onChange();
    return true;
  }

  drop(id: string): void {
    this.arrange(this.loops.filter((l) => l.id !== id));
  }

  clear(): void {
    if (this.loops.length) this.arrange([]);
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  undo(): void {
    const before = this.past.pop();
    if (before) this.arrange(before, false);
  }

  private arrange(next: Layer[], remember = true): void {
    if (remember) this.remember();
    for (const l of this.loops) if (!next.some((n) => n.id === l.id)) this.audio({ type: 'dropLayer', id: l.id });
    for (const layer of next) if (!this.loops.includes(layer)) this.audio({ type: 'layer', layer });
    this.loops = next;
    this.onChange();
  }

  private remember(): void {
    this.past.push(this.loops);
    if (this.past.length > HISTORY) this.past.shift();
  }

  /** Opens a saved session in place of what is here. */
  open(setup: Setup, loops: Layer[], mix: Record<string, Mix>): void {
    for (const l of this.loops) this.audio({ type: 'dropLayer', id: l.id });
    this.past = [];
    this.soloing = false;
    this.setup = { ...FIRST_SETUP, ...setup };
    this.plan = planFor(this.setup);
    this.loops = loops;
    this.mix = { ...this.mix, ...mix };
    this.sync();
    this.onChange();
  }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function transposed(layer: Layer, by: number): Layer {
  return {
    ...layer,
    events: layer.events.map(({ beat, command: c }) => {
      if (c.type === 'noteOn' || c.type === 'noteGlide') return { beat, command: { ...c, midi: c.midi + by } };
      if (c.type === 'strum' && c.midis) return { beat, command: { ...c, midis: c.midis.map((m) => m + by) } };
      return { beat, command: c };
    }),
  };
}
