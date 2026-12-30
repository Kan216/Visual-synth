import type { Effects } from '../core/types';
import { Poly, type Instrument } from './blocks';
import { DrumKit, type KitSettings } from './drums';
import { NO_EFFECTS } from './effects';
import { Guitar, type GuitarSettings } from './guitar';
import { AirVoice, AnalogVoice, FmVoice, type AirSettings, type AnalogSettings, type FmSettings } from './voices';

export type Family = 'lead' | 'keys' | 'pad' | 'bass' | 'drums' | 'pluck' | 'bell' | 'air' | 'guitar';

/** A sound ready to play: an instrument, its settings and its usual effects. */
export interface Patch {
  id: string;
  family: Family;
  name: string;
  /** Semitones added to every note, so each instrument sits in its own range. */
  shift: number;
  /** Evens out loudness between sounds. */
  level: number;
  effects: Effects;
  make(rate: number): Instrument;
}

export const FAMILIES: Record<Family, { name: string; about: string; category: 'Synths' | 'Keys' | 'Low end' | 'Space' | 'Guitar' }> = {
  lead: { name: 'Synth Lead', about: 'Bright and singing. Made for melodies.', category: 'Synths' },
  keys: { name: 'Electric Piano', about: 'Warm and round, with a soft bark when you play hard.', category: 'Keys' },
  pad: { name: 'Ambient Pad', about: 'Slow, wide chords to hold and move through.', category: 'Space' },
  bass: { name: 'Bass Synth', about: 'Deep and steady, two octaves down.', category: 'Low end' },
  drums: { name: 'Drum Machine', about: 'Ten drums. Every height, or finger, is a different one.', category: 'Low end' },
  pluck: { name: 'Pluck Synth', about: 'Short and snappy. Great for quick patterns.', category: 'Synths' },
  bell: { name: 'Bell Synth', about: 'Glassy notes that ring on after you let go.', category: 'Keys' },
  air: { name: 'Atmospheric FX', about: 'Wind and slow light, tuned to your key.', category: 'Space' },
  guitar: { name: 'Electric Guitar', about: 'Real string physics through an amp. Strum, pick and bend.', category: 'Guitar' },
};

const fx = (e: Partial<Effects>): Effects => ({ ...NO_EFFECTS, ...e });

const analog = (s: Partial<AnalogSettings>, voices = 8) => (rate: number): Instrument =>
  new Poly(voices, () => new AnalogVoice(rate, {
    attack: 0.006, decay: 0.35, sustain: 0.74, release: 0.13,
    detune: 0.14, square: 0, sub: 0.4, noise: 0,
    open: 1.3, hand: 7, snap: 5, snapTime: 0.16, resonance: 0, vibrato: 0.14, gain: 1, ...s,
  }));
const fm = (s: FmSettings) => (rate: number): Instrument => new Poly(10, () => new FmVoice(rate, s));
const air = (s: AirSettings) => (rate: number): Instrument => new Poly(6, () => new AirVoice(rate, s));
const kit = (s: KitSettings) => (rate: number): Instrument => new DrumKit(rate, s);
const guitar = (s: Partial<GuitarSettings>) => (rate: number): Instrument =>
  new Guitar(rate, { pickAt: 0.14, pickupAt: 0.21, soften: 0.16, sustain: 18, scrape: 0.3, synth: 0, ...s });

const EPIANO: FmSettings = {
  attack: 0.002, decay: 2.2, sustain: 0, release: 0.12, tremolo: 0, hand: 1.1, gain: 0.8,
  pairs: [
    { carrier: 1, ratio: 1, index: 1.5, fade: 0.7, level: 0.8, decay: 4 },
    { carrier: 1, ratio: 14, index: 0.45, fade: 0.06, level: 0.3, decay: 0.7 },
  ],
};
const BELL: FmSettings = {
  attack: 0.002, decay: 2.6, sustain: 0, release: 1.1, tremolo: 0, hand: 1, gain: 0.62,
  pairs: [
    { carrier: 1, ratio: 3.5, index: 1.7, fade: 0.9, level: 0.7, decay: 3 },
    { carrier: 2.01, ratio: 1.41, index: 0.7, fade: 0.4, level: 0.28, decay: 1.2 },
  ],
};

