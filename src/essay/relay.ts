// A row of beads joined by equal springs, moved only up and down: the simplest thing on which one can watch news travel when bodies
// are solved one at a time. The cost of a step (Eq. 1) is a sum of squares here, so its lowest point is known exactly.

export class Relay {
  /** Heights. 0 is the end that is held by hand, the last one is fixed at zero. */
  u: number[];
  /** Stiffness of a spring in units of mass / h^2. */
  readonly stiffness: number;

  constructor(beads: number, stiffness: number) {
    this.u = Array.from({ length: beads + 2 }, () => 0);
    this.stiffness = stiffness;
  }

  get beads(): number { return this.u.length - 2; }

  /** Moves bead i to where the pull of its two neighbours and its own inertia balance (Eq. 4). It would like to stay at zero. */
  visit(i: number): void {
    const { u, stiffness: k } = this;
    u[i] = (k * (u[i - 1]! + u[i + 1]!)) / (1 + 2 * k);
  }

  pass(): void {
    for (let i = 1; i <= this.beads; i++) this.visit(i);
  }

  /** Where all beads end up, by elimination from one end to the other and back. */
  exact(): number[] {
    const { stiffness: k, beads: n } = this, c = this.u.map(() => 0), d = [...this.u];
    for (let i = 1; i <= n; i++) {
      const pivot = 1 + 2 * k - k * c[i - 1]!;
      c[i] = k / pivot;
      d[i] = (k * d[i - 1]!) / pivot;
    }
    d[n + 1] = this.u[n + 1]!;
    for (let i = n; i >= 1; i--) d[i]! += c[i]! * d[i + 1]!;
    return d;
  }

  /** Largest distance from there, as a share of how far the end was lifted. */
  error(exact = this.exact()): number {
    return Math.max(...this.u.map((u, i) => Math.abs(u - exact[i]!))) / (Math.abs(this.u[0]!) || 1);
  }
}

/** Passes until every bead is within `share` of its place after the end was lifted. */
export function passesNeeded(beads: number, stiffness: number, share: number): number {
  const r = new Relay(beads, stiffness);
  r.u[0] = 1;
  const exact = r.exact();
  let n = 0;
  while (r.error(exact) > share) {
    r.pass();
    n++;
  }
  return n;
}
