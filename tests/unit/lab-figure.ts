// A small figure for testing the Lab: a loaded chain above a floor, once per solver.
import type { Vec3 } from '../../src/scene/types.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { row } from '../../src/lab/framing.ts';
import type { FigureDef, VariantDef, VariantLook, VariantScene } from '../../src/lab/types.ts';

export const LINKS = 8;
const LINK = 0.2, BALL = 0.25, PIVOT = 2.6;

/** Body 0 is the floor, body 1 the anchor, 2 the ball, then the links. The chain hangs at 45 degrees and swings down. */
export function chainScene(look: VariantLook): VariantScene {
  const b = new SceneBuilder();
  b.ground();
  const anchor = b.anchorBody();
  const along: Vec3 = [Math.SQRT1_2, -Math.SQRT1_2, 0];
  const points = Array.from({ length: LINKS + 1 }, (_, i): Vec3 => [along[0] * i * LINK, PIVOT + along[1] * i * LINK, 0]);
  const tip = points[LINKS]!;
  const material = b.material({ color: look.color });
  const ball = b.sphere(BALL, { at: [tip[0] + along[0] * BALL, tip[1] + along[1] * BALL, 0], mass: 100, material });
  b.chain(points, { radius: 0.03, linkMass: 0.02, material, from: anchor, to: ball });
  return { scene: b.build(), marks: { ball, chain: Array.from({ length: LINKS + 1 }, (_, i) => i) } };
}

const offsets = row(3, 3);
const variant = (i: number, v: Pick<VariantDef, 'label' | 'short' | 'method' | 'params'>): VariantDef => ({ ...v, offset: offsets[i]!, color: ['#dd4a2b', '#3a7dc2', '#b08012'][i]! });

export const testFigure = (change: Partial<FigureDef> = {}): FigureDef => ({
  id: 'lab-test', figure: 'Fig. 7', title: 'Loaded chain', caption: 'Three solvers, one chain.',
  build: chainScene,
  variants: [
    variant(0, { label: 'AVBD, 10 iterations', short: 'AVBD 10', method: 'avbd', params: { iterations: 10 } }),
    variant(1, { label: 'VBD, 10 iterations', short: 'VBD 10', method: 'vbd', params: { iterations: 10 } }),
    variant(2, { label: 'VBD, 2 iterations', short: 'VBD 2', method: 'vbd', params: { iterations: 2 } }),
  ],
  camera: { yaw: 0, pitch: 0.05, fov: 0.5 },
  bounds: { min: [-1.8, 0, -0.3], max: [1.8, 2.8, 0.3] },
  plot: { metric: { kind: 'constraint', stat: 'sum' }, title: 'Constraint error', yLabel: 'metres', yScale: 'log' },
  quote: { metric: { kind: 'stretch', of: 'chain' }, stat: 'max', noun: 'stretch' },
  duration: 2, end: 'loop',
  ...change,
});

/** Seven variants in a row, as in the paper's Fig. 7: too many for their sub-captions to fit on one line. */
export function crowdedFigure(): FigureDef {
  const three = testFigure().variants;
  return testFigure({ id: 'lab-crowded', title: 'Seven chains', variants: row(7, 3).map((offset, i) => ({ ...three[i % 3]!, offset })) });
}

/** Three wide, flat variants on top of each other, with their sub-captions beside them. */
export const stackedFigure = (): FigureDef => testFigure({
  id: 'lab-stacked', captions: 'beside', bounds: { min: [-6, 0, -0.3], max: [6, 2.8, 0.3] },
  variants: testFigure().variants.map((v, i) => ({ ...v, offset: [0, -3 * i, 0] })),
});
