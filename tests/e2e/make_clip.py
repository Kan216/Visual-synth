"""Builds the clips that the end-to-end test plays into the browser as a camera.

It uses photos of real hands from the HaGRID dataset (downloaded, not stored in
this repository), lined up so that one hand appears to follow a script: open,
pinch, move, fist. The scripts are SCENES and KEYS below; run.mjs checks the app against it.

Needs Python with Pillow, and ffmpeg.  Usage: python3 make_clip.py OUTPUT_DIR
"""
import io, json, math, subprocess, sys, urllib.request, zipfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageOps

URL = ("https://huggingface.co/datasets/GestureDetectionConnoisseurs/hagrid_subsets/"
       "resolve/main/hagrid-export_5_images.zip")
W, H, FPS = 480, 640, 30

# seconds, pose, height of the fingertips' target from -> to (0 is the top)
SCENES = [
    (1.5, None, 0.5, 0.5),
    (1.5, "open", 0.50, 0.50),
    (0.8, "pinch", 0.50, 0.50),   # note 1
    (0.7, "open", 0.50, 0.50),
    (0.8, "pinch", 0.50, 0.50),   # note 2
    (0.7, "open", 0.50, 0.62),
    (3.0, "pinch", 0.62, 0.34),   # note 3, gliding up the scale
    (0.8, "open", 0.34, 0.50),
    (1.0, "fist", 0.50, 0.50),    # mute
    (1.0, "pinch", 0.50, 0.50),   # must stay silent
    (0.8, "open", 0.50, 0.50),    # wake
    (0.8, "pinch", 0.50, 0.50),   # note 4
    (1.0, None, 0.5, 0.5),        # hand leaves mid-note: the note must end
    (1.2, "two-open", 0.5, 0.5),
    (1.2, "two-pinch", 0.5, 0.5), # notes 5 and 6 together
    (1.0, None, 0.5, 0.5),
]

# For finger keys. "four" folds the thumb, "rock" the middle and ring fingers.
KEYS = [
    (1.2, None, 0.5, 0.5),
    (1.3, "open", 0.50, 0.50),
    (0.8, "four", 0.50, 0.50),
    (0.8, "open", 0.50, 0.50),
    (0.8, "rock", 0.50, 0.50),
    (0.8, "open", 0.50, 0.50),
    (1.0, "fist", 0.50, 0.50),
    (1.0, "open", 0.50, 0.50),
    (1.0, None, 0.5, 0.5),
    (1.2, "two-open", 0.5, 0.5),
    (1.0, "two-four", 0.5, 0.5),
]

# Free movement: seconds, then for each hand its pose and where it goes, as
# x from -> to and y from -> to. The app mirrors the picture, so a hand on the
# right here is on the left of the screen. Two hands go left to right.
MOVES = [
    (1.4, ("open", 0.66, 0.66, 0.5, 0.5)),
    (0.2, ("open", 0.66, 0.34, 0.5, 0.5)),    # swipe to the right on screen
    (1.6, ("open", 0.34, 0.34, 0.5, 0.5)),
    (0.2, ("open", 0.34, 0.66, 0.5, 0.5)),    # and back
    (1.2, ("open", 0.66, 0.66, 0.5, 0.5)),
    (0.8, ("open", 0.40, 0.40, 0.5, 0.5), ("open", 0.62, 0.62, 0.5, 0.5)),
    (0.8, ("pinch", 0.40, 0.40, 0.5, 0.5), ("open", 0.62, 0.62, 0.5, 0.5)),   # quiet
    (1.2, ("pinch", 0.40, 0.28, 0.5, 0.5), ("open", 0.62, 0.73, 0.5, 0.5)),   # louder
    (0.8, ("pinch", 0.28, 0.28, 0.5, 0.5), ("open", 0.73, 0.73, 0.5, 0.5)),   # loud
    (0.8, None),
]
FRET, STRUM = 0.70, 0.31
GUITAR = [
    (1.5, ("pinch", STRUM, STRUM, 0.30, 0.30), ("open", FRET, FRET, 0.42, 0.42)),
    (0.2, ("pinch", STRUM, STRUM, 0.30, 0.58), ("open", FRET, FRET, 0.42, 0.42)),  # down
    (0.5, ("pinch", STRUM, STRUM, 0.58, 0.58), ("open", FRET, FRET, 0.42, 0.42)),
    (0.2, ("pinch", STRUM, STRUM, 0.58, 0.30), ("open", FRET, FRET, 0.42, 0.42)),  # up
    (0.5, ("pinch", STRUM, STRUM, 0.30, 0.30), ("open", FRET, FRET, 0.42, 0.42)),
    (0.6, ("pinch", STRUM, STRUM, 0.30, 0.30), ("open", FRET, FRET, 0.42, 0.62)),  # another chord
    (0.4, ("pinch", STRUM, STRUM, 0.30, 0.30), ("open", FRET, FRET, 0.62, 0.62)),
    (0.2, ("pinch", STRUM, STRUM, 0.30, 0.58), ("open", FRET, FRET, 0.62, 0.62)),  # down
    (0.8, ("pinch", STRUM, STRUM, 0.58, 0.58), ("open", FRET, FRET, 0.62, 0.62)),
    (1.0, None),
]


