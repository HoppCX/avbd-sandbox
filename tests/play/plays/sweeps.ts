import type { Play } from '../hand.ts';

const exercise = 'ex-sweeps';
export const sweepPlays: readonly Play[] = [
  {
    exercise, name: 'more sweeps in vain, then the other method, and fewer and fewer', ends: 'solved', marks: 3,
    run: async (hand) => {
      await hand.param('iterations', 60);
      await hand.wait(3);
      await hand.param('method', 'avbd');
      for (const [iterations, seconds] of [[10, 2], [5, 2], [3, 8]] as const) {
        await hand.param('iterations', iterations);
        await hand.wait(seconds);
      }
    },
  },
  {
    exercise, name: 'as many sweeps as there are, with VBD', ends: 'open',
    run: async (hand) => { await hand.param('iterations', 100); await hand.wait(12); },
  },
  {
    exercise, name: 'too few sweeps, with AVBD', ends: 'open',
    run: async (hand) => { await hand.param('method', 'avbd'); await hand.param('iterations', 2); await hand.wait(15); },
  },
];
