import { load, save } from '../app/store';
import type { TrackingFrame } from '../core/types';

/** Every way of playing has its own lessons. */
export type Way = 'pinch' | 'fingers' | 'strings' | 'paper' | 'split' | 'easy' | 'chord' | 'lead';

interface Lesson {
  text: string;
  /** Called with every tracking frame until it returns true. */
  done(frame: TrackingFrame, seen: Set<string>): boolean;
}

const saw = (event: string): Lesson['done'] => (_, seen) => seen.has(event);
const FIST: Lesson = { text: 'Close your fist for silence', done: saw('mute') };
const PALM: Lesson = { text: 'Open your palm to play again', done: (f) => f.instrument === 'active' };
const OPEN: Lesson = { text: 'Open your palm to wake the sound', done: (f) => f.hands.some((h) => h.pose === 'open') };
const PINCH: Lesson = { text: 'Touch your thumb and finger together to play', done: saw('noteOn') };
const MOVE: Lesson = { text: 'Keep them together and move up and down', done: (_, seen) => seen.has('high') && seen.has('low') };
const VOLUME: Lesson = { text: 'Add your other hand, open. Move it away for louder, closer for quieter', done: (_, seen) => seen.has('volume') };
const SWIPE: Lesson = { text: 'Open your hand and sweep it sideways to change the effect', done: saw('swipe') };
const BEND: Lesson = { text: 'Every finger is a key. Bend one to play it', done: saw('noteOn') };
const OCTAVE: Lesson = { text: 'Add your other hand for the other octave', done: (f) => f.hands.length > 1 };
const STRUM: Lesson = { text: 'Sweep a hand down across the strings', done: saw('down') };
const UP: Lesson = { text: 'Now sweep it back up', done: saw('up') };
const SPLIT: Lesson = { text: 'Move one hand up and down to choose a note, and pinch with the other', done: (f, seen) => f.hands.length > 1 && seen.has('noteOn') };
const FRET: Lesson = { text: 'Hold one hand over the neck, on the left', done: (f) => !!f.guitar?.fretting };
const FRET_SWAPPED: Lesson = { ...FRET, text: 'Hold one hand over the neck, on the right' };
const CHORD: Lesson = { text: 'Move to another chord and strum it with the other hand', done: (_, seen) => seen.has('new chord') };
const PICK: Lesson = { text: 'Flick or pinch with the other hand to pick the string', done: saw('pick') };
const SLIDE: Lesson = { text: 'Pinch on the neck to press the string, then slide sideways', done: (_, seen) => seen.has('slide') };

const PULL: Lesson = { text: 'Pinch with both hands, pull apart, and let go. You have made a string', done: (f, seen) => seen.has('made') || !!f.strings?.some((s) => !s.held) };
const FLICK: Lesson = { text: 'Flick a finger through the string to play it', done: saw('pluck') };
const MORE: Lesson = { text: 'Pull out another. Longer is lower', done: (f, seen) => seen.has('made') && !!f.strings && f.strings.length > 1 };
const STRETCH: Lesson = { text: 'Pinch the end of a string and stretch it to another note', done: (_, seen) => seen.has('stretched') };

const TAP: Lesson = { text: 'Lift one finger and tap a key', done: saw('noteOn') };

/** Each step is finished by really doing the gesture, so nobody has to press Next. */
const LESSONS: Record<Way, Lesson[]> = {
  pinch: [{ text: 'Prop up your phone and show it one hand', done: (f) => f.hands.length > 0 }, OPEN, PINCH, MOVE, FIST, PALM, VOLUME],
  fingers: [
    { text: 'Hold up one hand, fingers straight', done: OPEN.done }, BEND,
    { text: 'Now bend a different finger', done: (_, seen) => seen.has('high') || seen.has('low') },
    OCTAVE, FIST, PALM,
  ],
  strings: [{ text: 'Show both hands', done: (f) => f.hands.length > 1 }, PULL, FLICK, MORE, STRETCH],
  paper: [
    { text: 'Stand the phone on a few books, facing a sheet of paper. Drag the corners onto it, then rest a hand on the paper', done: (f) => f.hands.some((x) => x.fingers?.some((k) => k.step >= 0)) },
    TAP,
    { text: 'Tap a different key. Your other fingers can stay down', done: (_, seen) => seen.has('high') || seen.has('low') },
  ],
  split: [{ text: 'Show both hands', done: (f) => f.hands.length > 1 }, SPLIT, { ...SPLIT, text: 'Again, on a different note', done: (_, seen) => seen.has('high') || seen.has('low') }],
  easy: [STRUM, UP, { text: 'Pinch to play a melody note over the chord', done: saw('noteOn') }],
  chord: [FRET, STRUM, CHORD],
  lead: [FRET, PICK, SLIDE],
};

/** Lessons for practising one gesture from the gesture guide. */
export const PRACTICE: Record<string, { way: Way; lessons: Lesson[] }> = {
  open: { way: 'pinch', lessons: [{ ...FIST, text: 'Close your fist first' }, { ...PALM, text: 'Now open your palm' }] },
  pinch: { way: 'pinch', lessons: [PINCH, { ...PINCH, text: 'Let go, and pinch again' }] },
  height: { way: 'pinch', lessons: [PINCH, MOVE] },
  fist: { way: 'pinch', lessons: [FIST, PALM] },
  volume: { way: 'pinch', lessons: [VOLUME] },
  swipe: { way: 'pinch', lessons: [SWIPE, { ...SWIPE, text: 'And once more' }] },
  fingers: { way: 'fingers', lessons: LESSONS.fingers.slice(0, 4) },
  strings: { way: 'strings', lessons: LESSONS.strings },
  paper: { way: 'paper', lessons: LESSONS.paper },
  split: { way: 'split', lessons: LESSONS.split },
  strum: { way: 'easy', lessons: [STRUM, UP] },
  chords: { way: 'chord', lessons: LESSONS.chord },
  lead: { way: 'lead', lessons: LESSONS.lead },
};