# Two hands pull a string out of the air and let go. Then one flicks a finger
# through it, up and down.
STRINGS = [
    (1.2, ("open", 0.36, 0.36, 0.42, 0.42), ("open", 0.64, 0.64, 0.42, 0.42)),
    (0.5, ("pinch", 0.36, 0.36, 0.42, 0.42), ("pinch", 0.64, 0.64, 0.42, 0.42)),
    (1.0, ("pinch", 0.36, 0.28, 0.42, 0.42), ("pinch", 0.64, 0.72, 0.42, 0.42)),
    (0.4, ("pinch", 0.28, 0.28, 0.42, 0.42), ("pinch", 0.72, 0.72, 0.42, 0.42)),
    (0.7, ("open", 0.28, 0.28, 0.42, 0.42), ("open", 0.72, 0.72, 0.42, 0.42)),
    (0.6, None),
    (1.0, ("open", 0.45, 0.45, 0.72, 0.72)),
    (0.25, ("open", 0.45, 0.45, 0.72, 0.40)),   # flick up
    (0.8, ("open", 0.45, 0.45, 0.40, 0.40)),
    (0.25, ("open", 0.45, 0.45, 0.40, 0.72)),   # and down
    (0.8, ("open", 0.45, 0.45, 0.72, 0.72)),
    (0.8, None),
]


# A sheet of paper on a table, as a phone standing in front of it sees it, and
# a pointing hand that taps it. Seconds, then from where to where the fingertip
# goes: across the paper, and how high above it in centimetres.
SHEET = [(0.31, 0.56), (0.69, 0.56), (0.79, 0.78), (0.21, 0.78)]
TAPS, _at = [(1.5, None, None, 0, 0), (0.6, 0.5, 0.5, 6, 0), (0.8, 0.5, 0.5, 0, 0)], 0.5
for _to in (0.24, 0.60, 0.78, 0.42):
    TAPS += [(0.2, _at, _at, 0, 3.2), (0.25, _at, _to, 3.2, 3.2), (0.1, _to, _to, 3.2, 0), (0.55, _to, _to, 0, 0)]
    _at = _to
TAPS += [(0.4, _at, _at, 0, 8), (0.8, None, None, 0, 0)]


def load(out):
    path = out / "hagrid5.zip"
    if not path.exists():
        print("Downloading 20 MB of HaGRID sample photos...")
        path.write_bytes(urllib.request.urlopen(URL).read())
    z = zipfile.ZipFile(path)
    names = {Path(n).name: n for n in z.namelist() if n.endswith(".jpg")}
    notes = json.loads(z.read(next(n for n in z.namelist() if n.split("/")[-1] == "annotations.json")))
    return z, names, notes


