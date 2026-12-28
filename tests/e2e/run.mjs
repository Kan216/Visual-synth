// Runs the built app in Chromium with a clip of real hands as its camera and
// checks what the user would get: the right gestures, and sound at the output.
//
//   npm run build && python3 tests/e2e/make_clip.py tests/e2e/output && npm run test:e2e
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'tests/e2e/output');
const clip = join(out, 'camera.mjpeg');
const keysClip = join(out, 'keys.mjpeg');
if (!existsSync(clip) || !existsSync(keysClip)) throw new Error('No camera clip yet: run make_clip.py first (see the top of this file)');
const timeline = JSON.parse(readFileSync(join(out, 'timeline.json'), 'utf8'));
const length = timeline.at(-1).end;

const PORT = 4179;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: root, detached: true });
const stopServer = () => {
  try {
    process.kill(-server.pid);
  } catch {}
};
process.on('exit', stopServer);
await new Promise((ok, no) => {
  server.stdout.on('data', (d) => String(d).includes(String(PORT)) && ok());
  server.on('exit', () => no(new Error('The preview server did not start. Is another one running?')));
});

const launch = (withCamera, film = clip) =>
  chromium.launch({
    args: [
      '--autoplay-policy=user-gesture-required',
      ...(withCamera
        ? [
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-video-capture=${film}`,
            '--use-fake-ui-for-media-stream',
          ]
        : []),
    ],
  });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

async function play() {
  const browser = await launch(true);
  const page = await (await browser.newContext(phone)).newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(r));

  // Listen in from outside: tracking results, and the final audio signal.
  await page.addInitScript(() => {
    const log = (window.__log = { frames: [], sound: [] });
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', (e) => {
          if (e.data.type === 'ready') log.ready = e.data.delegate;
          if (e.data.type !== 'result') return;
          const f = e.data.frame;
          log.frames.push({
            t: performance.now(),
            lag: performance.timeOrigin + performance.now() - f.capturedAt,
            model: f.inferenceMs,
            state: f.instrument,
            events: f.events,
            hands: f.hands.map(({ id, side, pose, step, sounding, size, visible }) => ({ id, side, pose, step, sounding, size, visible })),
          });
        });
      }
    };
    const read = AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData = function (b) {
      read.call(this, b);
      let s = 0;
      for (const v of b) s += v * v;
      log.sound.push({ t: performance.now(), rms: Math.sqrt(s / b.length) });
    };
  });

  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForFunction(() => window.__log.ready, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(out, 'home.png') });
  await page.tap('#start');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 20000 });
  await page.tap('#status');

  const started = Date.now();
  const shots = [2.4, 3.4, 6.8, 7.8, 9.8, 16.3];
  while (Date.now() - started < length * 1000) {
    if (shots.length && Date.now() - started > shots[0] * 1000) {
      await page.screenshot({ path: join(out, `studio-${shots.shift()}.png`) });
    }
    await page.waitForTimeout(50);
  }
  const readout = await page.textContent('#readout');
  const log = await page.evaluate(() => window.__log);
  await page.tap('#close');
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => ({
    screen: document.body.dataset.screen,
    n: window.__log.frames.length,
  }));
  await page.waitForTimeout(500);
  const still = await page.evaluate(() => window.__log.frames.length);
  await browser.close();
  writeFileSync(join(out, 'log.json'), JSON.stringify(log));

  console.log(`\n${readout}\n`);
  const names = log.frames.flatMap((f) => f.events.map((e) => ({ ...e, t: f.t })));
  const story = names.map((e) => e.type).filter((n, i, a) => n !== 'noteGlide' || a[i - 1] !== n);
  console.log('Story:', story.join(' > '), '\n');

  const sequence = ['activate', 'noteOn', 'noteOn', 'noteOn', 'noteGlide', 'mute', 'activate', 'noteOn', 'noteOn', 'noteOn'];
  check('every gesture, in order, with nothing extra', JSON.stringify(story.slice(0, 10)) === JSON.stringify(sequence));
  const glide = names.slice(names.findIndex((e) => e.type === 'noteGlide')).filter((e) => e.type === 'noteGlide').map((e) => e.step);
  check('raising the hand climbs the scale', glide.length >= 3 && glide.every((s, i) => i === 0 || s > glide[i - 1]), glide.join(' '));
  check('both hands are tracked and play at once', log.frames.some((f) => f.hands.filter((h) => h.sounding).length === 2));
  check('hands are told apart', log.frames.some((f) => new Set(f.hands.map((h) => h.side)).size === 2));

  const between = (a, b) => log.sound.filter((s) => s.t >= a && s.t < b).map((s) => s.rms);
  const mean = (x) => x.reduce((a, b) => a + b, 0) / (x.length || 1);
  const notes = names.filter((e) => e.type === 'noteOn');
  const first = notes[0].t;
  check('silent before the first note', Math.max(...between(0, first - 150)) < 1e-4);
  check('sound at the output while pinching', mean(between(first + 100, first + 500)) > 0.02, `rms ${mean(between(first + 100, first + 500)).toFixed(3)}`);
  const mute = names.find((e) => e.type === 'mute').t;
  const wake = names.find((e) => e.type === 'activate' && e.t > mute).t;
  check('fist silences it, and a pinch while muted stays silent', mean(between(wake - 200, wake)) < 0.01, `rms ${mean(between(wake - 200, wake)).toFixed(4)}`);
  const lost = log.frames.find((f) => f.t > notes[3].t + 300 && f.hands.length === 0);
  check('a note ends when its hand leaves', Boolean(lost) && log.frames.filter((f) => f.t > notes[3].t && f.t < lost.t).at(-1).hands[0].sounding);

  check('nothing was requested from any other server', requests.every((r) => /^(http:\/\/localhost|blob:|data:)/.test(r.url())), requests.map((r) => r.url()).filter((u) => !/^(http:\/\/localhost|blob:|data:)/.test(u)).join(' '));
  check('nothing was uploaded', requests.every((r) => r.method() === 'GET'));
  check('closing goes home and stops tracking', after.screen === 'home' && still === after.n);
  check('no page errors', errors.length === 0, errors.join('; '));
}

/** A camera that is refused, and a phone without one (this machine, really). */
async function noCamera() {
  const browser = await launch(false);
  const cases = { denied: /needs your camera/, missing: /No camera found/ };
  for (const [name, expected] of Object.entries(cases)) {
    const page = await (await browser.newContext(phone)).newPage();
    if (name === 'denied') {
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      });
    }
    await page.goto(`http://localhost:${PORT}/`);
    await page.tap('#start');
    await page.waitForSelector('#notice:not([hidden])', { timeout: 20000 });
    const title = await page.textContent('#notice h2');
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `${name}.png`) });
    await page.tap('#back');
    const screen = await page.evaluate(() => document.body.dataset.screen);
    check(`camera ${name}: explained, with a way back`, expected.test(title) && screen === 'home', title);
  }
  await browser.close();
}

