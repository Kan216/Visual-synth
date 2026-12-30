import poses from './poses.json';

const BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17]];

interface Hand {
  x: number;
  y: number;
  /** 0 is an open palm. */
  pinch?: number;
  fist?: number;
  /** How far each finger is bent, thumb first. */
  bend?: number[];
  lit?: number;
  /** Fingers towards us, as a hand on a table facing the phone. */
  turned?: boolean;
}

export interface Gesture {
  id: string;
  title: string;
  text: string;
  /** What must be chosen for this gesture to work. */
  needs?: 'pinch' | 'fingers' | 'strings' | 'paper' | 'split' | 'easy' | 'chord' | 'lead';
  /** Hands at a moment of a loop, `t` from 0 to 1. */
  at(t: number): Hand[];
  seconds: number;
  strings?: boolean;
  /** Keys on a sheet of paper, and which one is down. */
  paper?(t: number): number;
  /** One string between two places, and how hard it shakes. */
  thread?(t: number): { from: number; to: number; y: number; shake: number } | null;
}

const smooth = (v: number) => { const k = Math.min(1, Math.max(0, v)); return k * k * (3 - 2 * k); };
/** Rises from 0 to 1 at `a`, and falls again at `b`. */
const between = (t: number, a: number, b: number, ease = 0.08) => smooth((t - a) / ease) * (1 - smooth((t - b) / ease));
const swing = (t: number) => Math.sin(t * Math.PI * 2);

/** How far out each hand is while it pulls a string. */
const pulled = (t: number) => 0.7 + smooth((t - 0.08) / 0.2) * 0.27;

