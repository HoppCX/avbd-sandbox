import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-rover';
/** The top of the causeway, and of the wall on it. */
const DECK = 0.45, WALL = 1.25;

const clear = (hand: Hand): Promise<void> => hand.drag([-1.1, DECK + 0.64, 1.2], [[-1.1, 1.7, 1.2], [-1.4, 1.8, 3.2], [-1.6, 1.2, 3.4]], 1.2);
/** Takes a board by the end next to the wall and lays that end on top. */
const lift = (hand: Hand, from: Vec3, x: number): Promise<void> => hand.drag(from, [[from[0], 1.7, from[2]], [x, 1.75, 0], [x, WALL + 0.12, -0.25]], 0.7);

export const roverPlays: readonly Play[] = [
  {
    exercise, name: 'both boards on the wall, and off', ends: 'solved', marks: 3,
    run: async (hand) => {
      await clear(hand);
      await lift(hand, [1.15, DECK + 0.1, 0.55], 0.85);
      await lift(hand, [-1.6, DECK + 0.1, 0.8], -0.85);
      await hand.wait(0.5);
      await hand.key('w', 5);
      await hand.wait(1);
    },
  },
  { exercise, name: 'full speed at the wall', ends: 'open', run: async (hand) => { await hand.key('w', 8); } },
  {
    exercise, name: 'the crates as steps', ends: 'open',
    run: async (hand) => {
      await hand.drag([-1.1, DECK + 0.64, 1.2], [[-1.1, 1.7, 1.2], [-0.75, 1.7, 0.4], [-0.75, 1, 0.32]], 0.7);
      await hand.drag([-0.2, DECK + 0.54, 0.4], [[-0.2, 1.7, 0.4], [0.75, 1.7, 0.35], [0.75, 1, 0.3]], 0.7);
      await hand.wait(0.5);
      await hand.key('w', 8);
    },
  },
  {
    exercise, name: 'one board in the middle', ends: 'open',
    run: async (hand) => {
      await lift(hand, [1.15, DECK + 0.1, 0.55], 0);
      await hand.key('w', 7);
    },
  },
];
