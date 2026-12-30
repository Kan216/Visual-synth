// Runs the built app in Chromium with a clip of real hands as its camera and
// checks what the user would get: the right gestures, and sound at the output.
//
//   npm run build && python3 tests/e2e/make_clip.py tests/e2e/output && npm run test:e2e
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'tests/e2e/output');
const clip = join(out, 'camera.mjpeg');
const film = (name) => join(out, `${name}.mjpeg`);
const keysClip = film('keys');
if (!['camera', 'keys', 'moves', 'guitar', 'strings', 'paper'].every((n) => existsSync(film(n)))) throw new Error('No camera clip yet: run make_clip.py first (see the top of this file)');
const timeline = JSON.parse(readFileSync(join(out, 'timeline.json'), 'utf8'));
const length = timeline.at(-1).end;

const PORT = Number(process.env.PORT ?? 4179);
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

/** Listens in from outside: tracking results in __frames, and __heard when there is sound. */
const spy = (taught) => {
  if (taught) for (const way of ['', '.fingers', '.strings', '.paper', '.split', '.easy', '.chord', '.lead']) localStorage.setItem('visual-synth.coached' + way, '1');
  window.__frames = [];
  const Real = window.Worker;
  window.Worker = class extends Real {
    constructor(...a) {
      super(...a);
      window.__worker = this;
      this.addEventListener('message', (e) => e.data.type === 'result' && window.__frames.push(e.data.frame));
    }
  };
  const read = AnalyserNode.prototype.getFloatTimeDomainData;
  AnalyserNode.prototype.getFloatTimeDomainData = function (b) {
    read.call(this, b);
    if (b.some((v) => Math.abs(v) > 0.03)) window.__heard = true;
  };
};
async function openPage(browser, name, taught = true) {
  const page = await (await browser.newContext(phone)).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(spy, taught);
  await page.goto(`http://localhost:${PORT}/`);
  const press = (text) => page.getByRole('button', { name: text, exact: true }).first().tap({ timeout: 8000 });
  return {
    page, press,
    start: async () => {
      await page.tap('#start');
      await page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
    },
    panel: (which) => page.tap(`[data-panel=${which}]`),
    heard: async (timeout = 6000) => {
      await page.evaluate(() => (window.__heard = false));
      return page.waitForFunction(() => window.__heard, null, { timeout }).then(() => true, () => false);
    },
    until: (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false),
    shot: (file) => page.screenshot({ path: join(out, `${file}.png`) }),
    end: () => check(`no page errors in ${name}`, errors.length === 0, errors.join('; ')),
  };
}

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
  await page.tap('#skip');
  await page.tap('[data-panel=music]');
  await page.getByRole('button', { name: 'Open solo guide' }).tap();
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
  const patch = () => page.evaluate(() => JSON.parse(localStorage.getItem('visual-synth.setup')).patch);
  check('it switches to guitar', (await patch()) === 'guitar');
  await page.waitForFunction(() => /[1-3] of 4/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 }).catch(() => {});
  await page.screenshot({ path: join(out, 'solo-playing.png') });
  const finished = await page
    .waitForFunction(() => /whole solo/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 })
    .then(() => true, () => false);
  check('hands can play it to the end', finished && (await page.evaluate(() => window.__heard)), await page.textContent('#progress'));
  await page.tap('#stop-guide');
  await page.waitForTimeout(400);
  await page.tap('[data-panel=sound]');
  await page.getByRole('button', { name: 'Synth Lead' }).tap();
  check('the guide closes and the synth comes back', (await page.isHidden('#guide')) && (await patch()) === 'lead');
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
  await page.tap('[data-panel=hands]');
  await page.getByRole('button', { name: 'Finger keys' }).tap();
  await page.tap('#panel-done');
  await page.waitForTimeout(400);
  check('fingers can be chosen, and are explained', await page.isVisible('#skip'));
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

  await page.tap('[data-panel=music]');
  await page.getByRole('button', { name: 'Open solo guide' }).tap();
  await page.fill('#tab', 'G4 D4');
  await page.tap('#play-solo');
  await page.waitForFunction(() => document.querySelector('#keys .next'), null, { timeout: 15000 }).catch(() => {});
  await page.screenshot({ path: join(out, 'fingers-solo.png') });
  const finished = await page
    .waitForFunction(() => /whole solo/.test(document.querySelector('#progress').textContent), null, { timeout: 25000 })
    .then(() => true, () => false);
  check('fingers can play a solo', finished, await page.textContent('#progress'));

  await page.reload();
  check('the choice is remembered', (await page.evaluate(() => document.body.dataset.style)) === 'fingers');
  check('no page errors in fingers', errors.length === 0, errors.join('; '));
  await browser.close();
}

