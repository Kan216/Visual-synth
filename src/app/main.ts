import '@fontsource-variable/figtree';
import '@fontsource-variable/unbounded';
import '../ui/styles.css';
import { AudioEngine } from '../audio/engine';
import { patchOf } from '../audio/patches';
import type { Calibration, Layer, StageEvent, StringSpot, TrackingFrame } from '../core/types';
import type { Setup } from '../music/setup';
import { Stage } from '../render/stage';
import { lookForPaper } from '../tracking/findPaper';
import { Camera, CameraError, type CameraProblem } from '../tracking/camera';
import { TrackingClient } from '../tracking/client';
import { Coach, PRACTICE, type Way } from '../ui/coach';
import type { Gesture } from '../ui/demos';
import { $, setText } from '../ui/dom';
import { Overlays } from '../ui/overlays';
import { gesturesPage, libraryPage, sessionsPage, type Page } from '../ui/pages';
import { buildPanel, PANEL_TITLES, type PanelActions, type PanelName } from '../ui/panels';
import { PaperView } from '../ui/paperView';
import { PHRASES } from '../ui/phrases';
import { SoloPlayer } from '../ui/soloGuide';
import { Director, type Hands } from './director';
import { newId, Sessions, type Session } from './sessions';
import { load, save } from './store';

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
const sessions = new Sessions();
const coach = new Coach($('coach'));
const director = new Director((c) => audio.send(c), (c) => tracking.setPlay(c), load<Partial<Setup>>('setup', {}));
const solo = new SoloPlayer(director);
const startButton = $<HTMLButtonElement>('start');
const retryButton = $<HTMLButtonElement>('retry');
const readout = $('readout');

/** Hands are in the picture now. */
let handsSeen = false;
/** Bumped to call off a search for paper. */
let searches = 0;

type Screen = 'home' | 'studio' | 'notice' | 'page';
let screen: Screen = 'home';
/** Bumped whenever a start is abandoned, so a slow one cannot finish late. */
let attempt = 0;
let stage: Stage | null = null;
let overlays: Overlays | null = null;
let paper: PaperView | null = null;

try {
  stage = new Stage($<HTMLCanvasElement>('stage'));
  overlays = new Overlays(director, stage);
  paper = new PaperView(director, stage, {
    find: () => toast(handsSeen ? 'Take your hands off the paper first' : findPaper() ? 'The keys are on your paper' : 'No sheet found. Drag the corners onto it'),
    dragged: () => searches++,
  });
} catch (e) {
  console.error(e);
  notice('This phone cannot run Visual Synth', 'It needs a newer browser with WebGL 2.', '', null);
}

/* ---------- Moving between screens ---------- */

function go(next: Screen): void {
  // The phone's own back button leads home from anywhere.
  if (screen === 'home' && next !== 'home') history.pushState({ away: true }, '');
  screen = next;
  document.body.dataset.screen = next;
  $('notice').hidden = next !== 'notice';
}

addEventListener('popstate', () => {
  if (screen === 'home') return;
  if (panel || solo.sheetOpen) {
    // Back closes what is on top first.
    history.pushState({ away: true }, '');
    if (panel) openPanel(null);
    else solo.close();
  } else goHome(true);
});

function goHome(byBackButton = false): void {
  if (screen === 'home') return;
  if (page) closePage();
  leave();
  go('home');
  if (!byBackButton) {
    // Take our own entry off again, unless the button already did.
    if (history.state?.away) history.back();
  }
}

function notice(title: string, text: string, action: string, onAction: (() => void) | null): void {
  $('notice').querySelector('h2')!.textContent = title;
  $('notice').querySelector('p')!.textContent = text;
  retryButton.textContent = action;
  retryButton.hidden = !onAction;
  retryButton.onclick = onAction;
  $('back').hidden = !onAction;
  go('notice');
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string): void {
  const el = $('toast');
  el.textContent = text;
  el.dataset.on = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => delete el.dataset.on, 2200);
}

