import type { HandView, StageEvent, TrackingFrame } from '../core/types';
import { LADDER_BOTTOM, LADDER_TOP, stepY } from '../music/scale';
import { program, stream, target, texture } from './gl';
import * as S from './shaders';

type RGB = [number, number, number];

const PALETTE: RGB[] = [
  [0.16, 0.38, 1.0], // electric blue, low notes
  [0.1, 0.85, 1.0], // cyan
  [0.55, 0.28, 1.0], // violet
  [1.0, 0.2, 0.7], // magenta, high notes
];

/** Colour of a note, from 0 (lowest) to 1 (highest). */
export function pitchColour(k: number): RGB {
  const x = Math.min(0.9999, Math.max(0, k)) * (PALETTE.length - 1);
  const i = Math.floor(x);
  return PALETTE[i].map((v, c) => v + (PALETTE[i + 1][c] - v) * (x - i)) as RGB;
}

const BONES = [
  [0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17],
];
const FINGERTIPS = [4, 8, 12, 16, 20];
const MAX_PARTICLES = 600;

interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; c: RGB }
interface Pulse { x: number; y: number; age: number; strength: number; c: RGB }
interface Actor {
  hand: HandView;
  /** Eased copies, so 30 fps tracking still moves smoothly on a 60 or 120 Hz screen. */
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
  /** Fingers are keys, so the ladder of lines is put away. */
  fingerStyle = false;
  private flip = 0;
  private slow = 0;
  private ratio = Math.min(devicePixelRatio || 1, 2);
  private lost = false;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Smoothed drawing rate, for the diagnostics readout. */
  fps = 60;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly steps: number,
  ) {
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
      this.mutedTarget = 0;
    }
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

  /** Takes in a tracking result. */
  show(frame: TrackingFrame): void {
    this.mutedTarget = frame.instrument === 'muted' ? 1 : 0;
    const seen = new Set<number>();
    for (const hand of frame.hands) {
      seen.add(hand.id);
      const actor = this.actors.get(hand.id);
      if (actor) actor.hand = hand;
      else {
        this.actors.set(hand.id, {
          hand,
          points: [...hand.points],
          trail: [...hand.points],
          presence: 0,
          glow: 0,
          c: pitchColour(hand.step / (this.steps - 1)),
        });
      }
    }
    for (const [id, a] of this.actors) if (!seen.has(id)) a.hand = { ...a.hand, visible: false, sounding: false };
    for (const [id, a] of this.actors) if (!seen.has(id) && a.presence < 0.02) this.actors.delete(id);
    for (const e of frame.events) this.react(e);
  }

  private react(e: StageEvent): void {
    if (!('step' in e)) {
      this.pulse(e.x, e.y, 0.85, e.type === 'mute' ? [0.7, 0.75, 0.9] : PALETTE[1]);
    } else {
      const c = pitchColour(e.step / (this.steps - 1));
      const strong = e.type === 'noteOn';
      // Chords land close together, and their waves add up.
      const share = this.fingerStyle ? 0.3 : 1;
      this.pulse(e.x, e.y, (strong ? 0.5 + e.velocity * 0.6 : 0.35) * share, c);
      this.burst(e.x, e.y, strong ? 30 + e.velocity * 40 : 12, c, strong ? 0.5 : 0.3);
    }
  }

  private pulse(x: number, y: number, strength: number, c: RGB): void {
    this.pulses.push({ x, y, age: 0, strength, c });
    if (this.pulses.length > S.PULSES) this.pulses.shift();
  }

  private burst(x: number, y: number, count: number, c: RGB, speed: number): void {
    if (this.calm) count *= 0.25;
    for (let i = 0; i < count && this.particles.length < MAX_PARTICLES; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.15 + Math.random() ** 2);
      this.particles.push({
        x, y,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v,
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
    this.advance(dt, aspect);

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
    for (const a of this.actors.values()) {
      const h = a.hand;
      for (let i = 0; i < a.points.length; i++) a.points[i] += (h.points[i] - a.points[i]) * ease;
      a.presence += ((h.visible ? 1 : 0) - a.presence) * (1 - Math.exp(-dt * 10));
      a.glow += ((h.sounding ? 1 : 0) - a.glow) * (1 - Math.exp(-dt * 14));
      const c = pitchColour(h.step / (this.steps - 1));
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
    gl.uniform1f(b.at('ladder'), video && !this.fingerStyle ? this.steps : 0);
    gl.uniform1f(b.at('top'), LADDER_TOP);
    gl.uniform1f(b.at('bottom'), LADDER_BOTTOM);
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
    if (this.target !== null && !this.fingerStyle) {
      lanes.set([this.target, 0.55 + 0.25 * Math.sin(time * 6), 0.5, 1], 8);
      laneTints.set(pitchColour(this.target / (this.steps - 1)), 6);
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
    const lit = a.hand.fingers ? 0.25 : pose === 'open' ? 0.85 : pose === 'pinch' ? 0.6 : pose === 'fist' ? 0 : 0.4;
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
    gl.uniform3fv(orb.at('tint2'), PALETTE[2]);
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
    if (this.target === null || this.fingerStyle) return;
    const y = stepY(this.target, this.steps);
    const c = pitchColour(this.target / (this.steps - 1));
    for (const a of this.actors.values()) {
      const near = Math.abs(tipY(a) - y) < (LADDER_BOTTOM - LADDER_TOP) / this.steps / 2;
      if (!near) this.segment(tipX(a), tipY(a), tipX(a), y, 0.004, c, a.presence * 0.5, aspect);
      this.parts.dots.push(tipX(a), y, 0.05 + 0.012 * Math.sin(time * 6), ...c, a.presence);
    }
  }

  private colour(step: number): RGB {
    return pitchColour(step / (this.steps - 1));
  }

  /** The waveform along the bottom; on the home screen, a slow idle swell. */
  private drawWave(wave: Float32Array | null, time: number, aspect: number): void {
    const n = 90;
    const idle = 1 - this.presence;
    const base = 0.8 - idle * 0.26;
    const colours: RGB[] = [PALETTE[1], PALETTE[2], PALETTE[3]];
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
