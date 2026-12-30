import type { Family } from '../audio/patches';
import type { GuitarView, HandView, Range, StageEvent, StringView, TrackingFrame } from '../core/types';
import { ahead } from './ahead';
import { keyBox, Sheet, type Quad } from '../gesture/paper';
import { fretX, NECK, padAt, side, stringY, STRINGS } from '../gesture/neck';
import { FULL_RANGE, stepY } from '../music/scale';
import { program, stream, target, texture } from './gl';
import * as S from './shaders';

type RGB = [number, number, number];

/** Four colours per instrument, from low notes to high. */
const PALETTES: Record<Family, RGB[]> = {
  lead: [[0.16, 0.38, 1.0], [0.1, 0.85, 1.0], [0.55, 0.28, 1.0], [1.0, 0.2, 0.7]],
  keys: [[0.5, 0.25, 1.0], [0.2, 0.45, 1.0], [0.1, 0.85, 1.0], [0.65, 0.9, 1.0]],
  pad: [[0.3, 0.2, 1.0], [0.6, 0.3, 1.0], [0.95, 0.3, 0.9], [1.0, 0.55, 0.85]],
  bass: [[0.1, 0.2, 1.0], [0.35, 0.15, 1.0], [0.75, 0.15, 1.0], [1.0, 0.15, 0.6]],
  drums: [[1.0, 0.15, 0.6], [0.7, 0.3, 1.0], [0.2, 0.5, 1.0], [0.2, 0.95, 1.0]],
  pluck: [[0.1, 0.7, 1.0], [0.3, 1.0, 0.95], [0.45, 0.5, 1.0], [0.85, 0.35, 1.0]],
  bell: [[0.3, 0.55, 1.0], [0.5, 0.85, 1.0], [0.75, 0.75, 1.0], [0.95, 0.7, 1.0]],
  air: [[0.15, 0.3, 0.9], [0.3, 0.55, 1.0], [0.55, 0.5, 1.0], [0.75, 0.6, 1.0]],
  guitar: [[1.0, 0.2, 0.65], [0.75, 0.3, 1.0], [0.3, 0.45, 1.0], [0.1, 0.9, 1.0]],
};

/** Air strings, low to high. Further apart than the others, to tell strings from one another. */
const THREADS: RGB[] = [[0.1, 0.7, 1.0], [0.5, 0.35, 1.0], [1.0, 0.25, 0.75], [1.0, 0.72, 0.25]];

/** Colour of a note, from 0 (lowest) to 1 (highest). */
function pitchColour(palette: RGB[], k: number): RGB {
  const x = Math.min(0.9999, Math.max(0, k)) * (palette.length - 1);
  const i = Math.floor(x);
  return palette[i].map((v, c) => v + (palette[i + 1][c] - v) * (x - i)) as RGB;
}

const mixed = (a: RGB, b: RGB, k: number): RGB => a.map((v, i) => v + (b[i] - v) * k) as RGB;

const BONES = [
  [0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17],
];
const FINGERTIPS = [4, 8, 12, 16, 20];
const MAX_PARTICLES = 600;

interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; c: RGB }
interface Pulse { x: number; y: number; age: number; strength: number; c: RGB }
/** An air string as drawn: eased ends, and how it is shaking. */
interface Thread {
  view: StringView;
  ends: number[];
  shake: number;
  at: number;
  /** Where along it the finger struck, from 0 to 1. */
  struck: number;
  /** Fades in when made and out when put away. */
  presence: number;
  gone: boolean;
  c: RGB;
}
interface Actor {
  hand: HandView;
  /** How fast each point moves, per second, and when it was seen there. */
  speed: number[];
  seenAt: number;
  /** Where they are drawn: carried on from where they were seen to where they should be now. */
  points: number[];
  trail: number[];
  presence: number;
  glow: number;
  c: RGB;
}

/**
 * Draws the performance. It only ever reads tracking results and the audio
 * waveform, so a slow frame here can never delay a note.
 */
