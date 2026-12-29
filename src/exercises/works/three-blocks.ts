// A block tower with three red blocks for a crown. What counts is where the blocks lie, not how they got there: three of the others have to be
// clear of the tower, and the crown must not come down with them.
import { createRng } from '../../math/rng.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint, paints } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const LAYERS = 9;
const LENGTH = 0.75;
const WIDTH = 0.25;
const HEIGHT = 0.15;
const WANTED = 3;
/** Seconds for which it all has to stay as it is. */
const STAND = 2;

export const threeBlocks: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    const rng = createRng(5);
    floor(b, [0.72, 0.74, 0.7]);
    const mats = paints(b, ['ochre', 'bone', 'sienna', 'bone'], { roughness: 0.65, pattern: 1 }), red = paint(b, 'vermilion', { roughness: 0.6, pattern: 1 });
    const blocks: number[] = [], crown: number[] = [];
    for (let layer = 0; layer < LAYERS; layer++) {
      const along = layer % 2 === 0, top = layer === LAYERS - 1;
      const half: Vec3 = along ? [LENGTH / 2, HEIGHT / 2, WIDTH / 2 - 0.0015] : [WIDTH / 2 - 0.0015, HEIGHT / 2, LENGTH / 2];
      const y = HEIGHT / 2 + layer * (HEIGHT + 0.0004);
      for (let i = -1; i <= 1; i++) {
        const block = b.box(half, { at: along ? [0, y, i * WIDTH] : [i * WIDTH, y, 0], density: 650, friction: [0.5, 0.42], material: top ? red : rng.pick(mats) });
        (top ? crown : blocks).push(block);
      }
    }
    b.params({ iterations: 15 });
    b.camera({ target: [0, 0.68, 0], distance: 4.4, yaw: 0.7, pitch: 0.2 });
    return {
      scene: b.build(), watch: [...blocks, ...crown], fixed: crown,
      judge: (look, notes) => {
        const fallen = crown.some((i) => look.at(i)[1] < look.from(i)[1] - 0.6 * HEIGHT);
        if (fallen) return { fill: 0, lost: 'The crown has come down.' };
        const out = blocks.filter((i) => i !== look.held && Math.hypot(look.at(i)[0], look.at(i)[2]) > 0.8).length;
        const stood = lasting(notes, 'stood', out >= WANTED, look.dt);
        return { fill: (Math.min(out, WANTED) + Math.min(1, stood / STAND)) / (WANTED + 1), done: stood >= STAND, say: out > 0 && out < WANTED ? `${out} of ${WANTED}` : '' };
      },
    };
  },
};