/** Swiping through effects, and volume from the distance between real hands. */
async function moves() {
  const browser = await launch(true, film('moves'));
  const t = await openPage(browser, 'moves');
  await t.start();
  await t.until(() => window.__frames.some((f) => f.events.some((e) => e.type === 'swipe')));
  await t.shot('swipe');
  const first = await t.page.textContent('#toast');
  await t.page.waitForTimeout(9200);
  const frames = await t.page.evaluate(() => window.__frames);
  const swipes = frames.flatMap((f) => f.events.filter((e) => e.type === 'swipe').map((e) => e.direction));
  check('swipes change the effect, both ways', swipes.includes(1) && swipes.includes(-1), `${first}; ${swipes.join(' ')}`);
  check('one swipe counts once', swipes.every((d, i) => i === 0 || d !== swipes[i - 1]), swipes.join(' '));
  const playing = frames.filter((f) => f.volume !== null && f.hands.some((h) => h.sounding)).map((f) => f.volume);
  check('hands apart are loud, together quiet', Math.min(...playing) < 0.45 && Math.max(...playing) > 0.8, `${Math.min(...playing).toFixed(2)} to ${Math.max(...playing).toFixed(2)}`);
  t.end();
  await browser.close();
}

/** Air guitar with two real hands: chords, strums both ways, and one stroke, one strum. */
async function guitar() {
  const browser = await launch(true, film('guitar'));
  const t = await openPage(browser, 'guitar', false);
  await t.start();
  await t.page.tap('#skip');
  await t.panel('sound');
  await t.press('Electric Guitar');
  await t.press('Chords');
  await t.press('Crunch');
  await t.page.tap('#panel-done');
  check('the chord guitar explains itself', await t.until(() => /neck|strings/.test(document.querySelector('#coach p').textContent)));
  const taught = await t.until(() => !document.body.hasAttribute('data-teaching'), null, 25000);
  check('its lesson can be finished with real hands', taught, await t.page.textContent('#coach p'));
  await t.page.evaluate(() => (window.__frames = []));
  await t.until(() => window.__frames.some((f) => f.events.some((e) => e.type === 'strum')));
  await t.shot('guitar');
  await t.page.waitForTimeout(6000);
  const frames = await t.page.evaluate(() => window.__frames);
  const strums = frames.flatMap((f) => f.events.filter((e) => e.type === 'strum').map((e) => ({ down: e.down, chord: f.guitar.chord })));
  const story = strums.map((s) => (s.down ? 'down' : 'up')).join(' ');
  check('three strokes make three strums a round', /down up down/.test(story) && strums.length >= 3 && strums.length <= 5, story);
  check('the neck hand changes the chord', new Set(strums.map((s) => s.chord)).size >= 2, strums.map((s) => s.chord).join(' '));
  check('and it is heard', await t.heard(8000));
  await t.panel('sound');
  await t.press('Lead');
  await t.page.tap('#panel-done');
  await t.page.waitForTimeout(300);
  await t.page.tap('#skip');
  const picked = await t.until(() => window.__frames.some((f) => f.guitar?.mode === 'lead' && f.events.some((e) => e.type === 'pick')));
  await t.shot('guitar-lead');
  check('lead guitar picks a string', picked);
  t.end();
  await browser.close();
}

