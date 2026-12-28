import type { AudioCommand, GuitarView, PlayConfig, StageEvent } from '../core/types';
import type { TrackedHand } from '../tracking/handTracker';
import { StrumDetector } from './motion';
import { fretX, NECK, padAt, PICK_SIDE, side, stick, stringY, STRINGS } from './neck';
import type { PoseMachine } from './poseMachine';

type GuitarConfig = NonNullable<PlayConfig['guitar']>;

/** Keys for notes picked one string at a time. Strums use 200 to 205. */
const LEAD_KEY = 220;
const MELODY_KEY = 230;
const OPEN_STRINGS = [40, 45, 50, 55, 59, 64];

/** How far, in stage heights, a pressed string is pushed for a bend. */
const BEND = { dead: 0.022, full: 0.11, semitones: 2 } as const;

export interface GuitarHand {
  hand: TrackedHand;
  poses: PoseMachine;
  /** The pose just left, when it changed this frame. */
  left: string | null;
}

/**
 * Air guitar. One hand is on the neck and the other strums or picks; which is
 * which depends only on where they are.
 *
 *   easy   the song picks the chords, or the neck hand chooses one of its four.
 *          A strum plays it, a pinch plays a melody note that always fits.
 *   chord  the neck hand holds one of nine chords. A strum plays it, a pinch
 *          picks a single string.
 *   lead   the neck hand is on a string and fret. Strokes and pinches pick it.
 *          Pressing (pinching) on the neck hammers on, then sideways slides
 *          and up or down bends.
 */
export class GuitarHands {
  private readonly strums = new Map<number, StrumDetector>();
  private chord = -1;
  private sentChord: number | null = null;
  private string = 2;
  private fretSpot = -1;
  private pressed: { y: number; string: number } | null = null;
  private bend = 0;
  /** Lead: the string that is ringing, and since when. */
  private ringing = -1;
  private melody = -1;
  private frettingId = -1;

  constructor(private readonly config: PlayConfig, private readonly guitar: GuitarConfig) {
    if (guitar.mode === 'chord') this.chord = 0;
  }

  /** Forgets hands that have gone, and lets their notes go. */
  drop(id: number, commands: AudioCommand[]): void {
    if (this.strums.delete(id) && this.melody >= 0) {
      this.melody = -1;
      commands.push({ type: 'noteOff', key: MELODY_KEY });
    }
    if (id === this.frettingId) {
      this.frettingId = -1;
      this.pressed = null;
      if (this.bend) this.setBend(0, commands);
      if (this.guitar.mode === 'easy') this.chord = -1;
      this.sendChord(false, commands);
    }
    if (!this.strums.size && this.frettingId < 0) {
      this.silence(commands);
    }
  }

  update(hands: GuitarHand[], muted: boolean, melodyStep: (hand: TrackedHand) => number, t: number, events: StageEvent[], commands: AudioCommand[]): GuitarView {
    const { fretting, picking } = this.share(hands);
    if (fretting) this.fret(fretting, muted, commands);
    if (picking && !muted) this.pick(picking, melodyStep, t, events, commands);
    return {
      mode: this.guitar.mode,
      swapped: this.config.swapped,
      chord: this.chord,
      string: this.string,
      fret: this.fretNow,
      pressed: this.pressed !== null,
      bend: this.bend,
      fretting: !!fretting,
      picking: !!picking,
    };
  }

  silence(commands: AudioCommand[]): void {
    this.ringing = this.melody = -1;
    commands.push({ type: 'allOff' });
  }

