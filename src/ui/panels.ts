import { FAMILIES, patchOf, PATCHES, type Family } from '../audio/patches';
import { DRUMS } from '../audio/drums';
import { MOST_LOOPS, type Director, type Hands } from '../app/director';
import type { Effects } from '../core/types';
import { BASSES, BEATS, PADS } from '../music/backing';
import { MOODS } from '../music/moods';
import { chordOn, noteName, SCALE_LABELS, type ScaleName } from '../music/scale';
import type { GuitarMode } from '../music/setup';
import { Controls, h } from './dom';

export type PanelName = 'sound' | 'music' | 'loops' | 'effects' | 'hands';
export const PANEL_TITLES: Record<PanelName, string> = { sound: 'Sound', music: 'Music', loops: 'Loops', effects: 'Effects', hands: 'Hands' };

/** What panels can ask the app to do. */
export interface PanelActions {
  solo(): void;
  teach(): void;
  recalibrate(): void;
  clearStrings(): void;
  saveSession(name: string): Promise<boolean>;
  tape(): void;
  canTape: boolean;
  preview(patch: string): void;
}

const PROGRESSIONS = [[1, 6, 3, 7], [1, 5, 6, 4], [1, 4, 5, 1], [2, 5, 1, 6], [1, 7, 6, 5], [6, 4, 1, 5], [1, 1, 6, 7], [1, 3, 4, 4]];
const percent = (v: number) => `${Math.round(v * 100)}%`;

export function buildPanel(name: PanelName, d: Director, act: PanelActions): { body: HTMLElement[]; refresh: () => void } {
  const c = new Controls();
  return { body: BUILDERS[name](c, d, act), refresh: c.refresh };
}

const section = (title: string, ...children: (HTMLElement | null)[]) => h('section', {}, h('h3', {}, title), ...children);
const button = (text: string, onclick: () => void, className = 'quiet') => h('button', { type: 'button', class: className, onclick }, text);

