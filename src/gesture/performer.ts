import type { AudioCommand, HandView, InstrumentState, StageEvent } from '../core/types';
import { StepPicker } from '../music/scale';
import type { TrackedHand } from '../tracking/handTracker';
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
}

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
 * Knows nothing about cameras, sound or pixels.
 */
export class Performer {
  private players = new Map<number, Player>();
  private state: InstrumentState = 'idle';

  constructor(private readonly ladder: readonly number[]) {}

  reset(): AudioCommand[] {
    this.players.clear();
    this.state = 'idle';
    return [{ type: 'allOff' }];
  }

  update(hands: TrackedHand[], t: number): Performance {
    const events: StageEvent[] = [];
    const commands: AudioCommand[] = [];

    for (const [id, player] of this.players) {
      if (hands.some((h) => h.id === id)) continue;
      if (player.sounding) commands.push({ type: 'noteOff', key: id });
      this.players.delete(id);
    }

    const views = hands.map((hand) => {
      const player = this.playerFor(hand.id);
      // A hidden hand keeps its last pose and note until the tracker drops it.
      if (hand.visible) this.play(hand, player, t, events, commands);
      else if (player.sounding) commands.push(shape(hand));
      return view(hand, player);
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
        this.state = 'muted';
        for (const p of this.players.values()) p.sounding = false;
        commands.push({ type: 'allOff' });
        events.push({ type: 'mute', ...hand.palm });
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
      };
      this.players.set(id, p);
    }
    return p;
  }
}

const brightness = (hand: TrackedHand) => Math.min(1, Math.max(0, (hand.tip.x - 0.12) / 0.76));

const shape = (hand: TrackedHand): AudioCommand => ({
  type: 'noteShape',
  key: hand.id,
  brightness: brightness(hand),
});

function view(hand: TrackedHand, player: Player): HandView {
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
  };
}
