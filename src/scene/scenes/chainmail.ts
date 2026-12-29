// Fig. 12: a heavy ball dropped on chain mail whose rings touch only through contact.
//
// Flat rings on a square grid are linked by upright rings between neighbours. With ring radius R, wire radius r and grid
// spacing s, the upright ring crosses the flat one at s/2 - R from its centre, which must lie between r and R - 2r so that
// the two interlock without touching.
//
// All of it hangs from four rings. The more slack, the farther it falls before they catch it, down to the floor or so hard that rings
// go through each other. With this spacing 20 rings a side still hold, and none of them reaches the floor.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import { floor, integerOption, paint, paints, read } from './common.ts';

const SIDE = integerOption('side', 'Rings per side', 7, 19, 13);
const RING = 0.16;
const WIRE = 0.035;
const SPACING = 0.48;
const HEIGHT = 3.2;

export const chainmail: SceneDef = {
  id: 'chainmail',
  title: 'Chain mail',
  category: 'paper',
  figure: 'Fig. 12',
  caption: 'Hundreds of rings linked by contact alone, pinned at the four corners, catch a ball hundreds of times heavier than a ring.',
  hint: 'Grab a ring and pull, or raise the ring count. The thin wire needs small steps, so each frame takes three.',
  options: [SIDE],
  build(options) {
    const side = read(options, SIDE);
    const b = new SceneBuilder();
    const rng = createRng(5);
    floor(b, [0.74, 0.77, 0.8]);
    const mats = paints(b, ['plum', 'verdigris', 'ochre', 'slate', 'rose', 'sage'], { roughness: 0.3, metalness: 0.75 });
    const pinned = paint(b, 'iron', { roughness: 0.4, metalness: 0.8 });

    const x = (i: number): number => (i - (side - 1) / 2) * SPACING;
    const ring = { radius: RING, tube: WIRE, segments: 8, density: 500 };
    for (let i = 0; i < side; i++) {
      for (let k = 0; k < side; k++) {
        const corner = (i === 0 || i === side - 1) && (k === 0 || k === side - 1);
        b.ring({ ...ring, at: [x(i), HEIGHT, x(k)], motion: corner ? 'static' : 'dynamic', material: corner ? pinned : rng.pick(mats) });
        // Upright connectors toward +x (standing in the XY plane) and toward +z (in the YZ plane).
        if (i + 1 < side) {
          b.ring({ ...ring, at: [x(i) + SPACING / 2, HEIGHT, x(k)], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: rng.pick(mats) });
        }
        if (k + 1 < side) {
          b.ring({ ...ring, at: [x(i), HEIGHT, x(k) + SPACING / 2], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), material: rng.pick(mats) });
        }
      }
    }

    const radius = 0.65;
    b.sphere(radius, {
      // Just clear of the tops of the upright rings.
      at: [0, HEIGHT + RING + WIRE + radius + 0.01, 0],
      density: 500,
      material: paint(b, 'sage', { roughness: 0.3 }),
    });

    const span = (side - 1) * SPACING;
    // Thin wire under load tunnels through itself if a step moves it by more than its own thickness.
    b.params({ substeps: 3, iterations: 10 });
    b.headroom(256);
    b.camera({ target: [0, HEIGHT - 0.7, 0], distance: 3 + span * 1.3, yaw: 0.6, pitch: 0.4 });
    return b.build();
  },
};