/* ---------- Starting and stopping ---------- */

/** What to do once the studio is open, in place of the usual lesson. */
let practice: Gesture | null = null;

async function perform(): Promise<void> {
  const mine = ++attempt;
  startButton.disabled = retryButton.disabled = true;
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

    if (page) closePage();
    briefTracker();
    director.sync();
    stage!.setVideo(camera.video);
    // Coming back from copying a tab, the solo sheet is still open. Tracking
    // starts when it closes.
    if (!solo.sheetOpen && !panel) tracking.start(camera.video);
    setStatus('Looking for your hands', '');
    go('studio');
    if (practice) coach.teach(PRACTICE[practice.id].lessons);
    else if (solo.following) coach.dismiss();
    else coach.begin();
    practice = null;
    void searchForPaper();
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
    if (mine === attempt) resetStart();
  }
}

/** Tells a tracker that has just been loaded everything it has to know. */
function briefTracker(): void {
  tracking.connectAudio(audio.openPort());
  tracking.setViewport({ aspect: stage!.aspect });
  if (calibration) tracking.calibrate(calibration);
  director.briefTracker();
  tracking.hangStrings(director.setup.strings);
}

function resetStart(): void {
  startButton.disabled = retryButton.disabled = false;
  startButton.textContent = 'Start performing';
}

/** Silence everything and let go of the camera. */
function halt(): void {
  attempt++;
  tracking.stop();
  camera.stop();
  stage?.setVideo(null);
  if (director.recording) director.record();
  void endTape();
  void audio.pause();
  keepAwake(false);
  resetStart();
}

/** Ends the performance, forgetting the solo in progress. */
function leave(): void {
  if (director.playing) director.play(false);
  halt();
  openPanel(null);
  $('sheet').hidden = true;
  solo.stop();
  practice = null;
}

startButton.addEventListener('click', perform);
$('close').addEventListener('click', () => goHome());
$('back').addEventListener('click', () => goHome());
$('help').addEventListener('click', () => {
  solo.stop();
  openPanel(null);
  coach.teach();
});

camera.onLost = () => {
  if (screen !== 'studio') return;
  halt();
  const [title, text] = CAMERA_HELP.busy;
  notice(title, text, 'Try again', perform);
};
tracking.prefer = load<'GPU' | 'CPU' | null>('delegate', null);
tracking.onHost = (delegate) => save('delegate', delegate);
tracking.onPause = () => {
  if (screen === 'studio') setStatus('One moment', 'muted');
};
tracking.onRestart = () => {
  if (screen !== 'studio' || !camera.active) return;
  briefTracker();
  if (!solo.sheetOpen && !panel) tracking.start(camera.video);
};
tracking.onFailure = (message) => {
  console.error('Tracking stopped:', message);
  halt();
  notice('Hand tracking stopped', 'It can be restarted right away.', 'Restart', perform);
};

// Leaving the app releases the camera at once, for privacy and battery.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (screen === 'page') {
    page?.pause?.();
    void audio.pause();
  }
  if (screen !== 'studio') return;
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

/* ---------- What the player has chosen ---------- */

let calibration = load<Calibration | null>('calibration', null);

/** Which lessons fit the way of playing chosen now. */
const wayNow = (): Way => director.guitarMode ?? (director.hands.style !== 'pinch' ? director.hands.style : director.hands.hands === 'split' ? 'split' : 'pinch');

director.onChange = () => {
  // While a saved session plays, what is in the studio is only set aside.
  if (!stopSession) {
    save('setup', director.setup);
    save('hands', director.hands);
    save('loops', director.loops);
  }
  show();
};

