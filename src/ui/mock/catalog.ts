// Scene cards for developing the interface without an engine. Titles and captions only; nothing here can be simulated.
import type { SceneCategory, SceneDef, SceneDesc, SceneOption } from '../../scene/types.ts';

const empty = (): SceneDesc => ({
  bodies: [], colliders: [], visuals: [], materials: [], joints: [], springs: [], tets: [], surfaces: [],
  camera: { target: [0, 1, 0], distance: 8, yaw: 0, pitch: 0.3 }, params: {},
});

const card = (category: SceneCategory, id: string, title: string, caption: string, extra: Partial<Pick<SceneDef, 'figure' | 'hint' | 'options'>> = {}): SceneDef => ({
  id, title, category, caption, build: empty, ...extra,
});

const count = (id: string, label: string, min: number, max: number, value: number): SceneOption => ({ id, label, min, max, value, step: 1, scale: 'log' });

export const MOCK_CATALOG: readonly SceneDef[] = [
  card('paper', 'card-tower', 'Card tower held by friction', 'Lightweight cards stand on friction alone. Nothing is glued, and no parameter was tuned to keep it up.', {
    figure: 'Fig. 6', hint: 'Throw a ball at the bottom row, then switch to VBD and try again.',
    options: [{ id: 'storeys', label: 'Storeys', min: 2, max: 14, step: 1, value: 8 }, { id: 'mass', label: 'Card mass (g)', min: 0.5, max: 50, step: 0.5, value: 2 }],
  }),
  card('paper', 'pile', 'Pile of blocks smashed by a sphere', 'A heavy sphere falls into loose blocks. Four iterations per frame are enough.', { figure: 'Fig. 1', options: [count('blocks', 'Blocks', 500, 110_000, 12_000)] }),
  card('paper', 'stiffness-ratio', 'Two springs, 10,000 to 1', 'Three blocks hang from a stiff and a weak spring. Watch how far the weak one stretches.', { figure: 'Fig. 2' }),
  card('paper', 'pendulum', 'Chain with a 50,000:1 mass ratio', 'Fifty links carry a ball fifty thousand times heavier than each of them. Only AVBD keeps the chain from stretching.', { figure: 'Fig. 7' }),
  card('paper', 'stack', 'Stack of boxes', 'Sequential impulses lose the bottom of the stack. AVBD holds it.', { figure: 'Fig. 10' }),
  card('paper', 'chain-mail', 'Ball on chain mail', 'Interlocked rings catch a heavy ball by contact alone.', { figure: 'Fig. 12' }),
  card('paper', 'wall', 'Breakable wall', 'Bricks joined by constraints that snap above a set force.', { figure: 'Fig. 13' }),
  card('structures', 'arch', 'Voussoir arch', 'Wedge-shaped stones that push each other up. Remove the keystone to see why it is called that.'),
  card('structures', 'dominoes', 'Domino spiral', 'A thousand dominoes and one push.'),
  card('structures', 'leaning', 'Leaning tower of books', 'The harmonic series, stacked: the top book hangs clear of the table.'),
  card('machines', 'walker', 'Strandbeest', 'Eleven rods per leg turn a rotating crank into a walk.', { hint: 'Drive it with W A S D.' }),
  card('machines', 'gears', 'Clock escapement', 'A pendulum lets a weight fall one tooth at a time.'),
  card('soft', 'flag', 'Flag on a bending pole', 'Fifteen hundred particles pull on twenty jointed segments.'),
  card('soft', 'jelly', 'Jelly through a grate', 'Elastic solids squeeze between steel bars and spring back.'),
  card('scale', 'avalanche', 'Avalanche', 'Everything the graphics card can carry, released at once.', { options: [count('bodies', 'Bodies', 1000, 200_000, 30_000)] }),
];
