import type { AudioCommand, HandView, InstrumentState, PlayStyle, StageEvent } from '../core/types';
import { StepPicker } from '../music/scale';
import type { TrackedHand } from '../tracking/handTracker';
import { FingerKeys } from './fingerKeys';
import { LIMITS, PoseMachine } from './poseMachine';

interface Player {
  poses: PoseMachine;
  picker: StepPicker;
  step: number;
  sounding: boolean;
  lastPinch: number;
  lastTime: number;
  /** How fast the fingers are closing, in palm lengths per second. */
  closing: number;
  keys: FingerKeys;
  /** The step each finger is holding, or null. Kept even if the hand moves on. */
  holding: (number | null)[];
  /** 0 for the lower octave, 1 for the higher. */
  zone: number;
  /** True when the thumb is the leftmost finger on screen. */
  thumbFirst: boolean;
}

/** Notes under one hand in finger style: one per finger, one octave in all. */
export const HAND_KEYS = 5;
/** Steps that finger style can reach: two hands' worth. */
export const FINGER_STEPS = HAND_KEYS * 2;

export interface Performance {
  hands: HandView[];
  instrument: InstrumentState;
  events: StageEvent[];
  commands: AudioCommand[];
}

/**
 * The gesture language: turns hand poses into notes.
 *
 *   open palm  wakes the instrument, or un-mutes it
 *   pinch      plays a note and holds it
 *   height     chooses the note, always from the scale
 *   sideways   makes the sound darker or brighter
 *   fist       mutes everything until a palm opens
 *
 * In finger style each finger has its own note instead, played by bending it.
 * The left half of the screen is the lower octave and the right half the higher.
 *
 * Knows nothing about cameras, sound or pixels.
 */
export class Performer {
  private players = new Map<number, Player>();
  private state: InstrumentState = 'idle';
  private style: PlayStyle = 'pinch';

  constructor(private readonly ladder: readonly number[]) {}

  reset(): AudioCommand[] {
    this.players.clear();
    this.state = 'idle';
    return [{ type: 'allOff' }];
  }

  setStyle(style: PlayStyle): AudioCommand[] {
    this.style = style;
    this.players.clear();
    return [{ type: 'allOff' }];
  }

  update(hands: TrackedHand[], t: number): Performance {
    const events: StageEvent[] = [];
    const commands: AudioCommand[] = [];

    for (const [id, player] of this.players) {
      if (hands.some((h) => h.id === id)) continue;
      if (player.sounding) commands.push({ type: 'noteOff', key: id });
      player.holding.forEach((step, f) => step !== null && commands.push({ type: 'noteOff', key: fingerKey(id, f) }));
      this.players.delete(id);
    }

    if (this.style === 'fingers') this.assignOctaves(hands);
    const views = hands.map((hand) => {
      const player = this.playerFor(hand.id);
      if (this.style === 'fingers') {
        if (hand.visible) this.playFingers(hand, player, t, events, commands);
        player.holding.forEach((step, f) => step !== null && commands.push(shape(hand, fingerKey(hand.id, f), height(hand))));
        return view(hand, player, true);
      }
      // A hidden hand keeps its last pose and note until the tracker drops it.
      if (hand.visible) this.play(hand, player, t, events, commands);
      else if (player.sounding) commands.push(shape(hand));
      return view(hand, player, false);
    });

    return { hands: views, instrument: this.state, events, commands };
  }

  private play(
    hand: TrackedHand,
    player: Player,
    t: number,
    events: StageEvent[],
    commands: AudioCommand[],
  ): void {
    const dt = (t - player.lastTime) / 1000;
    if (player.lastTime > 0 && dt > 0 && dt < 0.2) {
      const speed = Math.max(0, (player.lastPinch - hand.shape.pinchFlat) / dt);
      player.closing = Math.max(speed, player.closing * Math.exp(-dt / 0.08));
    }
    player.lastPinch = hand.shape.pinchFlat;
    player.lastTime = t;

    const left = player.poses.update(hand.shape, t);
    const pose = player.poses.pose;
    const step = player.picker.pick(hand.tip.y);

    if (left !== null) {
      if (left === 'pinch' && player.sounding) {
        player.sounding = false;
        commands.push({ type: 'noteOff', key: hand.id });
      }
      if (pose === 'fist' && this.state !== 'muted') {
        this.mute(hand, events, commands);
      }
      if (pose === 'open' && this.state !== 'active') {
        this.state = 'active';
        events.push({ type: 'activate', ...hand.palm });
      }
      if (pose === 'pinch' && this.state !== 'muted') {
        this.state = 'active';
        // A gentle close is soft and a snap is loud, but never silent.
        const velocity = 0.55 + 0.45 * Math.min(1, player.closing / 9);
        player.sounding = true;
        player.step = step;
        commands.push({
          type: 'noteOn',
          key: hand.id,
          midi: this.ladder[step],
          velocity,
          brightness: brightness(hand),
        });
        events.push({ type: 'noteOn', ...hand.tip, step, velocity });
        return;
      }
    }

    if (player.sounding) {
      if (step !== player.step) {
        commands.push({ type: 'noteGlide', key: hand.id, midi: this.ladder[step] });
        events.push({ type: 'noteGlide', ...hand.tip, step, velocity: 0.5 });
      }
      commands.push(shape(hand));
    }
    player.step = step;
  }

