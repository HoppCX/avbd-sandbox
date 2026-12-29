// What the figures of the Lab are called and what is said about them. Apart from the figures themselves, which are only fetched when one is opened.
import type { SceneDef } from '../scene/types.ts';
import type { FigureDef } from './types.ts';

export type LabPlate = Pick<FigureDef, 'id' | 'figure' | 'title' | 'caption' | 'hint'>;

/** The panels a figure should stay clear of. */
export const LAB_PANELS = '.masthead, .instruments, .inspector, .transport';

const PAPER_UNITS = 'These four figures count stiffness as the paper does, in one unit for the whole scene. All others give each joint a start that suits its load, which hides most of what is seen here.';

/** In the order of the index. */
export const LAB_PLATES: readonly LabPlate[] = [
  {
    id: 'lab-fig2', figure: 'Fig. 2', title: 'Two springs, one stiff, one soft',
    caption: 'Three blocks on two springs whose stiffnesses differ 10,000 times. The soft upper one should hardly stretch, and with five iterations of AVBD it does not. VBD needs thirty substeps to come close.',
    hint: 'VBD walks the blocks toward equilibrium one at a time, and the stiff spring between them holds each back. The numbers are the longest stretch so far.',
  },
  {
    id: 'lab-fig4', figure: 'Fig. 4', title: 'A bridge of stiff and soft springs',
    caption: 'Eight blocks strung between two fixed ones, on springs alternating 10,000:1. The bridge should hang almost level: with AVBD it does after 5 iterations, with VBD not after 100.',
    hint: 'The reference is AVBD with 300 iterations per step, which agrees with 10,000 of VBD. The numbers are the deepest sag so far.',
  },
  {
    id: 'lab-fig7', figure: 'Fig. 7', title: 'A heavy pendulum, seven ways',
    caption: 'Fifty light links hold a ball 50,000 times heavier than one of them. Only AVBD, on the left, keeps the length of the chain. Pull a ball, and all seven are pulled.',
    hint: 'XPBD starts every substep without tension, so its chain gives way like rubber. Sequential impulse remembers the tension but builds it up too slowly. VBD\'s joints are springs, whose penalty stiffness you can set: stiffer ones stretch less, until the ball can hardly swing.',
  },
  {
    id: 'lab-fig8', figure: 'Fig. 8', title: 'Constraint error of a swinging pendulum',
    caption: 'The same pendulum let go at 45 degrees. On average its joints come apart by a millimetre with AVBD, by twenty centimetres with VBD and by two metres with XPBD.',
    hint: 'In the paper the errors of VBD and XPBD are alike. That depends on the stiffness chosen for VBD, here 20 MN/m, and on the length of the links, here two metres.',
  },
  {
    id: 'lab-fig9', figure: 'Fig. 9', title: 'Heavy balls on a chain',
    caption: 'Two balls, each 1,000 times as heavy as a link, hang from a chain over a bar. AVBD and VBD carry them. With sequential impulse and XPBD the chain is pulled through the bar within two seconds.',
  },
  {
    id: 'lab-fig10', figure: 'Fig. 10', title: 'A stack that grows upward',
    caption: 'Each box is 1.7 times the size of the one below, so the smallest carries thousands of times its own weight. Sequential impulse crushes it, and the stack comes down. With AVBD it stands.',
  },
  {
    id: 'lab-fig11', figure: 'Fig. 11', title: 'Friction, side by side',
    caption: 'Blocks leave a line at 5 m/s with friction from 0.15 to 0.8. Here the methods agree: both stop each block in the same place.',
  },
  {
    id: 'lab-fig15-beta', figure: 'Fig. 15', title: 'Parameter test: β',
    caption: 'How fast the penalty stiffness grows while a joint is open. With β = 1 the ball drops by eight metres before the chain, 100 m long, takes its weight. With 100 it drops by one.',
    hint: PAPER_UNITS,
  },
  {
    id: 'lab-fig15-alpha', figure: 'Fig. 15', title: 'Parameter test: α',
    caption: 'How much of the old error each step leaves alone. At 0 all of it is corrected at once, which makes the ball leap up and down. At 1 none is, so the errors add up and the ball slowly sinks.',
    hint: PAPER_UNITS,
  },
  {
    id: 'lab-fig15-gamma', figure: 'Fig. 15', title: 'Parameter test: γ',
    caption: 'How much tension and stiffness each step inherits from the last. At 0 it starts from nothing every time, and the ball sinks to the floor.',
    hint: PAPER_UNITS,
  },
  {
    id: 'lab-fig15-iterations', figure: 'Fig. 15', title: 'Parameter test: iterations',
    caption: 'Solver iterations per step. With 2 the ball drops by more than twenty metres and bobs up and down on the chain, with 20 it gives way by less than three.',
    hint: PAPER_UNITS,
  },
];

/** A figure as an entry of the scene catalogue. */
export function labEntry({ id, title, caption, figure, hint }: LabPlate, build: SceneDef['build']): SceneDef {
  return { id, title, caption, figure, category: 'paper', ...(hint ? { hint } : {}), build };
}

export function plate(id: string): LabPlate {
  const found = LAB_PLATES.find((p) => p.id === id);
  if (!found) throw new Error(`There is no plate for the figure ${id}.`);
  return found;
}