/** Brings everything on screen in line with the director. */
function show(): void {
  const { setup, plan, hands, playing } = director;
  stage?.setInstrument(plan.ladder.length, patchOf(setup.patch).family);
  if (stage) stage.noLadder = director.style !== null && director.style !== 'pinch';
  document.body.dataset.style = director.style ?? 'guitar';
  overlays?.rebuild();
  paper?.rebuild();
  coach.setWay(wayNow(), hands.swapped);

  const play = $('play');
  play.setAttribute('aria-pressed', String(playing));
  play.setAttribute('aria-label', playing ? 'Stop the beat' : 'Play the beat');
  setText($('bpm'), `${setup.bpm} BPM`);
  const { recording } = director;
  const record = $<HTMLButtonElement>('record');
  record.dataset.state = recording?.state ?? 'off';
  record.disabled = !recording && !director.canRecord;
  setText(record.querySelector('span')!, !recording ? 'Record' : recording.state === 'on' ? `${Math.ceil(recording.beatsLeft)} left` : 'Get ready');
  $<HTMLButtonElement>('undo').disabled = !director.canUndo;
  refreshPanel?.();
}

$('play').addEventListener('click', () => director.play(!director.playing));
$('record').addEventListener('click', () => {
  openPanel(null);
  director.record();
});
$('undo').addEventListener('click', () => director.undo());

audio.onReport = (report) => {
  switch (report.type) {
    case 'beat': {
      if (report.playing) stage?.beat(report.beat % 4 === 0);
      const counting = report.playing && report.beat < 0;
      setText($('count'), counting ? String(-report.beat) : '');
      if (report.playing !== director.playing) {
        director.playing = report.playing;
        show();
      }
      break;
    }
    case 'recording':
      director.recording = report.state === 'off' ? null : { state: report.state, beatsLeft: report.beatsLeft };
      show();
      break;
    case 'recorded':
      if (director.recorded(report.layer)) toast('Loop added');
      else toast('Nothing was played, so no loop was made');
      break;
    case 'chord':
      director.chordAt = report.index;
      break;
    case 'load':
      audioLoad = report.share;
      break;
  }
};

/* ---------- Panels ---------- */

let panel: PanelName | null = null;
let refreshPanel: (() => void) | null = null;
let styleBefore = director.style;

const panelActions: PanelActions = {
  solo: () => {
    openPanel(null);
    solo.open();
  },
  teach: () => {
    openPanel(null);
    coach.teach();
  },
  recalibrate: () => {
    calibration = null;
    save('calibration', null);
    openPanel(null);
    tracking.calibrate(null);
    toast('Hold up an open palm, then pinch');
  },
  clearStrings: () => {
    tracking.hangStrings([]);
    rememberStrings([]);
    refreshPanel?.();
  },
  saveSession: (name) => keep(name, null),
  tape: () => {
    openPanel(null);
    startTape();
  },
  canTape: AudioEngine.canTape,
  preview: listenTo,
};

/** Hands rest while a panel is open, so reaching for the screen plays nothing. The music goes on. */
function openPanel(next: PanelName | null): void {
  if (next === panel) return;
  const was = panel;
  panel = next;
  $('panel').hidden = !next;
  for (const b of document.querySelectorAll<HTMLElement>('[data-panel]')) b.setAttribute('aria-pressed', String(b.dataset.panel === next));
  if (!next) {
    refreshPanel = null;
    $('panel-body').replaceChildren();
    audio.send({ type: 'preview', patch: director.setup.patch, effects: director.setup.effects, notes: [] });
    if (screen === 'studio' && !solo.sheetOpen) tracking.start(camera.video);
    if (screen === 'studio' && was) {
      setStatus('Looking for your hands', '');
      if (director.style === 'paper' && styleBefore !== 'paper') void searchForPaper();
      // A new way of playing introduces itself the first time.
      if (!solo.following) coach.begin();
    }
    return;
  }
  if (!was) {
    tracking.stop();
    styleBefore = director.style;
  }
  coach.dismiss();
  setStatus('Hands are resting', '');
  setText($('panel-title'), PANEL_TITLES[next]);
  const { body, refresh } = buildPanel(next, director, panelActions);
  $('panel-body').replaceChildren(...body);
  $('panel').scrollTop = 0;
  refreshPanel = refresh;
}

