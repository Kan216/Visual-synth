import type {
  AudioCommand, Calibration, GuitarView, HandView, InstrumentState, PlayConfig, PlayStyle, Pose, Range, StageEvent, StringSpot, StringView,
} from '../core/types';
import { StepPicker } from '../music/scale';
import type { TrackedHand } from '../tracking/handTracker';
import { AirStrings, type AirSound } from './airStrings';
import { Calibrator } from './calibration';
import { FingerKeys } from './fingerKeys';
import { GuitarHands } from './guitarHands';
import { SwipeDetector } from './motion';
import { FIRST_QUAD, Sheet } from './paper';
import { PaperTaps } from './paperTaps';
import { LIMITS, PoseMachine } from './poseMachine';

interface Player {
  poses: PoseMachine;
  picker: StepPicker;
  swipes: SwipeDetector;
  step: number;
  sounding: boolean;
  lastPinch: number;
  lastTime: number;
  /** How fast the fingers are closing, in palm lengths per second. */
  closing: number;
  keys: FingerKeys;
  taps: PaperTaps;
  /** The step each finger is holding, or null. Kept even if the hand moves on. */
  holding: (number | null)[];
  /** 0 for the lower octave, 1 for the higher. */
  zone: number;
  /** True when the thumb is the leftmost finger on screen. */
  thumbFirst: boolean;
}

/** Notes under one hand in finger style: one per finger. */
export const HAND_KEYS = 5;
/** Steps that finger style can reach: two hands' worth. */
export const FINGER_STEPS = HAND_KEYS * 2;

/** Distance between the hands, in stage widths, for the quietest and the loudest. */
const DISTANCE = { near: 0.24, far: 0.68, quietest: 0.12 } as const;
/** The added notes of a chord use the played key plus this much each. */
const HARMONY_KEYS = 50;
/** Voice keys of the air strings, clear of hands, fingers and the guitar. */
const STRING_KEYS = 240;

export interface Performance {
  hands: HandView[];
  instrument: InstrumentState;
  events: StageEvent[];
  volume: number | null;
  range: Range;
  guitar: GuitarView | null;
  strings: StringView[] | null;
  learned: Calibration | null;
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
 *   distance   between a playing hand and an open one: volume
 *   swipe      of an open hand: next or previous effect
 *
 * In finger style each finger has its own note instead, played by bending it.
 * With split hands, one hand's height chooses the note and the other plays it.
 * With a guitar, see GuitarHands. With strings hung in the air, see AirStrings.
 * On a sheet of paper, see PaperTaps.
 *
 * Knows nothing about cameras, sound or pixels.
 */
export class Performer {
  private players = new Map<number, Player>();
  private state: InstrumentState = 'idle';
  private config: PlayConfig;
  private guitar: GuitarHands | null = null;
  private readonly air = new AirStrings();
  private sheet: Sheet;
  private readonly calibrator = new Calibrator();
  private volume = 1;
  private depth = 1;
  private aspect = 9 / 19.5;

  constructor(ladder: readonly number[]) {
    this.config = { style: 'pinch', hands: 'both', swapped: false, ladder: [...ladder], harmony: [], ring: 1200, paper: FIRST_QUAD, rows: 1, guitar: null };
    this.sheet = new Sheet(FIRST_QUAD, this.aspect);
  }

  reset(): AudioCommand[] {
    this.players.clear();
    this.calibrator.reset();
    this.state = 'idle';
    return this.freshen();
  }

  setAspect(aspect: number): void {
    this.aspect = aspect;
    this.air.setAspect(aspect);
    this.sheet = new Sheet(this.config.paper, aspect);
  }

  /** Hangs up strings from an earlier performance. */
  hang(strings: readonly StringSpot[]): AudioCommand[] {
    this.air.load(strings);
    return this.freshen();
  }

  calibrate(calibration: Calibration | null): void {
    this.calibrator.load(calibration);
  }

  /** Changes how hands play. Whatever is held is let go; hands need not be shown again. */
  configure(config: Partial<PlayConfig>): AudioCommand[] {
    this.config = { ...this.config, ...config };
    for (const p of this.players.values()) {
      p.sounding = false;
      p.holding.fill(null);
      p.taps = new PaperTaps();
      p.picker = new StepPicker(this.config.ladder.length);
      p.step = Math.min(p.step, this.config.ladder.length - 1);
    }
    return this.freshen();
  }

