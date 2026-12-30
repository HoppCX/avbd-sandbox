// Every scene, in the order in which one leafs through them: within each part the most striking first, and neighbours that differ.

import type { SceneDef } from './types.ts';
import { pile } from './scenes/pile.ts';
import { piles } from './scenes/piles.ts';
import { flag } from './scenes/flag.ts';
import { cards } from './scenes/cards.ts';
import { pendulum } from './scenes/pendulum.ts';
import { chainmail } from './scenes/chainmail.ts';
import { wall } from './scenes/wall.ts';
import { clothrain } from './scenes/clothrain.ts';
import { arch } from './scenes/arch.ts';
import { siege } from './scenes/siege.ts';
import { amphora } from './scenes/amphora.ts';
import { domino } from './scenes/domino.ts';
import { contraption } from './scenes/contraption.ts';
import { crane } from './scenes/crane.ts';
import { walker } from './scenes/walker.ts';
import { drum } from './scenes/drum.ts';
import { tensegrity } from './scenes/tensegrity.ts';
import { suspension } from './scenes/suspension.ts';
import { mangle } from './scenes/mangle.ts';
import { curtain } from './scenes/curtain.ts';
import { table } from './scenes/table.ts';
import { avalanche } from './scenes/avalanche.ts';
import { stress } from './scenes/stress.ts';
import { blank } from './scenes/blank.ts';

export const SCENES: readonly SceneDef[] = [
  amphora, wall, siege,
  cards, pile, arch, piles, domino,
  chainmail, clothrain, table, curtain, mangle, flag,
  walker, suspension, crane, contraption, tensegrity, drum, pendulum,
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