/** Teaches the gestures the first time, then only speaks up when something is wrong. */
export class Coach {
  /** Tells the rest of the screen to make room while a lesson is on. */
  onTeaching: (on: boolean) => void = () => {};
  private way: Way = 'pinch';
  private lessons: Lesson[] = [];
  private lesson = -1;
  private practising = false;
  private seen = new Set<string>();
  private from = -1;
  private quiet = [1, 0];
  private fret = -1;
  private chord = -1;
  private swapped = false;
  private finishedAt = -Infinity;
  private emptySince = 0;
  private shown = '';
  private readonly text: HTMLElement;
  private readonly steps: HTMLElement;

  constructor(private readonly root: HTMLElement) {
    this.text = root.querySelector('p')!;
    this.steps = root.querySelector('.steps')!;
    root.querySelector('button')!.addEventListener('click', () => this.finish(false));
  }

  /** Begins a performance; teaches only people who have not been taught this way of playing. */
  begin(): void {
    this.emptySince = performance.now();
    if (!load(storeOf(this.way), 0)) this.teach();
    else this.dismiss();
  }

  /** Which way of playing to talk about. */
  setWay(way: Way, swapped: boolean): void {
    this.swapped = swapped;
    if (way === this.way) return;
    this.way = way;
    this.dismiss();
  }

  /** True while there is something on screen from the coach. */
  get speaking(): boolean {
    return this.shown !== '';
  }

  /** Ends the lesson, if one is running, without congratulations. */
  dismiss(): void {
    this.end();
    this.finishedAt = -Infinity;
    this.say('');
  }

  teach(lessons = LESSONS[this.way]): void {
    this.practising = lessons !== LESSONS[this.way];
    this.lessons = lessons.map((l) => (l === FRET && this.swapped ? FRET_SWAPPED : l));
    this.steps.innerHTML = '<i></i>'.repeat(lessons.length);
    this.onTeaching(true);
    this.enter(0);
  }

  update(frame: TrackingFrame): void {
    const now = performance.now();
    if (frame.hands.length) this.emptySince = now;
    if (this.lesson >= 0) {
      this.observe(frame);
      if (this.lessons[this.lesson].done(frame, this.seen)) this.enter(this.lesson + 1);
      return;
    }
    if (now - this.finishedAt < 3500) return;
    this.say(this.advice(frame, now));
  }

  private observe(frame: TrackingFrame): void {
    for (const e of frame.events) {
      this.seen.add(e.type);
      if (e.type === 'strum') this.seen.add(e.down ? 'down' : 'up');
      if (e.type === 'string') this.seen.add(e.fresh ? 'made' : 'stretched');
      if (e.type === 'strum' && frame.guitar) {
        if (this.chord >= 0 && frame.guitar.chord !== this.chord) this.seen.add('new chord');
        this.chord = frame.guitar.chord;
      }
      if ('step' in e) {
        if (this.from < 0) this.from = e.step;
        if (e.step > this.from) this.seen.add('high');
        if (e.step < this.from) this.seen.add('low');
      }
    }
    if (frame.volume !== null) {
      this.quiet = [Math.min(this.quiet[0], frame.volume), Math.max(this.quiet[1], frame.volume)];
      if (this.quiet[1] - this.quiet[0] > 0.3) this.seen.add('volume');
    }
    const g = frame.guitar;
    if (g?.pressed) {
      if (this.fret >= 0 && g.fret !== this.fret) this.seen.add('slide');
      this.fret = g.fret;
    } else this.fret = -1;
    // From the very bottom or top note there is only one way to go; accept
    // any clear sweep of the scale.
    for (const h of frame.hands) {
      if (h.sounding && this.from >= 0 && Math.abs(h.step - this.from) >= 3) {
        this.seen.add('high').add('low');
      }
    }
  }

  private advice(frame: TrackingFrame, now: number): string {
    if (frame.instrument === 'muted') return 'Muted. Open your palm to play';
    if (!frame.hands.length) return now - this.emptySince > 2500 ? 'Bring a hand into view' : '';
    if (frame.hands.some((h) => h.size > 0.4)) return 'Move your hand back a little';
    if (frame.hands.every((h) => h.size < 0.055)) return 'Come a little closer';
    return '';
  }

  private enter(index: number): void {
    if (index >= this.lessons.length) return this.finish(true);
    this.lesson = index;
    this.seen.clear();
    this.from = -1;
    this.quiet = [1, 0];
    this.root.dataset.lesson = String(index);
    [...this.steps.children].forEach((el, i) => {
      el.className = i < index ? 'done' : i === index ? 'now' : '';
    });
    this.say(this.lessons[index].text);
  }

  private end(): void {
    if (this.lesson < 0) return;
    this.lesson = -1;
    delete this.root.dataset.lesson;
    this.onTeaching(false);
  }

  private finish(completed: boolean): void {
    this.end();
    this.finishedAt = completed ? performance.now() : -Infinity;
    this.say(completed ? (this.practising ? 'You have got it' : 'That is everything. Play away') : '');
    if (!this.practising) save(storeOf(this.way), 1);
  }

  private say(text: string): void {
    if (text === this.shown) return;
    this.shown = text;
    // Keep the old words in place while they fade out.
    if (text) this.text.textContent = text;
    this.root.style.opacity = text ? '1' : '0';
  }
}

/** Pinch keeps the name it had before there were others. */
const storeOf = (way: Way) => (way === 'pinch' ? 'coached' : `coached.${way}`);
