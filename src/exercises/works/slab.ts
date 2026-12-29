// The trick with the tablecloth, with a ball. What rests on the slab only feels its friction for as long as it is on its way out: a hard ball gives it
// a few hundredths of a second, and the pile drops into its place. A slow one drags the pile along.
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint, paints } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const PLINTH = 0.8;
const GAP = 0.0004;
/** From the bottom up: half the width, half the height, kg/m^3. The slab sticks out so far that a ball is stopped by it before it gets to the others. */
const SLAB = 1;
const PILE: readonly (readonly [number, number, number])[] = [[0.25, 0.09, 700], [0.42, 0.09, 180], [0.24, 0.12, 600], [0.2, 0.1, 600], [0.15, 0.09, 600]];
/** Seconds for which the pile has to stand. */
const STAND = 2;

export const slab: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b);
    const stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 }), red = paint(b, 'vermilion', { roughness: 0.6 });
    const woods = paints(b, ['umber', 'umber', 'ochre', 'bone', 'ochre'], { roughness: 0.65, pattern: 1 });
    b.box([0.36, PLINTH / 2, 0.36], { at: [0, PLINTH / 2, 0], motion: 'static', material: stone, friction: 0.7 });
    let y = PLINTH;
    const pile = PILE.map(([half, tall, density], i) => {
      y += GAP + tall;
      const at: Vec3 = [0, y, 0];
      y += tall;
      return b.box([half, tall, half], { at, density, friction: i === SLAB ? 0.15 : 0.6, material: i === SLAB ? red : woods[i]! });
    });
    b.params({ iterations: 15 });
    b.camera({ target: [0, 1.02, 0], distance: 4.7, yaw: 0.3, pitch: 0.12 });
    const others = pile.filter((_, i) => i !== SLAB), out = pile[SLAB]!;
    return {
      scene: b.build(), watch: pile,
      judge: (look, notes) => {
        const fallen = others.some((i, k) => {
          const [x, h, z] = look.at(i), below = k > 0 ? look.at(others[k - 1]!)[1] : PLINTH;
          return h < below + 0.05 || Math.hypot(x, z) > 0.4;
        });
        if (fallen) return { fill: 0, lost: 'The pile has come down.' };
        const gone = look.at(out)[1] < PLINTH - 0.05, stood = lasting(notes, 'stood', gone, look.dt);
        return { fill: gone ? 0.5 + (0.5 * stood) / STAND : 0, done: stood >= STAND };
      },
    };
  },
};
