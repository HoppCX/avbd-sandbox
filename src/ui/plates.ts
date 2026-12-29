// The index of plates without its markup: sections, filtering, and moving about with the arrow keys.
import type { SceneCategory, SceneDef } from '../scene/types.ts';
import { figureLabel } from './format.ts';

export interface PlateSection {
  id: SceneCategory | 'lab';
  title: string;
  note: string;
}

/** The parts of the index. Side-by-side figures stand apart, because some have the number of a scene. */
export const SECTIONS: readonly PlateSection[] = [
  { id: 'showpieces', title: 'To begin with', note: 'They start by themselves, and all of them can be pulled apart.' },
  { id: 'own', title: 'Your plates', note: 'Build on an empty sheet. The last few worlds you made stay here, in this browser and nowhere else.' },
  { id: 'exercises', title: 'Exercises', note: 'To be solved with your hands. Three marks for an elegant way. What you have solved is remembered in this browser and nowhere else.' },
  { id: 'paper', title: 'Figures from the paper', note: 'Reproduced from Giles, Diaz and Yuksel (2025), as scenes to pull, cut and throw things at.' },
  { id: 'lab', title: 'The Lab', note: 'The paper\u2019s comparisons: the same problem under several solvers or settings, side by side, with a plot of the error.' },
  { id: 'structures', title: 'Structures', note: 'Things that stand because friction and contact forces are right.' },
  { id: 'machines', title: 'Machines', note: 'Joints, motors and limits under load.' },
  { id: 'soft', title: 'Cloth and soft bodies', note: 'Springs and elastic solids sharing one solver with rigid bodies.' },
  { id: 'scale', title: 'Large scenes', note: 'As many bodies as your GPU will carry.' },
];

export const sectionOf = (def: Pick<SceneDef, 'id' | 'category'>): PlateSection['id'] => (def.id.startsWith('lab-') ? 'lab' : def.category);

/** Scenes in which every word of the query occurs in the figure number, title, caption or section. */
export function filterScenes(catalog: readonly SceneDef[], query: string): readonly SceneDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return catalog;
  return catalog.filter((def) => {
    const section = SECTIONS.find((s) => s.id === sectionOf(def))?.title ?? '';
    const text = `${figureLabel(def, catalog)} ${def.title} ${def.caption} ${section}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The same for the worlds of the visitor. */
export const filterKept = <T extends { title: string }>(worlds: readonly T[], query: string): readonly T[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return worlds.filter(({ title }) => words.every((w) => `your plates ${title}`.toLowerCase().includes(w)));
};

/** The entry to move to when an arrow key is pressed, from the entries' boxes on screen. */
export function neighbourEntry(boxes: readonly { left: number; top: number }[], from: number, key: string): number {
  if (key === 'ArrowRight') return Math.min(from + 1, boxes.length - 1);
  if (key === 'ArrowLeft') return Math.max(from - 1, 0);
  const here = boxes[from];
  if (!here) return from;
  const down = key === 'ArrowDown';
  let best = from;
  let bestScore = Infinity;
  boxes.forEach((box, i) => {
    const dy = down ? box.top - here.top : here.top - box.top;
    if (dy < 8) return;
    // The nearest row first, then the nearest column within it.
    const score = dy * 1000 + Math.abs(box.left - here.left);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}
