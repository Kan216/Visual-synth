import type { Director } from '../app/director';
import { isSheet, keyBox, paperRows, Sheet, type Quad } from '../gesture/paper';
import type { Stage } from '../render/stage';
import { $, h } from './dom';

const CORNERS = ['Far left', 'Far right', 'Near right', 'Near left'];

/** Keys laid over a real sheet of paper: their names, and corners to drag onto it. */
export class PaperView {
  /** Corners as they are being dragged, or null when they are where the director has them. */
  private moving: number[] | null = null;
  private placed = '';
  private labels: HTMLElement[] = [];
  private readonly names = h('div', { 'aria-hidden': 'true' });
  private readonly corners = CORNERS.map((name, i) => this.corner(name, i));

  constructor(private readonly director: Director, private readonly stage: Stage, private readonly act: { find(): void; dragged(): void }) {
    $('paper').append(this.names, ...this.corners, h('button', { type: 'button', class: 'find', onclick: act.find }, 'Find my paper'));
  }

  private get quad(): Quad {
    return this.moving ?? this.director.hands.paper;
  }

  /** Call when the music, the style or the corners have changed. */
  rebuild(): void {
    const { plan, style } = this.director;
    this.stage.setPaper(style === 'paper' ? { quad: this.quad, count: plan.ladder.length, rows: paperRows(plan.drumming) } : null);
    this.placed = '';
    if (style !== 'paper') return;
    this.labels = plan.labels.map((text) => h('span', { class: plan.drumming ? 'word' : '' }, text));
    this.names.replaceChildren(...this.labels);
  }

  /** Runs with every screen frame. */
  place(target: number | null): void {
    if (this.director.style !== 'paper') return;
    const { clientWidth: w, clientHeight: height } = $('stage');
    const at = `${w} ${height} ${this.quad.join()}`;
    const { plan } = this.director;
    if (at !== this.placed) {
      this.placed = at;
      const sheet = new Sheet(this.quad, this.stage.aspect);
      const rows = paperRows(plan.drumming);
      this.labels.forEach((el, step) => {
        const [left, right, far, near] = keyBox(step, this.labels.length, rows);
        const [x, y] = sheet.toStage((left + right) / 2, near - (near - far) * 0.2);
        const wide = (sheet.toStage(right, near)[0] - sheet.toStage(left, near)[0]) * w;
        el.style.transform = `translate(${x * w}px, ${y * height}px) translate(-50%, -50%)`;
        el.style.fontSize = `${Math.min(24, Math.max(9, wide * (plan.drumming ? 0.2 : 0.5)))}px`;
      });
      this.corners.forEach((el, i) => (el.style.transform = `translate(${this.quad[i * 2] * w}px, ${this.quad[i * 2 + 1] * height}px) translate(-50%, -50%)`));
    }
    const down = this.stage.paperDown;
    this.labels.forEach((el, step) => {
      el.classList.toggle('on', down.has(step));
      el.toggleAttribute('data-target', step === target);
    });
  }

  private corner(name: string, i: number): HTMLElement {
    const move = (x: number, y: number) => {
      const next = [...this.quad];
      next[i * 2] = Math.min(1, Math.max(0, x));
      next[i * 2 + 1] = Math.min(1, Math.max(0, y));
      // A corner cannot be pulled through to the other side.
      if (!isSheet(next)) return;
      this.moving = next;
      this.stage.setPaper({ quad: next, count: this.labels.length, rows: paperRows(this.director.plan.drumming) });
    };
    const drop = () => {
      const quad = this.moving;
      this.moving = null;
      if (!quad) return;
      this.act.dragged();
      this.director.setHands({ paper: quad });
    };
    let grip: [number, number] | null = null;
    return h('button', {
      type: 'button',
      'aria-label': `${name} corner of the paper. Drag it, or use the arrow keys`,
      onpointerdown: (e: PointerEvent) => {
        const stage = $('stage');
        grip = [this.quad[i * 2] - e.clientX / stage.clientWidth, this.quad[i * 2 + 1] - e.clientY / stage.clientHeight];
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      },
      onpointermove: (e: PointerEvent) => {
        if (grip) move(e.clientX / $('stage').clientWidth + grip[0], e.clientY / $('stage').clientHeight + grip[1]);
      },
      onpointerup: () => { grip = null; drop(); },
      onpointercancel: () => { grip = null; drop(); },
      onkeydown: (e: KeyboardEvent) => {
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!by) return;
        e.preventDefault();
        move(this.quad[i * 2] + by[0] * 0.01, this.quad[i * 2 + 1] + by[1] * 0.005);
        drop();
      },
    });
  }
}