export const GESTURES: Gesture[] = [
  { id: 'open', title: 'Open palm', text: 'Wakes the instrument, and un-mutes it.', seconds: 3,
    at: (t) => [{ x: 0, y: 0.1, fist: 1 - between(t, 0.2, 0.85), lit: between(t, 0.25, 0.85) }] },
  { id: 'pinch', title: 'Pinch', text: 'Touch thumb and finger to play. Hold to keep the note.', needs: 'pinch', seconds: 2.4,
    at: (t) => { const k = between(t, 0.3, 0.75); return [{ x: 0, y: 0.1, pinch: k, lit: k }]; } },
  { id: 'height', title: 'Up and down', text: 'Higher is a higher note. Always in tune.', needs: 'pinch', seconds: 3.4,
    at: (t) => [{ x: 0, y: 0.1 - swing(t) * 0.45, pinch: 1, lit: 1 }] },
  { id: 'fist', title: 'Fist', text: 'Silence, until you open your palm.', seconds: 2.8,
    at: (t) => { const k = between(t, 0.35, 0.85); return [{ x: 0, y: 0.1, fist: k, lit: 1 - k }]; } },
  { id: 'volume', title: 'Two hands apart', text: 'Play with one, hold the other open. Further apart is louder.', needs: 'pinch', seconds: 3.6,
    at: (t) => { const d = 0.92 + swing(t) * 0.22; return [{ x: -d, y: 0.1, lit: 0.2 }, { x: d, y: 0.1, pinch: 1, lit: 0.3 + d * 0.6 }]; } },
  { id: 'swipe', title: 'Swipe', text: 'Sweep an open hand sideways for the next effect.', needs: 'pinch', seconds: 2.6,
    at: (t) => [{ x: -0.9 + smooth((t - 0.35) / 0.18) * 1.8 - smooth((t - 0.8) / 0.2) * 1.8, y: 0.1, lit: between(t, 0.38, 0.6) }] },
  { id: 'fingers', title: 'Finger keys', text: 'Each finger is its own note. Bend one, or several for a chord.', needs: 'fingers', seconds: 3.2,
    at: (t) => [{ x: 0, y: 0.1, bend: [0, 1, 2, 3, 4].map((f) => between(t, 0.08 + f * 0.17, 0.14 + f * 0.17, 0.05)), lit: 0.6 }] },
  { id: 'strings', title: 'Air strings', text: 'Pinch with both hands and pull a string out of the air. Let go, then flick a finger through it. Longer is lower.', needs: 'strings', seconds: 5,
    at: (t) => {
      const back = smooth((t - 0.92) / 0.08);
      const holding = 1 - smooth((t - 0.34) / 0.05) * (1 - back);
      const over = smooth((t - 0.42) / 0.1) * (1 - back);
      const down = smooth((t - 0.58) / 0.06) - smooth((t - 0.76) / 0.06);
      const d = pulled(t) - (pulled(t) - 0.7) * back;
      return [
        { x: -d + over * (d - 0.24), y: 0.1 + down * 0.95, pinch: holding, lit: 0.3 + down * 0.6 },
        { x: d, y: 0.1, pinch: holding, lit: 0.3 },
      ];
    },
    thread: (t) => {
      if (t < 0.06 || t > 0.9) return null;
      const age = t - (t > 0.78 ? 0.78 : 0.62);
      const end = pulled(t) - 0.596;
      return { from: -end, to: end, y: 0.133, shake: age > 0 ? Math.exp(-age * 12) : 0 };
    } },
  { id: 'paper', title: 'Paper keys', text: 'Stand the phone facing a sheet of paper on the table. Tap the paper like a piano.', needs: 'paper', seconds: 3,
    at: (t) => {
      const k = Math.max(between(t, 0.12, 0.22, 0.07), between(t, 0.62, 0.72, 0.07));
      const x = smooth((t - 0.42) / 0.12) - smooth((t - 0.92) / 0.08);
      return [{ x: -0.55 + x * 1.0, y: -0.35 - k * 0.35, turned: true, fist: 0.12, lit: 1 - k }];
    },
    paper: (t) => (t > 0.26 && t < 0.42 ? 1 : t > 0.76 && t < 0.92 ? 4 : -1) },
  { id: 'split', title: 'One picks, one plays', text: 'Left hand height chooses the note. Right hand plays it, and its height sets the effect.', needs: 'split', seconds: 3.6,
    at: (t) => { const k = between((t * 2) % 1, 0.25, 0.7, 0.14); return [{ x: -0.85, y: 0.1 - swing(t) * 0.4, lit: 0.4 }, { x: 0.85, y: 0.1, pinch: k, lit: k }]; } },
  { id: 'strum', title: 'Strum', text: 'Sweep your hand down or up across the strings. Faster is louder.', needs: 'easy', seconds: 2, strings: true,
    at: (t) => [{ x: 0.35, y: 0.15 - Math.cos(t * Math.PI * 2) * 0.5, pinch: 0.8, lit: Math.abs(swing(t)) }] },
  { id: 'chords', title: 'Hold a chord', text: 'One hand rests on a chord on the neck while the other strums.', needs: 'chord', seconds: 3, strings: true,
    at: (t) => [{ x: -0.9, y: 0.1, pinch: 0.5, lit: 0.8 }, { x: 0.85, y: 0.15 - Math.cos(t * Math.PI * 4) * 0.45, pinch: 0.8, lit: Math.abs(Math.sin(t * Math.PI * 4)) }] },
  { id: 'lead', title: 'Lead guitar', text: 'Pinch on the neck to press a string. Slide sideways, or push up and down to bend.', needs: 'lead', seconds: 4, strings: true,
    at: (t) => [{ x: -0.95 + smooth((t - 0.35) / 0.15) * 0.4 - smooth((t - 0.93) / 0.07) * 0.4, y: 0.1 - between(t, 0.6, 0.85, 0.1) * 0.2, pinch: 1, lit: 1 }, { x: 0.95, y: 0.15 - between(t, 0.02, 0.12, 0.06) * 0.4, pinch: 0.9, lit: between(t, 0.05, 0.3) }] },
];

const mix = (a: number[], b: number[], k: number) => a.map((v, i) => v + (b[i] - v) * k);

function outline(hand: Hand): number[] {
  let p = mix(poses.palm, poses.pinch, hand.pinch ?? 0);
  if (hand.fist) p = mix(p, poses.fist, hand.fist);
  hand.bend?.forEach((k, f) => {
    if (!k) return;
    // Seen from the front, a bending finger shortens towards its knuckle.
    const base = f === 0 ? 2 : 1 + f * 4;
    const last = f * 4 + 4;
    for (let j = base + 1; j <= last; j++) for (const c of [0, 1]) {
      const root = p[base * 2 + c];
      p[j * 2 + c] = root + (p[j * 2 + c] - root) * (1 - k * 0.72);
    }
  });
  return p;
}