  private freshen(): AudioCommand[] {
    this.guitar = this.config.guitar ? new GuitarHands(this.config, this.config.guitar) : null;
    this.air.tune(this.config.ladder.length, this.config.ring);
    this.sheet = new Sheet(this.config.paper, this.aspect);
    this.volume = this.depth = 1;
    return [{ type: 'allOff' }, { type: 'chord', midis: null }, { type: 'volume', value: 1 }, { type: 'depth', value: 1 }];
  }

  update(hands: TrackedHand[], t: number): Performance {
    const events: StageEvent[] = [];
    const commands: AudioCommand[] = [];

    for (const [id, player] of this.players) {
      if (hands.some((h) => h.id === id)) continue;
      if (player.sounding && this.config.style !== 'strings') this.off(id, commands);
      player.holding.forEach((step, f) => step !== null && this.off(fingerKey(id, f), commands));
      this.guitar?.drop(id, commands);
      this.players.delete(id);
    }

    // Poses first, for every hand, so that hands can take each other into account.
    const left = new Map<number, Pose | null>();
    let learned: Calibration | null = null;
    for (const hand of hands) {
      const player = this.playerFor(hand.id);
      if (!hand.visible) continue;
      player.poses.pinchEnter = this.calibrator.pinchEnter;
      left.set(hand.id, player.poses.update(hand.shape, t));
      // Hands on a table say nothing about pinching.
      if (this.config.style !== 'paper') learned = this.calibrator.observe(hand, player.poses, this.players.size > 0 && player.sounding, t) ?? learned;
    }

    const guitar = this.guitar ? this.playGuitar(this.guitar, hands, left, t, events, commands) : null;
    const strings = !guitar && this.config.style === 'strings';
    const paper = !guitar && this.config.style === 'paper';
    if (strings) this.playStrings(hands, left, t, events, commands);
    else if (paper) for (const hand of hands) this.playPaper(hand, this.playerFor(hand.id), t, events, commands);
    else if (!guitar) {
      const fingers = this.config.style === 'fingers';
      if (fingers) this.assignOctaves(hands);
      const split = !fingers && this.config.hands === 'split' ? this.share(hands) : null;
      for (const hand of hands) {
        const player = this.playerFor(hand.id);
        if (hand.visible) {
          this.common(hand, player, left.get(hand.id) ?? null, events, commands);
          if (fingers) this.playFingers(hand, player, t, events, commands);
          else if (split?.pitch === hand) this.pointAt(hand, player, commands);
          else this.play(hand, split?.pitch ?? hand, player, left.get(hand.id) ?? null, t, events, commands);
          if (!fingers) this.swipe(hand, player, t, events);
        }
        // A hidden hand keeps its last note until the tracker drops it.
        const [bright, keys] = fingers
          ? [height(hand), player.holding.flatMap((step, f) => (step === null ? [] : [fingerKey(hand.id, f)]))]
          : [brightness(hand), player.sounding ? [hand.id] : []];
        for (const key of keys) for (const k of this.spread(key)) commands.push({ type: 'noteShape', key: k, brightness: bright });
      }
      if (split) this.setDepth(height(split.trigger), commands);
      else this.setDepth(1, commands);
    }
    const volume = guitar ? null : this.listenToDistance(hands, commands);

    return {
      hands: hands.map((h) => view(h, this.playerFor(h.id), guitar ? 'pinch' : this.config.style)),
      instrument: this.state, events, volume, range: this.calibrator.range, guitar,
      strings: strings ? this.air.view : null, learned, commands,
    };
  }

  /* ---------- Notes, alone or as chords ---------- */

  private spread(key: number): number[] {
    return this.config.harmony.length ? [key, key + HARMONY_KEYS, key + HARMONY_KEYS * 2] : [key];
  }

  private on(key: number, step: number, velocity: number, bright: number, commands: AudioCommand[]): void {
    const root = this.config.ladder[step];
    commands.push({ type: 'noteOn', key, midi: root, velocity, brightness: bright });
    this.config.harmony[step]?.forEach((up, i) =>
      commands.push({ type: 'noteOn', key: key + HARMONY_KEYS * (i + 1), midi: root + up, velocity: velocity * 0.8, brightness: bright }),
    );
  }

