"""Builds the clips that the end-to-end test plays into the browser as a camera.

It uses photos of real hands from the HaGRID dataset (downloaded, not stored in
this repository), lined up so that one hand appears to follow a script: open,
pinch, move, fist. The scripts are SCENES and KEYS below; run.mjs checks the app against it.

Needs Python with Pillow, and ffmpeg.  Usage: python3 make_clip.py OUTPUT_DIR
"""
import io, json, math, subprocess, sys, urllib.request, zipfile
from pathlib import Path
from PIL import Image, ImageFilter, ImageOps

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
    return im, px[0], px[9]


def place(hand, cx, cy, palm, box):
    """Draws a photo so the hand's middle knuckle lands on (cx, cy), upright, at a set size."""
    im, wrist, knuckle = hand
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
    }
    render(out, hands, SCENES, "camera", "timeline")
    # Off-centre, so that the hand clearly belongs to one octave.
    render(out, hands, KEYS, "keys", "keys-timeline", 0.68)


def render(out, hands, scenes, clip, script, x=0.5):
    empty = hands["open"][0].resize((W, H)).filter(ImageFilter.GaussianBlur(60))
    ff = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
         "-r", str(FPS), "-i", "-", "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "3", str(out / f"{clip}.mjpeg")],
        stdin=subprocess.PIPE)
    timeline, t = [], 0.0
    for seconds, pose, y0, y1 in scenes:
        timeline.append({"start": round(t, 3), "end": round(t + seconds, 3), "pose": pose})
        t += seconds
        frames = round(seconds * FPS)
        for i in range(frames):
            k = i / max(1, frames - 1)
            y = (y0 + (y1 - y0) * k) * H
            if pose is None:
                frame = empty
            elif pose.startswith("two-"):
                half = place(hands[pose[4:]], W * 0.25, H * 0.5, H * 0.13, (W // 2, H))
                frame = Image.new("RGB", (W, H))
                frame.paste(half, (0, 0))
                frame.paste(ImageOps.mirror(half), (W // 2, 0))
            else:
                frame = place(hands[pose], W * x + math.sin(i * 0.9) * 0.8, y, H * 0.15, (W, H))
            ff.stdin.write(frame.tobytes())
    ff.stdin.close()
    if ff.wait():
        sys.exit("ffmpeg failed")
    (out / f"{script}.json").write_text(json.dumps(timeline))
    print(f"{clip}.mjpeg: {t:.1f} s")


main()
