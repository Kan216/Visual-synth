# Architecture

## The decision: a web core in a native shell

The app is TypeScript running in the phone's own web engine, packaged for Android and iOS with Capacitor. The brief
suggested React Native with Expo "or another suitable framework", so both were weighed.

| Need | React Native | Web core + Capacitor |
| --- | --- | --- |
| Hand tracking | No official MediaPipe package. The community one is at 0.6 and has to match the camera library and architecture | Google's own `tasks-vision` package |
| Synthesis | `react-native-audio-api` covers standard nodes; custom sound needs C++ | AudioWorklet: our own code, sample by sample, on the audio thread |
| Visuals | Skia, good | WebGL 2 with the camera as a live texture, good |
| Trying it | Native build for every test | Any browser with a webcam |
| Automated tests | Needs a device to test the camera and audio | Whole chain tested in Chromium with a real-hands clip |

The cost is one extra layer between us and the hardware. The places it could matter:

- **Android audio delay** varies by phone. If measurements on real devices are too slow, only the output needs
  replacing: `src/audio/band.ts` and what it uses is pure arithmetic with no browser calls, and ports directly to an
  Oboe plugin.
- **iOS** runs all of this in WebKit. If its worker cannot run the model, the app falls back to the main thread by
  itself.

Neither has been measured on a physical phone yet. Tap the status pill while playing to see the numbers on yours.

## Three systems that do not wait for each other

```
 camera ──frame──▶ TRACKING WORKER ──────notes──────▶ AUDIO THREAD ──▶ speaker
                   model → tracker →                   instruments, loops,
                   poses → performer                   clock, effects
                         │                                  │ waveform
                         └──hands, events──▶ MAIN THREAD ◀──┘
                                             visuals, interface
```

Notes travel straight from the tracking worker to the audio thread over a `MessageChannel`. The main thread is not
involved, so a slow frame of visuals can never delay or drop a note.

| Folder | Job | Knows about |
| --- | --- | --- |
| `src/tracking` | Camera, model, hand identity over time | Pixels and landmarks |
| `src/gesture` | Poses, swipes, strums, calibration, and what they mean musically | Landmarks and notes; no camera, audio or screen |
| `src/music` | Scales, chords, moods, backing patterns, and the plan they add up to | Numbers only |
| `src/audio` | Instruments (`voices`, `drums`, `guitar`), `effects`, clock and loops (`band`), audio thread (`worklet`), lifecycle (`engine`) | Commands: note on, strum, glide, off |
| `src/render` | Everything drawn | Reads results; sends nothing back |
| `src/app` | `Director` (all settings, loops and undo), sessions, starting and stopping | The public face of the others |
| `src/ui` | Screens, panels, tutorial | The `Director` |

`src/core/types.ts` defines every message that crosses between them.

### Keeping delay down

- At most one camera frame is in flight, always the newest. The next one leaves the moment the last is done, rather than
  with the camera's next picture, which used to cost every second frame on many phones.
- Two copies of the model (`twoModels.ts`). Asked for two hands, the model searches the whole picture for a second one
  whenever it sees only one, which doubles its work. With one hand up, a copy that wants only one takes over, and the
  other looks for a second hand three times a second.
- The model is timed once on the GPU and the CPU, and the faster one is remembered.
- The hand is drawn where it should be by now, not where it was when the picture was taken (`src/render/ahead.ts`).
- Notes wait for the beat for at most 45 ms.
- Connecting the camera straight to the worker was tried and measured: more than twice as slow, so it is not used.
- The model is loaded and warmed up while the home screen is showing.
- 640×480 at up to 60 fps: the model works at 224 px, so more pixels only add delay, while more frames remove it.
- The renderer draws at most about 60 to 90 times a second, and lowers its own resolution if it falls behind.

In Chromium on the development machine (four cores, no GPU), with the same clips before and after these:

| | Before | After |
| --- | --- | --- |
| One hand | 9.9 fps, 86 ms from picture to gesture | 18.4 fps, 48 ms |
| Two hands | 10.7 fps, 93 ms | 13.8 fps, 79 ms |

### When things go wrong

| Problem | Response |
| --- | --- |
| Camera refused, missing, or in use elsewhere | A plain explanation and a retry |
| No worker, or no usable GPU | Main thread, or CPU, automatically |
| Tracking crashes, goes silent, or loses the GPU | It starts over by itself, on the CPU the second time. A message only after three times in a minute |
| Hand hidden briefly | Note held for 280 ms, then released |
| Tracking dies with a note held | The audio thread releases it after 1.5 s |
| App left | Camera and sound stop at once; one tap to continue |
| Phone call stops the audio | Status says so; any tap resumes |

## The band

`src/audio/band.ts` runs inside the audio thread and counts samples, so no musical timing depends on a JavaScript timer.

- **Loops hold commands, not sound:** note on, strum, glide, off, each with a position in beats. They are small, follow
  tempo and key changes, and can be saved, muted and undone. The backing drums, bass and chords are the same kind of loop.
- **Quantizing** moves a note forward to the grid if it is no more than 45 ms early, and plays it at once otherwise; a recorded one is stored exactly on the grid.
- **Switching instrument** changes only what the hands play, so everything else keeps going.
- **Chords advance** with the bars when the beat plays, or every four strums when it does not.

## One source of truth

`src/app/director.ts` holds every choice the player has made. It works out a `Plan` (the notes under the hands, their
labels, the chords, the backing parts) and sends the audio thread and the tracking worker only what changed. Panels
read from it and call it; they keep no state of their own. A saved session is a copy of its settings and loops.

Settings and loops are kept in local storage, sessions in IndexedDB. Nothing leaves the phone.

Air strings are the one thing that begins in the tracking worker, since hands make them. The worker reports them with
each frame, the director only remembers where they hang, and they are sent back once, when a performance starts.

For paper keys, `src/tracking/findPaper.ts` looks for the sheet on the main thread, in one 160 pixel wide picture at a
time that is thrown away at once. Its corners are part of the hands settings. The worker turns them into a flat sheet
(`src/gesture/paper.ts`) and looks for taps on it (`paperTaps.ts`), using landmarks before they are smoothed for drawing.

## State of things

Every phase of the brief is built. What has been checked, and how:

| Checked | How |
| --- | --- |
| Gestures, music, loops, sound | Unit tests, on real hand data where hands are involved |
| The whole app | Chromium, fed clips made from photographs of real hands |
| Android | APK built on every push |
| iPhone | Built and started on a simulator on every push |

Still open, because it needs people and phones in hand:

- Delay, tracking speed and heat on real Android and iOS phones. The status pill shows the numbers.
- How well swipes, strums, bends and flicks of an air string suit real playing. The clips use still photographs that are moved around, so
  they have no motion blur. The numbers to adjust are at the top of `src/gesture/motion.ts`,
  `guitarHands.ts` and `airStrings.ts`.
- How well paper keys follow real taps. They were tested in simulation and with a photograph that is moved over a sheet,
  never with film of someone tapping. The numbers to adjust are at the top of `src/gesture/paperTaps.ts`.
- Signing and publishing to the Play Store and App Store.
