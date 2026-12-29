import { WEB } from '../../../src/exercises/works/thread.ts';
import * as v3 from '../../../src/math/vec.ts';
import type { Vec3 } from '../../../src/scene/types.ts';
import type { Hand, Play } from '../hand.ts';

const exercise = 'ex-thread', { pivot, spare, post, high, side, eye } = WEB;

/** Cuts across the thread from a to b, at a part of its length and `reach` to both sides. */
export async function across(hand: Hand, [a, b]: readonly [Vec3, Vec3], part = 0.5, reach = 0.12): Promise<void> {
  const middle = v3.lerp(a, b, part), [x, y] = v3.normalize(v3.sub(b, a)), aside: Vec3 = [-y * reach, x * reach, 0];
  await hand.stroke(v3.add(middle, aside), v3.sub(middle, aside));
}
export const RIGHT = [post, side] as const;
export const WRONG = { 'the thread that carries it': [pivot, high], 'the spare one': [spare, high], 'the one between the knots': [high, side], 'the upper one at the weight': [high, eye], 'the outer one at the weight': [side, eye] } as const;

export const threadPlays: readonly Play[] = [
  { exercise, name: 'the thread to the post', ends: 'solved', marks: 3, run: async (hand) => { await hand.wait(0.5); await across(hand, RIGHT); await hand.wait(3); } },
  ...Object.entries(WRONG).map(([name, thread]): Play => ({ exercise, name, ends: 'open', run: async (hand) => { await across(hand, thread); await hand.wait(7); } })),
  { exercise, name: 'both threads at the weight', ends: 'open', run: async (hand) => { await across(hand, WRONG['the upper one at the weight']); await hand.wait(1); await across(hand, WRONG['the outer one at the weight'], 0.3, 0.3); await hand.wait(4); } },
  { exercise, name: 'one long stroke through the web', ends: 'lost', run: async (hand) => { await hand.stroke([-1.6, 2.5, 0], [-1.6, 1.3, 0]); await hand.wait(4); } },
  { exercise, name: 'the bell itself', ends: 'lost', run: async (hand) => { await hand.stroke([1.1, 1.55, 0], [1.8, 1.55, 0]); await hand.wait(2); } },
];
