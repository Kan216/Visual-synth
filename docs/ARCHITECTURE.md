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
  replacing: `src/audio/dsp.ts` is pure arithmetic with no browser calls and ports directly to an Oboe plugin.
- **iOS** runs all of this in WebKit. If its worker cannot run the model, the app falls back to the main thread by
  itself.

Neither has been measured on a physical phone yet. That is the first thing to do before Phase 2.

## Three systems that do not wait for each other

```
 camera ──frame──▶ TRACKING WORKER ──────notes──────▶ AUDIO THREAD ──▶ speaker
                   model → tracker →                   synth, echo, hall
                   poses → performer                        │
                         │                                  │ waveform
                         └──hands, events──▶ MAIN THREAD ◀──┘
                                             visuals, interface
```

Notes travel straight from the tracking worker to the audio thread over a `MessageChannel`. The main thread is not
involved, so a slow frame of visuals can never delay or drop a note.

| Folder | Job | Knows about |
| --- | --- | --- |
| `src/tracking` | Camera, model, hand identity over time | Pixels and landmarks |
| `src/gesture` | Poses, and what they mean musically | Landmarks and notes; no camera, audio or screen |
| `src/music` | Scales, and height to note | Numbers only |
| `src/audio` | Synth (`dsp.ts`), audio thread (`worklet.ts`), lifecycle (`engine.ts`) | Commands: note on, glide, shape, off |
| `src/render` | Everything drawn | Reads results; sends nothing back |
| `src/ui`, `src/app` | Screens, tutorial, starting and stopping | The public face of the others |

`src/core/types.ts` defines every message that crosses between them.

### Keeping delay down

- At most one camera frame is in flight. A phone that cannot keep up skips frames; it never queues them.
- The model is loaded and warmed up while the home screen is showing.
- 640×480 at up to 60 fps: the model works at 224 px, so more pixels only add delay, while more frames remove it.
- The renderer lowers its own resolution if it falls behind.

### When things go wrong

| Problem | Response |
| --- | --- |
| Camera refused, missing, or in use elsewhere | A plain explanation and a retry |
| No worker, or no usable GPU | Main thread, or CPU, automatically |
| Hand hidden briefly | Note held for 280 ms, then released |
| Tracking dies with a note held | The audio thread releases it after 1.5 s |
| App left | Camera and sound stop at once; one tap to continue |
| Phone call stops the audio | Status says so; any tap resumes |

## Roadmap

Each phase starts when the one before works on real phones.

**Phase 1, core instrument: built.** Still open: measure delay and tracking speed on real Android and iOS phones.

**Lead guitar and solo guide: built early, by request.** `src/audio/guitar.ts` models plucked strings, a pickup and an
overdriven amp behind the same commands as the synth. `src/music/solo.ts` reads tabs, fits them to the ladder and keeps
the player's place. This is one tone played with one hand per note, not yet the full guitar mode below.

**Phase 2, music engine.** A transport clock inside the audio thread, counted in samples, so nothing musical depends on
a JavaScript timer. Commands gain an optional beat position for quantizing. `Voice` becomes one of several voice types
behind `Synth` for the eight instruments; the drum machine and effects chain sit beside them. Swipe becomes a new
output of the gesture layer. Moods set scale, key, tempo and instrument together.

**Phase 3, performance.** Two-hand roles in `Performer`, chosen by the user, including volume from the distance between
hands. Loops record *commands with beat positions*, not audio: small, quantizable after the fact, easy to undo, and
playable on another instrument. Sessions are saved as those same events in local storage.

**Phase 4, polish.** Remaining screens (instrument library, session library), per-user calibration, performance tuning.

**Electric Guitar.** It fits these seams without changing them, after Phase 3 because it needs two-hand roles and the
clock:

- *Playing.* A second performer beside the current one. Left hand: string from height, fret from sideways position,
  pinch to lock. Right hand: a strum when the fingertips cross the virtual strings, with the crossing speed as
  picking strength and a dead zone plus a direction change required before the next strum.
- *Sound.* The string model exists. Still to come: sympathetic strings, more tones, and separate drive, amp and
  cabinet stages. Bends, slides, vibrato and hammer-ons
  change the length of a string that is already ringing, which samples do poorly.
- *Switching.* Synth and guitar live in the same audio thread, so changing between them does not interrupt loops.
