// Every plate of the index, and what is shown to those who have not asked for one.
import { EXERCISE_PLATES } from '../exercises/list.ts';
import { LAB_PLATES, labEntry } from '../lab/plates.ts';
import { SCENES } from '../scene/catalog.ts';
import type { SceneDef } from '../scene/types.ts';

export const FIRST_SCENE = 'letters';

/** Figures are built by the Lab, which only comes when one is opened. */
const byTheLab = (): never => { throw new Error('A figure of the Lab is not an ordinary scene.'); };

const upTo = SCENES.findLastIndex((s) => s.category === 'paper') + 1;
/** The paper's comparisons come right after its scenes. */
export const CATALOG: readonly SceneDef[] = [
  ...SCENES.slice(0, upTo), ...LAB_PLATES.map((p) => labEntry(p, byTheLab)), ...SCENES.slice(upTo), ...EXERCISE_PLATES,
];

export const findDef = (id: string): SceneDef | undefined => CATALOG.find((d) => d.id === id);
export const isFigure = (def: SceneDef): boolean => LAB_PLATES.some((p) => p.id === def.id);
