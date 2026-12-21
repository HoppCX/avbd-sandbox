// The index of plates without its markup: categories, filtering, and moving about with the arrow keys.
import type { SceneCategory, SceneDef } from '../scene/types.ts';
import { figureLabel } from './format.ts';

export const CATEGORIES: readonly { id: SceneCategory; title: string; note: string }[] = [
  { id: 'paper', title: 'Figures from the paper', note: 'Reproduced from Giles, Diaz and Yuksel (2025), several with the competing methods side by side.' },
  { id: 'structures', title: 'Structures', note: 'Things that stand because friction and contact forces are right.' },
  { id: 'machines', title: 'Machines', note: 'Joints, motors and limits under load.' },
  { id: 'soft', title: 'Cloth and soft bodies', note: 'Springs and elastic solids sharing one solver with rigid bodies.' },
  { id: 'scale', title: 'Large scenes', note: 'As many bodies as your GPU will carry.' },
];

/** Scenes in which every word of the query occurs in the figure number, title, caption or category. */
export function filterScenes(catalog: readonly SceneDef[], query: string): readonly SceneDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return catalog;
  return catalog.filter((def) => {
    const category = CATEGORIES.find((c) => c.id === def.category)?.title ?? '';
    const text = `${figureLabel(def, catalog)} ${def.title} ${def.caption} ${category}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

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
