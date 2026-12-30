# Visual Synth

Make music with your hands. The phone's front camera follows your hands, and the air becomes an instrument: nine of
them, with a beat, loops, effects and an air guitar.

| Gesture | What it does |
| --- | --- |
| Open palm | Wakes the instrument, or un-mutes it |
| Pinch thumb and index finger | Plays a note for as long as you hold it |
| Hand up and down | Higher and lower notes, always in key |
| Distance between your hands | Volume |
| Sweep an open hand sideways | Next effect |
| Fist | Silence, until you open your palm |

The app teaches these the first time, by watching you do them. **Gestures** on the home screen shows all of them and
lets you practise one. How they are recognised is in [docs/GESTURES.md](docs/GESTURES.md).

## What is in it

- **Nine instruments:** synth lead, electric piano, ambient pad, bass, drum machine, pluck, bell, atmospheric FX and
  electric guitar, each with three or more presets. All are synthesized live; there are no samples.
- **Ways to play:** pinch, or *finger keys*, where every finger is a key. With two hands, both can play, or one can
  choose the note while the other plays it.
- **Air strings:** pinch with both hands, pull a glowing string out of the air, let go, and flick it. Longer is lower.
  Up to eight at once, always in your key, and they stay where you hang them.
- **Paper keys:** put a sheet of paper on the table, stand the phone facing it, and tap the paper like a piano. The app
  finds the sheet and lays the keys on it. Draw your own keys on it, or leave it blank.
- **Electric guitar:** *Easy* picks the chords while you strum. *Chords* puts nine chords on a neck in the air. *Lead*
  picks single strings, with hammer-ons, slides and bends. Eight tones.
- **Easy mode** (on at first): every note fits the key, and notes that are nearly on the beat land on it. Eight moods set key, scale, tempo, sound,
  beat and chords in one tap.
- **A band:** drum, bass and chord patterns from 60 to 160 BPM that follow your key and chords.
- **Loops:** record 1, 2, 4 or 8 bars, up to six on top of each other. Undo, mute, mix, delete or clear them.
- **Effects:** reverb, delay, distortion, overdrive, chorus, phaser, filter and wah, plus an amp and cabinet for guitar.
- **Sessions:** save a piece to open later, or record the sound of a performance. Play, rename or delete them.
- **Solo guide:** under **Music**, paste a guitar tab or note names such as `A4 C5 D5`. The app fits them to the notes
  you can reach, says if any had to be approximated, and waits for you to play each one. Tabs carry no rhythm, so the
  timing is yours. No songs are included; use tabs you have the right to use.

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

**iPhone:** every push also builds the app and starts it on a simulated iPhone, but Apple only allows installing on a
real one with your own developer team, through the last command above.

## Check it

```sh
npm test                                              # gestures on real hand data, music, sound and loops
python3 tests/e2e/make_clip.py tests/e2e/output       # once: builds camera clips of real hands
npm run build && npm run test:e2e                     # the whole app in Chromium
npm run test:e2e guitar studio                        # or only some scenarios
```

The end-to-end test needs Playwright with Chromium, Python with Pillow, and ffmpeg. It plays photographs of real hands
into the browser as if they were the camera, then checks which gestures were recognised and what came out of the audio
output.

While performing, tap the status pill at the top left to see tracking speed, delay and audio load on your phone.

## Privacy

The camera is used only to find your hands. Frames are processed on the phone and discarded: video is never recorded or
uploaded. The app has no server and does not use the microphone. Recording a performance asks first, saves only the
sound the app itself makes, and keeps it on the phone. The camera is released when you leave the studio.
