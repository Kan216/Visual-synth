import type { TrackingFrame } from '../core/types';

interface Lesson {
  text: string;
  /** Called with every tracking frame until it returns true. */
  done(frame: TrackingFrame, seen: Set<string>): boolean;
}

/** Each step is finished by really doing the gesture, so nobody has to press Next. */
const LESSONS: Lesson[] = [
  { text: 'Prop up your phone and show it one hand', done: (f) => f.hands.length > 0 },
  { text: 'Open your palm to wake the sound', done: (f) => f.hands.some((h) => h.pose === 'open') },
  { text: 'Touch your thumb and finger together to play', done: (_, seen) => seen.has('noteOn') },
  {
    text: 'Keep them together and move up and down',
    done: (_, seen) => seen.has('high') && seen.has('low'),
  },
  { text: 'Close your fist for silence', done: (_, seen) => seen.has('mute') },
  { text: 'Open your palm to play again', done: (f) => f.instrument === 'active' },
];

const STORE = 'visual-synth.coached';

/** Teaches the gestures the first time, then only speaks up when something is wrong. */
export class Coach {
  private lesson = -1;
  private seen = new Set<string>();
  private from = -1;
  private finishedAt = -Infinity;
  private emptySince = 0;
  private shown = '';
  private readonly text: HTMLElement;
  private readonly steps: HTMLElement;

  constructor(private readonly root: HTMLElement) {
    this.text = root.querySelector('p')!;
    this.steps = root.querySelector('.steps')!;
    this.steps.innerHTML = '<i></i>'.repeat(LESSONS.length);
    root.querySelector('button')!.addEventListener('click', () => this.finish(false));
  }

  /** Begins a performance; teaches only people who have not been taught. */
  begin(): void {
    this.emptySince = performance.now();
    if (!recall()) this.teach();
    else {
      this.lesson = -1;
      this.say('');
    }
  }

  /** True while there is something on screen from the coach. */
  get speaking(): boolean {
    return this.shown !== '';
  }

  /** Ends the lesson, if one is running, without congratulations. */
  dismiss(): void {
    if (this.lesson >= 0) this.finish(false);
    this.finishedAt = -Infinity;
    this.say('');
  }

  teach(): void {
    this.enter(0);
  }

  update(frame: TrackingFrame): void {
    const now = performance.now();
    if (frame.hands.length) this.emptySince = now;
    if (this.lesson >= 0) {
      this.observe(frame);
      if (LESSONS[this.lesson].done(frame, this.seen)) this.enter(this.lesson + 1);
      return;
    }
    if (now - this.finishedAt < 3500) return;
    this.say(this.advice(frame, now));
  }

  private observe(frame: TrackingFrame): void {
    for (const e of frame.events) {
      this.seen.add(e.type);
      if ('step' in e) {
        if (this.from < 0) this.from = e.step;
        if (e.step > this.from) this.seen.add('high');
        if (e.step < this.from) this.seen.add('low');
      }
    }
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
    if (index >= LESSONS.length) return this.finish(true);
    this.lesson = index;
    this.seen.clear();
    this.from = -1;
    this.root.dataset.lesson = String(index);
    [...this.steps.children].forEach((el, i) => {
      el.className = i < index ? 'done' : i === index ? 'now' : '';
    });
    this.say(LESSONS[index].text);
  }

  private finish(completed: boolean): void {
    this.lesson = -1;
    delete this.root.dataset.lesson;
    this.finishedAt = completed ? performance.now() : -Infinity;
    this.say(completed ? 'That is everything. Try both hands' : '');
    remember();
  }

  private say(text: string): void {
    if (text === this.shown) return;
    this.shown = text;
    // Keep the old words in place while they fade out.
    if (text) this.text.textContent = text;
    this.root.style.opacity = text ? '1' : '0';
  }
}

function recall(): boolean {
  try {
    return localStorage.getItem(STORE) === '1';
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    localStorage.setItem(STORE, '1');
  } catch {
    // Private browsing: they will simply see the tutorial again.
  }
}
