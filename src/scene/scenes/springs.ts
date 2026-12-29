// Fig. 4: ten blocks on springs whose stiffness alternates by a large ratio, stretched between two fixed blocks.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption } from '../types.ts';
import { floor, paint, read } from './common.ts';

const RATIO: SceneOption = { id: 'ratio', label: 'Stiffness ratio', min: 1, max: 10_000, step: 1, value: 10_000, scale: 'log' };

const BLOCKS = 10;
const HALF: [number, number, number] = [0.2, 0.09, 0.14];
const GAP = 0.45;
const SOFT = 2000;
/** Pretension in the line, N. */
const TENSION = 400;

export const springs: SceneDef = {
  id: 'springs',
  title: 'Stiff and soft springs',
  category: 'paper',
  figure: 'Fig. 4',
  caption: 'Ten blocks joined by springs that alternate between soft and very stiff. At five iterations AVBD lets the line sag only as far as its weight calls for.',
  hint: 'Switch the method to VBD: within a few seconds the soft springs give way. Lower the ratio until both methods agree.',
  options: [RATIO],
  build(options) {
    const ratio = read(options, RATIO);
    const b = new SceneBuilder();
    floor(b);
    const anchor = paint(b, 'charcoal', { roughness: 0.5 });
    const block = paint(b, 'bone', { roughness: 0.6, pattern: 3 });
    const soft = paint(b, 'vermilion', { roughness: 0.4 });
    const stiff = paint(b, 'prussian', { roughness: 0.4 });

    const pitch = 2 * HALF[0] + GAP;
    const total = BLOCKS + 2;
    const y = 2.6;
    const ids: number[] = [];
    for (let i = 0; i < total; i++) {
      const fixed = i === 0 || i === total - 1;
      ids.push(b.box(HALF, {
        at: [(i - (total - 1) / 2) * pitch, y, 0],
        motion: fixed ? 'static' : 'dynamic',
        mass: 2,
        material: fixed ? anchor : block,
      }));
    }
    for (let i = 0; i + 1 < total; i++) {
      const weak = i % 2 === 0;
      const stiffness = weak ? SOFT : SOFT * ratio;
      const left = (i - (total - 1) / 2) * pitch + HALF[0];
      b.spring(ids[i]!, [left, y, 0], ids[i + 1]!, [left + GAP, y, 0], {
        stiffness,
        // Equilibrium at the built spacing under the line tension, before gravity bends it.
        rest: GAP - TENSION / stiffness,
        damping: 12,
        radius: 0.018,
        material: weak ? soft : stiff,
      });
    }
    b.params({ iterations: 5 });
    b.camera({ target: [0, 2.15, 0], distance: 10.6, yaw: 0, pitch: 0.08 });
    return b.build();
  },
};