  /** The hand further along the neck frets. A lone hand does what its place suggests. */
  private share(hands: GuitarHand[]): { fretting?: GuitarHand; picking?: GuitarHand } {
    const x = (h: GuitarHand) => side(h.hand.palm.x, this.config.swapped);
    if (hands.length > 1) {
      const [a, b] = hands;
      let [neck, body] = x(a) <= x(b) ? [a, b] : [b, a];
      // Hands that brush past each other must clearly cross before they swap jobs.
      if (body.hand.id === this.frettingId && x(body) - x(neck) < 0.08) [neck, body] = [body, neck];
      this.frettingId = neck.hand.id;
      return { fretting: neck, picking: body };
    }
    const only = hands[0];
    if (!only) return {};
    if (this.guitar.mode === 'easy') {
      this.frettingId = -1;
      return { picking: only };
    }
    const limit = PICK_SIDE - 0.05 + (only.hand.id === this.frettingId ? 0.05 : -0.05);
    if (x(only) < limit) {
      this.frettingId = only.hand.id;
      return { fretting: only };
    }
    if (only.hand.id === this.frettingId) this.frettingId = -1;
    return { picking: only };
  }

  /* ---------- On the neck ---------- */

  private get frets(): number[] {
    return this.guitar.frets[this.string];
  }
  private get fretNow(): number {
    return this.frets[Math.max(0, Math.min(this.frets.length - 1, this.fretSpot))] ?? 0;
  }
  private get leadMidi(): number {
    return OPEN_STRINGS[this.string] + this.fretNow;
  }

  private fret(h: GuitarHand, muted: boolean, commands: AudioCommand[]): void {
    if (h.left !== null && h.poses.pose === 'fist') this.silence(commands);

    if (this.guitar.mode !== 'lead') {
      // A whole hand rests on a chord, however its fingers point.
      const x = side(h.hand.palm.x, this.config.swapped);
      const { y } = h.hand.palm;
      const n = this.guitar.chords.length;
      const spots = this.guitar.chords.map((_, i) => padAt(i, n));
      const inside = (i: number, margin: number) =>
        Math.abs(spots[i].x - x) < spots[i].w * (0.5 + margin) && Math.abs(spots[i].y - y) < spots[i].h * (0.5 + margin);
      // Pinching holds the chord wherever the hand wanders.
      const locked = h.poses.pose === 'pinch' && this.chord >= 0;
      if (!locked && !(this.chord >= 0 && inside(this.chord, 0.14))) {
        const next = spots.findIndex((_, i) => inside(i, 0));
        // Above or below a single row still means the chord in that column.
        const near = next >= 0 || spots[0].h < NECK.bottom - NECK.top ? next : spots.findIndex((s) => Math.abs(s.x - x) < s.w / 2);
        if (near >= 0) this.chord = near;
      }
      this.sendChord(!muted, commands);
      return;
    }

    const x = side(h.hand.tip.x, this.config.swapped);
    const { y } = h.hand.tip;
    if (h.left !== null && h.poses.pose !== 'pinch' && this.pressed) {
      this.pressed = null;
      this.setBend(0, commands);
    }
    if (!this.pressed) {
      const lines = Array.from({ length: STRINGS }, (_, i) => stringY(i));
      this.string = stick(lines, y, this.string, 0.2);
    }
    const before = this.fretSpot;
    this.fretSpot = stick(this.frets.map((f) => fretX(f)), x, this.fretSpot, 0.22);

    if (h.left !== null && h.poses.pose === 'pinch') {
      this.pressed = { y, string: this.string };
      // Hammer-on or pull-off: the finger alone sounds the note.
      if (this.ringing >= 0 && !muted) {
        if (this.ringing === this.string) commands.push({ type: 'noteGlide', key: LEAD_KEY + this.string, midi: this.leadMidi });
        else this.sound(0.45, h.hand, commands);
      }
    } else if (this.pressed && this.ringing === this.pressed.string) {
      if (this.fretSpot !== before) commands.push({ type: 'noteGlide', key: LEAD_KEY + this.string, midi: this.leadMidi });
      const push = Math.max(0, Math.abs(y - this.pressed.y) - BEND.dead) / (BEND.full - BEND.dead);
      this.setBend(Math.min(1, push) * BEND.semitones, commands);
    }
  }

  private setBend(by: number, commands: AudioCommand[]): void {
    if (Math.abs(by - this.bend) < 0.02 && by !== 0) return;
    if (by === 0 && this.bend === 0) return;
    this.bend = by;
    if (this.ringing >= 0) commands.push({ type: 'noteBend', key: LEAD_KEY + this.ringing, by });
  }