for (const b of document.querySelectorAll<HTMLElement>('[data-panel]')) {
  b.addEventListener('click', () => openPanel(panel === b.dataset.panel ? null : (b.dataset.panel as PanelName)));
}
$('panel-done').addEventListener('click', () => openPanel(null));

function listenTo(patch: string): void {
  const p = patchOf(patch);
  audio.send({ type: 'preview', patch, effects: p.effects, notes: PHRASES[p.family] });
}

solo.onOpen = () => tracking.stop();
solo.onClose = () => {
  if (screen === 'studio') tracking.start(camera.video);
};
solo.onTarget = () => {
  stage?.setTarget(solo.target);
  document.body.toggleAttribute('data-solo', solo.following);
};
coach.onTeaching = (on) => document.body.toggleAttribute('data-teaching', on);

/* ---------- Paper ---------- */

/** Lays the keys on a sheet of paper, if there is one to see. */
function findPaper(): boolean {
  const quad = lookForPaper(camera.video, stage!.aspect);
  if (quad) director.setHands({ paper: quad });
  return !!quad;
}

/** Looks by itself for a while, since the phone never stands in the same place twice. */
async function searchForPaper(): Promise<void> {
  const mine = ++searches;
  for (let i = 0; i < 60 && screen === 'studio' && director.style === 'paper' && mine === searches; i++) {
    // A hand on the sheet would be taken for a part of it.
    if (i && !handsSeen && findPaper()) return toast('The keys are on your paper');
    await new Promise((ok) => setTimeout(ok, 500));
  }
}

/* ---------- Keeping things ---------- */

const defaultName = (setup: Setup) => {
  const at = new Date();
  const mood = setup.mood && setup.mood[0].toUpperCase() + setup.mood.slice(1);
  return `${mood ?? patchOf(setup.patch).name}, ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
};

async function keep(name: string, take: Session['take']): Promise<boolean> {
  const { setup, loops, mix } = director;
  try {
    await sessions.save({ id: newId(), name: name.trim() || defaultName(setup), savedAt: Date.now(), setup, loops, mix, take });
    savedLoops = loops;
    toast('Saved in Sessions');
    return true;
  } catch (e) {
    console.error(e);
    toast('It could not be saved. The phone may be full');
    return false;
  }
}

/** The loops as they were last saved, to know if there is anything to lose. */
let savedLoops: Layer[] | null = null;
let tapeStarted = 0;

function startTape(): void {
  audio.startTape();
  tapeStarted = performance.now();
  $('tape').hidden = false;
  showTape();
}

function showTape(): void {
  if (!tapeStarted) return;
  const s = Math.floor((performance.now() - tapeStarted) / 1000);
  setText($('tape'), `Stop ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
}

async function endTape(): Promise<void> {
  if (!tapeStarted) return;
  const seconds = (performance.now() - tapeStarted) / 1000;
  tapeStarted = 0;
  $('tape').hidden = true;
  const sound = await audio.stopTape();
  if (sound?.size) await keep('', { audio: sound, seconds });
}
$('tape').setAttribute('aria-label', 'Stop recording the performance and save it');
$('tape').addEventListener('click', () => void endTape());

/* ---------- Pages outside the studio ---------- */

let page: Page | null = null;

function openPage(next: Page): void {
  page?.close?.();
  page = next;
  setText($('page-title'), next.title);
  $('page-body').replaceChildren(...next.body);
  $('page').scrollTop = 0;
  go('page');
}

function closePage(): void {
  page?.close?.();
  page = null;
  $('page-body').replaceChildren();
}

$('page-back').addEventListener('click', () => goHome());

$('open-library').addEventListener('click', () => {
  openPage(libraryPage(() => director.setup.patch, {
    listen: (patch) => {
      director.setPatch(patch);
      void audio.start().then(() => screen === 'page' && listenTo(patch));
    },
    perform: (patch) => {
      if (patch !== director.setup.patch) director.setPatch(patch);
      void perform();
    },
  }));
});