/** Making a piece: mood, beat, a loop, undo, a recorded performance, and finding it all again. */
async function studio() {
  const browser = await launch(true);
  const t = await openPage(browser, 'studio');
  await t.start();
  await t.panel('music');
  await t.press('Dance');
  check('a mood sets the tempo', /126/.test(await t.page.textContent('#bpm')));
  await t.page.tap('#panel-done');
  await t.page.tap('#play');
  check('the beat is heard', await t.heard());
  await t.panel('loops');
  await t.press('8 bars');
  await t.page.tap('#panel-done');
  await t.page.tap('#record');
  check('recording counts down and runs', await t.until(() => document.querySelector('#record').dataset.state === 'on'));
  await t.shot('recording');
  const added = await t.until(() => JSON.parse(localStorage.getItem('visual-synth.loops') ?? '[]').length === 1, null, 25000);
  check('real hands were recorded as a loop', added, await t.page.textContent('#toast'));
  await t.page.tap('#undo');
  const loops = () => t.page.evaluate(() => JSON.parse(localStorage.getItem('visual-synth.loops')).length);
  const undone = await loops();
  await t.page.tap('#undo').catch(() => {});
  check('undo takes it away', undone === 0);

  // Recording again, this time to keep.
  await t.panel('loops');
  await t.press('1 bar');
  await t.page.tap('#panel-done');
  for (let i = 0; i < 8 && (await loops()) === 0; i++) {
    await t.page.tap('#record');
    await t.until(() => document.querySelector('#record').dataset.state === 'on');
    await t.until(() => document.querySelector('#record').dataset.state === 'off', null, 8000);
    await t.page.waitForTimeout(100);
  }
  await t.panel('loops');
  await t.shot('loops');
  await t.page.fill('#panel input[type=text]', 'My first piece');
  await t.press('Save');
  check('it is saved', await t.until(() => /Saved/.test(document.querySelector('#toast').textContent)));
  await t.press('Record a performance');
  check('it asks before recording sound', await t.page.isVisible('text=never uses the microphone'));
  await t.press('Allow and start');
  await t.page.waitForTimeout(2500);
  await t.page.tap('#tape');
  await t.until(() => document.querySelector('#tape').hidden && /Saved/.test(document.querySelector('#toast').textContent));
  await t.page.tap('#close');
  await t.page.waitForTimeout(500);

  await t.page.tap('#open-sessions');
  await t.page.waitForSelector('.sessions article');
  const about = await t.page.locator('.sessions article p').allTextContents();
  check('both are listed', about.length === 2 && /Performance, 0:0[2-4]/.test(about[0]) && /1 loop/.test(about[1]), about.join(' / '));
  await t.shot('sessions');
  const row = (i) => t.page.locator('.sessions article').nth(i);
  await row(1).getByText('Play', { exact: true }).tap();
  check('a saved loop plays without the camera', (await t.heard()) && (await t.page.evaluate(() => document.querySelector('video')?.srcObject ?? null)) === null);
  await row(1).getByText('Stop', { exact: true }).tap();
  await t.page.evaluate(() => {
    const real = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.__media = this;
      return real.call(this);
    };
  });
  await row(0).getByText('Play', { exact: true }).tap();
  check('a recorded performance plays', await t.until(() => window.__media?.currentTime > 0.4));
  await row(0).getByText('Stop', { exact: true }).tap();
  await row(1).locator('input').fill('Renamed');
  await row(1).locator('input').press('Enter');
  await row(0).getByText('Delete', { exact: true }).tap();
  await row(0).getByText('Delete for good?').tap();
  await t.page.goBack();
  await t.page.waitForTimeout(400);
  check("the phone's back button goes home", (await t.page.evaluate(() => document.body.dataset.screen)) === 'home');
  await t.page.reload();
  await t.page.tap('#open-sessions');
  await t.page.waitForSelector('.sessions article');
  const names = await t.page.locator('.sessions input').evaluateAll((l) => l.map((i) => i.value));
  check('renaming and deleting last', names.length === 1 && names[0] === 'Renamed', names.join(', '));
  await t.press('Open in studio');
  await t.page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
  check('it opens in the studio with its tempo and loop', /126/.test(await t.page.textContent('#bpm')) && (await loops()) === 1);
  t.end();
  await browser.close();
}

