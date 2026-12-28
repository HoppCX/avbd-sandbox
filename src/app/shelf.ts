// The last few worlds of a visitor, in this browser and nowhere else. Where a browser does not let pages keep anything, the shelf stays empty.

export interface KeptWorld {
  id: string;
  title: string;
  /** Milliseconds since 1970. */
  made: number;
  bodies: number;
  picture: Blob | null;
}

/** The oldest one goes when another comes. */
export const SHELF_LENGTH = 12;

/** What the index shows and the files themselves are apart, because the index should not have to load the files. */
const CARDS = 'cards';
const FILES = 'files';

const answer = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error('The storage of the browser did not answer.'));
});

const finished = (work: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  work.oncomplete = () => resolve();
  work.onabort = work.onerror = () => reject(work.error ?? new Error('The storage of the browser is full.'));
});

export class Shelf {
  private opened: Promise<IDBDatabase> | null = null;

  constructor(private readonly name = 'avbd-worlds') {}

  /** Latest first. */
  async list(): Promise<KeptWorld[]> {
    try {
      const store = (await this.open()).transaction(CARDS).objectStore(CARDS);
      return (await answer<KeptWorld[]>(store.getAll())).sort((a, b) => b.made - a.made);
    } catch {
      return [];
    }
  }

  async file(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    try {
      return (await answer<Uint8Array<ArrayBuffer> | undefined>((await this.open()).transaction(FILES).objectStore(FILES).get(id))) ?? null;
    } catch {
      return null;
    }
  }

  /** Returns false when it could not be kept. */
  async put(card: KeptWorld, file: Uint8Array): Promise<boolean> {
    try {
      const others = (await this.list()).filter((c) => c.id !== card.id);
      const work = (await this.open()).transaction([CARDS, FILES], 'readwrite'), cards = work.objectStore(CARDS), files = work.objectStore(FILES);
      for (const { id } of others.slice(SHELF_LENGTH - 1)) {
        cards.delete(id);
        files.delete(id);
      }
      cards.put(card);
      files.put(file, card.id);
      await finished(work);
      return true;
    } catch {
      return false;
    }
  }

  async remove(id: string): Promise<void> {
    try {
      const work = (await this.open()).transaction([CARDS, FILES], 'readwrite');
      work.objectStore(CARDS).delete(id);
      work.objectStore(FILES).delete(id);
      await finished(work);
    } catch {
      // Nothing is kept here, so there is nothing to remove.
    }
  }

  private open(): Promise<IDBDatabase> {
    return (this.opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(CARDS, { keyPath: 'id' });
        request.result.createObjectStore(FILES);
      };
      request.onsuccess = () => {
        // Another tab may want to change the layout one day.
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error('This browser keeps nothing.'));
    }));
  }
}