  private mute(hand: TrackedHand, events: StageEvent[], commands: AudioCommand[]): void {
    this.state = 'muted';
    for (const p of this.players.values()) {
      p.sounding = false;
      p.holding.fill(null);
    }
    commands.push({ type: 'allOff' });
    events.push({ type: 'mute', ...hand.palm });
  }

  private playFingers(
    hand: TrackedHand,
    player: Player,
    t: number,
    events: StageEvent[],
    commands: AudioCommand[],
  ): void {
    const left = player.poses.update(hand.shape, t);
    const pose = player.poses.pose;
    if (left !== null && pose === 'fist' && this.state !== 'muted') this.mute(hand, events, commands);
    if (left !== null && pose === 'open' && this.state !== 'active') {
      this.state = 'active';
      events.push({ type: 'activate', ...hand.palm });
    }

    // Keys run low to high from left to right, whichever hand it is and
    // whichever way it faces. Edge-on, keep the last clear answer.
    const across = hand.points[17 * 2] - hand.points[5 * 2];
    if (Math.abs(across) > 0.02 && player.holding.every((s) => s === null)) player.thumbFirst = across > 0;

    for (const press of player.keys.update(hand.shape.extension, t)) {
      const key = fingerKey(hand.id, press.finger);
      if (!press.down) {
        if (player.holding[press.finger] !== null) commands.push({ type: 'noteOff', key });
        player.holding[press.finger] = null;
      } else if (this.state !== 'muted') {
        this.state = 'active';
        const step = fingerStep(player, press.finger);
        const velocity = 0.55 + 0.45 * press.force;
        player.holding[press.finger] = step;
        player.step = step;
        commands.push({ type: 'noteOn', key, midi: this.ladder[step], velocity, brightness: height(hand) });
        const tip = (press.finger * 4 + 4) * 2;
        events.push({ type: 'noteOn', x: hand.points[tip], y: hand.points[tip + 1], step, velocity });
      }
    }
    player.sounding = player.holding.some((s) => s !== null);
  }

  /** One hand picks its octave by where it is. Two hands always get one each. */
  private assignOctaves(hands: TrackedHand[]): void {
    if (hands.length > 1) {
      const [a, b] = hands;
      const [pa, pb] = [this.playerFor(a.id), this.playerFor(b.id)];
      // Crossing hands must clearly swap sides before their octaves do.
      if (pa.zone === pb.zone || Math.abs(a.palm.x - b.palm.x) > 0.06) {
        pa.zone = a.palm.x <= b.palm.x ? 0 : 1;
        pb.zone = 1 - pa.zone;
      }
      return;
    }
    for (const hand of hands) {
      const player = this.playerFor(hand.id);
      if (hand.palm.x < 0.46) player.zone = 0;
      else if (hand.palm.x > 0.54) player.zone = 1;
    }
  }

  private playerFor(id: number): Player {
    let p = this.players.get(id);
    if (!p) {
      p = {
        poses: new PoseMachine(),
        picker: new StepPicker(this.ladder.length),
        step: 0,
        sounding: false,
        lastPinch: 1,
        lastTime: 0,
        closing: 0,
        keys: new FingerKeys(),
        holding: Array(HAND_KEYS).fill(null),
        zone: 0,
        thumbFirst: true,
      };
      this.players.set(id, p);
    }
    return p;
  }
}

const brightness = (hand: TrackedHand) => Math.min(1, Math.max(0, (hand.tip.x - 0.12) / 0.76));

/** In finger style sideways chooses the octave, so height sets the brightness. */
const height = (hand: TrackedHand) => Math.min(1, Math.max(0, (0.85 - hand.palm.y) / 0.6));

/** Voice keys 0 and 1 belong to pinches; fingers come after them. */
const fingerKey = (hand: number, finger: number) => 10 + hand * HAND_KEYS + finger;

const fingerStep = (p: Player, finger: number) =>
  p.zone * HAND_KEYS + (p.thumbFirst ? finger : HAND_KEYS - 1 - finger);

const shape = (hand: TrackedHand, key = hand.id, bright = brightness(hand)): AudioCommand => ({
  type: 'noteShape',
  key,
  brightness: bright,
});

function view(hand: TrackedHand, player: Player, fingers: boolean): HandView {
  const span = LIMITS.pinchGone - LIMITS.pinchCertain;
  return {
    id: hand.id,
    side: hand.side,
    visible: hand.visible,
    pose: player.poses.pose,
    points: hand.points,
    palm: hand.palm,
    tip: hand.tip,
    size: hand.size,
    closeness: Math.min(1, Math.max(0, (LIMITS.pinchGone - hand.shape.pinchFlat) / span)),
    step: player.step,
    sounding: player.sounding,
    fingers: fingers
      ? player.holding.map((held, f) => ({
          step: held ?? fingerStep(player, f),
          down: held !== null,
          depth: player.keys.depth(f),
        }))
      : null,
  };
}