  private glide(key: number, step: number, commands: AudioCommand[]): void {
    const root = this.config.ladder[step];
    const ups = this.config.harmony[step] ?? [];
    this.spread(key).forEach((k, i) => commands.push({ type: 'noteGlide', key: k, midi: root + (i ? (ups[i - 1] ?? ups.at(-1) ?? 0) : 0) }));
  }

  private off(key: number, commands: AudioCommand[]): void {
    for (const k of this.spread(key)) commands.push({ type: 'noteOff', key: k });
  }

  /* ---------- What every hand can do ---------- */

  /** Fist and open palm, which mean the same whatever is being played. */
  private common(hand: TrackedHand, player: Player, left: Pose | null, events: StageEvent[], commands: AudioCommand[]): void {
    if (left === null) return;
    const { pose } = player.poses;
    if (pose === 'fist' && this.state !== 'muted') {
      this.state = 'muted';
      for (const p of this.players.values()) {
        p.sounding = false;
        p.holding.fill(null);
      }
      commands.push({ type: 'allOff' });
      events.push({ type: 'mute', ...hand.palm });
    }
    if (pose === 'open' && this.state !== 'active') {
      this.state = 'active';
      events.push({ type: 'activate', ...hand.palm });
    }
  }

  private swipe(hand: TrackedHand, player: Player, t: number, events: StageEvent[]): void {
    const ready = player.poses.pose === 'open' && !player.sounding && this.state === 'active';
    const direction = player.swipes.update(hand.palm.x, hand.palm.y, this.aspect, ready, t);
    if (direction) events.push({ type: 'swipe', ...hand.palm, direction });
  }

  /** An open hand moved away from the playing one turns it up; brought close, down. */
  private listenToDistance(hands: TrackedHand[], commands: AudioCommand[]): number | null {
    if (hands.length < 2 || this.config.style !== 'pinch') {
      this.setVolume(1, commands);
      return null;
    }
    const [a, b] = hands;
    const [pa, pb] = [this.playerFor(a.id), this.playerFor(b.id)];
    const free = (p: Player) => p.poses.pose === 'open' && !p.sounding;
    // When both hands play notes, neither is asking for a change.
    if (this.config.hands === 'split' || free(pa) || free(pb)) {
      const d = Math.hypot(a.palm.x - b.palm.x, (a.palm.y - b.palm.y) / this.aspect);
      const k = Math.min(1, Math.max(0, (d - DISTANCE.near) / (DISTANCE.far - DISTANCE.near)));
      this.setVolume(DISTANCE.quietest + (1 - DISTANCE.quietest) * k, commands);
    }
    return this.volume;
  }

  private setVolume(value: number, commands: AudioCommand[]): void {
    if (Math.abs(value - this.volume) < 0.015 && value !== 1) return;
    if (value === this.volume) return;
    this.volume = value;
    commands.push({ type: 'volume', value });
  }

  private setDepth(value: number, commands: AudioCommand[]): void {
    if (value === this.depth || (Math.abs(value - this.depth) < 0.015 && value !== 1)) return;
    this.depth = value;
    commands.push({ type: 'depth', value });
  }

  /* ---------- Pinching ---------- */

  /** `pointer` is the hand whose height chooses the note: this one, unless hands are split. */
  private play(
    hand: TrackedHand, pointer: TrackedHand, player: Player, left: Pose | null,
    t: number, events: StageEvent[], commands: AudioCommand[],
  ): void {
    const dt = (t - player.lastTime) / 1000;
    if (player.lastTime > 0 && dt > 0 && dt < 0.2) {
      const speed = Math.max(0, (player.lastPinch - hand.shape.pinchFlat) / dt);
      player.closing = Math.max(speed, player.closing * Math.exp(-dt / 0.08));
    }
    player.lastPinch = hand.shape.pinchFlat;
    player.lastTime = t;

    const { pose } = player.poses;
    const step = this.playerFor(pointer.id).picker.pick(pointer.tip.y, this.calibrator.range);

    if (left === 'pinch' && player.sounding) {
      player.sounding = false;
      this.off(hand.id, commands);
    }
    if (left !== null && pose === 'pinch' && this.state !== 'muted') {
      this.state = 'active';
      // A gentle close is soft and a snap is loud, but never silent.
      const velocity = 0.55 + 0.45 * Math.min(1, player.closing / 9);
      player.sounding = true;
      player.step = step;
      this.on(hand.id, step, velocity, brightness(hand), commands);
      events.push({ type: 'noteOn', ...hand.tip, step, velocity });
      return;
    }
    if (player.sounding && step !== player.step) {
      this.glide(hand.id, step, commands);
      events.push({ type: 'noteGlide', ...hand.tip, step, velocity: 0.5 });
    }
    player.step = step;
  }

