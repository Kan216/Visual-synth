import { HandLandmarker } from '@mediapipe/tasks-vision';
import type { Detection } from './handTracker';

export interface Landmarker {
  delegate: 'GPU' | 'CPU';
  detect(image: ImageBitmap | HTMLVideoElement, t: number): Detection[];
  close(): void;
}

/** Loads MediaPipe's hand model, on the GPU if it really works there. */
export async function createLandmarker(assetBase: string): Promise<Landmarker> {
  const loader = `${assetBase}mediapipe/wasm/vision_wasm_module_internal.js`;
  const { default: factory } = await import(/* @vite-ignore */ loader);

  let failure: unknown;
  for (const delegate of hasRealGpu() ? (['GPU', 'CPU'] as const) : (['CPU'] as const)) {
    try {
      // MediaPipe looks for its runtime here. Setting it ourselves lets one
      // build of the runtime serve both the worker and the main thread.
      (globalThis as { ModuleFactory?: unknown }).ModuleFactory = factory;
      const model = await HandLandmarker.createFromOptions(
        {
          wasmLoaderPath: '',
          wasmBinaryPath: `${assetBase}mediapipe/wasm/vision_wasm_module_internal.wasm`,
        },
        {
          baseOptions: { modelAssetPath: `${assetBase}mediapipe/hand_landmarker.task`, delegate },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.5,
        },
      );
      const wrapped = wrap(model, delegate);
      // The first run compiles shaders and can also be where a bad GPU driver
      // shows itself. Get both over with before the user is waiting.
      const blank = new OffscreenCanvas(64, 64);
      blank.getContext('2d')?.fillRect(0, 0, 64, 64);
      const warmup = blank.transferToImageBitmap();
      wrapped.detect(warmup, 0);
      warmup.close();
      return wrapped;
    } catch (e) {
      failure = e;
      console.warn(`Hand tracking could not start on the ${delegate}`, e);
    }
  }
  throw failure;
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

function wrap(model: HandLandmarker, delegate: 'GPU' | 'CPU'): Landmarker {
  let last = -1;
  return {
    delegate,
    detect(image, t) {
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
    },
    close: () => model.close(),
  };
}
