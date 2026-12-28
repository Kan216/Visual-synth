// Puts the hand-tracking runtime and model in public/mediapipe so the app
// serves them itself. Nothing is fetched from a CDN while the app is running.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public/mediapipe');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MODEL_SHA256 = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

await mkdir(join(out, 'wasm'), { recursive: true });
for (const f of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
  await copyFile(join(wasmSrc, f), join(out, 'wasm', f));
}

const modelPath = join(out, 'hand_landmarker.task');
const existing = await readFile(modelPath).catch(() => null);
if (existing && sha(existing) === MODEL_SHA256) process.exit(0);

console.log('Downloading the hand tracking model (about 8 MB)...');
const res = await fetch(MODEL_URL);
if (!res.ok) throw new Error(`Model download failed: HTTP ${res.status}`);
const model = Buffer.from(await res.arrayBuffer());
if (sha(model) !== MODEL_SHA256) {
  throw new Error(`Model checksum mismatch: got ${sha(model)}. Not installing it.`);
}
await writeFile(modelPath, model);
console.log('Hand tracking model ready.');