/** Draws a gesture's hands, as they would look on the stage. */
export function drawGesture(canvas: HTMLCanvasElement, gesture: Gesture, time: number): void {
  const ratio = Math.min(2, devicePixelRatio || 1);
  const [w, height] = [canvas.clientWidth * ratio, canvas.clientHeight * ratio];
  if (!w || !height) return;
  if (canvas.width !== Math.round(w) || canvas.height !== Math.round(height)) {
    canvas.width = Math.round(w);
    canvas.height = Math.round(height);
  }
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, w, height);
  g.lineCap = g.lineJoin = 'round';
  // One unit is a palm. Room for two hands, or a tall one.
  const hands = gesture.at((time / gesture.seconds) % 1);
  const wide = hands.length > 1 || gesture.strings || gesture.paper || gesture.id === 'swipe';
  const unit = wide ? Math.min(w / 3.5, height / 2.9) : Math.min(w / 2, height / (gesture.id === 'height' ? 2.9 : 2.25));
  const place = (x: number, y: number): [number, number] => [w / 2 + x * unit, height * 0.5 + y * unit];

  if (gesture.strings) {
    for (let i = 0; i < 6; i++) {
      g.strokeStyle = `rgb(140 150 255 / ${0.5 - i * 0.04})`;
      g.lineWidth = (2.2 - i * 0.22) * ratio;
      g.beginPath();
      g.moveTo(...place(-2.1, -0.55 + i * 0.24));
      g.lineTo(...place(2.1, -0.55 + i * 0.24));
      g.stroke();
    }
  }
  if (gesture.paper) {
    const pressed = gesture.paper((time / gesture.seconds) % 1);
    for (let i = 0; i < 6; i++) {
      const edge = (k: number, v: number) => place((k / 3 - 1) * (1.15 + v * 0.45), 0.15 + v * 0.8);
      g.beginPath();
      [edge(i, 0), edge(i + 1, 0), edge(i + 1, 1), edge(i, 1)].forEach((p, n) => (n ? g.lineTo(...p) : g.moveTo(...p)));
      g.closePath();
      g.strokeStyle = 'rgb(140 150 255 / 0.6)';
      g.fillStyle = pressed === i ? 'rgb(255 110 220 / 0.75)' : 'rgb(140 150 255 / 0.12)';
      g.lineWidth = 1.6 * ratio;
      g.fill();
      g.stroke();
    }
  }
  const thread = gesture.thread?.((time / gesture.seconds) % 1);
  if (thread) {
    g.strokeStyle = g.shadowColor = `hsl(${235 + thread.shake * 60} 100% ${84 + thread.shake * 8}%)`;
    g.shadowBlur = (8 + thread.shake * 14) * ratio;
    g.lineWidth = 2.6 * ratio;
    g.beginPath();
    for (let i = 0; i <= 32; i++) {
      const u = i / 32;
      g.lineTo(...place(thread.from + (thread.to - thread.from) * u, thread.y + Math.sin(u * Math.PI) * Math.sin(time * 70) * thread.shake * 0.09));
    }
    g.stroke();
    g.shadowBlur = 0;
  }
  for (const hand of hands) {
    // In a mirror, two palms have their thumbs towards each other.
    const p = outline(hand);
    const scale = wide ? 0.8 : 0.88;
    const at = (i: number) => place(hand.x + p[i * 2] * scale * (hands.length > 1 && hand.x > 0 ? -1 : 1), hand.y + p[i * 2 + 1] * scale * (hand.turned ? -1 : 1));
    const lit = hand.lit ?? 0;
    const colour = `hsl(${215 + lit * 85} 100% ${68 + lit * 6}%)`;
    g.strokeStyle = g.fillStyle = colour;
    g.shadowColor = colour;
    g.shadowBlur = (4 + lit * 12) * ratio;
    g.globalAlpha = 0.75 + lit * 0.25;
    g.lineWidth = unit * 0.06;
    for (const chain of BONES) {
      g.beginPath();
      chain.forEach((i, n) => (n ? g.lineTo(...at(i)) : g.moveTo(...at(i))));
      g.stroke();
    }
    for (const i of [4, 8, 12, 16, 20]) {
      const [x, y] = at(i);
      g.beginPath();
      g.arc(x, y, unit * (i <= 8 ? 0.085 : 0.06), 0, Math.PI * 2);
      g.fill();
    }
    g.shadowBlur = 0;
    g.globalAlpha = 1;
  }
}
