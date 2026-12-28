# Gestures

## Mapping

| Gesture | Read from | Effect |
| --- | --- | --- |
| Open palm | Fingers straight and spread, thumb away from index | Instrument becomes active; clears a mute |
| Pinch | Thumb tip meets index tip | Note on. Closing faster is louder. Opening releases it |
| Height | Midpoint of the two fingertips | One of 11 notes, A minor pentatonic, A3 to A5. Moving while pinched glides |
| Sideways | The same midpoint | Filter brightness, left dark to right bright |
| Fist | Fingers curled into the palm | Releases everything and mutes until a palm opens |

A pinch also wakes the instrument the first time, so nobody is met with silence for skipping the palm.
After a fist, only an open palm brings the sound back.

## How a pose is decided

`src/gesture/features.ts` reduces 21 landmarks to a few ratios of palm length, so hand size and distance from the
camera cancel out. `src/gesture/poseMachine.ts` turns those into exactly one pose at a time.

- **Two thresholds.** Every pose is harder to enter than to stay in. A pinch starts below 0.27 palm lengths and ends
  above 0.42.
- **Dwell.** Open palm must hold for 100 ms and fist for 170 ms. An unmistakable pinch counts at once.
- **Retrigger guard.** Two pinches cannot be less than 70 ms apart.
- **Occlusion.** A hidden hand keeps its note for 280 ms, then releases it.
- **Note boundaries.** The hand must pass 22% into the next note before it changes, so a tremble does not trill.
- **Smoothing.** Positions use a One Euro filter: steady when still, no added lag when moving.

## Where the numbers come from

The thresholds were set by running the shipping model on 3,400 photos from HaGRID, 100 for each of 34 gestures. These
are the results per single photo, for the highest hand in the picture:

| Photos of | Read as pinch | Read as open | Read as fist | Neutral |
| --- | --- | --- | --- | --- |
| "OK" sign | 88 | 0 | 0 | 6 |
| Palm | 0 | 96 | 0 | 0 |
| Stop | 0 | 89 | 0 | 1 |
| Four fingers | 0 | 93 | 0 | 0 |
| Fist | 2 | 0 | 80 | 2 |

Hands are missing from a row where the model found none; many of these people stand metres from the camera.

One lesson worth keeping: the model's 3D fingertip distance is unreliable. Touching fingers can measure 0.7 palm
lengths apart. The distance in the image is much cleaner, so it makes the decision, and depth only rejects fingers
that overlap from the camera's view but are clearly apart.

`tests/fixtures/real-hands.json` holds landmark coordinates (no images) for 400 of those hands, and the unit tests run
on them. HaGRID is by Kapitanov et al., <https://github.com/hukenovs/hagrid>; check its licence before redistributing
the fixture outside this project.
