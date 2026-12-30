import { HandLandmarker } from '@mediapipe/tasks-vision';
import type { Detection } from './handTracker';
import { TwoModels } from './twoModels';

export type Delegate = 'GPU' | 'CPU';

export interface Landmarker {
  delegate: Delegate;
  detect(image: ImageBitmap, t: number): Detection[];
}

/** Slower than this on the GPU, in milliseconds, and the CPU gets a chance to do better. */
const QUICK_MS = 14;

/**
 * Loads MediaPipe's hand model where this phone runs it fastest. Which one that
 * is differs: the GPU also has to draw the stage, and reading results back from
 * it is slow on some phones. `prefer` skips the comparison.
 */
export async function createLandmarker(assetBase: string, prefer: Delegate | null): Promise<Landmarker> {
  const loader = `${assetBase}mediapipe/wasm/vision_wasm_module_internal.js`;
  const { default: factory } = await import(/* @vite-ignore */ loader);
  const response = await fetch(`${assetBase}mediapipe/hand_landmarker.task`);
  if (!response.ok) throw new Error(`The hand model could not be read (${response.status})`);
  const weights = new Uint8Array(await response.arrayBuffer());

  const make = async (delegate: Delegate, numHands: number) => {
    // MediaPipe looks for its runtime here. Setting it ourselves lets one
    // build of the runtime serve both the worker and the main thread.
    (globalThis as { ModuleFactory?: unknown }).ModuleFactory = factory;
    const model = await HandLandmarker.createFromOptions(
      {
        wasmLoaderPath: '',
        wasmBinaryPath: `${assetBase}mediapipe/wasm/vision_wasm_module_internal.wasm`,
      },
      {
        // The model takes the buffer for itself, and there will be more models.
        baseOptions: { modelAssetBuffer: weights.slice(), delegate },
        runningMode: 'VIDEO',
        numHands,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      },
    );
    const wrapped = wrap(model);
    // The first run compiles shaders and can also be where a bad GPU driver
    // shows itself. Get both over with before the user is waiting.
    try {
      wrapped.time(1);
    } catch (e) {
      wrapped.close();
      throw e;
    }
    return wrapped;
  };

  const usable: Delegate[] = hasRealGpu() ? ['GPU', 'CPU'] : ['CPU'];
  if (prefer && usable.includes(prefer)) usable.sort((a, b) => +(b === prefer) - +(a === prefer));
  let best: { delegate: Delegate; model: Awaited<ReturnType<typeof make>>; ms: number } | null = null;
  let failure: unknown;
  for (const delegate of usable) {
    try {
      const model = await make(delegate, 2);
      const ms = usable.length > 1 && !prefer ? model.time(5) : 0;
      if (best && ms > best.ms * 0.85) {
        model.close();
        break;
      }
      best?.model.close();
      best = { delegate, model, ms };
      if (ms < QUICK_MS) break;
    } catch (e) {
      failure = e;
      console.warn(`Hand tracking could not start on the ${delegate}`, e);
    }
  }
  if (!best) throw failure;

  const { delegate, model } = best;
  const models = new TwoModels<ImageBitmap>(model.detect);
  // The model for one hand can come later. Without it all works, only slower.
  setTimeout(() => {
    make(delegate, 1).then(
      (one) => (models.one = one.detect),
      (e) => console.warn('Playing with one hand stays at the pace of two', e),
    );
  }, 50);
  return { delegate, detect: (image, t) => models.look(image, t) };
}

/**
 * Emulators and some locked-down devices offer a "GPU" that is really the CPU
 * pretending. The model's own CPU version is about ten times faster than that.
 */
function hasRealGpu(): boolean {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !/swiftshader|llvmpipe|software|basic render/i.test(name);
}

function wrap(model: HandLandmarker) {
  let last = -1;
  const detect = (image: ImageBitmap, t: number): Detection[] => {
    // MediaPipe rejects timestamps that do not increase.
    last = Math.max(last + 1, Math.round(t));
    const found = model.detectForVideo(image, last);
    return found.landmarks.map((points, i) => {
      const label = found.handedness[i]?.[0];
      return {
        image: points,
        world: found.worldLandmarks[i],
        side: label?.categoryName === 'Left' ? 'left' : 'right',
        score: label?.score ?? 0,
      };
    });
  };
  return {
    detect,
    /** Milliseconds for the middle one of `rounds` searches of an empty picture. */
    time(rounds: number): number {
      const blank = new OffscreenCanvas(480, 640);
      const took: number[] = [];
      for (let i = 0; i < rounds; i++) {
        blank.getContext('2d')?.fillRect(0, 0, 480, 640);
        const image = blank.transferToImageBitmap();
        const from = performance.now();
        detect(image, 0);
        took.push(performance.now() - from);
        image.close();
      }
      return took.sort((a, b) => a - b)[rounds >> 1];
    },
    close: () => model.close(),
  };
}
