import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-trebuchet';
/** Lifts the stone of so many parts and lets it down into the box, so far from the middle of it. */
export async function lay(hand: Hand, parts: number, aside = 0, back = 0): Promise<void> {
  const { bodies } = hand.scene, stone = bodies.findIndex((b) => b.motion === 'dynamic' && Math.abs(b.mass - 16 * parts) < 0.01), [x, y, z] = await hand.where(stone);
  const box: Vec3 = [0.566 + aside, 0, back];
  // Held in the middle of its top, it hangs straight.
  const top = y + y - 0.002, over = (h: number): Vec3 => [box[0], h, box[2]];
  await hand.drag([x, top, z], [[x, 2.1, z], over(2.1), over(1.2 + top)], 1.2, 0.3);
  await hand.wait(0.6);
}

const shoot = async (hand: Hand): Promise<void> => { await hand.key(' ', 0.1); await hand.wait(4.5); };

export const trebuchetPlays: readonly Play[] = [
  {
    exercise, name: 'the third stone and the smallest', ends: 'solved', marks: 3,
    run: async (hand) => { await lay(hand, 4, -0.1, 0.08); await lay(hand, 1, 0.2, -0.16); await shoot(hand); },
  },
  {
    exercise, name: 'the same the other way round, not very carefully', ends: 'solved', marks: 3,
    run: async (hand) => { await lay(hand, 1, 0.19, 0.12); await lay(hand, 4, -0.13, -0.04); await shoot(hand); },
  },
  { exercise, name: 'the heaviest stone', ends: 'lost', run: async (hand) => { await lay(hand, 8); await shoot(hand); } },
  { exercise, name: 'the third stone alone', ends: 'lost', run: async (hand) => { await lay(hand, 4); await shoot(hand); } },
  { exercise, name: 'the second and the third', ends: 'lost', run: async (hand) => { await lay(hand, 4, -0.12, 0.1); await lay(hand, 2, 0.16, -0.14); await shoot(hand); } },
  {
    exercise, name: 'a stone carried to the drum', ends: 'lost',
    run: async (hand) => {
      const { bodies } = hand.scene, stone = bodies.findIndex((b) => b.motion === 'dynamic' && Math.abs(b.mass - 32) < 0.01), [x, y, z] = await hand.where(stone);
      await hand.drag([x, 2 * y - 0.002, z], [[x, 1.9, z], [4.3, 1.9, 0.1], [5.6, 1.9, 0]], 2);
      await hand.wait(1);
    },
  },
];