$('open-learn').addEventListener('click', () => {
  openPage(gesturesPage((gesture) => {
    const { way } = PRACTICE[gesture.id];
    if (way === 'easy' || way === 'chord' || way === 'lead') {
      if (!director.isGuitar) director.setPatch('guitar');
      director.change({ guitarMode: way });
    } else {
      if (director.guitarMode) director.setPatch('lead');
      director.setHands({ style: way === 'fingers' || way === 'strings' || way === 'paper' ? way : 'pinch', hands: way === 'split' ? 'split' : 'both' });
    }
    practice = gesture;
    void perform();
  }));
});

/** Plays what a session holds, without the camera. */
const player = new Audio();
let stopSession: (() => void) | null = null;

function playSession(session: Session | null, ended: () => void): void {
  stopSession?.();
  stopSession = null;
  if (!session) return;
  if (session.take) {
    const url = URL.createObjectURL(session.take.audio);
    player.src = url;
    player.onended = ended;
    void player.play().catch(ended);
    stopSession = () => {
      player.pause();
      player.onended = null;
      URL.revokeObjectURL(url);
    };
    return;
  }
  // Loops are played by the band itself. What was in the studio comes back after.
  const { setup, loops, mix } = director;
  let stopped = false;
  void audio.start().then(() => {
    if (stopped) return;
    director.open(session.setup, session.loops, session.mix);
    director.play(true);
  });
  stopSession = () => {
    stopped = true;
    director.play(false);
    director.open(setup, loops, mix);
    void audio.pause();
  };
}

$('open-sessions').addEventListener('click', async () => {
  let list: Session[] = [];
  try {
    list = await sessions.all();
  } catch (e) {
    console.error(e);
  }
  openPage(sessionsPage(list, {
    play: playSession,
    open: async (session) => {
      playSession(null, () => {});
      // Never lose loops that are only in the studio.
      const unsaved = director.loops.length > 0 && director.loops !== savedLoops;
      if (unsaved && !(await keep('Before opening ' + session.name, null))) return;
      director.open(session.setup, session.loops, session.mix);
      savedLoops = session.loops;
      void perform();
    },
    rename: (session, name) => void sessions.save(Object.assign(session, { name })).catch(console.error),
    remove: (session) => void sessions.remove(session.id).catch(console.error),
    perform,
  }));
});

/* ---------- While performing ---------- */

let frames = 0;
let cameraFps = 0;
let picturesBefore = 0;
let trackingFps = 0;
let countedAt = performance.now();
let latency = 0;
let inference = 0;
let audioLoad = 0;

/** Strings stay where they were hung, also after leaving the app. */
function rememberStrings(strings: StringSpot[]): void {
  director.keepStrings(strings);
  save('setup', director.setup);
}

/** What the hands did, in words, for the readout. */
const log: string[] = [];
function note(e: StageEvent, frame: TrackingFrame): void {
  const name = 'step' in e ? (frame.strings ? director.stringName(e.step) : (director.plan.labels[e.step] ?? '')) : '';
  const text: Partial<Record<StageEvent['type'], string>> = {
    noteOn: director.style === 'paper' ? `tap > play ${name}` : `pinch or press > play ${name}`,
    pluck: `flick > play ${name}`,
    string: `let go > string is ${name}`,
    stringGone: 'ends together > string gone',
    strum: 'stroke > strum',
    pick: 'flick > pick',
    swipe: 'swipe > next effect',
    mute: 'fist > silence',
    activate: 'open palm > awake',
  };
  if (!text[e.type]) return;
  log.push(text[e.type]!);
  if (log.length > 6) log.shift();
  if (!readout.hidden) showReadout();
}

