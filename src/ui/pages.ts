import type { Session } from '../app/sessions';
import { FAMILIES, patchOf, PATCHES, type Family } from '../audio/patches';
import { MOODS } from '../music/moods';
import { Controls, h } from './dom';
import { drawGesture, GESTURES, type Gesture } from './demos';

export interface Page {
  title: string;
  body: HTMLElement[];
  /** Called for every screen frame while the page is open. */
  draw?(now: number): void;
  /** The app was left, so anything that plays must stop. */
  pause?(): void;
  close?(): void;
}

const button = (text: string, onclick: () => void, props: Record<string, unknown> = {}) =>
  h('button', { type: 'button', class: 'quiet', onclick, ...props }, text);

/* ---------- Instruments ---------- */

export function libraryPage(chosen: () => string, act: { listen(patch: string): void; perform(patch: string): void }): Page {
  const c = new Controls();
  type Category = 'All' | (typeof FAMILIES)[Family]['category'];
  let category: Category = 'All';
  const entries = Object.entries(FAMILIES) as [Family, (typeof FAMILIES)[Family]][];
  const categories: Category[] = ['All', ...new Set(entries.map(([, f]) => f.category))];
  const listen = (patch: string) => {
    act.listen(patch);
    c.refresh();
  };
  const cards = entries.map(([family, f]) => {
    const presets = PATCHES.filter((p) => p.family === family);
    const mine = () => presets.find((p) => p.id === chosen()) ?? presets.find((p) => p.id === family) ?? presets[0];
    return c.when(() => category === 'All' || f.category === category,
      h('article', { 'data-family': family },
        h('header', {}, h('h3', {}, f.name), button('Play', () => act.perform(mine().id), { 'aria-label': `Play the ${f.name}` })),
        h('p', {}, f.about),
        c.choice(`${f.name} presets, tap to hear`, () => presets, () => (patchOf(chosen()).family === family ? chosen() : null), listen)));
  });
  return {
    title: 'Instruments',
    body: [
      h('p', { class: 'lead' }, 'Tap a sound to hear it. Play takes it into the studio.'),
      c.choice('Category', () => categories.map((id) => ({ id, name: id })), () => category, (id) => {
        category = id;
        c.refresh();
      }),
      h('div', { class: 'cards' }, ...cards),
    ],
  };
}

/* ---------- Gestures ---------- */

export function gesturesPage(practise: (gesture: Gesture) => void): Page {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const seen = new Set<Element>();
  const watch = new IntersectionObserver((entries) => entries.forEach((e) => (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target))));
  const rows = GESTURES.map((gesture) => {
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    watch.observe(canvas);
    return { gesture, canvas, el: h('article', {}, canvas, h('div', {}, h('h3', {}, gesture.title), h('p', {}, gesture.text), button('Practise', () => practise(gesture), { 'aria-label': `Practise: ${gesture.title}` }))) };
  });
  return {
    title: 'Gestures',
    body: [
      h('p', { class: 'lead' }, 'Practise turns on the camera and tells you when you have done it.'),
      h('div', { class: 'gestures' }, ...rows.map((r) => r.el)),
    ],
    draw: (now) => rows.forEach((r) => seen.has(r.canvas) && drawGesture(r.canvas, r.gesture, still ? r.gesture.seconds * 0.5 : now / 1000)),
    close: () => watch.disconnect(),
  };
}

/* ---------- Sessions ---------- */

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function describeSession(s: Session): string {
  const mood = MOODS.find((m) => m.id === s.setup.mood)?.name;
  return [
    s.take && `Performance, ${clock(s.take.seconds)}`,
    s.loops.length && `${s.loops.length} ${s.loops.length === 1 ? 'loop' : 'loops'}`,
    mood ?? patchOf(s.setup.patch).name,
    `${s.setup.bpm} BPM`,
    new Date(s.savedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
  ].filter(Boolean).join(' · ');
}

export function sessionsPage(list: Session[], act: {
  /** Plays one, or stops it. Resolves when it has started. `ended` is called if it stops by itself. */
  play(session: Session | null, ended: () => void): void;
  open(session: Session): void;
  rename(session: Session, name: string): void;
  remove(session: Session): void;
  perform(): void;
}): Page {
  let playing: string | null = null;
  const c = new Controls();
  const box = h('div', { class: 'sessions' });
  const empty = h('div', { class: 'lead' }, h('p', {}, 'Nothing saved yet. Record a loop or a performance in the studio, then save it from the Loops panel.'),
    button('Start performing', act.perform));
  const update = () => (empty.hidden = box.childElementCount > 0);

  for (const s of list) {
    const name = h('input', { type: 'text', value: s.name, maxlength: 60, 'aria-label': 'Session name' });
    name.addEventListener('change', () => {
      const text = name.value.trim();
      if (text) act.rename(s, text);
      else name.value = s.name;
    });
    name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());
    const play = button('', () => {
      playing = playing === s.id ? null : s.id;
      act.play(playing ? s : null, () => {
        if (playing === s.id) playing = null;
        c.refresh();
      });
      c.refresh();
    });
    c.watch(() => {
      const on = playing === s.id;
      play.textContent = on ? 'Stop' : 'Play';
      play.setAttribute('aria-pressed', String(on));
    });
    let sure: ReturnType<typeof setTimeout> | undefined;
    const remove = button('Delete', () => {
      if (!sure) {
        remove.textContent = 'Delete for good?';
        sure = setTimeout(() => {
          remove.textContent = 'Delete';
          sure = undefined;
        }, 3500);
        return;
      }
      clearTimeout(sure);
      if (playing === s.id) act.play((playing = null), () => {});
      act.remove(s);
      row.remove();
      update();
    });
    const row = h('article', {}, name, h('p', {}, describeSession(s)),
      h('div', { class: 'line' }, play, button('Open in studio', () => act.open(s)), remove));
    box.append(row);
  }
  update();
  const pause = () => {
    if (playing) act.play((playing = null), () => {});
    c.refresh();
  };
  return { title: 'Sessions', body: [empty, box], pause, close: pause };
}
