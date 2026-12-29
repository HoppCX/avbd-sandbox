import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-glass';
/** Where the three boards lie at the beginning. */
const PILE: readonly Vec3[] = [[0.2, 0.13, 1.15], [0.2, 0.13, 1.87], [0.2, 0.13, 2.59]];
const BEAM = 2.45;

/** Half over the left edge, half over the right one, and the third from one to the other. */
async function lay(hand: Hand): Promise<void> {
  await hand.stroke(PILE[0]!, [-1.5, 1, 0.03]);
  await hand.stroke(PILE[1]!, [1.52, 1, -0.04]);
}
const third = (hand: Hand): Promise<void> => hand.stroke(PILE[2]!, [-0.5, 1.05, 0.03]);
/** A rope from the top of something to the beam above it. */
const tie = (hand: Hand, from: Vec3, x = from[0]): Promise<void> => hand.stroke(from, [x, BEAM, 0.06]);

async function go(hand: Hand, seconds = 9): Promise<void> {
  await hand.playing(true);
  await hand.wait(seconds);
}

export const glassPlays: readonly Play[] = [
  {
    exercise, name: 'two boards on ropes, and the third across', ends: 'solved', marks: 3,
    run: async (hand) => {
      await lay(hand);
      await hand.tool('link');
      await tie(hand, [-0.5, 1.05, 0]);
      await tie(hand, [0.5, 1.05, 0]);
      await hand.tool('grab');
      await third(hand);
      await go(hand);
    },
  },
  {
    exercise, name: 'three boards and no rope', ends: 'lost',
    run: async (hand) => { await lay(hand); await third(hand); await go(hand); },
  },
  {
    exercise, name: 'a rope on one side only', ends: 'lost',
    run: async (hand) => {
      await lay(hand);
      await hand.tool('link');
      await tie(hand, [-0.5, 1.05, 0]);
      await hand.tool('grab');
      await third(hand);
      await go(hand);
    },
  },
  {
    exercise, name: 'all boards first, and one rope where the third one ends', ends: 'solved', marks: 3,
    run: async (hand) => {
      await lay(hand);
      await third(hand);
      await hand.tool('link');
      await tie(hand, [0.75, 1.05, 0]);
      await go(hand);
    },
  },
  {
    exercise, name: 'held up by the hand', ends: 'lost',
    run: async (hand) => {
      await lay(hand);
      await third(hand);
      await hand.playing(true);
      await hand.drag([0, 1.1, 0.1], [[0, 1.13, 0.1]], 0.5, 6);
    },
  },
  {
    exercise, name: 'a board laid in front of the ball while time stands still', ends: 'lost',
    run: async (hand) => {
      await lay(hand);
      await go(hand, 2);
      await hand.playing(false);
      await third(hand);
      await go(hand);
    },
  },
  { exercise, name: 'nothing at all', ends: 'lost', run: (hand) => go(hand) },
];
