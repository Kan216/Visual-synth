# Gestures

## Mapping

| Gesture | Read from | Effect |
| --- | --- | --- |
| Open palm | Fingers straight and spread, thumb away from index | Instrument becomes active; clears a mute |
| Pinch | Thumb tip meets index tip | Note on. Closing faster is louder. Opening releases it |
| Height | Midpoint of the two fingertips | One of the notes of the key. Moving while pinched glides |
| Sideways | The same midpoint | Filter brightness, left dark to right bright |
| Distance between hands | The two palms, while one is open | Volume: apart is loud, together is quiet |
| Swipe | An open hand crossing 26% of the screen within 280 ms | Next or previous effect |
| Fist | Fingers curled into the palm | Releases everything and mutes until a palm opens |

A pinch also wakes the instrument the first time, so nobody is met with silence for skipping the palm.
After a fist, only an open palm brings the sound back.

**Two hands.** Under **Hands**, choose *Both play*, where each hand plays its own notes and an open one sets the volume,
or *One picks, one plays*, where one hand's height chooses the note and the other pinches to play it and sets the depth
of the effect with its height. *Swap hands* mirrors the roles.

## Electric guitar

Hands are told apart by where they are: one over the neck, the other over the strings beside it.

| Mode | Neck hand | Other hand |
| --- | --- | --- |
| Easy | Optional: holds one of the song's chords | Sweep up or down to strum; pinch for a melody note that always fits |
| Chords | Holds one of nine chords | Sweep to strum; pinch to pick one string |
| Lead | Height is the string, sideways is the fret | Sweep or pinch to pick. Pinching on the neck hammers on; then sideways slides, up and down bends |

A stroke fires once, at the moment the hand is fast enough and has come far enough. The next needs a change of
direction or a pause, so a single movement can never strum twice. Speed sets how hard it is struck.

## Finger keys

Under **Hands**, *Finger keys* is a second style, where every finger is a key.

| Gesture | Read from | Effect |
| --- | --- | --- |
| Bend a finger | That finger, compared with its own resting position | Note on. Bending faster is louder. Straightening releases it |
| Several fingers | The same | A chord |
| Left or right half of the screen | Palm position | Lower octave (A3 to G4) or higher (A4 to G5). Two hands always get one each |
| Height | Palm position | Brightness |
| Fist, open palm | As above | Mute, wake |

Notes run low to high from left to right on screen, whichever hand it is. The top note of the ladder, A5, is out of
reach; the solo guide accepts the A below it instead.

`src/gesture/fingerKeys.ts` makes the decisions:

- **Each finger has its own zero.** Its resting position is learned and followed, so curved fingers work too.
- **Neighbours.** Bending the ring finger drags the ones beside it. A finger only counts if it bends at least 55% as
  far as its neighbour.
- **Fists.** Once all four fingers bend together, nothing new is pressed. If they close unevenly, a short note can still
  slip out just before the mute.

Checked by folding the fingers of 40 real hands joint by joint, at 15 and 30 fps, with jitter added: no wrong notes in
8,000 taps, and about 67 ms from the start of a bend to the note. The misses (about 3%) were nearly all one hand, tilted
so far that the test folds it backwards. The folding is simulated, so real playing will be less tidy than this.

## Air strings

Under **Hands**, *Air strings* is a third style. Strings are made, tuned and played in the air.

| Do this | With | What happens |
| --- | --- | --- |
| Pinch with both hands and pull apart | Two pinches away from any string's end | A string between them; its length is its note |
| Let go | Either hand opens | It stays there, and sounds softly so you hear its note |
| Flick a finger through it | Index fingertip, faster than half a screen height per second | It plays, louder when faster |
| Pinch one end and move it | A pinch near a free end | It stretches to another note, also while it rings |
| Push the ends together and let go | | It is gone |
| Fist | | The strings go quiet. Nothing is muted, since a pointing hand is nearly a fist |

- **Longer is lower.** Length is measured in screen heights and mapped to the notes of your scale, so a string is
  always in key. A new key or scale retunes strings where they hang.
- **Fast flicks count.** What matters is whether the fingertip's path between two pictures crosses the string, not
  whether it was ever seen on it.
- **Opening your fingers is not a flick.** A hand plays nothing for 0.2 s after letting go.
- There is room for eight. A ninth replaces the oldest. They are remembered, and saved with a session.

Checked with simulated movement of a real hand's landmarks at 15, 30 and 60 fps, and in the whole app with a clip of
two real hands. Limits are at the top of `src/gesture/airStrings.ts`.

## Paper keys

Under **Hands**, *Paper keys* turns a sheet of white paper into a keyboard, or into ten pads with the drum machine.

1. Stand the phone upright on a few books, screen towards you, with the paper 30 to 50 cm in front of it, long side across.
2. The app looks for the sheet while no hand is in the picture. If it misses, drag the four corners onto it.
   Tilt the phone so that the whole sheet shows above the buttons, above all when the phone lies on its side.
3. Tap with any finger. Others can stay down. Hold for a long note, lift to end it, slide to move to the next key.

**One camera cannot feel a touch.** What counts is a fingertip that comes down at least 0.7 cm and then stops. So:

- A finger must be seen to lift. Pressing harder on paper you already touch does nothing.
- From straight above a tap cannot be seen at all, since it only goes away from the camera. The phone has to look from the front.
- Tapping in the air above the sheet plays too.
- A finger that comes along with its neighbour is told apart by how far it moved, compared with the others and the knuckles.
- One pointing finger is carried by the whole hand, so there it must have gone up before it comes down.

Sizes in centimetres come from the sheet, taken to be 28 cm wide. Checked with a simulated table, camera and hand at 10
to 60 fps, with jitter added: 98 to 100% of taps heard, all on the right key, about 45 ms after touching at 30 fps and
145 ms at 10 fps. No notes from hands that rested, slid or arrived. In the whole app it is checked with one photographed
hand moved over a drawn sheet. Limits are at the top of `src/gesture/paperTaps.ts`.

## How a pose is decided

`src/gesture/features.ts` reduces 21 landmarks to a few ratios of palm length, so hand size and distance from the
camera cancel out. `src/gesture/poseMachine.ts` turns those into exactly one pose at a time.

- **Two thresholds.** Every pose is harder to enter than to stay in. A pinch starts below 0.27 palm lengths and ends
  above 0.42.
- **Fitting the player.** The pinch threshold follows how closely your own fingertips measure when they touch (0.22 to
  0.36), and the height of the note ladder follows how large your hand appears when you first hold it open. *Learn my
  hands again* starts over.
- **Dwell.** Open palm must hold for 100 ms and fist for 170 ms. An unmistakable pinch counts at once.
- **Retrigger guard.** Two pinches cannot be less than 70 ms apart.
- **Occlusion.** A hidden hand keeps its note for 280 ms, then releases it.
- **Fast hands.** The model can briefly see a moving hand twice, at its old and new place. If the old one vanishes within
  260 ms they are treated as one, so a swipe or strum is not lost.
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
