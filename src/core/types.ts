/** Messages and shapes shared between the tracking, audio and rendering systems. */

export type Pose = 'none' | 'neutral' | 'open' | 'pinch' | 'fist';

/** How hands play: one note per pinch, one per finger, by plucking strings hung in the air, or by tapping keys on a sheet of paper. */
export type PlayStyle = 'pinch' | 'fingers' | 'strings' | 'paper';

/** What the gesture layer needs to know about how the player wants to play. */
export interface PlayConfig {
  style: PlayStyle;
  /** Both hands play, or one picks the note while the other plays it. */
  hands: 'both' | 'split';
  /** Swaps the jobs of the two hands, for left-handed players. */
  swapped: boolean;
  /** Notes under the hands, lowest first. */
  ladder: number[];
  /** Semitones to add to each step for a chord. Empty for single notes. */
  harmony: number[][];
  /** How long a plucked air string's note is held, in milliseconds. */
  ring: number;
  /** Corners of the sheet of paper on the stage, see gesture/paper.ts, and rows of keys on it. */
  paper: readonly number[];
  rows: number;
  guitar: null | {
    mode: 'easy' | 'chord' | 'lead';
    chords: { name: string; midis: number[] }[];
    /** Frets that may be used on each string, thickest first. */
    frets: number[][];
  };
}

/** Learned about one player. */
export interface Calibration {
  /** How close thumb and finger measure when they touch, plus a margin. */
  pinchEnter: number;
}