  /** Tells the audio thread which chord is held, for strumming by itself. */
  private sendChord(present: boolean, commands: AudioCommand[]): void {
    const next = present ? this.chord : -1;
    if (next === this.sentChord) return;
    this.sentChord = next;
    commands.push({ type: 'chord', midis: next >= 0 ? this.guitar.chords[next].midis : null });
  }

  /* ---------- Over the strings ---------- */

  private pick(h: GuitarHand, melodyStep: (hand: TrackedHand) => number, t: number, events: StageEvent[], commands: AudioCommand[]): void {
    const { hand, poses } = h;
    let strums = this.strums.get(hand.id);
    if (!strums) this.strums.set(hand.id, (strums = new StrumDetector()));
    const stroke = strums.update(hand.tip.y, NECK.top, NECK.bottom, t);
    // A hand that arrives already pinching is getting into place, not playing.
    const pinched = h.left !== null && h.left !== 'none' && poses.pose === 'pinch' && Math.abs(strums.speed) < 0.8;
    const { mode } = this.guitar;

    if (this.melody >= 0) {
      const step = melodyStep(hand);
      if (poses.pose !== 'pinch') {
        commands.push({ type: 'noteOff', key: MELODY_KEY });
        this.melody = -1;
      } else if (step !== this.melody) {
        this.melody = step;
        commands.push({ type: 'noteGlide', key: MELODY_KEY, midi: this.config.ladder[step] });
        events.push({ type: 'noteGlide', ...hand.tip, step, velocity: 0.5 });
      }
      return;
    }

    if (stroke) {
      const velocity = 0.5 + 0.5 * stroke.force;
      if (mode === 'lead') {
        this.sound(velocity, hand, commands);
        events.push({ type: 'pick', ...hand.tip, string: this.string, velocity });
      } else {
        const midis = this.chord >= 0 ? this.guitar.chords[this.chord].midis : null;
        commands.push({ type: 'strum', midis, down: stroke.down, velocity });
      }
      events.push({ type: 'strum', ...hand.tip, down: stroke.down, velocity });
      return;
    }
    if (!pinched) return;
    if (mode === 'lead') {
      this.sound(0.7, hand, commands);
      events.push({ type: 'pick', ...hand.tip, string: this.string, velocity: 0.7 });
    } else if (mode === 'easy') {
      const step = (this.melody = melodyStep(hand));
      commands.push({ type: 'noteOn', key: MELODY_KEY, midi: this.config.ladder[step], velocity: 0.8, brightness: bright(hand) });
      events.push({ type: 'noteOn', ...hand.tip, step, velocity: 0.8 });
    } else {
      // Pick the chord note nearest to the hand's height, thickest on top.
      const { midis } = this.guitar.chords[Math.max(0, this.chord)];
      const place = (hand.tip.y - NECK.top) / (NECK.bottom - NECK.top);
      const i = Math.round(Math.min(1, Math.max(0, place)) * (midis.length - 1));
      commands.push({ type: 'noteOn', key: 200 + i, midi: midis[i], velocity: 0.75, brightness: bright(hand) });
      events.push({ type: 'pick', ...hand.tip, string: STRINGS - midis.length + i, velocity: 0.75 });
    }
  }

  private sound(velocity: number, hand: TrackedHand, commands: AudioCommand[]): void {
    if (this.ringing >= 0 && this.ringing !== this.string) commands.push({ type: 'noteOff', key: LEAD_KEY + this.ringing });
    this.ringing = this.string;
    commands.push({ type: 'noteOn', key: LEAD_KEY + this.string, midi: this.leadMidi, velocity, brightness: bright(hand) });
    if (this.pressed) {
      // Picking again starts the bend afresh from where the finger is now.
      this.pressed = { ...this.pressed, string: this.string };
      if (this.bend) commands.push({ type: 'noteBend', key: LEAD_KEY + this.string, by: this.bend });
    }
  }
}

const bright = (hand: TrackedHand) => Math.min(1, Math.max(0, (0.85 - hand.tip.y) / 0.6));
