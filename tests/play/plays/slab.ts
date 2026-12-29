import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-slab';
/** The middle of the edge of the slab that faces the visitor, and as long as it takes to throw as hard as one can. */
const EDGE: Vec3 = [0, 1.07, 0.42], FULL = 1.6;

const once = (at: Vec3, hold: number) => async (hand: Hand): Promise<void> => { await hand.throwAt(at, hold); await hand.wait(3.6); };

export const slabPlays: readonly Play[] = [
  { exercise, name: 'as hard as one can at the edge of the slab', ends: 'solved', marks: 3, run: once(EDGE, FULL) },
  { exercise, name: 'as hard, and a hand to the left and lower', ends: 'solved', marks: 3, run: once([-0.15, 1.02, 0.42], FULL) },
  {
    exercise, name: 'three balls that are merely thrown at it', ends: 'open',
    run: async (hand) => { for (let i = 0; i < 3; i++) { await hand.throwAt(EDGE); await hand.wait(2.5); } },
  },
  { exercise, name: 'half as hard', ends: 'lost', run: once(EDGE, 0.9) },
  { exercise, name: 'as hard at the block above', ends: 'lost', run: once([0, 1.27, 0.24], FULL) },
];
