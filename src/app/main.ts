import '@fontsource-variable/figtree';
import '@fontsource-variable/unbounded';
import '../ui/styles.css';
import { AudioEngine } from '../audio/engine';
import type { TrackingFrame } from '../core/types';
import { noteName, stepY } from '../music/scale';
import { Stage } from '../render/stage';
import { Camera, CameraError, type CameraProblem } from '../tracking/camera';
import { TrackingClient } from '../tracking/client';
import { LADDER } from '../tracking/pipeline';
import { Coach } from '../ui/coach';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const CAMERA_HELP: Record<CameraProblem, [title: string, text: string]> = {
  denied: [
    'Visual Synth needs your camera',
    'It is how your hands play the notes. The video never leaves this phone.\n\nCamera access is turned off. Allow it for Visual Synth in your phone or browser settings, then try again.',
  ],
  missing: ['No camera found', 'Visual Synth needs a front camera to see your hands.'],
  busy: ['The camera is in use', 'Close any other app that is using the camera, then try again.'],
  insecure: ['The camera is blocked here', 'Browsers only allow the camera on a secure (https) address.'],
  unknown: ['The camera did not start', 'Try again. If it keeps happening, restart the app.'],
};

const audio = new AudioEngine();
const camera = new Camera();
const tracking = new TrackingClient();
const coach = new Coach($('coach'));
const startButton = $<HTMLButtonElement>('start');
const status = $('status');
const readout = $('readout');

type Screen = 'home' | 'studio' | 'notice';
let screen: Screen = 'home';
/** Bumped whenever a start is abandoned, so a slow one cannot finish late. */
let attempt = 0;
let stage: Stage | null = null;

try {
  stage = new Stage($<HTMLCanvasElement>('stage'), LADDER.length);
} catch (e) {
  console.error(e);
  notice('This phone cannot run Visual Synth', 'It needs a newer browser with WebGL 2.', '', null);
}

/* ---------- Note names beside the ladder ---------- */

const labels = LADDER.map((midi, step) => {
  const el = document.createElement('span');
  el.textContent = noteName(midi);
  el.style.top = `${stepY(step, LADDER.length) * 100}%`;
  $('notes').append(el);
  return el;
});

/* ---------- Starting and stopping ---------- */

function go(next: Screen): void {
  screen = next;
  document.body.dataset.screen = next;
  $('notice').hidden = next !== 'notice';
}

function notice(title: string, text: string, action: string, onAction: (() => void) | null): void {
  $('notice').querySelector('h2')!.textContent = title;
  $('notice').querySelector('p')!.textContent = text;
  const retry = $<HTMLButtonElement>('retry');
  retry.textContent = action;
  retry.hidden = !onAction;
  retry.onclick = onAction;
  $('back').hidden = !onAction;
  go('notice');
}

async function perform(): Promise<void> {
  const mine = ++attempt;
  startButton.disabled = $<HTMLButtonElement>('retry').disabled = true;
  startButton.textContent = 'Starting your camera';
  try {
    // Sound and camera must both be asked for inside the tap itself.
    const sound = audio.start();
    const picture = camera.start();
    sound.catch(() => {});
    await picture;
    if (mine !== attempt) return camera.stop();
    startButton.textContent = 'Getting ready to see your hands';
    await sound;
    await tracking.load();
    if (mine !== attempt) return;

    tracking.connectAudio(audio.openPort());
    tracking.setViewport({ aspect: stage!.aspect });
    stage!.setVideo(camera.video);
    tracking.start(camera.video);
    setStatus('Looking for your hands', '');
    coach.begin();
    go('studio');
    keepAwake(true);
  } catch (e) {
    if (mine !== attempt) return;
    halt();
    if (e instanceof CameraError) {
      const [title, text] = CAMERA_HELP[e.problem];
      notice(title, text, 'Try again', perform);
    } else {
      console.error(e);
      notice('Visual Synth could not start', 'Something went wrong while loading. Try again.', 'Try again', perform);
    }
  } finally {
    if (mine === attempt) {
      startButton.disabled = $<HTMLButtonElement>('retry').disabled = false;
      startButton.textContent = 'Start performing';
    }
  }
}