/** A browser whose workers cannot run the model; then leaving and coming back. */
async function fallback() {
  const browser = await launch(true);
  const page = await (await browser.newContext(phone)).newPage();
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() {
        throw new Error('no workers here');
      }
    };
    const read = AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData = function (b) {
      read.call(this, b);
      if (b.some((v) => Math.abs(v) > 0.05)) window.__heard = true;
    };
  });
  const heard = async () => {
    await page.evaluate(() => (window.__heard = false));
    return page.waitForFunction(() => window.__heard, null, { timeout: 15000 }).then(() => true, () => false);
  };
  await page.goto(`http://localhost:${PORT}/`);
  await page.tap('#start');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
  await page.tap('#status');
  const played = await heard();
  await page.waitForTimeout(1200);
  const host = await page.textContent('#readout');
  check('plays without a tracking worker', played && /main thread/.test(host));

  await page.tap('#close');
  await page.tap('#start');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 20000 });
  check('plays again after closing and restarting', await heard());

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(300);
  const paused = await page.evaluate(() => ({
    title: document.querySelector('#notice h2').textContent,
    camera: document.querySelector('video')?.srcObject ?? null,
  }));
  await page.evaluate(() => delete document.hidden);
  await page.tap('#retry');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 20000 });
  check('pauses when the app is left, and continues', paused.title === 'Paused' && (await heard()));
  await browser.close();
}

