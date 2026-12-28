import type { AudioCommand } from '../core/types';
import { Band } from './band';

// The audio thread's globals, which TypeScript's DOM library does not include.
declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: unknown): void;

/**
 * While tracking runs it sends something for every camera frame. If that
 * stops, tracking has died, and a held note must not drone on forever.
 */
const SILENT_TRACKER_S = 1.5;

class BandProcessor extends AudioWorkletProcessor {
  private readonly band = new Band(sampleRate);
  private lastHeardAt = 0;
  private busy = 0;
  private since = 0;

  constructor() {
    super();
    this.band.onReport = (report) => this.port.postMessage(report);
    // The tracker thread's end of a direct channel arrives here once, so notes
    // go from tracking to audio without passing through the UI thread.
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data?.type === 'connect') {
        const port = e.data.port as MessagePort;
        port.onmessage = (m: MessageEvent<AudioCommand[]>) => {
          this.lastHeardAt = currentTime;
          for (const c of m.data) this.band.run(c);
        };
      } else {
        this.band.run(e.data as AudioCommand);
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    if (this.band.heldCount > 0 && currentTime - this.lastHeardAt > SILENT_TRACKER_S) this.band.releaseLive();
    // The clock here only counts whole milliseconds, which averages out.
    const before = Date.now();
    if (left) this.band.render(left, right ?? new Float32Array(left.length));
    this.busy += Date.now() - before;
    if (currentTime - this.since >= 2) {
      this.port.postMessage({ type: 'load', share: this.busy / 1000 / (currentTime - this.since) });
      this.busy = 0;
      this.since = currentTime;
    }
    return true;
  }
}

registerProcessor('visual-synth', BandProcessor);
