import '@fontsource-variable/figtree';
import '@fontsource-variable/unbounded';
import '../ui/styles.css';
import { AudioEngine } from '../audio/engine';
import type { Instrument, PlayStyle, TrackingFrame } from '../core/types';
import { FINGER_STEPS, HAND_KEYS } from '../gesture/performer';
import { noteName, stepY } from '../music/scale';
import { fitToLadder, readNotes, SoloGuide } from '../music/solo';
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
    tracking.setStyle(style);
    stage!.setVideo(camera.video);
    // Coming back from copying a tab, the solo sheet is still open. Tracking
    // starts when it closes.
    if ($('sheet').hidden) tracking.start(camera.video);
    setStatus('Looking for your hands', '');
    if (guide) coach.dismiss();
    else coach.begin();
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

/** Back to the home screen, forgetting the solo in progress. */
function leave(): void {
  halt();
  $('sheet').hidden = true;
  follow(null);
  go('home');
}

startButton.addEventListener('click', perform);
$('close').addEventListener('click', () => {
  leave();
});
$('back').addEventListener('click', () => {
  leave();
});
$('help').addEventListener('click', () => {
  follow(null);
  coach.teach();
});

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

/* ---------- Instrument ---------- */

const NAMES: Record<Instrument, string> = { synth: 'Synth', guitar: 'Guitar' };
let instrument: Instrument = 'synth';

function choose(next: Instrument): void {
  instrument = next;
  audio.send({ type: 'instrument', instrument });
  $('instrument').textContent = NAMES[instrument];
  $('instrument').setAttribute('aria-label', `Instrument: ${NAMES[instrument]}. Tap to change`);
}
$('instrument').addEventListener('click', () => choose(instrument === 'synth' ? 'guitar' : 'synth'));

/* ---------- Playing style ---------- */

const STYLE_STORE = 'visual-synth.style';
const STYLES: Record<PlayStyle, string> = { pinch: 'Pinch', fingers: 'Fingers' };
let style: PlayStyle = 'pinch';

function playWith(next: PlayStyle): void {
  style = next;
  tracking.setStyle(style);
  coach.setStyle(style);
  stage!.fingerStyle = style === 'fingers';
  document.body.dataset.style = style;
  $('style').textContent = STYLES[style];
  $('style').setAttribute('aria-label', `Playing style: ${STYLES[style]}. Tap to change`);
}

$('style').addEventListener('click', () => {
  playWith(style === 'pinch' ? 'fingers' : 'pinch');
  try {
    localStorage.setItem(STYLE_STORE, style);
  } catch {
    // The choice will not be remembered next time; nothing else changes.
  }
  if (guide) showTarget();
  else coach.begin();
});

/** Two hands of fingers reach ten notes. The eleventh is played an octave down. */
const reach = (step: number) => (style === 'fingers' && step >= FINGER_STEPS ? step - HAND_KEYS : step);

/** Note names that ride on the fingertips. */
const keys = Array.from({ length: FINGER_STEPS }, () => {
  const el = document.createElement('span');
  $('keys').append(el);
  return { el, text: '', className: '' };
});

function placeKeys(): void {
  const shown = style === 'fingers' && screen === 'studio' ? stage!.keys() : [];
  const { clientWidth: w, clientHeight: h } = $('stage');
  const target = guide?.target ?? null;
  keys.forEach((key, i) => {
    const at = shown[i];
    key.el.style.opacity = at ? String(at.presence) : '0';
    if (!at) return;
    key.el.style.transform = `translate(${at.x * w}px, ${at.y * h}px) translate(-50%, -190%)`;
    const text = noteName(LADDER[at.step]);
    const name = at.down ? 'on' : target !== null && reach(target) === at.step ? 'next' : '';
    if (text !== key.text) key.el.textContent = key.text = text;
    if (name !== key.className) key.el.className = key.className = name;
  });
}

/* ---------- Following a solo ---------- */

/** Our own exercise, for trying the guide without a tab at hand. */
const PRACTICE_LICK = 'A4 C5 D5 E5 D5 C5 A4 G4 E4 G4 A4 C5 A4 G4 E4 D4 C4 D4 E4 G4 A4';
const STORE = 'visual-synth.solo';
const tab = $<HTMLTextAreaElement>('tab');
const playSolo = $<HTMLButtonElement>('play-solo');
let guide: SoloGuide | null = null;

