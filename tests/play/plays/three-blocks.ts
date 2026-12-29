import type { Hand, Play } from '../hand.ts';
import type { Vec3 } from '../../../src/scene/types.ts';

const exercise = 'ex-blocks';
/** Draws the middle block of a layer out along its length, and sets it down beside the tower. */
async function draw(hand: Hand, layer: number, speed: number): Promise<void> {
  const y = 0.075 + layer * 0.1504, along = layer % 2 === 0;
  const at = (d: number, h = y): Vec3 => (along ? [d, h, 0] : [0, h, d]);
  await hand.drag(at(0.375), [at(1.35, y), at(1.7, 0.12)], speed);
  await hand.wait(0.5);
}

export const blockPlays: readonly Play[] = [
  {
    exercise, name: 'three middle blocks, drawn slowly', ends: 'solved', marks: 3,
    run: async (hand) => { for (const layer of [6, 4, 2]) await draw(hand, layer, 0.45); await hand.wait(2.5); },
  },
  {
    exercise, name: 'pushed over', ends: 'lost',
    run: async (hand) => { await hand.drag([0.375, 0.68, 0.25], [[0.375, 1.6, -1.2]], 3); await hand.wait(2); },
  },
];
