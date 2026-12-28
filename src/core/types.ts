/** Messages and shapes shared between the tracking, audio and rendering systems. */

export type Pose = 'none' | 'neutral' | 'open' | 'pinch' | 'fist';

/** How hands play: one note per pinch, or one note per finger. */
export type PlayStyle = 'pinch' | 'fingers';

export type Instrument = 'synth' | 'guitar';

/**
 * Commands understood by the audio thread. `key` identifies who is holding the
 * note (one per tracked hand), so two hands never cut each other off.
 */
export type AudioCommand =
  | { type: 'noteOn'; key: number; midi: number; velocity: number; brightness: number }
  | { type: 'noteGlide'; key: number; midi: number }
  | { type: 'noteShape'; key: number; brightness: number }
  | { type: 'noteOff'; key: number }
  | { type: 'allOff' }
  | { type: 'instrument'; instrument: Instrument };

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
  | { type: 'activate' | 'mute'; x: number; y: number };

export interface TrackingFrame {
  hands: HandView[];
  instrument: InstrumentState;
  events: StageEvent[];
  /** Milliseconds spent in the hand tracking model. */
  inferenceMs: number;
  /** Epoch milliseconds when the camera frame was handed over. */
  capturedAt: number;
}

export interface Viewport {
  /** Stage width / height. */
  aspect: number;
}

export type TrackerRequest =
  | { type: 'init'; assetBase: string }
  | { type: 'audioPort'; port: MessagePort }
  | { type: 'viewport'; viewport: Viewport }
  | { type: 'style'; style: PlayStyle }
  | { type: 'reset' }
  | { type: 'frame'; image: ImageBitmap; time: number; capturedAt: number };

export type TrackerResponse =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; message: string }
  | { type: 'result'; frame: TrackingFrame };