/** The pages outside the studio, and practising a gesture. */
async function pages() {
  const browser = await launch(true);
  const t = await openPage(browser, 'pages');
  await t.page.tap('#open-library');
  await t.page.waitForSelector('.cards article');
  check('nine instruments are on show', (await t.page.locator('.cards article:visible').count()) === 9);
  await t.press('Guitar');
  check('they can be filtered', (await t.page.locator('.cards article:visible').count()) === 1);
  await t.press('All');
  const silent = [];
  for (const name of ['Silk', 'Velvet', 'Aurora', 'Deep', 'Studio kit', 'Marimba', 'Crystal', 'Drift', 'Clean']) {
    await t.press(name);
    if (!(await t.heard(3000))) silent.push(name);
  }
  check('every instrument can be heard', silent.length === 0, silent.join(', '));
  await t.page.tap('#page-back');
  await t.page.waitForTimeout(400);
  await t.page.tap('#open-learn');
  check('every gesture is shown', (await t.page.locator('.gestures article').count()) === 13);
  await t.press('Practise: Fist');
  await t.page.waitForSelector('body[data-screen=studio]', { timeout: 40000 });
  check('practice confirms a gesture made with a real hand', await t.until(() => /got it/.test(document.querySelector('#coach p').textContent), null, 30000));
  t.end();
  await browser.close();
}

/** Pulls a string out of the air with two real hands, flicks it, and finds it there again later. */
async function strings() {
  const browser = await launch(true, film('strings'));
  const t = await openPage(browser, 'air strings');
  await t.start();
  await t.panel('hands');
  await t.press('Air strings');
  await t.page.tap('#panel-done');
  await t.page.evaluate(() => (window.__frames = []));
  const has = (type) => t.until((k) => window.__frames.some((f) => f.events.some((e) => e.type === k)), type, 25000);
  const pulled = await t.until(() => window.__frames.at(-1)?.strings?.some((s) => s.held), null, 25000);
  await t.page.waitForTimeout(700);
  await t.shot('strings-pull');
  check('two pinches pull a string out of the air', pulled && (await has('string')));
  check('a flick plays it', await has('pluck'));
  await t.shot('strings-pluck');
  check('and it is heard', await t.heard());
  await t.page.waitForTimeout(1500);
  const plucks = await t.page.evaluate(() => window.__frames.flatMap((f) => f.events.filter((e) => e.type === 'pluck').map((e) => e.velocity)));
  check('one flick sounds each string once', plucks.length >= 1 && plucks.length <= 4, plucks.map((v) => v.toFixed(2)).join(' '));
  const kept = () => t.page.evaluate(() => JSON.parse(localStorage.getItem('visual-synth.setup')).strings.length);
  check('strings are remembered', (await kept()) >= 1);
  await t.page.reload();
  await t.start();
  check('and hang there again after a restart', await t.until(() => window.__frames.some((f) => f.strings?.length >= 1)));
  await t.panel('hands');
  await t.press('Clear the strings');
  await t.page.waitForTimeout(300);
  check('they can all be put away', (await kept()) === 0);
  t.end();
  await browser.close();
}

