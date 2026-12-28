import type { Layer } from '../core/types';
import type { Setup } from '../music/setup';
import type { Mix } from './director';

/** Something the player kept: the loops, and maybe a recording of a performance. */
export interface Session {
  id: string;
  name: string;
  savedAt: number;
  setup: Setup;
  loops: Layer[];
  mix: Record<string, Mix>;
  /** The performance as sound, and how long it is in seconds. */
  take: { audio: Blob; seconds: number } | null;
}

const STORE = 'sessions';

/** Saved in this device's own database. Nothing is ever sent anywhere. */
export class Sessions {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('visual-synth', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((e) => {
      this.db = null;
      throw e;
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = act(tx.objectStore(STORE));
      // Only a finished transaction is really on the disk.
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
    });
  }

  /** Newest first. */
  async all(): Promise<Session[]> {
    const list = await this.run<Session[]>('readonly', (s) => s.getAll());
    return list.sort((a, b) => b.savedAt - a.savedAt);
  }

  async save(session: Session): Promise<void> {
    await this.run('readwrite', (s) => s.put(session));
  }

  async remove(id: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(id));
  }
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
