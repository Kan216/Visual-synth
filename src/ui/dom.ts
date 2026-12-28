type Child = Node | string | null | false;
type Props = Record<string, unknown>;

/** Makes an element. `onclick` and friends are listeners; the rest are attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return el;
}

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * Controls that read their state from somewhere else. `refresh` brings them
 * all up to date without rebuilding, so a slider is never replaced mid-drag.
 */
export class Controls {
  private readonly updates: (() => void)[] = [];

  refresh = (): void => this.updates.forEach((u) => u());

  /** Runs now and at every refresh. */
  watch(update: () => void): void {
    this.updates.push(update);
    update();
  }

  /** Rebuilds the contents of a box, but only when `key` changes. */
  region(key: () => unknown, build: () => Child[], props: Props = {}): HTMLElement {
    const el = h('div', props);
    let last: string | undefined;
    this.watch(() => {
      const now = JSON.stringify(key());
      if (now === last) return;
      last = now;
      el.replaceChildren(...build().filter((c): c is Node | string => c !== null && c !== false));
    });
    return el;
  }

  /** One choice out of several. */
  choice<T extends string | number>(label: string, options: () => { id: T; name: string; colour?: string }[], get: () => T | null, set: (id: T) => void, props: Props = {}): HTMLElement {
    const el = this.region(options, () =>
      options().map(({ id, name }) => h('button', { type: 'button', 'data-id': id, onclick: () => set(id) }, name)),
      { class: 'choice', role: 'group', 'aria-label': label, ...props });
    this.watch(() => {
      const now = String(get());
      for (const b of el.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.id === now));
    });
    return el;
  }

  toggle(label: string, hint: string, get: () => boolean, set: (on: boolean) => void): HTMLElement {
    const el = h('button', { type: 'button', role: 'switch', class: 'toggle', onclick: () => set(!get()) },
      h('span', {}, label, hint ? h('small', {}, hint) : null), h('i'));
    this.watch(() => el.setAttribute('aria-checked', String(get())));
    return el;
  }

  slider(label: string, range: { min: number; max: number; step: number }, get: () => number, set: (v: number) => void, show: (v: number) => string): HTMLElement {
    const input = h('input', { type: 'range', ...range, 'aria-label': label });
    const out = h('output', {});
    input.addEventListener('input', () => set(Number(input.value)));
    this.watch(() => {
      const v = get();
      if (Number(input.value) !== v) input.value = String(v);
      input.style.setProperty('--at', `${((v - range.min) / (range.max - range.min)) * 100}%`);
      input.setAttribute('aria-valuetext', show(v));
      setText(out, show(v));
    });
    return h('label', { class: 'slider' }, h('span', {}, label), input, out);
  }

  /** Shows an element only while something is true. */
  when<E extends HTMLElement>(test: () => boolean, el: E): E {
    this.watch(() => (el.hidden = !test()));
    return el;
  }
}
