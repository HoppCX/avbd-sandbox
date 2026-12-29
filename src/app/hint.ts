// Tells about turning back time at the moment one would wish for it: when a lot has just been broken.
const KEY = 'avbd.rewound';
/** Broken links that count as a lot, and the seconds to enjoy it before anybody says a word. */
const PLENTY = 100;
const PATIENCE = 3;

export class RewindHint {
  private since: number | null = null;
  private done: boolean;

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null) {
    this.done = this.read();
  }

  /** Once per frame while a scene runs forwards. True at the one moment to say it. */
  due(broken: number, dt: number): boolean {
    if (this.done) return false;
    if (broken < PLENTY) this.since = null;
    else this.since = (this.since ?? 0) + dt;
    if ((this.since ?? 0) < PATIENCE) return false;
    this.done = true;
    return true;
  }

  /** Somebody has found out, now or on an earlier visit. */
  learnt(): void {
    this.done = true;
    try {
      this.store?.setItem(KEY, '1');
    } catch {
      // Then it is said again next time.
    }
  }

  private read(): boolean {
    try {
      return this.store?.getItem(KEY) != null;
    } catch {
      return false;
    }
  }
}

/** Browsers that keep nothing may refuse even to be asked. */
export function browserStore(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export const hintText = (touch: boolean): string =>
  `${touch ? 'Hold the left button below' : 'Hold Z'} to turn back time. Change the solver, let go, and the same moment ends differently.`;