function readSolo() {
  const notes = readNotes(tab.value);
  const solo = fitToLadder(notes, LADDER);
  playSolo.disabled = notes.length === 0;
  const lines: string[] = [];
  if (notes.length) {
    lines.push(`${notes.length} ${notes.length === 1 ? 'note' : 'notes'} found.`);
    if (solo.bent) lines.push(`${solo.bent} not on your ladder, so the closest note is used.`);
    else lines.push('All of them are on your ladder.');
    if (solo.shift % 12) {
      const by = Math.abs(solo.shift);
      lines.push(
        `Moved ${solo.shift > 0 ? 'up' : 'down'} ${by} ${by === 1 ? 'semitone' : 'semitones'} to fit, so it will not match the recording's key.`,
      );
    } else if (solo.shift) lines.push('Moved by whole octaves, so it stays in the same key.');
  } else if (tab.value.trim()) {
    lines.push('No notes found. A tab needs all six string lines, in standard tuning.');
  }
  $('fit').textContent = lines.join(' ');
  return solo;
}

/** Tracking rests while the sheet is open, so that typing does not play notes. */
function openSheet(): void {
  tracking.stop();
  try {
    tab.value ||= localStorage.getItem(STORE) ?? '';
  } catch {
    // Storage is off; start with an empty box.
  }
  readSolo();
  $('sheet').hidden = false;
}

function closeSheet(): void {
  tab.blur();
  $('sheet').hidden = true;
  if (screen === 'studio') tracking.start(camera.video);
}

$('solo').addEventListener('click', openSheet);
$('cancel-solo').addEventListener('click', closeSheet);
tab.addEventListener('input', readSolo);
$('lick').addEventListener('click', () => {
  tab.value = PRACTICE_LICK;
  readSolo();
});
playSolo.addEventListener('click', () => {
  const { steps } = readSolo();
  try {
    localStorage.setItem(STORE, tab.value);
  } catch {
    // It will not be remembered next time; nothing else changes.
  }
  coach.dismiss();
  choose('guitar');
  follow(new SoloGuide(steps));
  closeSheet();
});
$('again').addEventListener('click', () => guide && follow(new SoloGuide(guide.steps)));
$('stop-guide').addEventListener('click', () => follow(null));

function follow(next: SoloGuide | null): void {
  guide = next;
  $('guide').hidden = !guide;
  showTarget();
}

function guideAlong(frame: TrackingFrame): void {
  if (!guide) return;
  let moved = false;
  for (const e of frame.events) if ('step' in e && guide.hear(e.step, reach)) moved = true;
  if (moved) showTarget();
  else showProgress(frame);
  // Advice such as "Muted" matters more than the next note.
  $('guide').style.visibility = coach.speaking ? 'hidden' : 'visible';
}

function showTarget(): void {
  const target = guide?.target ?? null;
  stage?.setTarget(target === null ? null : reach(target));
  labels.forEach((el, step) => el.toggleAttribute('data-target', step === target));
  if (!guide) return;
  const upcoming = $('upcoming');
  upcoming.replaceChildren();
  let previous = guide.steps[guide.position - 1];
  for (const step of guide.steps.slice(guide.position, guide.position + 6)) {
    const el = document.createElement('span');
    const way = previous === undefined ? '' : step > previous ? '↑' : step < previous ? '↓' : '•';
    el.textContent = way + noteName(LADDER[step]);
    upcoming.append(el);
    previous = step;
  }
  showProgress(null);
}

function showProgress(frame: TrackingFrame | null): void {
  if (!guide) return;
  const { target, position, steps } = guide;
  let text = `${position} of ${steps.length}`;
  if (target === null) text = 'You played the whole solo';
  else if (style === 'fingers' && frame?.hands.length && !inReach(reach(target), frame)) {
    text = reach(target) < HAND_KEYS ? 'Move to the left half' : 'Move to the right half';
  } else if (position === 0) text = style === 'pinch' ? 'Pinch on the glowing line' : 'Bend the glowing finger';
  if ($('progress').textContent !== text) $('progress').textContent = text;
}

const inReach = (step: number, frame: TrackingFrame) =>
  frame.hands.some((h) => h.fingers?.some((f) => f.step === step));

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
  guideAlong(frame);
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
    if (document.hidden) return;
    stage!.draw(now, screen === 'studio' && audio.readWave(wave) ? wave : null);
    placeKeys();
  };
  requestAnimationFrame(loop);

  new ResizeObserver(() => {
    stage!.resize();
    tracking.setViewport({ aspect: stage!.aspect });
  }).observe($('stage'));

  try {
    if (localStorage.getItem(STYLE_STORE) === 'fingers') playWith('fingers');
  } catch {
    // Storage is off; start with pinching.
  }

  // Load the model while the home screen is up, so that starting feels instant.
  tracking.load().catch((e) => console.warn('Will retry when the user starts', e));
}