  /** With split hands, by place on screen: one chooses, the other plays. */
  private share(hands: TrackedHand[]): { pitch: TrackedHand; trigger: TrackedHand } | null {
    if (hands.length < 2) return null;
    const [a, b] = hands;
    this.assignOctaves(hands);
    const lower = this.playerFor(a.id).zone === 0 ? a : b;
    const upper = lower === a ? b : a;
    return this.config.swapped ? { pitch: upper, trigger: lower } : { pitch: lower, trigger: upper };
  }

  private pointAt(hand: TrackedHand, player: Player, commands: AudioCommand[]): void {
    // It may have been playing by itself until the other hand arrived.
    if (player.sounding) this.off(hand.id, commands);
    player.sounding = false;
    player.step = player.picker.pick(hand.tip.y, this.calibrator.range);
  }

  /* ---------- Fingers ---------- */

  private playFingers(hand: TrackedHand, player: Player, t: number, events: StageEvent[], commands: AudioCommand[]): void {
    // Keys run low to high from left to right, whichever hand it is and
    // whichever way it faces. Edge-on, keep the last clear answer.
    const across = hand.points[17 * 2] - hand.points[5 * 2];
    if (Math.abs(across) > 0.02 && player.holding.every((s) => s === null)) player.thumbFirst = across > 0;

    for (const press of player.keys.update(hand.shape.extension, t)) {
      const key = fingerKey(hand.id, press.finger);
      if (!press.down) {
        if (player.holding[press.finger] !== null) this.off(key, commands);
        player.holding[press.finger] = null;
        continue;
      }
      const step = fingerStep(player, press.finger);
      if (this.state === 'muted' || step >= this.config.ladder.length) continue;
      this.state = 'active';
      const velocity = 0.55 + 0.45 * press.force;
      player.holding[press.finger] = step;
      player.step = step;
      this.on(key, step, velocity, height(hand), commands);
      const tip = (press.finger * 4 + 4) * 2;
      events.push({ type: 'noteOn', x: hand.points[tip], y: hand.points[tip + 1], step, velocity });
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

  /* ---------- Air strings ---------- */

  private playStrings(hands: TrackedHand[], left: Map<number, Pose | null>, t: number, events: StageEvent[], commands: AudioCommand[]): void {
    const key = (slot: number) => STRING_KEYS + slot;
    const sound: AirSound = {
      on: (slot, step, velocity, bright) => this.on(key(slot), step, velocity, bright, commands),
      glide: (slot, step) => this.glide(key(slot), step, commands),
      off: (slot) => this.off(key(slot), commands),
    };
    const seen = hands.filter((h) => h.visible).map((hand) => ({
      hand, poses: this.playerFor(hand.id).poses, left: left.get(hand.id) ?? null,
    }));
    // A pointing hand is nearly a fist, so one only quiets the strings. It
    // never mutes what comes after, as it does elsewhere.
    const fist = seen.find((h) => h.left !== null && h.poses.pose === 'fist');
    if (fist) {
      this.air.hush(sound);
      events.push({ type: 'mute', ...fist.hand.palm });
    }
    this.air.update(seen, hands.map((h) => h.id), t, sound, events);
    if (hands.length) this.state = 'active';
    for (const h of hands) {
      const player = this.playerFor(h.id);
      const step = this.air.heldBy(h.id);
      player.sounding = step !== null;
      if (step !== null) player.step = step;
    }
  }

  /* ---------- Paper ---------- */

  /** A hand on a table often looks like a fist, so nothing here mutes: hands off the paper is silence. */
  private playPaper(hand: TrackedHand, player: Player, t: number, events: StageEvent[], commands: AudioCommand[]): void {
    this.state = 'active';
    if (!hand.visible) return;
    const [index, ...others] = hand.shape.fingers;
    const pointing = index - others.reduce((a, b) => a + b, 0) / 3 > 0.16;
    for (const tap of player.taps.update(hand.raw, this.sheet, this.config.ladder.length, this.config.rows, pointing, t)) {
      const { finger, step } = tap;
      const key = fingerKey(hand.id, finger);
      if (tap.kind === 'up') {
        if (player.holding[finger] !== null) this.off(key, commands);
        player.holding[finger] = null;
        continue;
      }
      const velocity = 0.5 + 0.5 * tap.force;
      player.holding[finger] = player.step = step;
      if (tap.kind === 'down') this.on(key, step, velocity, 0.5, commands);
      else this.glide(key, step, commands);
      const tip = (finger * 4 + 4) * 2;
      events.push({ type: tap.kind === 'down' ? 'noteOn' : 'noteGlide', x: hand.points[tip], y: hand.points[tip + 1], step, velocity });
    }
    player.sounding = player.holding.some((s) => s !== null);
  }

  /* ---------- Guitar ---------- */

  private playGuitar(
    guitar: GuitarHands, hands: TrackedHand[], left: Map<number, Pose | null>,
    t: number, events: StageEvent[], commands: AudioCommand[],
  ): GuitarView {
    // Hands curl naturally around a neck and a pick, so only an unmistakable
    // sign counts here: every hand in view made into a fist.
    const poses = hands.map((h) => this.playerFor(h.id).poses.pose);
    const changed = [...left.values()].some((l) => l !== null);
    if (changed && poses.length && poses.every((p) => p === 'fist') && this.state !== 'muted') {
      this.state = 'muted';
      guitar.silence(commands);
      events.push({ type: 'mute', ...hands[0].palm });
    } else if (changed && this.state !== 'active') {
      const open = hands.find((h) => this.playerFor(h.id).poses.pose === 'open');
      if (open) events.push({ type: 'activate', ...open.palm });
      if (open) this.state = 'active';
    }
    const seen = hands.filter((h) => h.visible).map((hand) => ({
      hand, poses: this.playerFor(hand.id).poses, left: left.get(hand.id) ?? null,
    }));
    const pick = (h: TrackedHand) => this.playerFor(h.id).picker.pick(h.tip.y, this.calibrator.range);
    const shown = guitar.update(seen, this.state === 'muted', pick, t, events, commands);
    if (this.state === 'idle' && events.some((e) => e.type === 'strum' || e.type === 'pick' || e.type === 'noteOn')) this.state = 'active';
    for (const h of hands) {
      const player = this.playerFor(h.id);
      player.step = pick(h);
      player.sounding = false;
    }
    return shown;
  }

  private playerFor(id: number): Player {
    let p = this.players.get(id);
    if (!p) {
      p = {
        poses: new PoseMachine(),
        picker: new StepPicker(this.config.ladder.length),
        swipes: new SwipeDetector(),
        step: 0,
        sounding: false,
        lastPinch: 1,
        lastTime: 0,
        closing: 0,
        keys: new FingerKeys(),
        taps: new PaperTaps(),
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

/** Hand height as 0 (low) to 1 (high). */
const height = (hand: TrackedHand) => Math.min(1, Math.max(0, (0.85 - hand.palm.y) / 0.6));

/** Voice keys 0 and 1 belong to pinches; fingers come after them. */
const fingerKey = (hand: number, finger: number) => 10 + hand * HAND_KEYS + finger;

const fingerStep = (p: Player, finger: number) =>
  p.zone * HAND_KEYS + (p.thumbFirst ? finger : HAND_KEYS - 1 - finger);

function view(hand: TrackedHand, player: Player, style: PlayStyle): HandView {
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
    fingers: style === 'paper'
      ? player.holding.map((held, f) => ({ step: held ?? player.taps.over(f), down: held !== null, depth: held === null ? 0 : 1 }))
      : style === 'fingers'
      ? player.holding.map((held, f) => ({
          step: held ?? fingerStep(player, f),
          down: held !== null,
          depth: player.keys.depth(f),
        }))
      : null,
  };
}
