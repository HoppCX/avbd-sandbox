import { DECK, WEIGHTS, stand, tall } from '../../../src/exercises/works/tonne.ts';
import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-tonne';
const at = (mass: number): Vec3 => stand(WEIGHTS.findIndex((m) => m === mass));

/** Takes a weight by its ring and sets it down at x on the platform, as low as it has sunk by then. */
export async function load(hand: Hand, mass: number, x: number, speed = 0.9, above = 0.05): Promise<void> {
  const [from, , z] = at(mass), h = 2 * tall(mass) + 0.05, deck = hand.scene.bodies.findIndex((b) => b.mass === 60);
  const start = hand.scene.bodies[deck]!.pos[1], top = DECK.top + (await hand.where(deck))[1] - start, over = top + h + 0.72;
  await hand.drag([from, h, z + 0.02], [[from, over, z], [x, over, z], [x, top + h + above, z]], speed, 0.4);
  await hand.wait(0.5);
}
const PLACES = [-0.78, -0.26, 0.26, 0.78] as const;
const loads = (masses: readonly number[]) => async (hand: Hand): Promise<void> => {
  for (const [i, mass] of masses.entries()) await load(hand, mass, PLACES[i]!);
  await hand.wait(3);
};

export const tonnePlays: readonly Play[] = [
  { exercise, name: 'the four that make a tonne', ends: 'solved', marks: 3, run: loads([340, 210, 170, 280]) },
  { exercise, name: 'three heavy ones, ten short', ends: 'open', run: loads([420, 360, 210]) },
  { exercise, name: 'a little too much', ends: 'open', run: loads([420, 280, 210, 110]) },
  { exercise, name: 'far too much', ends: 'lost', run: loads([420, 360, 340, 280]) },
  {
    exercise, name: 'three of the four, and a hand that presses them down', ends: 'lost',
    run: async (hand) => {
      await loads([340, 210, 280])(hand);
      const [x, y, z] = await hand.where(hand.scene.bodies.findIndex((b) => b.mass === 340)), front: Vec3 = [x, y + 0.1, z + 0.15];
      await hand.drag(front, [[x, y - 0.1, z + 0.15]], 0.5, 4);
    },
  },
];
