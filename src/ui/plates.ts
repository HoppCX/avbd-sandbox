// The scene browser without its markup: sections, filtering, and moving about with the arrow keys.
import type { SceneCategory, SceneDef } from '../scene/types.ts';
import { figureLabel } from './format.ts';

export interface SceneSection {
  id: SceneCategory;
  title: string;
  note?: string;
}

export const SECTIONS: readonly SceneSection[] = [
  { id: 'fracture', title: 'Fracture' },
  { id: 'contact', title: 'Contact and friction' },
  { id: 'soft', title: 'Cloth and soft bodies' },
  { id: 'machines', title: 'Joints and machines' },
  { id: 'scale', title: 'Scale' },
  { id: 'lab', title: 'Comparisons', note: 'The paper\u2019s figures: one problem under several solvers or settings, side by side, with a plot of the error.' },
  { id: 'own', title: 'Your scenes', note: 'What you build is kept in this browser only.' },
  { id: 'exercises', title: 'Exercises', note: 'Seven small problems to solve by hand.' },
];

/** Scenes in which every word of the query occurs in the figure number, title, caption or section. */
export function filterScenes(catalog: readonly SceneDef[], query: string): readonly SceneDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return catalog;
  return catalog.filter((def) => {
    const section = SECTIONS.find((s) => s.id === def.category)?.title ?? '';
    const text = `${figureLabel(def, catalog)} ${def.title} ${def.caption} ${section}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The same for the worlds of the visitor. */
export const filterKept = <T extends { title: string }>(worlds: readonly T[], query: string): readonly T[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return worlds.filter(({ title }) => words.every((w) => `your scenes ${title}`.toLowerCase().includes(w)));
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
