// Neighbours get different colours, so that all bodies of one colour can be solved at the same time without disturbing each other.

/**
 * Greedy colouring. Every body keeps its colour from last time unless a neighbour before it has the same one; then it takes the
 * smallest colour that none of these neighbours has. The paper's version does this for all bodies at once and repeats it.
 */
export function colorGreedily(count: number, pairs: readonly (readonly [number, number])[], last: readonly number[] = []): number[] {
  const before: number[][] = Array.from({ length: count }, () => []);
  for (const [i, j] of pairs) before[Math.max(i, j)]!.push(Math.min(i, j));
  const colors: number[] = [];
  for (let i = 0; i < count; i++) {
    const taken = new Set(before[i]!.map((j) => colors[j]!));
    let c = last[i] ?? 0;
    if (taken.has(c)) for (c = 0; taken.has(c); c++);
    colors.push(c);
  }
  return colors;
}

/** The other way round, as methods need it that work contact by contact: two pairs that share a body get different colours. Returns how many it takes. */
export function colorsForPairs(pairs: readonly (readonly [number, number])[], isShared: (i: number) => boolean): number {
  const taken = new Map<number, Set<number>>();
  let most = 0;
  for (const pair of pairs) {
    const sets = pair.filter(isShared).map((i) => taken.get(i) ?? taken.set(i, new Set()).get(i)!);
    let c = 0;
    while (sets.some((s) => s.has(c))) c++;
    for (const s of sets) s.add(c);
    most = Math.max(most, c + 1);
  }
  return most;
}
