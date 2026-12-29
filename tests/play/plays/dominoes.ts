import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-dominoes';
/** Height of the table, and what is seen of a domino that stands on it. */
const TABLE = 0.8, HEAD = 1.05;
/** The spares, by the place in the bend for which they are turned, counted from the beginning of the row. */
const SPARE: Readonly<Record<number, number>> = { 3: -0.51, 1: -0.17, 4: 0.17, 2: 0.51 };

/** The k-th of n places that share the gap evenly. */
function place(k: number, n: number): Vec3 {
  const angle = (0.02 + (8 + (8 * k) / (n + 1)) * 0.18 - 0.3) / 1.1;
  return [-1.1 * Math.cos(angle), TABLE, -1.1 * Math.sin(angle)];
}
async function set(hand: Hand, order: readonly number[], aside = 0): Promise<void> {
  for (const [i, spare] of order.entries()) {
    const [x, y, z] = place(i + 1, order.length);
    await hand.stroke([SPARE[spare]!, HEAD, -0.12], [x + aside, y, z - aside]);
  }
}
const row = (order: readonly number[], aside = 0) => async (hand: Hand): Promise<void> => {
  await set(hand, order, aside);
  await hand.playing(true);
  await hand.wait(6);
};

export const dominoPlays: readonly Play[] = [
  { exercise, name: 'three, as the bend turns', ends: 'solved', marks: 3, run: row([1, 2, 4]) },
  { exercise, name: 'three others, a little aside', ends: 'solved', marks: 3, run: row([2, 3, 4], 0.03) },
  { exercise, name: 'all four, as the bend turns', ends: 'solved', marks: 2, run: row([1, 2, 3, 4]) },
  { exercise, name: 'the four as they stand there', ends: 'lost', run: row([3, 1, 4, 2]) },
  { exercise, name: 'two', ends: 'lost', run: row([2, 3]) },
  { exercise, name: 'none', ends: 'lost', run: row([]) },
  {
    exercise, name: 'the rest pushed over with a spare in the hand', ends: 'lost',
    run: async (hand) => {
      await hand.playing(true);
      await hand.wait(0.1);
      await hand.drag([0.51, HEAD, -0.02], [[0.51, 1.15, -0.4], [1.1, 1.1, -0.3], [1.1, 1.1, 0.2]], 1.5);
      await hand.wait(3);
    },
  },
  {
    exercise, name: 'time stopped on the way, and a spare set then', ends: 'lost',
    run: async (hand) => {
      await set(hand, [1, 2]);
      await hand.playing(true);
      await hand.wait(1.5);
      await hand.playing(false);
      await hand.stroke([SPARE[4]!, HEAD, -0.12], place(3, 3));
      await hand.playing(true);
      await hand.wait(4);
    },
  },
];
