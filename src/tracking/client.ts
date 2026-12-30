import type { Calibration, PlayConfig, StringSpot, TrackerRequest, TrackerResponse, TrackingFrame, Viewport } from '../core/types';
import { Pipeline } from './pipeline';

/** Without an answer for this long, in milliseconds, something is wrong. */
const PATIENCE_MS = 4000;
/** More restarts than this within a minute, and the player has to know. */
const MAX_RESTARTS = 3;

/**
 * Main-thread side of tracking: hands camera pictures to the pipeline one at a
 * time, always the newest, the moment the one before is done. They are never
 * queued, because a late note is worse than a lower frame rate.
 *
 * Connecting the camera straight to the worker (MediaStreamTrackProcessor)
 * looks better on paper. Measured, it took more than twice as long.
 */
export class TrackingClient {
  onFrame: (frame: TrackingFrame) => void = () => {};
  /** Tracking stopped, and starting it again did not help. */
  onFailure: (message: string) => void = () => {};
  /** Tracking stopped and is being started again... */
  onPause: () => void = () => {};
  /** ...and here it is, knowing nothing. */
  onRestart: () => void = () => {};
  /** Where the model ran best, to be remembered. */
  onHost: (delegate: 'GPU' | 'CPU') => void = () => {};
  /** Where it ran best last time. */
  prefer: 'GPU' | 'CPU' | null = null;

  private post: (message: TrackerRequest, transfer?: Transferable[]) => void = () => {};
  private worker: Worker | null = null;
  private loading: Promise<string> | null = null;
  private settle: { resolve: (d: 'GPU' | 'CPU') => void; reject: (e: Error) => void } | null = null;
  private busySince = 0;
  /** A newer picture came while the last one was being worked on. */
  private missed = false;
  private video: HTMLVideoElement | null = null;
  private track: MediaStreamTrack | null = null;
  private run = 0;
  /** When the camera took the picture on screen, if it says so. */
  private takenAt = 0;
  private lastTime = 0;
  private heardAt = 0;
  private restarts: number[] = [];
  /** Milliseconds from the lens to the page, or 0 if the camera does not say. */
  cameraDelay = 0;
  /** Where the model is running, for the diagnostics readout. */
  host = '';

  constructor() {
    setInterval(() => this.watch(), 500);
  }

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
    this.track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0] ?? null;
    this.busySince = 0;
    this.missed = false;
    this.heardAt = performance.now();
    this.post({ type: 'reset' });
    this.takenAt = 0;
    this.pump(++this.run);
  }

  stop(): void {
    this.run++;
    this.video = this.track = null;
    this.post({ type: 'reset' });
  }

  /** Notices when nothing comes back any more. */
  private watch(): void {
    if (!this.video || document.hidden || this.video.readyState < 2 || this.track?.muted) {
      this.heardAt = performance.now();
      return;
    }
    if (this.worker && performance.now() - this.heardAt > PATIENCE_MS) this.recover('The tracker went silent');
  }

  /** Starts over without bothering the player, unless it keeps happening. */
  private recover(message: string): void {
    const now = performance.now();
    this.restarts = [...this.restarts.filter((t) => now - t < 60_000), now];
    this.stop();
    this.loading = null;
    if (this.restarts.length > MAX_RESTARTS) {
      this.restarts = [];
      return this.onFailure(message);
    }
    console.warn('Tracking starts over:', message);
    // Once can be chance. Twice, and this graphics driver is not to be trusted.
    if (this.restarts.length > 1) this.prefer = 'CPU';
    this.onPause();
    this.load().then(
      () => this.onRestart(),
      (e) => this.onFailure(String(e)),
    );
  }

  private pump(run: number): void {
    const video = this.video;
    if (!video || run !== this.run) return;
    const next = (_: number, picture?: VideoFrameCallbackMetadata) => {
      this.takenAt = picture?.captureTime ?? 0;
      this.pump(run);
    };
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(next);
    else requestAnimationFrame(next);
    void this.submit(video, run);
  }

  private async submit(video: HTMLVideoElement, run: number): Promise<void> {
    const now = performance.now();
    if (video.readyState < 2) return;
    // A reply that never comes must not freeze tracking for good.
    if (this.busySince && now - this.busySince < 2000) {
      this.missed = true;
      return;
    }
    this.missed = false;
    this.busySince = now;
    const capturedAt = performance.timeOrigin + now;
    // Movement is measured against the camera's clock, which is steadier than
    // the moment a picture gets here.
    const taken = this.takenAt > now - 250 && this.takenAt <= now ? this.takenAt : now;
    const time = (this.lastTime = Math.max(this.lastTime + 1, taken));
    this.cameraDelay += (now - taken - this.cameraDelay) * 0.1;
    try {
      const image = await createImageBitmap(video);
      if (run !== this.run) return image.close();
      this.post({ type: 'frame', image, time, capturedAt }, [image]);
    } catch {
      this.busySince = 0;
    }
  }

  private receive = (message: TrackerResponse): void => {
    if (message.type === 'result') {
      this.busySince = 0;
      this.heardAt = performance.now();
      const { video } = this;
      if (!video) return;
      // Without waiting for the camera: the next picture is here already.
      if (this.missed) void this.submit(video, this.run);
      this.onFrame(message.frame);
    } else if (message.type === 'ready') {
      this.settle?.resolve(message.delegate);
      this.settle = null;
    } else if (this.settle) {
      this.settle.reject(new Error(message.message));
      this.settle = null;
    } else {
      this.recover(message.message);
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
      worker.onerror = (e) => {
        if (this.settle) reject(new Error(e.message || 'Worker failed to load'));
        else if (this.worker === worker) this.recover(e.message || 'The tracker crashed');
      };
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
    return new Promise<'GPU' | 'CPU'>((resolve, reject) => {
      this.settle = { resolve, reject };
      onReject(reject);
      this.post({ type: 'init', assetBase: new URL('.', document.baseURI).href, prefer: this.prefer });
    }).then((delegate) => {
      this.prefer = delegate;
      this.onHost(delegate);
      return (this.host = `${delegate}, ${host}`);
    });
  }
}
