import type { AudioCommand } from '../core/types';
import { Synth } from './dsp';

// The audio thread's globals, which TypeScript's DOM library does not include.
declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: unknown): void;

/**
 * While a note is held the tracker sends a message for every camera frame. If
 * they stop, tracking has died, and the note must not drone on forever.
 */
const SILENT_TRACKER_S = 1.5;

class SynthProcessor extends AudioWorkletProcessor {
  private readonly synth = new Synth(sampleRate);
  private lastCommandAt = 0;

  constructor() {
    super();
    // The tracker thread's end of a direct channel arrives here once, so notes
    // go from tracking to audio without passing through the UI thread.
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data?.type === 'connect') {
        const port = e.data.port as MessagePort;
        port.onmessage = (m: MessageEvent<AudioCommand[]>) => this.run(m.data);
      } else {
        this.run([e.data as AudioCommand]);
      }
    };
  }

  private run(commands: AudioCommand[]): void {
    this.lastCommandAt = currentTime;
    for (const c of commands) {
      switch (c.type) {
        case 'noteOn':
          this.synth.noteOn(c.key, c.midi, c.velocity, c.brightness);
          break;
        case 'noteGlide':
          this.synth.noteGlide(c.key, c.midi);
          break;
        case 'noteShape':
          this.synth.noteShape(c.key, c.brightness);
          break;
        case 'noteOff':
          this.synth.noteOff(c.key);
          break;
        case 'instrument':
          this.synth.play(c.instrument);
          break;
        case 'allOff':
          this.synth.allOff();
          break;
      }
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    if (this.synth.heldCount > 0 && currentTime - this.lastCommandAt > SILENT_TRACKER_S) {
      this.synth.allOff();
    }
    if (left) this.synth.render(left, right ?? left);
    return true;
  }
}

registerProcessor('visual-synth', SynthProcessor);