export const PATCHES: Patch[] = [
  { id: 'lead', family: 'lead', name: 'Neon', shift: 0, level: 0.33, effects: fx({ delay: 0.4, reverb: 0.4 }), make: analog({}) },
  { id: 'lead-soft', family: 'lead', name: 'Silk', shift: 0, level: 0.26, effects: fx({ chorus: 0.4, delay: 0.3, reverb: 0.5 }), make: analog({ attack: 0.03, sub: 0.7, open: 1.1, hand: 3.5, snap: 1.5, release: 0.25 }) },
  { id: 'lead-razor', family: 'lead', name: 'Razor', shift: 0, level: 0.35, effects: fx({ overdrive: 0.25, delay: 0.45, reverb: 0.3 }), make: analog({ square: 0.75, detune: 0.3, open: 2, hand: 9, resonance: 0.6, sub: 0.2 }) },

  { id: 'keys', family: 'keys', name: 'Velvet', shift: 0, level: 0.35, effects: fx({ chorus: 0.35, reverb: 0.35 }), make: fm(EPIANO) },
  { id: 'keys-tine', family: 'keys', name: 'Bright tine', shift: 0, level: 0.28, effects: fx({ chorus: 0.15, reverb: 0.4, delay: 0.15 }), make: fm({ ...EPIANO, pairs: [{ ...EPIANO.pairs[0], index: 1 }, { ...EPIANO.pairs[1], index: 1.1, level: 0.42, fade: 0.12 }] }) },
  { id: 'keys-suitcase', family: 'keys', name: 'Suitcase', shift: 0, level: 0.60, effects: fx({ phaser: 0.5, overdrive: 0.12, reverb: 0.25 }), make: fm({ ...EPIANO, tremolo: 0.45 }) },

  { id: 'pad', family: 'pad', name: 'Aurora', shift: 0, level: 0.41, effects: fx({ chorus: 0.6, reverb: 0.8 }), make: analog({ attack: 0.35, decay: 1.5, sustain: 0.85, release: 0.9, detune: 0.24, sub: 0.35, open: 1.2, hand: 3.2, snap: 0.6, snapTime: 1.2, vibrato: 0.05 }, 10) },
  { id: 'pad-glass', family: 'pad', name: 'Glass', shift: 12, level: 0.24, effects: fx({ chorus: 0.5, delay: 0.3, reverb: 0.9 }), make: analog({ attack: 0.2, sustain: 0.8, release: 1.2, square: 0.8, detune: 0.18, sub: 0.6, open: 1, hand: 2.2, snap: 0.8, snapTime: 0.8, vibrato: 0.04 }, 10) },
  { id: 'pad-dusk', family: 'pad', name: 'Dusk', shift: -12, level: 0.36, effects: fx({ phaser: 0.4, chorus: 0.4, reverb: 0.7 }), make: analog({ attack: 0.5, sustain: 0.9, release: 1.1, detune: 0.3, sub: 0.6, open: 1.1, hand: 2.6, snap: 0.3, snapTime: 2, noise: 0.03, vibrato: 0.05 }, 10) },

  { id: 'bass', family: 'bass', name: 'Deep', shift: -24, level: 0.32, effects: fx({}), make: analog({ sub: 0.9, detune: 0.06, open: 1.4, hand: 5, snap: 5, snapTime: 0.12, release: 0.08, vibrato: 0 }, 4) },
  { id: 'bass-acid', family: 'bass', name: 'Acid', shift: -24, level: 0.66, effects: fx({ overdrive: 0.3, delay: 0.12 }), make: analog({ sub: 0.3, detune: 0, open: 1.2, hand: 9, snap: 12, snapTime: 0.14, resonance: 1, release: 0.06, vibrato: 0 }, 4) },
  { id: 'bass-round', family: 'bass', name: 'Round', shift: -24, level: 0.26, effects: fx({}), make: analog({ sub: 1.2, square: 0.5, open: 1, hand: 1.6, snap: 1.8, snapTime: 0.1, decay: 0.6, sustain: 0.5, release: 0.09, vibrato: 0 }, 4) },

  { id: 'drums', family: 'drums', name: 'Studio kit', shift: 0, level: 0.82, effects: fx({ reverb: 0.12 }), make: kit({ tune: 1, length: 1, dirt: 0.1, top: 20000 }) },
  { id: 'drums-electro', family: 'drums', name: 'Electro kit', shift: 0, level: 0.54, effects: fx({}), make: kit({ tune: 0.92, length: 1.9, dirt: 0.25, top: 20000 }) },
  { id: 'drums-dusty', family: 'drums', name: 'Dusty kit', shift: 0, level: 0.85, effects: fx({ reverb: 0.08 }), make: kit({ tune: 0.9, length: 0.75, dirt: 0.8, top: 5200 }) },

  { id: 'pluck', family: 'pluck', name: 'Snap', shift: 0, level: 0.57, effects: fx({ delay: 0.45, reverb: 0.3 }), make: analog({ attack: 0.002, decay: 0.28, sustain: 0, release: 0.12, sub: 0.3, open: 1, hand: 3, snap: 12, snapTime: 0.09, vibrato: 0 }) },
  { id: 'pluck-wood', family: 'pluck', name: 'Marimba', shift: 0, level: 0.37, effects: fx({ reverb: 0.4 }), make: fm({ attack: 0.001, decay: 0.38, sustain: 0, release: 0.2, tremolo: 0, hand: 1, gain: 1, pairs: [{ carrier: 1, ratio: 4, index: 0.9, fade: 0.05, level: 0.95, decay: 0.8 }, { carrier: 3.93, ratio: 1, index: 0.3, fade: 0.03, level: 0.3, decay: 0.07 }] }) },
  { id: 'pluck-pixel', family: 'pluck', name: 'Pixel', shift: 0, level: 0.51, effects: fx({ delay: 0.5, reverb: 0.15 }), make: analog({ attack: 0.001, decay: 0.22, sustain: 0.05, release: 0.05, square: 1, sub: 0, open: 3, hand: 9, snap: 6, vibrato: 0 }) },

  { id: 'pluck-harp', family: 'pluck', name: 'Harp', shift: 0, level: 0.41, effects: fx({ chorus: 0.12, delay: 0.2, reverb: 0.6 }), make: guitar({ pickAt: 0.32, pickupAt: 0.42, soften: 0.2, scrape: 0.08, sustain: 9 }) },

  { id: 'bell', family: 'bell', name: 'Crystal', shift: 12, level: 0.39, effects: fx({ delay: 0.3, reverb: 0.7 }), make: fm(BELL) },
  { id: 'bell-music-box', family: 'bell', name: 'Music box', shift: 12, level: 0.46, effects: fx({ reverb: 0.5 }), make: fm({ ...BELL, decay: 1.1, release: 0.6, pairs: [{ carrier: 1, ratio: 7, index: 0.5, fade: 0.08, level: 0.85, decay: 1.4 }, { carrier: 4.02, ratio: 1, index: 0.4, fade: 0.05, level: 0.2, decay: 0.18 }] }) },
  { id: 'bell-temple', family: 'bell', name: 'Temple', shift: 0, level: 0.31, effects: fx({ delay: 0.15, reverb: 0.9 }), make: fm({ ...BELL, decay: 4, release: 2, pairs: [{ carrier: 1, ratio: 1.4, index: 2.2, fade: 1.6, level: 0.75, decay: 5 }, { carrier: 2.76, ratio: 1.2, index: 0.9, fade: 0.6, level: 0.26, decay: 1.6 }] }) },

  { id: 'air', family: 'air', name: 'Drift', shift: 0, level: 0.22, effects: fx({ chorus: 0.4, delay: 0.3, reverb: 1 }), make: air({ attack: 0.6, decay: 2, sustain: 0.9, release: 1.4, partials: [1, 2.002, 3.01, 4.98], breath: 0.5, drift: 0.24, gain: 0.7 }) },
  { id: 'air-wind', family: 'air', name: 'Wind', shift: 0, level: 0.08, effects: fx({ filter: 0.2, reverb: 0.9 }), make: air({ attack: 0.4, decay: 2, sustain: 1, release: 1, partials: [1], breath: 2.2, drift: 0.13, gain: 0.5 }) },
  { id: 'air-orbit', family: 'air', name: 'Orbit', shift: -12, level: 0.30, effects: fx({ phaser: 0.8, delay: 0.5, reverb: 0.8 }), make: air({ attack: 0.25, decay: 2, sustain: 0.9, release: 1.2, partials: [1, 1.5, 2.01, 3.02, 6.03], breath: 0.15, drift: 1.1, gain: 0.7 }) },

  { id: 'guitar-clean', family: 'guitar', name: 'Clean', shift: 0, level: 0.41, effects: fx({ amp: 0.06, cabinet: 0.6, chorus: 0.12, reverb: 0.35 }), make: guitar({ pickupAt: 0.28, soften: 0.12 }) },
  { id: 'guitar-crunch', family: 'guitar', name: 'Crunch', shift: 0, level: 0.28, effects: fx({ overdrive: 0.25, amp: 0.3, cabinet: 1, reverb: 0.2 }), make: guitar({ pickupAt: 0.14, scrape: 0.36 }) },
  { id: 'guitar', family: 'guitar', name: 'Classic rock', shift: 0, level: 0.25, effects: fx({ amp: 0.6, cabinet: 1, delay: 0.35, reverb: 0.35 }), make: guitar({}) },
  { id: 'guitar-heavy', family: 'guitar', name: 'Heavy distortion', shift: 0, level: 0.22, effects: fx({ distortion: 0.75, amp: 0.45, cabinet: 1, reverb: 0.15 }), make: guitar({ pickupAt: 0.1, soften: 0.2, scrape: 0.4, sustain: 24 }) },
  { id: 'guitar-blues', family: 'guitar', name: 'Blues', shift: 0, level: 0.26, effects: fx({ overdrive: 0.4, amp: 0.15, cabinet: 0.9, delay: 0.12, reverb: 0.4 }), make: guitar({ pickAt: 0.2, pickupAt: 0.3, soften: 0.22 }) },
  { id: 'guitar-ambient', family: 'guitar', name: 'Ambient', shift: 0, level: 0.34, effects: fx({ amp: 0.08, cabinet: 0.6, chorus: 0.4, delay: 0.8, reverb: 1 }), make: guitar({ pickupAt: 0.3, soften: 0.18, scrape: 0.15, sustain: 26 }) },
  { id: 'guitar-dreamy', family: 'guitar', name: 'Dreamy chorus', shift: 0, level: 0.45, effects: fx({ amp: 0.06, cabinet: 0.5, chorus: 0.9, phaser: 0.2, delay: 0.35, reverb: 0.7 }), make: guitar({ pickupAt: 0.24, soften: 0.12, scrape: 0.2 }) },
  { id: 'guitar-synth', family: 'guitar', name: 'Synth guitar', shift: 0, level: 0.36, effects: fx({ filter: 0.15, chorus: 0.5, amp: 0.1, cabinet: 0.3, delay: 0.45, reverb: 0.5 }), make: guitar({ synth: 0.8, sustain: 26 }) },
];

