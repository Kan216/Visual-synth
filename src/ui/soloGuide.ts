import type { Director } from '../app/director';
import type { TrackingFrame } from '../core/types';
import { FINGER_STEPS, HAND_KEYS } from '../gesture/performer';
import { noteName } from '../music/scale';
import { fitToLadder, readNotes, SoloGuide } from '../music/solo';
import { $, h, setText } from './dom';

/** Our own exercise, for trying the guide without a tab at hand. */
const PRACTICE_LICK = 'A4 C5 D5 E5 D5 C5 A4 G4 E4 G4 A4 C5 A4 G4 E4 D4 C4 D4 E4 G4 A4';
const STORE = 'visual-synth.solo';

/** The sheet where a solo is pasted, and the guide that lights it up note by note. */
export class SoloPlayer {
  onOpen: () => void = () => {};
  onClose: () => void = () => {};
  /** The next note has changed, or the guide has started or ended. */
  onTarget: () => void = () => {};
  private guide: SoloGuide | null = null;
  private readonly tab = $<HTMLTextAreaElement>('tab');
  private readonly go = $<HTMLButtonElement>('play-solo');

  constructor(private readonly director: Director) {
    this.tab.addEventListener('input', () => this.read());
    $('cancel-solo').addEventListener('click', () => this.close());
    $('lick').addEventListener('click', () => {
      this.tab.value = PRACTICE_LICK;
      this.read();
    });
    this.go.addEventListener('click', () => {
      const { steps } = this.read();
      try {
        localStorage.setItem(STORE, this.tab.value);
      } catch {
        // It will not be remembered next time; nothing else changes.
      }
      this.follow(new SoloGuide(steps));
      this.close();
    });
    $('again').addEventListener('click', () => this.guide && this.follow(new SoloGuide(this.guide.steps)));
    $('stop-guide').addEventListener('click', () => this.stop());
  }

  get following(): boolean {
    return this.guide !== null;
  }

  get sheetOpen(): boolean {
    return !$('sheet').hidden;
  }

  open(): void {
    try {
      this.tab.value ||= localStorage.getItem(STORE) ?? '';
    } catch {
      // Storage is off; start with an empty box.
    }
    this.read();
    $('sheet').hidden = false;
    this.onOpen();
  }

  close(): void {
    this.tab.blur();
    $('sheet').hidden = true;
    this.onClose();
  }

  stop(): void {
    if (this.guide) this.follow(null);
  }

  private follow(next: SoloGuide | null): void {
    this.guide = next;
    $('guide').hidden = !next;
    this.director.setSoloing(!!next);
    this.show();
  }

  private read() {
    const notes = readNotes(this.tab.value);
    const solo = fitToLadder(notes, this.director.plan.drumming ? [] : this.director.plan.ladder);
    this.go.disabled = notes.length === 0;
    const lines: string[] = [];
    if (notes.length) {
      lines.push(`${notes.length} ${notes.length === 1 ? 'note' : 'notes'} found.`);
      if (solo.bent) lines.push(`${solo.bent} not on your ladder, so the closest note is used.`);
      else lines.push('All of them are on your ladder.');
      if (solo.shift % 12) {
        const by = Math.abs(solo.shift);
        lines.push(`Moved ${solo.shift > 0 ? 'up' : 'down'} ${by} ${by === 1 ? 'semitone' : 'semitones'} to fit, so it will not match the recording's key.`);
      } else if (solo.shift) lines.push('Moved by whole octaves, so it stays in the same key.');
    } else if (this.tab.value.trim()) {
      lines.push('No notes found. A tab needs all six string lines, in standard tuning.');
    }
    $('fit').textContent = lines.join(' ');
    return solo;
  }

  /** Two hands of fingers reach ten notes. Higher ones are played an octave down. */
  private reach = (step: number): number => {
    if (this.director.hands.style !== 'fingers') return step;
    while (step >= FINGER_STEPS) step -= Math.min(this.director.plan.octave, FINGER_STEPS);
    return step;
  };

  /** The step to play next, where the player can reach it. */
  get target(): number | null {
    const target = this.guide?.target ?? null;
    return target === null ? null : this.reach(target);
  }

  update(frame: TrackingFrame, coachSpeaking: boolean): void {
    if (!this.guide) return;
    let moved = false;
    for (const e of frame.events) if ('step' in e && this.guide.hear(e.step, this.reach)) moved = true;
    if (moved) this.show();
    else this.progress(frame);
    // Advice such as "Muted" matters more than the next note.
    $('guide').style.visibility = coachSpeaking ? 'hidden' : 'visible';
  }

  show(): void {
    this.onTarget();
    const { guide } = this;
    if (!guide) return;
    let previous = guide.steps[guide.position - 1];
    const spans = guide.steps.slice(guide.position, guide.position + 6).map((step) => {
      const way = previous === undefined ? '' : step > previous ? '↑' : step < previous ? '↓' : '•';
      previous = step;
      return h('span', {}, way + noteName(this.director.plan.ladder[step]));
    });
    $('upcoming').replaceChildren(...spans);
    this.progress(null);
  }

  private progress(frame: TrackingFrame | null): void {
    const { guide, target } = this;
    if (!guide) return;
    const { position, steps } = guide;
    const fingers = this.director.hands.style === 'fingers';
    let text = `${position} of ${steps.length}`;
    if (target === null) text = 'You played the whole solo';
    else if (fingers && frame?.hands.length && !frame.hands.some((x) => x.fingers?.some((f) => f.step === target))) {
      text = target < HAND_KEYS ? 'Move to the left half' : 'Move to the right half';
    } else if (position === 0) text = fingers ? 'Bend the glowing finger' : this.director.hands.style === 'paper' ? 'Tap the glowing key' : 'Pinch on the glowing line';
    setText($('progress'), text);
  }
}
