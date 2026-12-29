// What a visitor has done with the exercises. It stays in this browser, and is sent nowhere.
import { signal, type Signal } from '@preact/signals';
import type { Outcome } from '../exercises/types.ts';

const KEY = 'avbd.exercises';

export type Results = Readonly<Record<string, Readonly<Outcome>>>;

export class Progress {
  /** The best result of every exercise that has been solved. */
  readonly results: Signal<Results>;

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null) { this.results = signal(this.read()); }

  /** Writes down a result if it is better than the one before. Returns whether it is. */
  add(id: string, outcome: Outcome): boolean {
    // Another tab may have written meanwhile.
    const all = { ...this.results.peek(), ...this.read() }, before = all[id];
    const better = !before || outcome.value < before.value - 1e-9;
    this.results.value = better ? { ...all, [id]: { ...outcome } } : all;
    if (better) {
      try {
        this.store?.setItem(KEY, JSON.stringify(this.results.peek()));
      } catch {
        // Then it is remembered until the page is closed.
      }
    }
    return better;
  }

  private read(): Results {
    try {
      const kept: unknown = JSON.parse(this.store?.getItem(KEY) ?? '{}');
      if (typeof kept !== 'object' || kept === null) return {};
      return Object.fromEntries(Object.entries(kept).filter((e): e is [string, Outcome] => {
        const o = e[1] as Partial<Outcome> | null;
        return typeof o?.value === 'number' && Number.isFinite(o.value) && [1, 2, 3].includes(o.marks ?? 0);
      }));
    } catch {
      return {};
    }
  }
}
