# Visual Synth

Make music with your hands. The phone's front camera follows your hands, and pinching the air plays a synthesizer.

This is **Phase 1**, the core instrument: camera, hand tracking, gestures, a real synth and visuals that react to both.
What comes next is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#roadmap).

| Gesture | What it does |
| --- | --- |
| Open palm | Wakes the instrument, or un-mutes it |
| Pinch thumb and index finger | Plays a note for as long as you hold it |
| Hand up and down | Higher and lower notes, always in tune |
| Hand left and right | Darker and brighter sound |
| Fist | Silence, until you open your palm |

Each hand plays its own note. Details and tuning are in [docs/GESTURES.md](docs/GESTURES.md).

## Two ways to play

- **Pinch:** touch thumb and finger together. Height picks the note, and moving while pinched slides.
- **Fingers:** every finger is a key. Bend one to play its note, several for a chord. The left and right halves of the
  screen are two octaves, so both hands together reach ten notes.

Tap **Pinch / Fingers** to change. Details are in [docs/GESTURES.md](docs/GESTURES.md).

## Play a solo

Tap **Solo**, then paste a guitar tab (six lines, standard tuning) or type note names such as `A4 C5 D5`. The app moves
it to fit the notes on the ladder, tells you if any note had to be approximated, and switches to the electric guitar.
Then it lights one note at a time and waits for you to pinch or slide to it. Tabs do not carry rhythm, so the timing is
yours. No songs are included; use tabs you have the right to use.

The **Synth / Guitar** button changes instrument at any time.

## Run it

Needs Node 22 or newer.

```sh
npm install
npm run dev        # http://localhost:5173 on this computer, using its webcam
```

The first run downloads the hand tracking model (8 MB, checksum verified) into `public/mediapipe`.

Browsers only allow the camera on `localhost` or `https`, so opening the dev server's network address on a phone
will not work. To use a phone, build the app, or put the `dist` folder from `npm run build` on any https host.

### On a phone

**Android, without building anything:** every push builds a test APK. On GitHub, open **Actions > Android APK**, pick
the latest run, and download the APK under **Artifacts** (you need to be signed in to GitHub). Builds are kept for
30 days.

To build it yourself:

```sh
npm run sync                  # build, then copy into both native projects
npx cap run android           # needs Android Studio and a connected phone
npx cap open ios              # needs a Mac with Xcode; choose your team, then Run
```

## Check it

```sh
npm test                                              # gestures on real hand data, and the synth
python3 tests/e2e/make_clip.py tests/e2e/output       # once: builds a camera clip of real hands
npm run build && npm run test:e2e                     # the whole app in Chromium
```

The end-to-end test needs Playwright with Chromium, Python with Pillow, and ffmpeg. It plays photographs of real hands
into the browser as if they were the camera, then checks which gestures were recognised and what came out of the audio
output.

While performing, tap the status pill at the top left to see tracking speed and delay on your phone.

## Privacy

The camera is used only to find your hands. Frames are processed on the phone and discarded. The app has no server,
never records video, does not use the microphone, and releases the camera when you leave it.