const byId = new Map(PATCHES.map((p) => [p.id, p]));
export const patchOf = (id: string): Patch => byId.get(id) ?? PATCHES[0];

/** Ready-made settings, each a whole pedalboard. */
export const EFFECT_PRESETS: { name: string; effects: Effects; guitar?: boolean }[] = [
  { name: 'Dry', effects: fx({}) },
  { name: 'Reverb', effects: fx({ reverb: 0.9 }) },
  { name: 'Delay', effects: fx({ delay: 0.75, reverb: 0.25 }) },
  { name: 'Distortion', effects: fx({ distortion: 0.55, cabinet: 0.6, reverb: 0.2 }) },
  { name: 'Chorus', effects: fx({ chorus: 0.9, reverb: 0.35 }) },
  { name: 'Filter', effects: fx({ filter: 0.7, reverb: 0.35 }) },
  { name: 'Clean Studio', guitar: true, effects: fx({ amp: 0.06, cabinet: 0.6, chorus: 0.12, reverb: 0.3 }) },
  { name: 'Indie Rock', guitar: true, effects: fx({ overdrive: 0.2, amp: 0.2, cabinet: 0.9, chorus: 0.35, delay: 0.25, reverb: 0.4 }) },
  { name: 'Classic Rock', guitar: true, effects: fx({ amp: 0.6, cabinet: 1, delay: 0.2, reverb: 0.25 }) },
  { name: 'Blues Lead', guitar: true, effects: fx({ overdrive: 0.45, amp: 0.2, cabinet: 0.9, wah: 0.25, delay: 0.2, reverb: 0.4 }) },
  { name: 'Dreamy Ambient', guitar: true, effects: fx({ amp: 0.06, cabinet: 0.5, chorus: 0.7, phaser: 0.2, delay: 0.7, reverb: 1 }) },
  { name: 'Heavy Rock', guitar: true, effects: fx({ distortion: 0.8, amp: 0.4, cabinet: 1, reverb: 0.15 }) },
];