def best_hand(z, names, notes, labels):
    """The largest hand making the gesture, as (image, wrist, middle knuckle)."""
    found = []
    for label in labels:
        for image_id, note in notes[label].items():
            if image_id + ".jpg" not in names:
                continue
            for tag, points in zip(note["labels"], note["hand_landmarks"]):
                if tag == label and len(points) == 21:
                    im = ImageOps.exif_transpose(Image.open(io.BytesIO(z.read(names[image_id + ".jpg"]))))
                    px = [(x * im.width, y * im.height) for x, y in points]
                    size = math.dist(px[0], px[9]) / im.height
                    found.append((size, image_id, im.convert("RGB"), px))
    size, image_id, im, px = max(found, key=lambda f: f[0])
    # Make every hand the same way round: thumb to the left of the little finger.
    if px[5][0] > px[17][0]:
        im = ImageOps.mirror(im)
        px = [(im.width - x, y) for x, y in px]
    print(f"{labels[0]}: {image_id}, palm is {size:.0%} of the photo's height")
    return im, px[0], px[9], px


def place(hand, cx, cy, palm, box):
    """Draws a photo so the hand's middle knuckle lands on (cx, cy), upright, at a set size."""
    im, wrist, knuckle = hand[:3]
    scale = math.dist(wrist, knuckle) / palm
    turn = math.atan2(knuckle[0] - wrist[0], wrist[1] - knuckle[1])
    c, s = math.cos(turn) * scale, math.sin(turn) * scale
    w, h = box
    # Maps each output pixel back to the photo.
    coeffs = (c, -s, knuckle[0] - c * cx + s * cy, s, c, knuckle[1] - s * cx - c * cy)
    return im.transform((w, h), Image.AFFINE, coeffs, Image.BICUBIC, fillcolor=(52, 50, 56))


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    z, names, notes = load(out)
    hands = {
        "open": best_hand(z, names, notes, ["palm", "four", "stop"]),
        "pinch": best_hand(z, names, notes, ["ok"]),
        "fist": best_hand(z, names, notes, ["fist"]),
        "four": best_hand(z, names, notes, ["four"]),
        "rock": best_hand(z, names, notes, ["rock"]),
        "point": best_hand(z, names, notes, ["one"]),
    }
    if len(sys.argv) > 2:  # only the clip that was named, while working on it
        return render(out, hands, TAPS, "paper", "paper-timeline", draw=tapping)
    render(out, hands, SCENES, "camera", "timeline")
    # Off-centre, so that the hand clearly belongs to one octave.
    render(out, hands, KEYS, "keys", "keys-timeline", 0.68)
    render(out, hands, MOVES, "moves", "moves-timeline", draw=free)
    render(out, hands, GUITAR, "guitar", "guitar-timeline", draw=free)
    render(out, hands, STRINGS, "strings", "strings-timeline", draw=free)
    render(out, hands, TAPS, "paper", "paper-timeline", draw=tapping)