/** Where an air string hangs: its two ends on the stage. */
export interface StringSpot {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

export interface StringView extends StringSpot {
  id: number;
  /** Its note, as an index into the ladder. */
  step: number;
  /** A hand is on one of its ends. */
  held: boolean;
}

/** What the guitar hands are doing, for drawing. */
export interface GuitarView {
  mode: 'easy' | 'chord' | 'lead';
  swapped: boolean;
  /** Index into the chords on offer, or -1 when the song chooses. */
  chord: number;
  /** Lead: where the fretting hand is. */
  string: number;
  fret: number;
  pressed: boolean;
  /** Semitones the string is bent. */
  bend: number;
  /** Whether each hand is there. */
  fretting: boolean;
  picking: boolean;
}

/** Effect amounts, all 0 to 1. The same chain serves every instrument. */
export interface Effects {
  wah: number;
  filter: number;
  overdrive: number;
  distortion: number;
  /** Amplifier gain. 0 bypasses the amp. */
  amp: number;
  /** Speaker cabinet colouring. */
  cabinet: number;
  phaser: number;
  chorus: number;
  delay: number;
  reverb: number;
}

/**
 * Musical commands. `key` identifies who is holding the note (a hand, a finger
 * or a guitar string), so two hands never cut each other off. These are also
 * what a loop is made of, so everything that can be played can be recorded.
 */
export type MusicCommand =
  | { type: 'noteOn'; key: number; midi: number; velocity: number; brightness: number }
  | { type: 'noteGlide'; key: number; midi: number }
  /** Pushes a ringing string sideways, by semitones, without plucking it again. */
  | { type: 'noteBend'; key: number; by: number }
  | { type: 'noteShape'; key: number; brightness: number }
  | { type: 'noteOff'; key: number }
  /** Brushes across the strings. No notes means the chord the song is on. */
  | { type: 'strum'; midis: number[] | null; down: boolean; velocity: number }
  | { type: 'volume'; value: number }
  | { type: 'allOff' };

export interface LayerEvent {
  /** Position in beats from the start of the loop. */
  beat: number;
  command: MusicCommand;
}

/** One looping part: a recorded melody, or a beat the app plays. */
export interface Layer {
  id: string;
  name: string;
  patch: string;
  effects: Effects;
  /** Length in beats. */
  beats: number;
  gain: number;
  muted: boolean;
  events: LayerEvent[];
}

export type AudioCommand =
  | MusicCommand
  /** Sent with every camera frame, so the audio thread knows tracking is alive. */
  | { type: 'alive' }
  /** Depth of the live effects, from a hand. */
  | { type: 'depth'; value: number }
  /** The chord a guitar hand is holding, for automatic strumming. */
  | { type: 'chord'; midis: number[] | null }
  | { type: 'sound'; patch: string; effects: Effects }
  | { type: 'effects'; effects: Effects }
  | { type: 'transport'; playing: boolean }
  | { type: 'tempo'; bpm: number }
  /** Grid in beats that notes are moved to, or 0 for free time. */
  | { type: 'snap'; grid: number }
  | { type: 'progression'; chords: number[][] }
  | { type: 'autoStrum'; on: boolean }
  | { type: 'layer'; layer: Layer }
  | { type: 'mixLayer'; id: string; gain: number; muted: boolean }
  | { type: 'dropLayer'; id: string }
  | { type: 'record'; id: string; name: string; beats: number }
  | { type: 'cancelRecord' }
  | { type: 'preview'; patch: string; effects: Effects; notes: { at: number; midi: number; length: number }[] };

/** What the audio thread reports back. */
export type AudioReport =
  | { type: 'beat'; beat: number; playing: boolean }
  | { type: 'recording'; state: 'waiting' | 'on' | 'off'; beatsLeft: number }
  | { type: 'recorded'; layer: Layer }
  /** Which chord of the progression a strum plays now. */
  | { type: 'chord'; index: number }
  /** Share of its time the audio thread is busy. Above 1 the sound breaks up. */
  | { type: 'load'; share: number };

/**
 * A hand as the renderer sees it. Coordinates are "stage" coordinates: 0..1
 * across and down the visible screen, already mirrored and cropped, so they
 * line up with what the user sees.
 */
export interface HandView {
  id: number;
  side: 'left' | 'right';
  /** False while the hand is briefly hidden and we are holding its last position. */
  visible: boolean;
  pose: Pose;
  /** x0, y0, x1, y1 ... for the 21 landmarks. */
  points: number[];
  palm: { x: number; y: number };
  /** Where the note is read from: between the thumb and index fingertips. */
  tip: { x: number; y: number };
  /** Palm size as a fraction of stage height. */
  size: number;
  /** 0 is fingers apart, 1 is touching. */
  closeness: number;
  /** Index into the note ladder this hand is pointing at. */
  step: number;
  sounding: boolean;
  /** In finger style, the note under each finger, thumb first. */
  fingers: { step: number; down: boolean; depth: number }[] | null;
}

export type InstrumentState = 'idle' | 'active' | 'muted';

/** One-off things worth a visual reaction. */
export type StageEvent =
  | { type: 'noteOn' | 'noteGlide'; x: number; y: number; step: number; velocity: number }
  | { type: 'activate' | 'mute'; x: number; y: number }
  | { type: 'swipe'; x: number; y: number; direction: -1 | 1 }
  | { type: 'strum'; x: number; y: number; down: boolean; velocity: number }
  | { type: 'pick'; x: number; y: number; string: number; velocity: number }
  /** An air string was plucked, or let go after making or stretching it, or put away. */
  | { type: 'pluck'; x: number; y: number; string: number; step: number; velocity: number }
  | { type: 'string'; x: number; y: number; string: number; step: number; velocity: number; fresh: boolean }
  | { type: 'stringGone'; x: number; y: number; step: number };

export interface TrackingFrame {
  hands: HandView[];
  instrument: InstrumentState;
  events: StageEvent[];
  /** Loudness set by the distance between the hands, or null when it is not in use. */
  volume: number | null;
  /** Top and bottom of the playable part of the stage, fitted to this player. */
  range: Range;
  guitar: GuitarView | null;
  /** Air strings, or null when they are not in use. */
  strings: StringView[] | null;
  /** Sent once, when something new has been learned about the player. */
  learned: Calibration | null;
  /** Milliseconds spent in the hand tracking model. */
  inferenceMs: number;
  /** Epoch milliseconds when the camera frame reached us. */
  capturedAt: number;
}

/** Top and bottom of the note ladder, as fractions of the stage from the top. */
export interface Range {
  top: number;
  bottom: number;
}

export interface Viewport {
  /** Stage width / height. */
  aspect: number;
}

export type TrackerRequest =
  /** `prefer` is where the model ran best last time. */
  | { type: 'init'; assetBase: string; prefer: 'GPU' | 'CPU' | null }
  | { type: 'audioPort'; port: MessagePort }
  | { type: 'viewport'; viewport: Viewport }
  | { type: 'play'; config: PlayConfig }
  /** Null learns the player afresh. */
  | { type: 'calibrate'; calibration: Calibration | null }
  /** Hangs up strings that were made earlier, in place of any there now. */
  | { type: 'strings'; strings: StringSpot[] }
  | { type: 'reset' }
  | { type: 'frame'; image: ImageBitmap; time: number; capturedAt: number };

export type TrackerResponse =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; message: string }
  | { type: 'result'; frame: TrackingFrame };
