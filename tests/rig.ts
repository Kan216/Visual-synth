import type { AudioCommand, PlayConfig, StageEvent } from '../src/core/types';
import { Performer } from '../src/gesture/performer';
import { HandTracker, type Detection } from '../src/tracking/handTracker';
import { LADDER } from '../src/tracking/pipeline';
import { pinching, VIDEO_ASPECT } from './helpers';

export const STAGE = 0.5;
/** Where in the (mirrored, wider) camera picture a place on the stage is. */
export const cam = (x: number) => 0.5 - ((x - 0.5) * STAGE) / VIDEO_ASPECT;

/** Runs scripted hands through the real tracker and performer. */
export class Rig {
  t = 1000;
  sent: AudioCommand[] = [];
  events: StageEvent[] = [];
  readonly tracker = new HandTracker();
  readonly performer = new Performer(LADDER);
  last!: ReturnType<Performer['update']>;
  constructor(config: Partial<PlayConfig> = {}, readonly fps = 30) {
    this.tracker.setViewport({ aspect: STAGE });
    this.performer.setAspect(STAGE);
    this.performer.configure(config);
  }
  frame(...hands: Detection[]) {
    this.t += 1000 / this.fps;
    this.last = this.performer.update(this.tracker.update(hands, VIDEO_ASPECT, this.t), this.t);
    this.sent.push(...this.last.commands);
    this.events.push(...this.last.events);
  }
  /** `make` gets progress from 0 to 1. */
  over(ms: number, make: (k: number) => Detection[]) {
    const n = Math.max(1, Math.round((ms * this.fps) / 1000));
    for (let i = 1; i <= n; i++) this.frame(...make(i / n));
  }
  of<T extends AudioCommand['type']>(type: T) {
    return this.sent.filter((c): c is Extract<AudioCommand, { type: T }> => c.type === type);
  }
  saw = (type: StageEvent['type']) => this.events.filter((e) => e.type === type);
  clear() {
    this.sent = [];
    this.events = [];
  }
}

export const open = (x: number, y = 0.5, side: 'left' | 'right' = 'right') => pinching(0, cam(x), y, side);
export const pinch = (x: number, y = 0.5, side: 'left' | 'right' = 'right') => pinching(1, cam(x), y, side);
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
