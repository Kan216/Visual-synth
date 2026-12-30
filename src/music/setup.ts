import type { Effects, Layer, StringSpot } from '../core/types';
import { DRUMS } from '../audio/drums';
import { patchOf } from '../audio/patches';
import { backing, type BackingChoice } from './backing';
import { COMMON_CHORDS, onGuitar, type GuitarChord } from './fretboard';
import { MOODS } from './moods';
import { chordOn, ladderFor, noteName, type Chord, type ScaleName } from './scale';

export type GuitarMode = 'notes' | 'easy' | 'chord' | 'lead';

/** Everything the player can choose. Saved with every session. */
export interface Setup extends BackingChoice {
  mood: string | null;
  /** Scale and timing are looked after by the app. */
  easy: boolean;
  key: number;
  scale: ScaleName;
  bpm: number;
  /** Notes are moved onto the beat while it is running. */
  snap: boolean;
  /** Every note becomes a chord. */
  chords: boolean;
  progression: number[];
  patch: string;
  effects: Effects;
  guitarMode: GuitarMode;
  /** All frets, rather than only those that fit the key. */
  allFrets: boolean;
  autoStrum: boolean;
  /** Length of a recording, in bars. */
  bars: number;
  /** Air strings that have been hung up. */
  strings: StringSpot[];
}

export const FIRST_SETUP: Setup = {
  mood: null,
  easy: true,
  key: 9,
  scale: 'minorPentatonic',
  bpm: 90,
  snap: true,
  chords: false,
  progression: [1, 6, 3, 7],
  drums: 'laid-back',
  bass: 'roots',
  pad: 'held',
  kit: 'drums',
  bassPatch: 'bass-round',
  padPatch: 'pad',
  patch: 'lead',
  effects: patchOf('lead').effects,
  guitarMode: 'notes',
  allFrets: false,
  autoStrum: false,
  bars: 2,
  strings: [],
};

export function withMood(setup: Setup, id: string): Setup {
  const mood = MOODS.find((m) => m.id === id);
  if (!mood) return setup;
  const { id: _, name: __, ...rest } = mood;
  return { ...setup, ...rest, mood: id, effects: patchOf(mood.patch).effects };
}

/** What a setup means in notes. Worked out in one place, so every part agrees. */
export interface Plan {
  drumming: boolean;
  /** Notes under the hands, lowest first. For drums, pad numbers. */
  ladder: number[];
  labels: string[];
  /** Steps in one octave, for moving a part that is out of reach. */
  octave: number;
  progression: Chord[];
  /** Chords offered to a guitarist: the song's own, or the common nine. */
  guitarChords: GuitarChord[];
  layers: Layer[];
}

export function planFor(setup: Setup): Plan {
  const drumming = patchOf(setup.patch).family === 'drums';
  const notes = ladderFor(setup.key, setup.scale);
  const ladder = drumming ? DRUMS.map((_, i) => i) : notes;
  const progression = setup.progression.map((d) => chordOn(d, setup.key, setup.scale));
  const own = progression.map(onGuitar);
  return {
    drumming,
    ladder,
    labels: drumming ? [...DRUMS] : ladder.map(noteName),
    octave: drumming ? DRUMS.length : ladder.findIndex((n) => n >= ladder[0] + 12),
    progression,
    guitarChords: setup.guitarMode === 'chord' ? COMMON_CHORDS : own.filter((c, i) => own.findIndex((d) => d.name === c.name) === i),
    layers: backing(setup, progression),
  };
}