export class Stage {
  private readonly gl: WebGL2RenderingContext;
  private parts!: ReturnType<Stage['build']>;
  private actors = new Map<number, Actor>();
  private particles: Particle[] = [];
  private pulses: Pulse[] = [];
  private video: HTMLVideoElement | null = null;
  private videoTime = -1;
  private presence = 0;
  private muted = 0;
  private mutedTarget = 0;
  private level = 0;
  private then = 0;
  private target: number | null = null;
  /** Fingers are keys, or strings hang in the air, so the ladder of lines is put away. */
  noLadder = false;
  private paper: { quad: Quad; count: number; rows: number } | null = null;
  private readonly keyGlow: number[] = [];
  /** Keys on the paper that are down now. */
  readonly paperDown = new Set<number>();
  private threads = new Map<number, Thread>();
  private airborne = false;
  /** Chords shown on the guitar's neck, or null when no guitar is worn. */
  private neck: { mode: GuitarView['mode']; chords: number; swapped: boolean } | null = null;
  private guitar: GuitarView | null = null;
  private neckShown = 0;
  /** How hard each string is shaking, and when it was hit. */
  private readonly strings = Array.from({ length: STRINGS }, () => ({ shake: 0, at: 0 }));
  private readonly padGlow = new Array<number>(9).fill(0);
  private steps = 11;
  private palette: RGB[] = PALETTES.lead.map((c) => [...c]);
  private paletteTarget = PALETTES.lead;
  /** Where the ladder is now, easing towards what suits the player. */
  readonly range: Range = { ...FULL_RANGE };
  private rangeTarget: Range = FULL_RANGE;
  private pulseOfBeat = 0;
  /** The distance between two hands is setting the volume. */
  private volume: number | null = null;
  private flip = 0;
  private slow = 0;
  /** Glows need no finer grid than this, and tracking may be sharing the GPU. */
  private ratio = Math.min(devicePixelRatio || 1, 1.5);
  private lost = false;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Smoothed drawing rate, for the diagnostics readout. */
  fps = 60;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This device cannot draw the visuals (WebGL 2 is missing)');
    this.gl = gl;
    this.fit();
    this.parts = this.build();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.parts = this.build();
      this.videoTime = -1;
      this.lost = false;
    });
  }

  get aspect(): number {
    return this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
  }

  resize(): void {
    this.fit();
    if (!this.lost) this.parts.resize();
  }

  setVideo(video: HTMLVideoElement | null): void {
    this.video = video;
    this.videoTime = -1;
    if (!video) {
      this.actors.clear();
      this.threads.clear();
      this.mutedTarget = 0;
    }
  }

  /** How many notes are under the hands, and whose colours to wear. */
  setInstrument(steps: number, family: Family): void {
    this.steps = steps;
    this.paletteTarget = PALETTES[family];
  }

  /** Puts on a guitar, or takes it off. */
  setNeck(neck: Stage['neck']): void {
    this.neck = neck;
    if (!neck) this.guitar = null;
  }

  /** Lays keys on a sheet of paper, or takes them off. */
  setPaper(paper: Stage['paper']): void {
    this.paper = paper;
    if (!paper) this.paperDown.clear();
  }

  /** Called on every beat of the clock. */
  beat(strong: boolean): void {
    this.pulseOfBeat = Math.max(this.pulseOfBeat, (strong ? 1 : 0.55) * (this.calm ? 0.35 : 1));
  }

  /** Points out one step of the ladder as the next to play, or none. */
  setTarget(step: number | null): void {
    this.target = step;
  }

  /** In finger style, where each key is on screen right now, for its label. */
  keys(): { x: number; y: number; step: number; down: boolean; presence: number }[] {
    return [...this.actors.values()].flatMap((a) =>
      (a.hand.fingers ?? []).map((f, i) => {
        const [x, y] = tipOf(a, i);
        return { x, y, step: f.step, down: f.down, presence: a.presence };
      }),
    );
  }

  /** Where each air string's name goes, beside its middle. */
  threadLabels(): { id: number; x: number; y: number; step: number; bright: number }[] {
    const taken: [number, number][] = [];
    return [...this.threads.values()].map((s) => {
      const [ax, ay, bx, by] = s.ends;
      // Where strings cross, their names step aside for one another.
      const spots = [0.5, 0.25, 0.75].map((u): [number, number] => [ax + (bx - ax) * u, ay + (by - ay) * u]);
      const [x, y] = spots.find((p) => taken.every((q) => Math.hypot((p[0] - q[0]) * this.aspect, p[1] - q[1]) > 0.06)) ?? spots[0];
      taken.push([x, y]);
      const ring = s.shake * Math.exp((s.at - this.then) / 700);
      return { id: s.view.id, x, y, step: s.view.step, bright: s.gone ? 0 : s.presence * Math.min(1, 0.75 + ring + (s.view.held ? 0.5 : 0)) };
    });
  }

  private showThreads(views: StringView[] | null): void {
    this.airborne = views !== null;
    const here = new Set(views?.map((v) => v.id));
    for (const v of views ?? []) {
      const s = this.threads.get(v.id);
      const ends = [v.ax, v.ay, v.bx, v.by];
      // A new string may take the number of one still fading out.
      if (s && !s.gone) s.view = v;
      else this.threads.set(v.id, { view: v, ends, shake: 0, at: 0, struck: 0.5, presence: 0, gone: false, c: this.threadColour(v.step) });
    }
    for (const [id, s] of this.threads) if (!here.has(id)) s.gone = true;
  }

  /** Takes in a tracking result. */
  show(frame: TrackingFrame): void {
    this.showThreads(frame.strings);
    this.mutedTarget = frame.instrument === 'muted' ? 1 : 0;
    this.rangeTarget = frame.range;
    this.guitar = frame.guitar;
    this.volume = frame.volume;
    const seen = new Set<number>();
    for (const hand of frame.hands) {
      seen.add(hand.id);
      const actor = this.actors.get(hand.id);
      if (actor) {
        const dt = (frame.capturedAt - actor.seenAt) / 1000;
        // After a gap, how it got here says nothing about where it goes.
        actor.speed = hand.visible && dt > 0 && dt < 0.25
          ? hand.points.map((p, i) => (p - actor.hand.points[i]) / dt)
          : hand.points.map(() => 0);
        actor.seenAt = frame.capturedAt;
        actor.hand = hand;
      } else {
        this.actors.set(hand.id, {
          hand,
          speed: hand.points.map(() => 0),
          seenAt: frame.capturedAt,
          points: [...hand.points],
          trail: [...hand.points],
          presence: 0,
          glow: 0,
          c: this.colour(hand.step),
        });
      }
    }
    for (const [id, a] of this.actors) if (!seen.has(id)) a.hand = { ...a.hand, visible: false, sounding: false };
    for (const [id, a] of this.actors) if (!seen.has(id) && a.presence < 0.02) this.actors.delete(id);
    this.paperDown.clear();
    if (this.paper) for (const hand of frame.hands) for (const f of hand.fingers ?? []) if (f.down) this.paperDown.add(f.step);
    for (const e of frame.events) this.react(e);
  }

  private react(e: StageEvent): void {
    if (e.type === 'swipe') {
      for (let i = 0; i < 5; i++) {
        this.burst(e.x - e.direction * i * 0.12, e.y, 12, this.palette[i % 4], 0.35, e.direction);
      }
      this.pulse(e.x, e.y, 0.5, this.palette[1]);
    } else if (e.type === 'strum') {
      // Energy runs from the strumming hand along the neck.
      const c = this.palette[e.down ? 1 : 2];
      this.pulse(e.x, e.y, 0.35 + e.velocity * 0.5, c);
      this.burst(e.x, e.y, 16 + e.velocity * 30, c, 0.5, 0, e.down ? 1 : -1);
      this.strings.forEach((s, i) => {
        s.shake = 0.35 + e.velocity * 0.65;
        s.at = this.then + (e.down ? i : STRINGS - 1 - i) * 12;
      });
    } else if (e.type === 'pick') {
      const string = Math.min(STRINGS - 1, Math.max(0, e.string));
      this.strings[string] = { shake: 0.4 + e.velocity * 0.6, at: this.then };
      const c = this.stringColour(string);
      this.pulse(e.x, e.y, 0.3 + e.velocity * 0.3, c);
      this.burst(side(NECK.right, this.neck?.swapped ?? false), stringY(string), 18, c, 0.35);
    } else if (e.type === 'pluck' || e.type === 'string') {
      const c = this.threadColour(e.step);
      const s = this.threads.get(e.string);
      if (s) {
        s.shake = (e.type === 'pluck' ? 0.35 : 0.2) + e.velocity * 0.65;
        s.at = this.then;
        const [ax, ay, bx, by] = s.ends;
        const l = ((bx - ax) * this.aspect) ** 2 + (by - ay) ** 2 || 1;
        s.struck = Math.min(0.92, Math.max(0.08, ((e.x - ax) * (bx - ax) * this.aspect ** 2 + (e.y - ay) * (by - ay)) / l));
      }
      this.pulse(e.x, e.y, 0.12 + e.velocity * 0.3, c);
      this.burst(e.x, e.y, 14 + e.velocity * 34, mixed(c, [1, 1, 1], 0.45), 0.28 + e.velocity * 0.3);
    } else if (e.type === 'stringGone') {
      this.burst(e.x, e.y, 40, this.threadColour(e.step), 0.35);
    } else if (!('step' in e)) {
      this.pulse(e.x, e.y, 0.85, e.type === 'mute' ? [0.7, 0.75, 0.9] : this.palette[1]);
    } else {
      const c = this.colour(e.step);
      const strong = e.type === 'noteOn';
      // Chords land close together, and their waves add up.
      const share = this.noLadder ? 0.3 : 1;
      this.pulse(e.x, e.y, (strong ? 0.5 + e.velocity * 0.6 : 0.35) * share, c);
      this.burst(e.x, e.y, strong ? 30 + e.velocity * 40 : 12, c, strong ? 0.5 : 0.3);
    }
  }

  private pulse(x: number, y: number, strength: number, c: RGB): void {
    this.pulses.push({ x, y, age: 0, strength, c });
    if (this.pulses.length > S.PULSES) this.pulses.shift();
  }

  /** `push` and `drop` send the sparks sideways or downwards. */
  private burst(x: number, y: number, count: number, c: RGB, speed: number, push = 0, drop = 0): void {
    if (this.calm) count *= 0.25;
    for (let i = 0; i < count && this.particles.length < MAX_PARTICLES; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.15 + Math.random() ** 2);
      this.particles.push({
        x, y,
        vx: Math.cos(a) * v + push * speed * (0.5 + Math.random()), vy: Math.sin(a) * v + drop * speed * (0.5 + Math.random()),
        age: 0,
        life: 0.5 + Math.random() * 0.9,
        size: 0.006 + Math.random() ** 3 * 0.022,
        c,
      });
    }
  }

  draw(now: number, wave: Float32Array | null): void {
    const elapsed = now - this.then;
    this.then = now;
    if (this.lost || elapsed <= 0) return;
    const dt = Math.min(elapsed / 1000, 0.05);
    if (elapsed < 500) {
      this.fps += (1000 / elapsed - this.fps) * 0.05;
      this.adapt(elapsed);
    }
    const { gl, parts: p } = this;
    const aspect = this.aspect;
    const time = (now / 1000) % 3600;

    let peak = 0;
    if (wave) for (const v of wave) peak = Math.max(peak, Math.abs(v));
    const loud = Math.min(1, peak * 1.6);
    this.level += (loud - this.level) * (loud > this.level ? 0.5 : 0.08);
    this.muted += (this.mutedTarget - this.muted) * (1 - Math.exp(-dt * 9));
    this.presence += ((this.video ? 1 : 0) - this.presence) * (1 - Math.exp(-dt * 3));
    this.pulseOfBeat *= Math.exp(-dt * 5);
    const slow = 1 - Math.exp(-dt * 4);
    this.palette.forEach((c, i) => c.forEach((v, k) => (c[k] = v + (this.paletteTarget[i][k] - v) * slow)));
    this.range.top += (this.rangeTarget.top - this.range.top) * slow;
    this.range.bottom += (this.rangeTarget.bottom - this.range.bottom) * slow;
    this.neckShown += ((this.neck && this.video ? 1 : 0) - this.neckShown) * (1 - Math.exp(-dt * 6));
    this.advance(dt, aspect);
    this.advanceThreads(dt);

    // Trails, on a small texture: soft by nature, and cheap.
    const from = p.trails[this.flip];
    const to = p.trails[(this.flip ^= 1)];
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, p.tw, p.th);
    gl.useProgram(p.trail.handle);
    this.bind(p.trail.at('last'), 0, from.tex);
    gl.uniform1f(p.trail.at('time'), time);
    gl.uniform1f(p.trail.at('aspect'), aspect);
    gl.uniform1f(p.trail.at('dt'), dt);
    gl.bindVertexArray(p.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    p.lines.clear();
    for (const a of this.actors.values()) {
      for (const f of FINGERTIPS) {
        const lead = f <= 8;
        const bright = a.presence * (lead ? 0.3 + a.glow * 0.5 : 0.12);
        this.segment(a.trail[f * 2], a.trail[f * 2 + 1], a.points[f * 2], a.points[f * 2 + 1],
          lead ? 0.02 : 0.012, a.c, bright, aspect);
      }
      a.trail = [...a.points];
    }
    this.drawLines();

    // The room, the camera and the note ladder.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    this.drawBackdrop(time, aspect, to.tex);

    // Light on top.
    gl.enable(gl.BLEND);
    for (const a of this.actors.values()) this.drawOrb(a, time, aspect);
    p.lines.clear();
    p.dots.clear();
    this.drawWave(wave, time, aspect);
    if (this.neckShown > 0.01) this.drawNeck(time, aspect);
    this.drawPaper(dt, time, aspect);
    this.drawThreads(time, aspect);
    if (this.volume !== null) this.drawDistance(this.volume, time, aspect);
    for (const a of this.actors.values()) this.drawHand(a, wave, aspect);
    this.drawTarget(time, aspect);
    for (const q of this.particles) {
      const k = 1 - q.age / q.life;
      p.dots.push(q.x, q.y, q.size * (0.5 + k * 0.5), ...q.c, k * k);
    }
    this.drawLines();
    gl.useProgram(p.dot.handle);
    gl.uniform1f(p.dot.at('pixels'), this.canvas.height);
    p.dots.draw(gl.POINTS);
  }

  private advance(dt: number, aspect: number): void {
    const ease = 1 - Math.exp(-dt / 0.022);
    const follow = 1 - Math.exp(-dt / 0.012);
    const clock = performance.timeOrigin + performance.now();
    for (const a of this.actors.values()) {
      const h = a.hand;
      for (let i = 0; i < a.points.length; i++) a.points[i] += (ahead(h.points[i], a.speed[i], (clock - a.seenAt) / 1000) - a.points[i]) * follow;
      a.presence += ((h.visible ? 1 : 0) - a.presence) * (1 - Math.exp(-dt * 10));
      a.glow += ((h.sounding ? 1 : 0) - a.glow) * (1 - Math.exp(-dt * 14));
      const c = this.colour(h.step);
      for (let i = 0; i < 3; i++) a.c[i] += (c[i] - a.c[i]) * ease * 0.6;
      if (h.sounding && !this.calm && Math.random() < dt * 40) {
        const speed = 0.18 + this.level * 0.25;
        if (h.fingers) {
          h.fingers.forEach((f, i) => f.down && this.burst(...tipOf(a, i), 1, this.colour(f.step), speed));
        } else this.burst(tipX(a), tipY(a), 1, [...a.c], speed);
      }
    }
    const drag = Math.exp(-dt * 2.4);
    this.particles = this.particles.filter((q) => {
      q.age += dt;
      q.vx *= drag;
      q.vy = q.vy * drag - dt * 0.035;
      q.x += (q.vx * dt) / aspect;
      q.y += q.vy * dt;
      return q.age < q.life;
    });
    for (const u of this.pulses) u.age += dt;
    this.pulses = this.pulses.filter((u) => u.age < 2);
  }

  /** Keys of light, lying on the sheet as the camera sees it. */
  private drawPaper(dt: number, time: number, aspect: number): void {
    const { paper } = this;
    if (!paper || !this.video) return;
    const { count, rows } = paper;
    const sheet = new Sheet(paper.quad, aspect);
    const line = (u0: number, v0: number, u1: number, v1: number, w: number, c: RGB, a: number) =>
      this.segment(...sheet.toStage(u0, v0), ...sheet.toStage(u1, v1), w, c, a, aspect);
    for (let step = 0; step < count; step++) {
      const [left, right, far, near] = keyBox(step, count, rows);
      const down = this.paperDown.has(step);
      const wanted = step === this.target ? 0.45 + 0.25 * Math.sin(time * 6) : 0;
      const glow = this.keyGlow[step] ?? 0;
      this.keyGlow[step] = glow + ((down ? 1 : 0) - glow) * (1 - Math.exp(-dt * (down ? 40 : 7)));
      const c = this.colour(step);
      const shine = 0.06 + wanted + this.keyGlow[step] * 0.75;
      const spots = [[left, far], [right, far], [right, near], [left, near]].map(([u, v]) => sheet.toStage(u, v));
      for (const i of [0, 1, 2, 0, 2, 3]) this.parts.lines.push(spots[i][0], spots[i][1], 0, ...c, shine * 0.55);
      const edge = 0.35 + wanted + this.keyGlow[step] * 0.6;
      line(left, far, left, near, 0.003, c, edge);
      line(right, far, right, near, 0.003, c, edge);
      line(left, near, right, near, 0.004, c, edge);
      line(left, far, right, far, 0.003, c, edge);
    }
  }

  private advanceThreads(dt: number): void {
    const ease = 1 - Math.exp(-dt / 0.022);
    for (const [id, s] of this.threads) {
      const to = [s.view.ax, s.view.ay, s.view.bx, s.view.by];
      s.ends.forEach((v, i) => (s.ends[i] = v + (to[i] - v) * ease));
      s.presence += ((s.gone ? 0 : 1) - s.presence) * (1 - Math.exp(-dt * (s.gone ? 12 : 9)));
      const c = this.threadColour(s.view.step);
      c.forEach((v, i) => (s.c[i] += (v - s.c[i]) * ease * 0.5));
      if (s.gone && s.presence < 0.02) this.threads.delete(id);
    }
  }

  /**
   * Strings of light in the air. A pluck pulls them into a corner where the
   * finger was, which then runs back and forth as on a real string.
   */
  private drawThreads(time: number, aspect: number): void {
    const n = 40;
    for (const s of this.threads.values()) {
      const [ax, ay, bx, by] = s.ends;
      const dx = (bx - ax) * aspect;
      const dy = by - ay;
      const l = Math.hypot(dx, dy) || 1e-6;
      const [nx, ny] = [-dy / l / aspect, dx / l];
      const age = Math.max(0, (this.then - s.at) / 1000);
      const swing = s.shake * Math.exp(-age * 2.1);
      const held = s.view.held;
      const show = s.presence * (1 - this.muted * 0.6);
      const size = Math.min(0.028, l * 0.09) * swing * (this.calm ? 0.35 : 1);
      const shape = (u: number, turn: number) => {
        let y = 0;
        for (let k = 1; k <= 5; k++) {
          y += (Math.sin(k * Math.PI * s.struck) / (k * k)) * Math.sin(k * Math.PI * u) * Math.cos(k * (age * 58 + turn)) * Math.exp(-age * (k - 1) * 1.4);
        }
        return y * size;
      };
      // Pulled tight between two hands, it hums a little.
      const hum = held ? 0.0016 : 0.0007;
      const line = (turn: number) => Array.from({ length: n + 1 }, (_, i) => {
        const u = i / n;
        const off = shape(u, turn) + Math.sin(u * Math.PI) * Math.sin(u * 9 + time * 21 + s.view.id) * hum;
        return [ax + (bx - ax) * u + nx * off, ay + dy * u + ny * off];
      });
      const white = mixed(s.c, [1, 1, 1], 0.3);
      if (swing > 0.03) for (const turn of [0.9, 1.9, 2.8]) this.path(line(turn), 0.003, s.c, () => show * Math.min(0.7, swing), aspect);
      const main = line(0);
      this.path(main, 0.016 + swing * 0.008, s.c, () => show * (0.42 + swing * 0.4 + (held ? 0.2 : 0)), aspect);
      this.path(main, 0.0052, white, () => show * (0.8 + swing * 0.2), aspect);
      // A peg at each end, to be taken hold of.
      for (const [x, y] of [[ax, ay], [bx, by]]) {
        const peg = 0.011;
        this.segment(x - nx * peg, y - ny * peg, x + nx * peg, y + ny * peg, 0.005, white, show * 0.9, aspect);
        this.parts.dots.push(x, y, held ? 0.034 : 0.024, ...s.c, show);
      }
    }
  }

  private drawBackdrop(time: number, aspect: number, trail: WebGLTexture): void {
    const { gl, video } = this;
    const { backdrop: b, camera, empty } = this.parts;
    gl.useProgram(b.handle);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, camera);
    if (video && video.readyState >= 2 && video.currentTime !== this.videoTime) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      this.videoTime = video.currentTime;
    }
    gl.uniform1i(b.at('video'), 1);
    this.bind(b.at('trail'), 0, trail);
    gl.uniform1f(b.at('time'), time);
    gl.uniform1f(b.at('aspect'), aspect);
    gl.uniform1f(b.at('videoAspect'), video?.videoWidth ? video.videoWidth / video.videoHeight : 0.75);
    gl.uniform1f(b.at('presence'), this.videoTime >= 0 ? this.presence : 0);
    gl.uniform1f(b.at('level'), this.level);
    gl.uniform1f(b.at('muted'), this.muted);
    gl.uniform1f(b.at('ladder'), video && !this.noLadder && !this.neck ? this.steps : 0);
    gl.uniform1f(b.at('top'), this.range.top);
    gl.uniform1f(b.at('bottom'), this.range.bottom);
    gl.uniform1f(b.at('beat'), this.pulseOfBeat);
    // Deep versions of the instrument's own colours.
    const deep = (c: RGB) => c.map((v) => v * v * 0.6 + 0.02);
    gl.uniform3fv(b.at('room[0]'), [this.palette[0], this.palette[2], this.palette[3]].flatMap(deep));
    const pulses = new Float32Array(S.PULSES * 4);
    const tints = new Float32Array(S.PULSES * 3);
    this.pulses.forEach((u, i) => {
      pulses.set([u.x, u.y, u.age, this.calm ? u.strength * 0.4 : u.strength], i * 4);
      tints.set(u.c, i * 3);
    });
    gl.uniform4fv(b.at('pulses[0]'), pulses);
    gl.uniform3fv(b.at('tints[0]'), tints);
    const lanes = new Float32Array(12);
    const laneTints = new Float32Array(9);
    [...this.actors.values()].slice(0, 2).forEach((a, i) => {
      const glow = a.presence * (0.22 + a.glow * 0.9) * (1 - this.muted);
      lanes.set([a.hand.step, glow, tipX(a), 0], i * 4);
      laneTints.set(a.c, i * 3);
    });
    if (this.target !== null && !this.noLadder) {
      lanes.set([this.target, 0.55 + 0.25 * Math.sin(time * 6), 0.5, 1], 8);
      laneTints.set(this.colour(this.target), 6);
    }
    gl.uniform4fv(b.at('lanes[0]'), lanes);
    gl.uniform3fv(b.at('laneTints[0]'), laneTints);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawOrb(a: Actor, time: number, aspect: number): void {
    const { gl } = this;
    const { orb, empty } = this.parts;
    const pose = a.hand.pose;
    // Fingers that are keys must stay easy to see.
    const lit = this.paper ? 0 : a.hand.fingers || this.neck || this.airborne ? 0.25 : pose === 'open' ? 0.85 : pose === 'pinch' ? 0.6 : pose === 'fist' ? 0 : 0.4;
    const power = a.presence * lit * (1 - this.muted * 0.85);
    if (power < 0.01) return;
    let x = 0, y = 0;
    for (const i of [0, 5, 9, 13, 17]) {
      x += a.points[i * 2] / 5;
      y += a.points[i * 2 + 1] / 5;
    }
    gl.useProgram(orb.handle);
    gl.uniform2f(orb.at('centre'), x, y);
    gl.uniform1f(orb.at('radius'), a.hand.size * 1.75);
    gl.uniform1f(orb.at('aspect'), aspect);
    gl.uniform1f(orb.at('time'), time);
    gl.uniform1f(orb.at('power'), power);
    gl.uniform1f(orb.at('level'), this.level * a.glow);
    gl.uniform1f(orb.at('closeness'), a.hand.closeness);
    gl.uniform3fv(orb.at('tint'), a.c);
    gl.uniform3fv(orb.at('tint2'), this.palette[2]);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawHand(a: Actor, wave: Float32Array | null, aspect: number): void {
    const { dots } = this.parts;
    const p = a.points;
    const dim = a.presence * (1 - this.muted * 0.55);
    const width = Math.min(0.011, 0.004 + a.hand.size * 0.03);
    for (const chain of BONES) {
      for (let i = 1; i < chain.length; i++) {
        const [m, n] = [chain[i - 1] * 2, chain[i] * 2];
        this.segment(p[m], p[m + 1], p[n], p[n + 1], width, a.c, dim * 0.55, aspect);
      }
    }
    if (a.hand.fingers) return this.drawKeys(a, wave, dim, aspect);
    for (const f of FINGERTIPS) {
      const lead = f <= 8;
      const size = a.hand.size * (lead ? 0.2 + a.hand.closeness * 0.1 : 0.13);
      dots.push(p[f * 2], p[f * 2 + 1], size, ...a.c, dim * (lead ? 1 : 0.6));
    }
    // A thread between thumb and index that tightens as they close, then
    // becomes a ring made of the sound itself.
    if (!a.hand.sounding) {
      this.segment(p[8], p[9], p[16], p[17], width * 1.2, a.c, dim * a.hand.closeness * 0.8, aspect);
    }
    if (a.glow > 0.02 && wave) {
      this.ring(tipX(a), tipY(a), a.hand.size * 0.42, wave, a.c, a.glow * dim * 0.9, aspect);
    }
  }

  /** Each fingertip is a key in its note's colour. Pressing it rings. */
  private drawKeys(a: Actor, wave: Float32Array | null, dim: number, aspect: number): void {
    a.hand.fingers!.forEach((f, i) => {
      const [x, y] = tipOf(a, i);
      if (this.paper) return this.parts.dots.push(x, y, a.hand.size * (f.down ? 0.3 : 0.16), ...this.colour(f.step), dim * (f.step < 0 ? 0.35 : 1));
      const c = this.colour(f.step);
      const wanted = f.step === this.target;
      const beat = wanted ? 0.5 + 0.5 * Math.sin(this.then / 160) : 0;
      this.parts.dots.push(x, y, a.hand.size * (0.17 + f.depth * 0.12 + beat * 0.12), ...c, dim);
      const still = a.hand.size * (wanted ? 0.27 + beat * 0.05 : 0.2);
      if (f.down && wave) this.ring(x, y, a.hand.size * 0.3, wave, c, dim, aspect);
      else this.ring(x, y, still, null, c, dim * (wanted ? 1 : 0.35), aspect);
    });
  }

  /** A circle, shaken by the sound if there is any. */
  private ring(x: number, y: number, radius: number, wave: Float32Array | null, c: RGB, alpha: number, aspect: number): void {
    const n = wave ? 72 : 28;
    const at = (i: number) => {
      const t = (i / n) * Math.PI * 2;
      // Fade the wave in and out so that the ring's two ends meet.
      const r = radius + (wave ? wave[i * 5] * Math.sin((i / n) * Math.PI) * 0.06 : 0);
      return [x + (Math.cos(t) * r) / aspect, y + Math.sin(t) * r];
    };
    this.path(Array.from({ length: n + 1 }, (_, i) => at(i % n)), wave ? 0.009 : 0.005, c, () => alpha, aspect);
  }

  /** Shows the way from the player's fingertips to the next note. */
  private drawTarget(time: number, aspect: number): void {
    if (this.target === null || this.noLadder) return;
    const y = stepY(this.target, this.steps, this.range);
    const c = this.colour(this.target);
    for (const a of this.actors.values()) {
      const near = Math.abs(tipY(a) - y) < (this.range.bottom - this.range.top) / this.steps / 2;
      if (!near) this.segment(tipX(a), tipY(a), tipX(a), y, 0.004, c, a.presence * 0.5, aspect);
      this.parts.dots.push(tipX(a), y, 0.05 + 0.012 * Math.sin(time * 6), ...c, a.presence);
    }
  }

  private stringColour(string: number): RGB {
    return pitchColour(this.palette, string / (STRINGS - 1));
  }

  /** The air guitar: six strings of light, with frets or chords along them. */
  private drawNeck(time: number, aspect: number): void {
    const { neck, guitar: g } = this;
    if (!neck) return;
    const show = this.neckShown * (1 - this.muted * 0.6);
    const across = (x: number) => side(x, neck.swapped);
    const held = g?.fretting ?? false;

    const uprights = neck.mode === 'lead' ? Array.from({ length: 14 }, (_, i) => fretX(i) - (fretX(1) - fretX(0)) / 2) : [NECK.left, NECK.right];
    uprights.forEach((x, i) => {
      const nut = i === (neck.mode === 'lead' ? 1 : 0);
      this.segment(across(x), NECK.top - 0.012, across(x), NECK.bottom + 0.012, nut ? 0.006 : 0.0035, this.palette[2], show * (nut ? 0.6 : 0.22), aspect);
    });

    for (let s = 0; s < STRINGS; s++) {
      const { shake, at } = this.strings[s];
      const age = Math.max(0, (this.then - at) / 1000);
      const swing = this.then < at ? 0 : shake * Math.exp(-age * 1.8);
      const c = this.stringColour(s);
      const here = neck.mode === 'lead' && g?.fretting && g.string === s;
      const y = stringY(s);
      const n = swing > 0.02 ? 30 : 2;
      const pressAt = here ? across(fretX(g.fret)) : 0;
      const line = Array.from({ length: n + 1 }, (_, i) => {
        const u = i / n;
        const x = NECK.left + u * (1 - NECK.left - 0.02);
        const wobble = Math.sin(u * Math.PI) * Math.sin(u * Math.PI * (3 + s * 0.6) + time * (38 + s * 6)) * swing * 0.009;
        return [across(x), y + wobble];
      });
      const bright = show * Math.min(1, (here ? 0.75 : 0.3) + swing * 0.8);
      this.path(line, (0.0075 - s * 0.0006) * (1 + swing * 0.6), c, () => bright, aspect);
      if (here) {
        const lift = g.bend * 0.012;
        this.parts.dots.push(pressAt, y - lift, g.pressed ? 0.075 : 0.05, ...c, show);
        this.ring(pressAt, y - lift, g.pressed ? 0.024 : 0.03, null, c, show * (g.pressed ? 1 : 0.6), aspect);
      }
    }

    // Which way the next stroke goes, over the picking end.
    if (g?.picking) {
      const x = across(0.8);
      const beat = 0.35 + this.pulseOfBeat * 0.6;
      this.segment(x, NECK.top - 0.03, x, NECK.bottom + 0.03, 0.004, this.palette[1], show * beat * 0.5, aspect);
    }

    if (neck.mode === 'lead') return;
    for (let i = 0; i < neck.chords; i++) {
      const p = padAt(i, neck.chords);
      const on = this.chordOn === i;
      this.padGlow[i] += ((on ? 1 : 0) - this.padGlow[i]) * 0.2;
      const k = this.padGlow[i];
      const c = pitchColour(this.palette, i / Math.max(1, neck.chords - 1));
      const [w, h] = [p.w / 2 - 0.012, p.h / 2 - 0.012 * aspect];
      const x = across(p.x);
      const alpha = show * (0.16 + k * (held ? 0.85 : 0.5));
      this.segment(x - w, p.y - h, x + w, p.y - h, 0.0035, c, alpha, aspect);
      this.segment(x - w, p.y + h, x + w, p.y + h, 0.0035, c, alpha, aspect);
      this.segment(x - w, p.y - h, x - w, p.y + h, 0.0035, c, alpha, aspect);
      this.segment(x + w, p.y - h, x + w, p.y + h, 0.0035, c, alpha, aspect);
      if (k > 0.05) this.segment(x - w, p.y, x + w, p.y, h * 2.1, c, k * show * 0.22, aspect);
    }
  }

  /** The chord to light up: the one under the hand, or the one the song is on. */
  chordOn = -1;

  /** A thread between the hands that thickens with the volume it sets. */
  private drawDistance(volume: number, time: number, aspect: number): void {
    const [a, b] = [...this.actors.values()].filter((h) => h.hand.visible);
    if (!a || !b) return;
    const centre = (h: Actor) => [(h.points[0] + h.points[18]) / 2, (h.points[1] + h.points[19]) / 2];
    const [p, q] = [centre(a), centre(b)];
    const n = 28;
    const line = Array.from({ length: n + 1 }, (_, i) => {
      const u = i / n;
      const wave = Math.sin(u * Math.PI) * Math.sin(u * 14 - time * 7) * 0.012 * volume;
      return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u + wave];
    });
    const strength = Math.min(a.presence, b.presence) * (0.2 + volume * 0.5);
    this.path(line, 0.004 + volume * 0.007, this.palette[1], (i) => strength * Math.sin((i / n) * Math.PI), aspect);
  }

  private threadColour(step: number): RGB {
    return pitchColour(THREADS, step / Math.max(1, this.steps - 1));
  }

  private colour(step: number): RGB {
    return pitchColour(this.palette, step / Math.max(1, this.steps - 1));
  }

  /** The waveform along the bottom; on the home screen, a slow idle swell. */
  private drawWave(wave: Float32Array | null, time: number, aspect: number): void {
    const n = 90;
    const idle = 1 - this.presence;
    const base = 0.8 - idle * 0.26;
    const colours: RGB[] = [this.palette[1], this.palette[2], this.palette[3]];
    for (let k = 0; k < (idle > 0.02 ? 3 : 1); k++) {
      const strength = k === 0 ? 0.5 + idle * 0.4 : idle * 0.6;
      const taper = (i: number) => Math.sin((i / n) * Math.PI) ** 1.5;
      const line: number[][] = [];
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const swell =
          Math.sin(u * 7 + time * (0.7 + k * 0.23) + k * 1.9) *
          Math.sin(u * 3.1 - time * 0.43 + k) * 0.085 * idle;
        const y = base + (swell + (wave ? wave[i * 6] * 0.075 : 0)) * taper(i);
        line.push([u, y]);
      }
      this.path(line, 0.01, colours[k], (i) => strength * (0.15 + taper(i) * 0.85), aspect);
    }
  }

  /** A line through many points. Neighbours share their corners, so no seams show. */
  private path(points: number[][], w: number, c: RGB, alpha: (i: number) => number, aspect: number): void {
    const { lines } = this.parts;
    const edge = points.map(([x, y], i) => {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
      const dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1e-6;
      return [x, y, ((-dy / l) * w) / aspect, (dx / l) * w, alpha(i)];
    });
    const v = (e: number[], s: number) => lines.push(e[0] + e[2] * s, e[1] + e[3] * s, s, c[0], c[1], c[2], e[4]);
    for (let i = 1; i < edge.length; i++) {
      const [m, n] = [edge[i - 1], edge[i]];
      v(m, -1); v(m, 1); v(n, -1);
      v(n, -1); v(m, 1); v(n, 1);
    }
  }

  /** Adds a glowing line. Widths are fractions of stage height. */
  private segment(x0: number, y0: number, x1: number, y1: number, w: number, c: RGB, a: number, aspect: number): void {
    if (a < 0.004) return;
    const dx = (x1 - x0) * aspect, dy = y1 - y0;
    const l = Math.hypot(dx, dy) || 1e-6;
    const nx = ((-dy / l) * w) / aspect, ny = (dx / l) * w;
    const { lines } = this.parts;
    const v = (x: number, y: number, s: number) => lines.push(x + nx * s, y + ny * s, s, c[0], c[1], c[2], a);
    v(x0, y0, -1); v(x0, y0, 1); v(x1, y1, -1);
    v(x1, y1, -1); v(x0, y0, 1); v(x1, y1, 1);
  }

  private drawLines(): void {
    this.gl.useProgram(this.parts.line.handle);
    this.parts.lines.draw(this.gl.TRIANGLES);
  }

  private bind(at: WebGLUniformLocation | null, unit: number, tex: WebGLTexture): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(at, unit);
  }

  /** Lowers the resolution if this phone cannot keep a smooth frame rate. */
  private adapt(elapsed: number): void {
    this.slow = Math.max(0, this.slow + (elapsed > 24 ? 1 : -2));
    if (this.slow > 60 && this.ratio > 0.75) {
      this.ratio = Math.max(0.75, this.ratio * 0.75);
      this.slow = 0;
      this.resize();
    }
  }

  private fit(): void {
    this.canvas.width = Math.max(1, Math.round(this.canvas.clientWidth * this.ratio));
    this.canvas.height = Math.max(1, Math.round(this.canvas.clientHeight * this.ratio));
  }

  private build() {
    const { gl } = this;
    const makeTrails = () => {
      const tw = Math.max(1, Math.round(this.canvas.clientWidth / 2));
      const th = Math.max(1, Math.round(this.canvas.clientHeight / 2));
      return { tw, th, trails: [target(gl, tw, th), target(gl, tw, th)] };
    };
    const parts = {
      ...makeTrails(),
      empty: gl.createVertexArray()!,
      camera: texture(gl, 1, 1),
      trail: program(gl, S.FULLSCREEN, S.TRAIL),
      backdrop: program(gl, S.FULLSCREEN, S.BACKDROP),
      line: program(gl, S.LINE_VERTEX, S.LINE),
      dot: program(gl, S.DOT_VERTEX, S.DOT),
      orb: program(gl, S.ORB_VERTEX, S.ORB),
      lines: stream(gl, [2, 1, 4], 6 * 1500),
      dots: stream(gl, [2, 1, 4], MAX_PARTICLES + 20),
      resize: () => {
        for (const t of parts.trails) {
          gl.deleteTexture(t.tex);
          gl.deleteFramebuffer(t.fbo);
        }
        Object.assign(parts, makeTrails());
      },
    };
    return parts;
  }
}

const tipOf = (a: Actor, finger: number): [number, number] => {
  const i = FINGERTIPS[finger] * 2;
  return [a.points[i], a.points[i + 1]];
};
const tipX = (a: Actor) => (a.points[8] + a.points[16]) / 2;
const tipY = (a: Actor) => (a.points[9] + a.points[17]) / 2;
