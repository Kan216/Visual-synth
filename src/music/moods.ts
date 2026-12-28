import type { ScaleName } from './scale';

/** A whole atmosphere in one tap: key, scale, tempo, sounds, beat and chords. */
export interface Mood {
  id: string;
  name: string;
  key: number;
  scale: ScaleName;
  bpm: number;
  patch: string;
  drums: string;
  bass: string;
  pad: string;
  /** Sounds for the parts the app plays. */
  kit: string;
  bassPatch: string;
  padPatch: string;
  /** Chords as degrees of the scale, one per bar. */
  progression: number[];
}

export const MOODS: Mood[] = [
  { id: 'chill', name: 'Chill', key: 9, scale: 'minorPentatonic', bpm: 84, patch: 'lead-soft', drums: 'laid-back', bass: 'roots', pad: 'held', kit: 'drums', bassPatch: 'bass-round', padPatch: 'pad', progression: [1, 6, 3, 7] },
  { id: 'lofi', name: 'Lo-fi', key: 5, scale: 'majorPentatonic', bpm: 76, patch: 'keys', drums: 'dusty', bass: 'lazy', pad: 'pulse', kit: 'drums-dusty', bassPatch: 'bass-round', padPatch: 'keys-suitcase', progression: [2, 5, 1, 6] },
  { id: 'electronic', name: 'Electronic', key: 4, scale: 'minorPentatonic', bpm: 124, patch: 'lead-razor', drums: 'machine', bass: 'driving', pad: 'arp', kit: 'drums-electro', bassPatch: 'bass-acid', padPatch: 'pluck-pixel', progression: [1, 1, 6, 7] },
  { id: 'cinematic', name: 'Cinematic', key: 2, scale: 'minor', bpm: 72, patch: 'bell-temple', drums: 'heartbeat', bass: 'long', pad: 'held', kit: 'drums', bassPatch: 'bass', padPatch: 'pad-dusk', progression: [1, 6, 4, 5] },
  { id: 'dreamy', name: 'Dreamy', key: 7, scale: 'majorPentatonic', bpm: 92, patch: 'guitar-dreamy', drums: 'soft', bass: 'roots', pad: 'held', kit: 'drums', bassPatch: 'bass-round', padPatch: 'pad-glass', progression: [1, 3, 4, 4] },
  { id: 'retro', name: 'Retro', key: 9, scale: 'dorian', bpm: 104, patch: 'lead', drums: 'gated', bass: 'octaves', pad: 'arp', kit: 'drums-electro', bassPatch: 'bass', padPatch: 'pluck', progression: [1, 4, 7, 3] },
  { id: 'ambient', name: 'Ambient', key: 0, scale: 'majorPentatonic', bpm: 66, patch: 'air', drums: 'none', bass: 'long', pad: 'held', kit: 'drums', bassPatch: 'bass-round', padPatch: 'pad', progression: [1, 5, 6, 4] },
  { id: 'dance', name: 'Dance', key: 5, scale: 'minorPentatonic', bpm: 126, patch: 'pluck', drums: 'four', bass: 'offbeat', pad: 'stabs', kit: 'drums-electro', bassPatch: 'bass', padPatch: 'keys-tine', progression: [6, 7, 1, 1] },
];
