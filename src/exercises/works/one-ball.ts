// Six blocks in a pyramid on a plinth, as at a fair. A ball that is merely thrown takes the top along and leaves the corners. One that is thrown
// hard, low and in the middle clears the plinth.
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint, paints } from '../../scene/scenes/common.ts';
import type { ExerciseWork } from '../types.ts';

const PLINTH = 0.9;
const HALF = 0.16;
/** Of the rows from the bottom up, kg/m^3. */
const DENSITY = [520, 420, 420] as const;

export const oneBall: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b);
    const stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const colours = paints(b, ['prussian', 'ochre', 'vermilion'], { roughness: 0.65, pattern: 1 });
    b.box([0.62, PLINTH / 2, 0.3], { at: [0, PLINTH / 2, 0], motion: 'static', material: stone, friction: 0.6 });
    const blocks: number[] = [];
    DENSITY.forEach((density, row) => {
      for (let i = row; i < 3; i++) {
        blocks.push(b.box([HALF, HALF, HALF], { at: [(i - row / 2 - 1) * 0.35, PLINTH + HALF + 0.0004 + row * (2 * HALF + 0.0004), 0], density, friction: 0.55, material: colours[row]! }));
      }
    });
    b.camera({ target: [0, 1.05, 0], distance: 6.4, yaw: 0.5, pitch: 0.16 });
    return {
      scene: b.build(), watch: blocks,
      judge: (look) => {
        const off = blocks.filter((i) => look.at(i)[1] < PLINTH - 0.02).length;
        return { fill: off / blocks.length, done: off === blocks.length, say: off > 0 ? `${off} of ${blocks.length}` : '' };
      },
    };
  },
};