/** Finds a sheet of paper on a table, and plays it with a real pointing hand. */
async function paper() {
  const browser = await launch(true, film('paper'));
  const t = await openPage(browser, 'paper keys');
  await t.start();
  await t.panel('hands');
  await t.press('Paper keys');
  await t.page.tap('#panel-done');
  // Corners as make_clip.py draws them, on a stage that crops and mirrors the picture.
  const crop = (x) => 0.5 - ((x - 0.5) * 0.75) / (390 / 844);
  const real = [0.69, 0.56, 0.31, 0.56, 0.21, 0.78, 0.79, 0.78].map((v, i) => (i % 2 ? v : crop(v)));
  const found = await t.until((real) => {
    const quad = JSON.parse(localStorage.getItem('visual-synth.hands') ?? '{}').paper;
    return quad?.every((v, i) => Math.abs(v - real[i]) < 0.03);
  }, real);
  check('the sheet of paper is found by itself', found, await t.page.evaluate(() => localStorage.getItem('visual-synth.hands')));
  await t.page.evaluate(() => (window.__frames = []));
  check('a tap plays a key', await t.until(() => window.__frames.some((f) => f.events.some((e) => e.type === 'noteOn'))));
  await t.shot('paper');
  check('and it is heard', await t.heard());
  await t.page.evaluate(() => (window.__frames = []));
  await t.page.waitForTimeout(18000);
  const steps = await t.page.evaluate(() => window.__frames.flatMap((f) => f.events.filter((e) => e.type === 'noteOn').map((e) => e.step)));
  // Two rounds of the clip, four taps each: the picture is mirrored, so 0.24 across is key 8 of 11.
  const wanted = [0.24, 0.6, 0.78, 0.42].map((u) => Math.floor((1 - u) * 11));
  const right = steps.filter((s) => wanted.some((w) => Math.abs(w - s) <= 0)).length;
  check('the keys that were tapped are the ones that play', right >= 6 && steps.length - right <= 2, `${steps.join(' ')}, from ${wanted.join(' ')}`);
  const corner = t.page.locator('#paper button').first();
  const from = await corner.boundingBox();
  await t.page.mouse.move(from.x + 24, from.y + 24);
  await t.page.mouse.down();
  await t.page.mouse.move(from.x + 44, from.y + 4, { steps: 4 });
  await t.page.mouse.up();
  const to = await corner.boundingBox();
  check('a corner can be dragged', Math.abs(to.x - from.x - 20) < 2 && Math.abs(to.y - from.y + 20) < 2, `${to.x - from.x}, ${to.y - from.y}`);
  t.end();
  await browser.close();
}

/** Tracking that breaks comes back by itself. */
async function recovery() {
  const browser = await launch(true);
  const t = await openPage(browser, 'recovery');
  await t.start();
  const frames = () => t.until(() => window.__frames.length > 5, null, 20000);
  check('tracking runs', await frames());
  for (const [how, breakIt] of [
    ['a graphics failure', () => window.__worker.dispatchEvent(new MessageEvent('message', { data: { type: 'failed', message: 'a test' } }))],
    ['a tracker that dies', () => window.__worker.terminate()],
  ]) {
    await t.page.evaluate(breakIt);
    await t.page.evaluate(() => (window.__frames = []));
    check(`it survives ${how}`, (await frames()) && (await t.page.getAttribute('body', 'data-screen')) === 'studio');
    await t.page.evaluate(() => (window.__heard = false));
    check('and still plays', await t.until(() => window.__frames.some((f) => f.events.some((e) => e.type === 'noteOn')), null, 20000));
  }
  t.end();
  await browser.close();
}

const scenarios = { play, noCamera, fallback, solo, fingers, moves, guitar, strings, paper, recovery, studio, pages };
const wanted = process.argv.slice(2);
const chosen = Object.keys(scenarios).filter((name) => !wanted.length || wanted.includes(name));
// `play` measures timing, so it gets the machine to itself. The rest can share.
if (chosen.includes('play')) await play();
// A few at a time: the tracking model is hungry, and starved it misses gestures.
const queue = chosen.filter((name) => name !== 'play');
const workers = Math.max(1, Math.min(3, Math.floor(cpus().length / 2)));
await Promise.all(Array.from({ length: workers }, async () => {
  while (queue.length) {
    const name = queue.shift();
    await scenarios[name]().catch((e) => check(`${name} ran to the end`, false, e.message.split('\n')[0]));
  }
}));
stopServer();
console.log(failures.length ? `\n${failures.length} failed` : '\nAll passed');
process.exit(failures.length ? 1 : 0);