/** Pasting a solo, leaving to copy it, and then playing it on guitar with real hands. */
async function solo() {
  const browser = await launch(true);
  const page = await (await browser.newContext(phone)).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const read = AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData = function (b) {
      read.call(this, b);
      if (b.some((v) => Math.abs(v) > 0.05)) window.__heard = true;
    };
  });
  await page.goto(`http://localhost:${PORT}/`);
  await page.tap('#start');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
  await page.tap('#solo');
  await page.fill('#tab', 'not a solo');
  check('nonsense cannot be played', await page.isDisabled('#play-solo'));

  // The clip's third pinch slides up through exactly these notes. As a tab,
  // written an octave lower, so it also has to be moved.
  await page.fill('#tab', ['e|---------|', 'B|---------|', 'G|-------5-|', 'D|-2-5-7---|', 'A|---------|', 'E|---------|'].join('\n'));
  const fit = await page.textContent('#fit');
  check('a tab is read and fitted', /4 notes found/.test(fit) && /same key/.test(fit), fit);
  await page.screenshot({ path: join(out, 'solo-sheet.png') });

  const hide = (hidden) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { value: h, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await hide(false);
  await page.tap('#retry');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 20000 });
  check('the solo is still there after leaving the app', await page.isVisible('#sheet'));

  await page.evaluate(() => (window.__heard = false));
  await page.tap('#play-solo');
  check('it switches to guitar', (await page.textContent('#instrument')) === 'Guitar');
  await page.waitForFunction(() => /[1-3] of 4/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 }).catch(() => {});
  await page.screenshot({ path: join(out, 'solo-playing.png') });
  const finished = await page
    .waitForFunction(() => /whole solo/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 })
    .then(() => true, () => false);
  check('hands can play it to the end', finished && (await page.evaluate(() => window.__heard)), await page.textContent('#progress'));
  await page.tap('#stop-guide');
  await page.tap('#instrument');
  check('the guide closes and the synth comes back', (await page.isHidden('#guide')) && (await page.textContent('#instrument')) === 'Synth');
  check('no page errors in solo', errors.length === 0, errors.join('; '));
  await browser.close();
}

/** Fingers as keys: real folded fingers, both octaves, and a solo. */
async function fingers() {
  const browser = await launch(true, keysClip);
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('visual-synth.coached', '1');
    window.__frames = [];
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', (e) => e.data.type === 'result' && window.__frames.push(e.data.frame));
      }
    };
  });
  await page.goto(`http://localhost:${PORT}/`);
  await page.tap('#start');
  await page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
  await page.tap('#style');
  check('fingers can be chosen, and are explained', /Fingers/.test(await page.textContent('#style')) && (await page.isVisible('#skip')));
  await page.tap('#skip');

  // Listen to one whole pass of the clip, wherever in it we came in.
  const passed = JSON.parse(readFileSync(join(out, 'keys-timeline.json'), 'utf8')).at(-1).end;
  await page.evaluate(() => (window.__frames = []));
  await page.waitForFunction(() => window.__frames.some((f) => f.hands.some((h) => h.fingers?.[1].down || h.fingers?.[2].down)), null, { timeout: 20000 }).catch(() => {});
  await page.screenshot({ path: join(out, 'fingers.png') });
  await page.waitForTimeout(passed * 1000);
  const frames = await page.evaluate(() => window.__frames);
  const chords = [];
  for (const f of frames) {
    const steps = f.hands.flatMap((h) => (h.fingers ?? []).filter((k) => k.down).map((k) => k.step)).sort((a, b) => a - b).join('+');
    if (steps && chords.at(-1) !== steps) chords.push(steps);
    if (!steps) chords.push('');
  }
  const heard = new Set(chords);
  const list = [...heard].filter(Boolean).join(' ');
  check('a folded thumb plays its note alone', heard.has('4'), list);
  check('two folded fingers play together', [...heard].some((c) => /(^|\+)1\+2(\+|$)/.test(c)), list);
  check('each hand has its own octave', [...heard].some((c) => c.split('+').some((s) => +s >= 5) && c.split('+').some((s) => s && +s < 5)), list);
  check('a fist still mutes', frames.some((f) => f.events.some((e) => e.type === 'mute')));

  await page.tap('#solo');
  await page.fill('#tab', 'G4 D4');
  await page.tap('#play-solo');
  await page.waitForFunction(() => document.querySelector('#keys .next'), null, { timeout: 15000 }).catch(() => {});
  await page.screenshot({ path: join(out, 'fingers-solo.png') });
  const finished = await page
    .waitForFunction(() => /whole solo/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 })
    .then(() => true, () => false);
  check('fingers can play a solo', finished, await page.textContent('#progress'));

  await page.reload();
  check('the choice is remembered', (await page.textContent('#style')) === 'Fingers');
  check('no page errors in fingers', errors.length === 0, errors.join('; '));
  await browser.close();
}

const scenarios = { play, noCamera, fallback, solo, fingers };
const wanted = process.argv.slice(2);
const chosen = Object.keys(scenarios).filter((name) => !wanted.length || wanted.includes(name));
// `play` measures timing, so it gets the machine to itself. The rest can share.
if (chosen.includes('play')) await play();
await Promise.all(chosen.filter((name) => name !== 'play').map((name) => scenarios[name]()));
stopServer();
console.log(failures.length ? `\n${failures.length} failed` : '\nAll passed');
process.exit(failures.length ? 1 : 0);
