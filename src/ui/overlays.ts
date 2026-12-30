import type { Director } from '../app/director';
import { AIR } from '../gesture/airStrings';
import type { TrackingFrame } from '../core/types';
import { FINGER_STEPS } from '../gesture/performer';
import { NECK, padAt, side, stringY } from '../gesture/neck';
import { TUNING } from '../music/fretboard';
import { noteName, stepY } from '../music/scale';
import type { Stage } from '../render/stage';
import { $, h, setText } from './dom';

/** Words on the stage: note names beside the ladder, on fingertips and on the neck. */
export class Overlays {
  private labels: HTMLElement[] = [];
  private shownLadder = '';
  private shownNeck = '';
  private placedAt = '';
  private neckLabels: HTMLElement[] = [];
  private readonly spot = h('span', { class: 'spot' });
  private readonly names = Array.from({ length: AIR.most }, () => {
    const el = h('span', { class: 'air' });
    $('keys').append(el);
    return el;
  });
  private readonly keys = Array.from({ length: FINGER_STEPS }, () => {
    const el = h('span');
    $('keys').append(el);
    return { el, text: '', className: '' };
  });

  constructor(private readonly director: Director, private readonly stage: Stage) {}

  /** Call when the music or the way of playing has changed. */
  rebuild(): void {
    const { plan, guitarMode, hands } = this.director;
    if (plan.labels.join() !== this.shownLadder) {
      this.shownLadder = plan.labels.join();
      this.placedAt = '';
      this.labels = plan.labels.map((text) => h('span', {}, text));
      $('notes').replaceChildren(...this.labels);
    }
    const neck = guitarMode && { mode: guitarMode, chords: guitarMode === 'lead' ? 0 : plan.guitarChords.length, swapped: hands.swapped };
    this.stage.setNeck(neck);
    const now = JSON.stringify([neck, plan.guitarChords.map((c) => c.name)]);
    if (now === this.shownNeck) return;
    this.shownNeck = now;
    const at = (el: HTMLElement, x: number, y: number) => {
      el.style.left = `${side(x, hands.swapped) * 100}%`;
      el.style.top = `${y * 100}%`;
      return el;
    };
    this.neckLabels = [];
    if (neck && guitarMode !== 'lead') {
      this.neckLabels = plan.guitarChords.map((c, i) => {
        const p = padAt(i, plan.guitarChords.length);
        return at(h('span', {}, c.name), p.x, p.y);
      });
    }
    const strings = guitarMode === 'lead' ? TUNING.map((n, s) => at(h('span', { class: 'string' }, noteName(n)), NECK.left - 0.035, stringY(s))) : [];
    $('neck').replaceChildren(...this.neckLabels, ...strings, ...(guitarMode === 'lead' ? [this.spot] : []));
  }

  /** Takes in a tracking result. */
  show(frame: TrackingFrame, target: number | null): void {
    this.labels.forEach((el, step) => {
      const hand = frame.hands.find((x) => x.step === step && x.sounding) ?? frame.hands.find((x) => x.step === step);
      const next = hand ? (hand.sounding ? 'on' : 'near') : '';
      if (el.className !== next) el.className = next;
      el.toggleAttribute('data-target', step === target);
    });
    const g = frame.guitar;
    const chord = this.chordShown(frame);
    this.stage.chordOn = chord;
    this.neckLabels.forEach((el, i) => el.classList.toggle('on', i === chord));
    if (g?.mode === 'lead') {
      this.spot.style.opacity = g.fretting ? '1' : '0';
      setText(this.spot, noteName(TUNING[g.string] + g.fret) + (g.bend > 0.3 ? ' ↑' : ''));
      this.spot.style.left = `${side(NECK.left + ((g.fret + 0.5) / 13) * (NECK.right - NECK.left), g.swapped) * 100}%`;
      this.spot.style.top = `${stringY(g.string) * 100}%`;
      this.spot.classList.toggle('on', g.pressed);
    }
  }

  /** The chord under the hand, or in easy mode the one the song is on. */
  private chordShown(frame: TrackingFrame): number {
    const g = frame.guitar;
    if (!g) return -1;
    if (g.chord >= 0) return g.chord;
    const { plan, chordAt } = this.director;
    const name = plan.progression[chordAt % plan.progression.length]?.name;
    return plan.guitarChords.findIndex((c) => c.name === name);
  }

  /** Runs with every screen frame, so words stick to what they name. */
  place(target: number | null): void {
    const { plan, style } = this.director;
    const { top, bottom } = this.stage.range;
    const at = `${top.toFixed(3)} ${bottom.toFixed(3)}`;
    if (at !== this.placedAt) {
      this.placedAt = at;
      this.labels.forEach((el, step) => (el.style.top = `${stepY(step, this.labels.length, this.stage.range) * 100}%`));
    }
    const shown = style === 'fingers' ? this.stage.keys() : [];
    const { clientWidth: w, clientHeight: height } = $('stage');
    const threads = style === 'strings' ? this.stage.threadLabels() : [];
    this.names.forEach((el, id) => {
      const s = threads.find((x) => x.id === id);
      el.style.opacity = String(s?.bright ?? 0);
      if (!s) return;
      setText(el, this.director.stringName(s.step));
      el.style.transform = `translate(${s.x * w}px, ${s.y * height}px) translate(-50%, -140%) scale(${0.8 + s.bright * 0.35})`;
    });
    this.keys.forEach((key, i) => {
      const k = shown[i];
      const visible = k && k.step < plan.labels.length ? k.presence : 0;
      key.el.style.opacity = String(visible);
      if (!visible) return;
      key.el.style.transform = `translate(${k.x * w}px, ${k.y * height}px) translate(-50%, -190%)`;
      const text = plan.labels[k.step];
      const name = `${k.down ? 'on' : target === k.step ? 'next' : ''}${plan.drumming ? ' word' : ''}`;
      if (text !== key.text) key.el.textContent = key.text = text;
      if (name !== key.className) key.el.className = key.className = name;
    });
  }
}
