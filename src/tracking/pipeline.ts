import type { TrackerRequest, TrackerResponse } from '../core/types';
import { Performer } from '../gesture/performer';
import { ladderFor } from '../music/scale';
import { HandTracker } from './handTracker';
import { createLandmarker, type Landmarker } from './landmarker';

/** What hands play until the app says otherwise: two octaves of A minor pentatonic. */
export const LADDER = ladderFor(9, 'minorPentatonic');

/**
 * Camera frame in, notes and visuals out. Runs in a worker where possible, or
 * on the main thread where workers cannot run the model; it cannot tell.
 */
export class Pipeline {
  private landmarker: Landmarker | null = null;
  private readonly tracker = new HandTracker();
  private readonly performer = new Performer(LADDER);
  private audio: MessagePort | null = null;
  private failures = 0;

  constructor(private readonly reply: (message: TrackerResponse) => void) {}

  async handle(message: TrackerRequest): Promise<void> {
    switch (message.type) {
      case 'init':
        try {
          this.landmarker = await createLandmarker(message.assetBase, message.prefer);
          this.reply({ type: 'ready', delegate: this.landmarker.delegate });
        } catch (e) {
          this.reply({ type: 'failed', message: e instanceof Error ? e.message : String(e) });
        }
        break;
      case 'audioPort':
        this.audio?.close();
        this.audio = message.port;
        break;
      case 'viewport':
        this.tracker.setViewport(message.viewport);
        this.performer.setAspect(message.viewport.aspect);
        break;
      case 'play':
        this.audio?.postMessage(this.performer.configure(message.config));
        break;
      case 'calibrate':
        this.performer.calibrate(message.calibration);
        break;
      case 'strings':
        this.audio?.postMessage(this.performer.hang(message.strings));
        break;
      case 'reset':
        this.tracker.reset();
        this.audio?.postMessage(this.performer.reset());
        break;
      case 'frame':
        this.frame(message);
        break;
    }
  }

  private frame({ image, time, capturedAt }: Extract<TrackerRequest, { type: 'frame' }>): void {
    const aspect = image.width / image.height;
    const started = performance.now();
    let detections: ReturnType<Landmarker['detect']> = [];
    try {
      detections = this.landmarker?.detect(image, time) ?? [];
      this.failures = 0;
    } catch (e) {
      // One bad frame is survivable; the note is held across it. A run of them
      // means the model is gone (for example, the GPU context was lost).
      if (++this.failures === 6) {
        this.reply({ type: 'failed', message: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      image.close();
    }
    const inferenceMs = performance.now() - started;
    const hands = this.tracker.update(detections, aspect, time);
    const { commands, ...view } = this.performer.update(hands, time);
    // Sound first: the picture can wait a frame, the note cannot.
    // Something goes out for every frame, so the audio thread knows we are alive.
    this.audio?.postMessage(commands.length ? commands : [{ type: 'alive' }]);
    this.reply({ type: 'result', frame: { ...view, inferenceMs, capturedAt } });
  }
}
