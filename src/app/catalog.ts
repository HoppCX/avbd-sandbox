// Every scene there is, and which one opens for those who have not asked for one.
import { EXERCISE_PLATES } from '../exercises/list.ts';
import { LAB_PLATES, labEntry } from '../lab/plates.ts';
import { SCENES } from '../scene/catalog.ts';
import type { SceneDef } from '../scene/types.ts';

export const FIRST_SCENE = 'chainmail';

/** Figures are built by the Lab, which only comes when one is opened. */
const byTheLab = (): never => { throw new Error('A figure of the Lab is not an ordinary scene.'); };

/** In the order of the browser: the scenes, the comparisons, and last what visitors build or solve themselves. */
export const CATALOG: readonly SceneDef[] = [
  ...SCENES.filter((s) => s.category !== 'own'), ...LAB_PLATES.map((p) => labEntry(p, byTheLab)), ...SCENES.filter((s) => s.category === 'own'), ...EXERCISE_PLATES,
];

export const findDef = (id: string): SceneDef | undefined => CATALOG.find((d) => d.id === id);

/** Scenes that earlier versions had, and what comes closest to each today, so that links to them still lead somewhere. */
const RETIRED: Readonly<Record<string, string>> = {
  springs: 'lab-fig4', stack: 'lab-fig10', chains: 'lab-fig9', friction: 'cards', 'lab-fig2': 'lab-fig4', 'lab-fig11': 'cards',
  letters: 'wall', demolition: 'wall', trebuchet: 'siege', jenga: 'cards', bridge: 'suspension', rover: 'walker', ragdolls: 'clothrain', trampoline: 'clothrain', jelly: 'mangle',
};
/** Where a link to a scene that is gone leads. */
export const successorOf = (id: string): string | undefined => RETIRED[id];
export const isFigure = (def: SceneDef): boolean => LAB_PLATES.some((p) => p.id === def.id);
