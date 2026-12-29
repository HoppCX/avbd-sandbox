import type { Play } from '../hand.ts';

const exercise = 'ex-ball';
export const ballPlays: readonly Play[] = [
  {
    exercise, name: 'one hard ball at the seam above the lowest row', ends: 'solved', marks: 3,
    run: async (hand) => { await hand.throwAt([0.2, 1.21, 0.16], 1.6); await hand.wait(3); },
  },
  {
    exercise, name: 'three balls that are merely thrown at the middle', ends: 'open',
    run: async (hand) => { for (let i = 0; i < 3; i++) { await hand.throwAt([0, 1.35, 0.16]); await hand.wait(2); } },
  },
];
