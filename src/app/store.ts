/** Small settings that outlive the app. Works, but forgets, where storage is off. */
export function load<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(`visual-synth.${key}`);
    return text === null ? fallback : (JSON.parse(text) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(`visual-synth.${key}`, JSON.stringify(value));
  } catch {
    // Private browsing or a full disk: it is not remembered, nothing else changes.
  }
}