tracking.onFrame = (frame: TrackingFrame) => {
  if (screen !== 'studio') return;
  stage!.show(frame);
  handsSeen = frame.hands.length > 0;
  coach.update(frame);
  solo.update(frame, coach.speaking);
  overlays!.show(frame, solo.target);
  for (const e of frame.events) {
    if (e.type === 'swipe') toast(director.stepEffect(e.direction));
    if (e.type === 'string' || e.type === 'stringGone') rememberStrings(frame.strings!.filter((s) => !s.held).map(({ ax, ay, bx, by }) => ({ ax, ay, bx, by })));
    note(e, frame);
  }
  if (frame.learned) {
    calibration = frame.learned;
    save('calibration', calibration);
  }
  if (!audio.running) setStatus('Tap to turn the sound back on', 'muted');
  else if (frame.instrument === 'muted') setStatus('Muted', 'muted');
  else if (frame.volume !== null) setStatus(`Volume ${Math.round(frame.volume * 100)}%`, 'good');
  else if (frame.hands.length) setStatus(frame.hands.length > 1 ? 'Two hands' : 'One hand', 'good');
  else setStatus('Looking for your hands', '');

  frames++;
  latency += (performance.timeOrigin + performance.now() - frame.capturedAt - latency) * 0.1;
  inference += (frame.inferenceMs - inference) * 0.1;
};

function setStatus(text: string, tone: string): void {
  setText($('status').querySelector('span')!, text);
  $('status').dataset.tone = tone;
}

$('status').addEventListener('click', () => {
  if (!audio.running) return;
  readout.hidden = !readout.hidden;
  $('status').setAttribute('aria-expanded', String(!readout.hidden));
});

// A phone call or alarm can stop the audio. Any tap brings it back.
document.addEventListener('pointerdown', () => {
  if (screen === 'studio' && !audio.running) void audio.start();
});

setInterval(() => {
  const now = performance.now();
  trackingFps = (frames * 1000) / (now - countedAt);
  const pictures = camera.pictures;
  cameraFps = Math.max(0, ((pictures - picturesBefore) * 1000) / (now - countedAt));
  picturesBefore = pictures;
  frames = 0;
  countedAt = now;
  showTape();
  if (screen === 'studio' && !readout.hidden) showReadout();
}, 1000);

function showReadout(): void {
  readout.textContent = [
    `Camera    ${cameraFps.toFixed(0)} fps${tracking.cameraDelay > 1 ? `, ${tracking.cameraDelay.toFixed(0)} ms late` : ''}`,
    `Tracking  ${trackingFps.toFixed(0)} fps (${tracking.host})`,
    `Model     ${inference.toFixed(0)} ms`,
    `Camera to gesture  ${latency.toFixed(0)} ms`,
    `Audio output       ${audio.outputLatencyMs.toFixed(0)} ms`,
    `Audio load         ${Math.round(audioLoad * 100)}%`,
    `Drawing   ${stage!.fps.toFixed(0)} fps`,
    '',
    ...log,
  ].join('\n');
}

/* ---------- Drawing ---------- */

if (stage) {
  const wave = new Float32Array(1024);
  let drawnAt = 0;
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    // Sixty times a second is plenty. The rest of a fast screen's frames are
    // better spent on finding hands.
    if (document.hidden || now - drawnAt < 11) return;
    drawnAt = now;
    stage!.draw(now, screen !== 'home' && audio.readWave(wave) ? wave : null);
    if (screen === 'studio') {
      overlays!.place(solo.target);
      paper!.place(solo.target);
    }
    page?.draw?.(now);
  };
  requestAnimationFrame(loop);

  new ResizeObserver(() => {
    stage!.resize();
    tracking.setViewport({ aspect: stage!.aspect });
  }).observe($('stage'));

  // The playing style had a store of its own before there were other choices.
  let old: Partial<Hands> = {};
  try {
    if (localStorage.getItem('visual-synth.style') === 'fingers') old = { style: 'fingers' };
  } catch {
    // Storage is off; start with pinching.
  }
  director.loops = load<Layer[]>('loops', []);
  director.setHands(load<Partial<Hands>>('hands', old));

  // Load the model while the home screen is up, so that starting feels instant.
  tracking.load().catch((e) => console.warn('Will retry when the user starts', e));
}
