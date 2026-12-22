import type { JointDesc, SpringDesc } from '../scene/types.ts';

/** A joint, rope or rod as far as the load path is concerned. */
export interface Link {
  readonly bodyA: number;
  readonly bodyB: number;
}

/**
 * Mass that every link holds: the reduced mass 1 / (1/a + 1/b) of what hangs on its two sides.
 *
 * The bodies of an island are ranked by their distance, in links, from the nearest fixed body. From the farthest rank inward, each body
 * passes its own mass and all it has received to the links that lead one rank closer, in equal shares. Such a link has its share on one
 * side and something fixed, hence infinitely heavy, on the other. A link within one rank has the load of its two bodies on its sides.
 * Without a fixed body the ranks start at the heaviest one, and the other side of a link is the rest of the island. Two free bodies then
 * give the exact reduced mass.
 *
 * Missing links (null) get 0. The result depends on masses and links alone, never on forces, so it does not follow their noise.
 */
export function carriedMass(invMass: ArrayLike<number>, links: readonly (Link | null | undefined)[]): Float64Array {
  const bodies = invMass.length;
  const mu = new Float64Array(links.length);
  const start = new Int32Array(bodies + 1);
  for (const l of links) {
    if (!l) continue;
    start[l.bodyA + 1]!++;
    start[l.bodyB + 1]!++;
  }
  for (let i = 0; i < bodies; i++) start[i + 1]! += start[i]!;
  const items = new Int32Array(start[bodies]!);
  const cursor = start.slice();
  links.forEach((l, i) => {
    if (!l) return;
    items[cursor[l.bodyA]!++] = i;
    items[cursor[l.bodyB]!++] = i;
  });

  const rank = new Int32Array(bodies).fill(-1);
  const load = new Float64Array(bodies);
  const queue = new Int32Array(bodies);
  let end = 0;
  const visit = (body: number, r: number): void => {
    rank[body] = r;
    queue[end++] = body;
  };
  /** Ranks everything reachable from the bodies queued since `from`, then passes the loads inward. `free`: no fixed body. */
  const settle = (from: number, free: boolean): void => {
    let total = 0;
    for (let q = from; q < end; q++) {
      const body = queue[q]!;
      load[body] = invMass[body]! > 0 ? 1 / invMass[body]! : 0;
      total += load[body]!;
      for (let s = start[body]!; s < start[body + 1]!; s++) {
        const l = links[items[s]!]!;
        const other = l.bodyA === body ? l.bodyB : l.bodyA;
        // Loads do not pass through a fixed body.
        if (rank[other] === -1) visit(other, rank[body]! + 1);
      }
    }
    for (let q = end - 1; q >= from; q--) {
      const body = queue[q]!;
      const r = rank[body]!;
      if (r === 0) continue;
      let ways = 0;
      for (let s = start[body]!; s < start[body + 1]!; s++) {
        const l = links[items[s]!]!;
        if (rank[l.bodyA === body ? l.bodyB : l.bodyA]! === r - 1) ways++;
      }
      const share = load[body]! / ways;
      for (let s = start[body]!; s < start[body + 1]!; s++) {
        const i = items[s]!;
        const l = links[i]!;
        const other = l.bodyA === body ? l.bodyB : l.bodyA;
        if (rank[other] !== r - 1) continue;
        load[other]! += share;
        mu[i] = free ? (share * (total - share)) / total : share;
      }
    }
    // Links within a rank carry nothing on the way in. They hold their two sides against each other.
    for (let q = from; q < end; q++) {
      const body = queue[q]!;
      for (let s = start[body]!; s < start[body + 1]!; s++) {
        const i = items[s]!;
        const l = links[i]!;
        if (l.bodyA !== body || rank[l.bodyB] !== rank[body] || rank[body] === 0) continue;
        mu[i] = (load[l.bodyA]! * load[l.bodyB]!) / (load[l.bodyA]! + load[l.bodyB]!);
      }
    }
  };

  for (let i = 0; i < bodies; i++) if (!(invMass[i]! > 0) && start[i + 1]! > start[i]!) visit(i, 0);
  settle(0, false);
  const rest: number[] = [];
  for (let i = 0; i < bodies; i++) if (rank[i] === -1 && start[i + 1]! > start[i]!) rest.push(i);
  rest.sort((p, q) => invMass[p]! - invMass[q]! || p - q);
  for (const seed of rest) {
    if (rank[seed] !== -1) continue;
    const from = end;
    visit(seed, 0);
    settle(from, true);
  }
  return mu;
}

/** Joints, then springs, as links of the load path. Springs of finite stiffness hold nothing in place, and `gone` ones hold nothing at all. */
export function loadPath(
  joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB'>[], springs: readonly Pick<SpringDesc, 'bodyA' | 'bodyB' | 'mode'>[],
  gone: { joint(i: number): boolean; spring(i: number): boolean } = { joint: () => false, spring: () => false },
): (Link | null)[] {
  return [...joints.map((j, i) => (gone.joint(i) ? null : j)), ...springs.map((s, i) => (s.mode === 'spring' || gone.spring(i) ? null : s))];
}
