import type { Calibration, PlayConfig, StringSpot, TrackerRequest, TrackerResponse, TrackingFrame, Viewport } from '../core/types';
import { Pipeline } from './pipeline';

/**
 * Main-thread side of tracking: feeds camera frames to the pipeline and hands
 * back results. At most one frame is ever in flight. If the phone cannot keep
 * up we skip frames rather than queue them, because a late note is worse than
 * a lower frame rate.
 */
export class TrackingClient {
  onFrame: (frame: TrackingFrame) => void = () => {};
  onFailure: (message: string) => void = () => {};

  private post: (message: TrackerRequest, transfer?: Transferable[]) => void = () => {};
  private worker: Worker | null = null;
  private loading: Promise<string> | null = null;
  private settle: { resolve: (d: string) => void; reject: (e: Error) => void } | null = null;
  private busySince = 0;
  private video: HTMLVideoElement | null = null;
  private run = 0;
  /** Where the model is running, for the diagnostics readout. */
  host = '';

  /** Loads the model. Called early so that it is ready by the time it is needed. */
  load(): Promise<string> {
    this.loading ??= this.loadInWorker()
      .catch((e) => {
        console.warn('Tracking worker unavailable, using the main thread', e);
        return this.loadOnMainThread();
      })
      .catch((e) => {
        this.loading = null;
        throw e;
      });
    return this.loading;
  }

  connectAudio(port: MessagePort): void {
    this.post({ type: 'audioPort', port }, [port]);
  }

  setViewport(viewport: Viewport): void {
    this.post({ type: 'viewport', viewport });
  }

  setPlay(config: PlayConfig): void {
    this.post({ type: 'play', config });
  }

  calibrate(calibration: Calibration | null): void {
    this.post({ type: 'calibrate', calibration });
  }

  hangStrings(strings: StringSpot[]): void {
    this.post({ type: 'strings', strings });
  }

  start(video: HTMLVideoElement): void {
    this.video = video;
    this.busySince = 0;
    this.post({ type: 'reset' });
    this.pump(++this.run);
  }

  stop(): void {
    this.run++;
    this.video = null;
    this.post({ type: 'reset' });
  }

  private pump(run: number): void {
    const video = this.video;
    if (!video || run !== this.run) return;
    const next = () => this.pump(run);
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(next);
    else requestAnimationFrame(next);
    void this.submit(video, run);
  }

  private async submit(video: HTMLVideoElement, run: number): Promise<void> {
    const now = performance.now();
    // A reply that never comes must not freeze tracking for good.
    if ((this.busySince && now - this.busySince < 2000) || video.readyState < 2) return;
    this.busySince = now;
    const capturedAt = performance.timeOrigin + now;
    try {
      const image = await createImageBitmap(video);
      if (run !== this.run) return image.close();
      this.post({ type: 'frame', image, time: now, capturedAt }, [image]);
    } catch {
      this.busySince = 0;
    }
  }

  private receive = (message: TrackerResponse): void => {
    if (message.type === 'result') {
      this.busySince = 0;
      if (this.video) this.onFrame(message.frame);
    } else if (message.type === 'ready') {
      this.settle?.resolve(message.delegate);
      this.settle = null;
    } else if (this.settle) {
      this.settle.reject(new Error(message.message));
      this.settle = null;
    } else {
      this.loading = null;
      this.onFailure(message.message);
    }
  };

  // Async so that a browser which refuses to create the worker at all rejects
  // here too, and reaches the main-thread fallback.
  private async loadInWorker(): Promise<string> {
    this.worker?.terminate();
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.post = (message, transfer = []) => worker.postMessage(message, transfer);
    worker.onmessage = (e: MessageEvent<TrackerResponse>) => this.receive(e.data);
    return this.init('worker', (reject) => {
      worker.onerror = (e) => reject(new Error(e.message || 'Worker failed to load'));
    }).catch((e) => {
      worker.terminate();
      this.worker = null;
      throw e;
    });
  }

  private loadOnMainThread(): Promise<string> {
    const pipeline = new Pipeline(this.receive);
    this.post = (message) => void pipeline.handle(message);
    return this.init('main thread', () => {});
  }

  private init(host: string, onReject: (reject: (e: Error) => void) => void): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.settle = { resolve, reject };
      onReject(reject);
      this.post({ type: 'init', assetBase: new URL('.', document.baseURI).href });
    }).then((delegate) => (this.host = `${delegate}, ${host}`));
  }
}
