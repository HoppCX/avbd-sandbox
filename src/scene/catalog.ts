// Every scene, in the order the gallery shows them: the paper's figures first, in figure order, then the rest.

import type { SceneDef } from './types.ts';
import { pile } from './scenes/pile.ts';
import { piles } from './scenes/piles.ts';
import { springs } from './scenes/springs.ts';
import { flag } from './scenes/flag.ts';
import { cards } from './scenes/cards.ts';
import { pendulum } from './scenes/pendulum.ts';
import { chains } from './scenes/chains.ts';
import { stack } from './scenes/stack.ts';
import { friction } from './scenes/friction.ts';
import { chainmail } from './scenes/chainmail.ts';
import { wall } from './scenes/wall.ts';
import { clothrain } from './scenes/clothrain.ts';
import { arch } from './scenes/arch.ts';
import { bridge } from './scenes/bridge.ts';
import { jenga } from './scenes/jenga.ts';
import { demolition } from './scenes/demolition.ts';
import { siege } from './scenes/siege.ts';
import { amphora } from './scenes/amphora.ts';
import { domino } from './scenes/domino.ts';
import { contraption } from './scenes/contraption.ts';
import { rover } from './scenes/rover.ts';
import { walker } from './scenes/walker.ts';
import { trebuchet } from './scenes/trebuchet.ts';
import { drum } from './scenes/drum.ts';
import { tensegrity } from './scenes/tensegrity.ts';
import { jelly } from './scenes/jelly.ts';
import { trampoline } from './scenes/trampoline.ts';
import { curtain } from './scenes/curtain.ts';
import { ragdolls } from './scenes/ragdolls.ts';
import { avalanche } from './scenes/avalanche.ts';
import { stress } from './scenes/stress.ts';
import { blank } from './scenes/blank.ts';

export const SCENES: readonly SceneDef[] = [
  pile, piles, springs, flag, cards, pendulum, chains, stack, friction, chainmail, wall, clothrain,
  arch, bridge, jenga, demolition, siege, amphora, domino,
  contraption, rover, walker, trebuchet, drum, tensegrity,
  jelly, trampoline, curtain, ragdolls,
  avalanche, stress,
  blank,
];

export function findScene(id: string): SceneDef | undefined {
  return SCENES.find((s) => s.id === id);
}

/** The values a scene is built with when the person has not chosen any. */
export function defaultOptions(scene: SceneDef): Record<string, number> {
  return Object.fromEntries((scene.options ?? []).map((o) => [o.id, o.value]));
}