const BUILDERS: Record<PanelName, (c: Controls, d: Director, act: PanelActions) => HTMLElement[]> = {
  sound(c, d, act) {
    const families = Object.entries(FAMILIES) as [Family, (typeof FAMILIES)[Family]][];
    const family = () => patchOf(d.setup.patch).family;
    const pick = (id: string) => {
      d.setPatch(id);
      act.preview(id);
    };
    return [
      c.choice('Instrument', () => families.map(([id, f]) => ({ id, name: f.name })), family, (id) => {
        if (id !== family()) pick(PATCHES.find((p) => p.family === id && (id !== 'guitar' || p.id === 'guitar'))!.id);
      }, { class: 'choice grid' }),
      c.region(family, () => [section(family() === 'guitar' ? 'Tone' : 'Preset',
        c.choice('Preset', () => PATCHES.filter((p) => p.family === family()), () => d.setup.patch, pick))]),
      c.when(() => d.isGuitar, section('How to play it',
        c.choice<GuitarMode>('Guitar mode', () => [{ id: 'easy', name: 'Easy' }, { id: 'chord', name: 'Chords' }, { id: 'lead', name: 'Lead' }, { id: 'notes', name: 'Notes' }],
          () => d.setup.guitarMode, (guitarMode) => d.change({ guitarMode })),
        c.region(() => d.setup.guitarMode, () => [h('p', {}, {
          easy: 'The song picks the chords and you strum. Pinch for a melody note that always fits.',
          chord: 'Hold a chord on the neck with one hand and strum with the other.',
          lead: 'Pick single strings. Pinch on the neck to press, slide and bend.',
          notes: 'Pinch or bend your fingers for single notes, as with the synths.',
        }[d.setup.guitarMode])]),
        c.when(() => d.setup.guitarMode === 'chord', c.toggle('Strum for me', 'Keeps time with the beat while you hold a chord', () => d.setup.autoStrum, (autoStrum) => {
          d.change({ autoStrum });
          if (autoStrum && !d.playing) d.play(true);
        })),
        c.when(() => d.setup.guitarMode === 'lead' && !d.setup.easy, c.toggle('Every fret', 'Off shows only frets that fit your key', () => d.setup.allFrets, (allFrets) => d.change({ allFrets }))))),
    ];
  },

  music(c, d, act) {
    const keys = Array.from({ length: 12 }, (_, id) => ({ id, name: noteName(id) }));
    const chords = (degrees: number[]) => degrees.map((n) => chordOn(n, d.setup.key, d.setup.scale).name).join('  ');
    return [
      section('Mood', c.choice('Mood', () => MOODS, () => d.setup.mood, (id) => d.setMood(id))),
      c.slider('Tempo', { min: 60, max: 160, step: 1 }, () => d.setup.bpm, (bpm) => d.change({ bpm }), (v) => `${v} BPM`),
      c.toggle('Easy mode', 'Every note fits, and lands on the beat', () => d.setup.easy, (easy) => d.change({ easy })),
      c.toggle('Chord helper', 'Each note becomes a full chord', () => d.setup.chords, (chords) => d.change({ chords })),
      section('Key', c.choice('Key', () => keys, () => d.setup.key, (key) => d.change({ key }), { class: 'choice keys' })),
      c.when(() => !d.setup.easy, section('Scale',
        c.choice<ScaleName>('Scale', () => (Object.entries(SCALE_LABELS) as [ScaleName, string][]).map(([id, name]) => ({ id, name })),
          () => d.setup.scale, (scale) => d.tweak({ scale })),
        c.toggle('Notes on the beat', 'Nudges notes onto the grid while the beat plays', () => d.setup.snap, (snap) => d.change({ snap })))),
      section('Chords of the song',
        c.choice('Chord progression', () => PROGRESSIONS.map((p) => ({ id: p.join(), name: chords(p) })),
          () => d.setup.progression.join(), (id) => d.tweak({ progression: id.split(',').map(Number) }))),
      section('Play a solo', h('p', {}, 'Paste a guitar tab and the app shows you one note at a time.'), button('Open solo guide', act.solo)),
    ];
  },

  loops(c, d, act) {
    const parts = [
      ['backing-drums', 'Drums', BEATS, 'drums'],
      ['backing-bass', 'Bass', BASSES, 'bass'],
      ['backing-pad', 'Chords', PADS, 'pad'],
    ] as const;
    const row = (id: string, name: string, gain: () => number, muted: () => boolean, extra: HTMLElement) =>
      h('div', { class: 'part' },
        c.toggle(name, '', () => !muted(), (on) => d.setMix(id, { muted: !on })),
        c.slider(`${name} volume`, { min: 0, max: 1.5, step: 0.05 }, gain, (g) => d.setMix(id, { gain: g }), percent),
        extra);
    const name = h('input', { type: 'text', maxlength: 60, 'aria-label': 'Session name', placeholder: 'Name this session' });
    const saveButton = button('Save', async () => {
      saveButton.disabled = true;
      if (await act.saveSession(name.value)) name.value = '';
      saveButton.disabled = false;
    });
    const ask = h('div', { hidden: true },
      h('p', {}, 'This saves the sound the app makes, on this phone only. It never uses the microphone and never records video.'),
      button('Allow and start', () => { ask.hidden = true; act.tape(); }));
    return [
      section('Your loops',
        c.region(() => d.loops.map((l) => l.id), () => d.loops.length
          ? d.loops.map((l) => {
              const now = () => d.loops.find((x) => x.id === l.id) ?? l;
              return row(l.id, `${l.name} ${l.id.replace('loop-', '')}`, () => now().gain, () => now().muted, button('Delete', () => d.drop(l.id)));
            })
          : [h('p', {}, 'Press Record, play something, and it repeats by itself. Then record another on top.')]),
        h('div', { class: 'line' },
          c.choice('Loop length', () => [1, 2, 4, 8].map((id) => ({ id, name: id === 1 ? '1 bar' : `${id} bars` })), () => d.setup.bars, (bars) => d.change({ bars })),
          c.when(() => d.loops.length > 0, button('Clear all', () => d.clear()))),
        c.when(() => !d.canRecord, h('p', {}, `${MOST_LOOPS} loops is the most. Delete one to record another.`))),
      section('The band', ...parts.map(([id, title, list, key]) =>
        row(id, title, () => d.mix[id].gain, () => d.mix[id].muted,
          c.choice(title, () => Object.entries(list).map(([k, v]) => ({ id: k, name: v.name })), () => d.setup[key], (v) => {
            d.tweak({ [key]: v });
            if (!d.playing && v !== 'none') d.play(true);
          })))),
      section('Keep it',
        h('div', { class: 'line' }, name, saveButton),
        act.canTape ? button('Record a performance', () => {
          if (ask.hidden) ask.hidden = false;
          else act.tape();
        }) : null,
        ask),
    ];
  },

  effects(c, d) {
    const amount = (key: keyof Effects, label: string) =>
      c.slider(label, { min: 0, max: 1, step: 0.01 }, () => d.setup.effects[key], (v) => d.setEffects({ ...d.setup.effects, [key]: v }), percent);
    return [
      section('Preset',
        c.choice('Effect preset', () => d.presets.map((p, id) => ({ id, name: p.name })), () => d.presetIndex, (i) => d.setEffects(d.presets[i].effects)),
        c.when(() => !d.guitarMode && d.hands.style === 'pinch', h('p', {}, 'While you play, swipe an open hand sideways to change this.'))),
      section('Shape it', amount('reverb', 'Reverb'), amount('delay', 'Delay'), amount('chorus', 'Chorus'), amount('phaser', 'Phaser'),
        amount('filter', 'Filter'), amount('wah', 'Wah'), amount('overdrive', 'Overdrive'), amount('distortion', 'Distortion')),
      c.when(() => d.isGuitar, section('Amp', amount('amp', 'Amp drive'), amount('cabinet', 'Cabinet'))),
    ];
  },

  hands(c, d, act) {
    const set = (change: Partial<Hands>) => d.setHands(change);
    return [
      c.when(() => d.guitarMode !== null, h('p', {}, 'The guitar uses both hands in its own way. Choose Notes under Sound to use these.')),
      c.when(() => d.guitarMode === null, section('Playing style',
        c.choice<Hands['style']>('Playing style', () => [{ id: 'pinch', name: 'Pinch' }, { id: 'fingers', name: 'Finger keys' }, { id: 'strings', name: 'Air strings' }, { id: 'paper', name: 'Paper keys' }], () => d.hands.style, (style) => set({ style })),
        c.region(() => [d.hands.style, d.plan.drumming], () => [h('p', {}, d.hands.style === 'pinch'
          ? 'Pinch to play. Your height chooses the note.'
          : d.hands.style === 'paper' ? 'Stand the phone upright on a few books, facing you, with a sheet of paper on the table in front of it. Tap the paper like a piano. You can draw the keys on it, or leave it blank.'
          : d.hands.style === 'strings' ? 'Pinch with both hands and pull a string out of the air. Flick it to play. To put one away, push its ends together.'
          : d.plan.drumming ? `Each finger is a drum: ${DRUMS.slice(0, 5).join(', ')}, and five more on the other hand.` : 'Each finger is its own key. Bend it to play.')]),
        c.when(() => d.style === 'strings' && d.setup.strings.length > 0, button('Clear the strings', act.clearStrings)))),
      c.when(() => d.guitarMode === null && d.hands.style === 'pinch', section('Two hands',
        c.choice<Hands['hands']>('Two hands', () => [{ id: 'both', name: 'Both play' }, { id: 'split', name: 'One picks, one plays' }], () => d.hands.hands, (hands) => set({ hands })),
        c.region(() => [d.hands.hands, d.hands.swapped], () => [h('p', {}, d.hands.hands === 'both'
          ? 'Play with both, or hold one open: its distance sets the volume.'
          : `Your ${d.hands.swapped ? 'right' : 'left'} hand chooses the note. The other pinches to play it, and its height sets the effect.`)]))),
      c.when(() => d.guitarMode !== null || (d.hands.style === 'pinch' && d.hands.hands === 'split'),
        c.toggle('Swap hands', 'For left-handed players', () => d.hands.swapped, (swapped) => set({ swapped }))),
      section('Fit to you', h('p', {}, 'The app adjusts to your hands and distance as you play. If pinches are missed, let it learn again.'),
        button('Learn my hands again', act.recalibrate)),
      section('Need a reminder?', button('Show me the gestures', act.teach)),
    ];
  },
};