def scripted(hands, scene, k, i, x, empty):
    """One hand in the middle, or two mirrored ones."""
    _, pose, y0, y1 = scene
    y = (y0 + (y1 - y0) * k) * H
    if pose is None:
        return empty
    if pose.startswith("two-"):
        half = place(hands[pose[4:]], W * 0.25, H * 0.5, H * 0.13, (W // 2, H))
        frame = Image.new("RGB", (W, H))
        frame.paste(half, (0, 0))
        frame.paste(ImageOps.mirror(half), (W // 2, 0))
        return frame
    return place(hands[pose], W * x + math.sin(i * 0.9) * 0.8, y, H * 0.15, (W, H))


def free(hands, scene, k, i, x, empty):
    """Hands anywhere. Two of them share the picture, split halfway between."""
    parts = scene[1:]
    if parts == (None,):
        return empty
    ease = k * k * (3 - 2 * k)
    spots = [((x0 + (x1 - x0) * ease) * W, (y0 + (y1 - y0) * ease) * H) for _, x0, x1, y0, y1 in parts]
    palm = H * (0.15 if len(parts) == 1 else 0.095)
    if len(parts) == 1:
        return place(hands[parts[0][0]], *spots[0], palm, (W, H))
    # Palms face the camera with the thumbs inwards, so the hand on the left is a mirror image.
    (ax, ay), (bx, by) = spots
    frame = ImageOps.mirror(place(hands[parts[0][0]], W - ax, ay, palm, (W, H)))
    seam = round((ax + bx) / 2)
    frame.paste(place(hands[parts[1][0]], bx, by, palm, (W, H)).crop((seam, 0, W, H)), (seam, 0))
    return frame


BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [0, 17]]


def tapping(hands, scene, k, i, x, empty):
    """A table with a sheet of paper, and a hand cut out of its photo, fingers towards the phone."""
    frame = Image.new("RGB", (W, H), (88, 66, 50))
    draw = ImageDraw.Draw(frame)
    draw.rectangle((0, 0, W, H * 0.36), fill=(120, 118, 124))
    corners = [(a * W, b * H) for a, b in SHEET]
    draw.polygon(corners, fill=(228, 226, 220))
    for n in range(12):
        u = n / 11
        ends = [tuple(p + (q - p) * u for p, q in zip(corners[a], corners[b])) for a, b in ((0, 1), (3, 2))]
        draw.line(ends, fill=(60, 60, 70), width=1)
    _, u0, u1, lift0, lift1 = scene
    if u0 is None:
        return frame.filter(ImageFilter.GaussianBlur(0.6))
    ease = k * k * (3 - 2 * k)
    u, lift = u0 + (u1 - u0) * ease, lift0 + (lift1 - lift0) * ease
    depth = 0.55
    left, right = [tuple(p + (q - p) * depth for p, q in zip(corners[a], corners[b])) for a, b in ((0, 3), (1, 2))]
    cm = (right[0] - left[0]) / 28
    tip = (left[0] + (right[0] - left[0]) * u, left[1] - lift * cm)

    im, wrist, _, px = hands["point"]
    size = math.dist(px[0], px[9]) / (9 * cm)
    # Turn the photo so that the index finger points down the picture.
    turn = math.atan2(px[8][0] - px[5][0], px[5][1] - px[8][1]) + math.pi
    c, s = math.cos(turn) * size, math.sin(turn) * size
    coeffs = (c, -s, px[8][0] - c * tip[0] + s * tip[1], s, c, px[8][1] - s * tip[0] - c * tip[1])
    mask = Image.new("L", im.size, 0)
    pen = ImageDraw.Draw(mask)
    thick = math.dist(px[0], px[9]) * 0.27
    pen.polygon([px[j] for j in (0, 5, 9, 13, 17)], fill=255)
    for bone in BONES:
        for a, b in zip(bone, bone[1:]):
            pen.line([px[a], px[b]], fill=255, width=round(thick))
        for j in bone:
            r = thick / 2
            pen.ellipse((px[j][0] - r, px[j][1] - r, px[j][0] + r, px[j][1] + r), fill=255)
    warp = lambda picture: picture.transform((W, H), Image.AFFINE, coeffs, Image.BICUBIC)
    frame.paste(warp(im), (0, 0), warp(mask).filter(ImageFilter.GaussianBlur(1.2)))
    return frame.filter(ImageFilter.GaussianBlur(0.6))


def render(out, hands, scenes, clip, script, x=0.5, draw=scripted):
    empty = hands["open"][0].resize((W, H)).filter(ImageFilter.GaussianBlur(60))
    ff = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
         "-r", str(FPS), "-i", "-", "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "3", str(out / f"{clip}.mjpeg")],
        stdin=subprocess.PIPE)
    timeline, t = [], 0.0
    for scene in scenes:
        seconds, pose = scene[:2]
        timeline.append({"start": round(t, 3), "end": round(t + seconds, 3), "pose": pose})
        t += seconds
        frames = round(seconds * FPS)
        for i in range(frames):
            frame = draw(hands, scene, i / max(1, frames - 1), i, x, empty)
            ff.stdin.write(frame.tobytes())
    ff.stdin.close()
    if ff.wait():
        sys.exit("ffmpeg failed")
    (out / f"{script}.json").write_text(json.dumps(timeline))
    print(f"{clip}.mjpeg: {t:.1f} s")


main()