/** Silence everything and let go of the camera. */
function halt(): void {
  attempt++;
  tracking.stop();
  camera.stop();
  stage?.setVideo(null);
  void audio.pause();
  keepAwake(false);
  startButton.disabled = $<HTMLButtonElement>('retry').disabled = false;
  startButton.textContent = 'Start performing';
}

startButton.addEventListener('click', perform);
$('close').addEventListener('click', () => {
  halt();
  go('home');
});
$('back').addEventListener('click', () => {
  halt();
  go('home');
});
$('help').addEventListener('click', () => coach.teach());

camera.onLost = () => {
  if (screen !== 'studio') return;
  halt();
  const [title, text] = CAMERA_HELP.busy;
  notice(title, text, 'Try again', perform);
};
tracking.onFailure = (message) => {
  console.error('Tracking stopped:', message);
  halt();
  notice('Hand tracking stopped', 'It can be restarted right away.', 'Restart', perform);
};

// Leaving the app releases the camera at once, for privacy and battery.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || screen !== 'studio') return;
  halt();
  notice('Paused', 'The camera and sound were turned off while you were away.', 'Continue', perform);
});

let wakeLock: WakeLockSentinel | null = null;
async function keepAwake(on: boolean): Promise<void> {
  try {
    if (on) wakeLock = await navigator.wakeLock?.request('screen');
    else await wakeLock?.release();
  } catch {
    // Not supported, or low battery. The screen may dim; nothing else changes.
  }
}

/* ---------- While performing ---------- */

let frames = 0;
let trackingFps = 0;
let countedAt = performance.now();
let latency = 0;
let inference = 0;

tracking.onFrame = (frame) => {
  if (screen !== 'studio') return;
  stage!.show(frame);
  coach.update(frame);
  showNotes(frame);
  if (!audio.running) setStatus('Tap to turn the sound back on', 'muted');
  else if (frame.instrument === 'muted') setStatus('Muted', 'muted');
  else if (frame.hands.length) setStatus(frame.hands.length > 1 ? 'Two hands' : 'One hand', 'good');
  else setStatus('Looking for your hands', '');

  frames++;
  latency += (performance.timeOrigin + performance.now() - frame.capturedAt - latency) * 0.1;
  inference += (frame.inferenceMs - inference) * 0.1;
};

function showNotes(frame: TrackingFrame): void {
  labels.forEach((el, step) => {
    const hand = frame.hands.find((h) => h.step === step && h.sounding) ?? frame.hands.find((h) => h.step === step);
    const next = hand ? (hand.sounding ? 'on' : 'near') : '';
    if (el.className !== next) el.className = next;
  });
}

let statusText = '';
function setStatus(text: string, tone: string): void {
  if (text === statusText) return;
  statusText = text;
  status.querySelector('span')!.textContent = text;
  status.dataset.tone = tone;
}

status.addEventListener('click', () => {
  if (!audio.running) return;
  readout.hidden = !readout.hidden;
  status.setAttribute('aria-expanded', String(!readout.hidden));
});

// A phone call or alarm can stop the audio. Any tap brings it back.
document.addEventListener('pointerdown', () => {
  if (screen === 'studio' && !audio.running) void audio.start();
});

setInterval(() => {
  const now = performance.now();
  trackingFps = (frames * 1000) / (now - countedAt);
  frames = 0;
  countedAt = now;
  if (screen !== 'studio' || readout.hidden) return;
  readout.textContent = [
    `Tracking  ${trackingFps.toFixed(0)} fps (${tracking.host})`,
    `Model     ${inference.toFixed(0)} ms`,
    `Camera to gesture  ${latency.toFixed(0)} ms`,
    `Audio output       ${audio.outputLatencyMs.toFixed(0)} ms`,
    `Drawing   ${stage!.fps.toFixed(0)} fps`,
  ].join('\n');
}, 1000);

/* ---------- Drawing ---------- */

if (stage) {
  const wave = new Float32Array(1024);
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    if (!document.hidden) stage!.draw(now, screen === 'studio' && audio.readWave(wave) ? wave : null);
  };
  requestAnimationFrame(loop);

  new ResizeObserver(() => {
    stage!.resize();
    tracking.setViewport({ aspect: stage!.aspect });
  }).observe($('stage'));

  // Load the model while the home screen is up, so that starting feels instant.
  tracking.load().catch((e) => console.warn('Will retry when the user starts', e));
}
