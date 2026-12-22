// Fig. 7: a chain of 50 ball-jointed links carrying a weight 50,000 times as heavy as one link.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption, Vec3 } from '../types.ts';
import * as v3 from '../../math/vec.ts';
import { floor, paint, read } from './common.ts';

const ANGLE: SceneOption = { id: 'angle', label: 'Start angle (deg)', min: 0, max: 90, step: 5, value: 60 };

const LINKS = 50;
const LINK = 0.1;
const LINK_MASS = 0.01;
const WEIGHT = 500;
const RADIUS = 0.4;

export const pendulum: SceneDef = {
  id: 'pendulum',
  title: 'Heavy pendulum',
  category: 'paper',
  figure: 'Fig. 7',
  caption: 'Fifty light links joined by ball sockets carry a ball 50,000 times heavier than one link. The chain should not visibly stretch.',
  hint: 'Set the start angle to 0 to hang it still, as in the figure. Compare 5 and 20 iterations.',
  options: [ANGLE],
  build(options) {
    const angle = (read(options, ANGLE) * Math.PI) / 180;
    const b = new SceneBuilder();
    floor(b);
    const link = paint(b, 'vermilion', { roughness: 0.35, metalness: 0.4 });
    const weight = paint(b, 'oxblood', { roughness: 0.25, metalness: 0.3, pattern: 5 });
    const post = paint(b, 'charcoal', { roughness: 0.6 });

    const pivot: Vec3 = [0, LINKS * LINK + 2 * RADIUS + 0.4, 0];
    const along: Vec3 = [Math.sin(angle), -Math.cos(angle), 0];
    const points = Array.from({ length: LINKS + 1 }, (_, i) => v3.addScaled(pivot, along, i * LINK));
    const end = points[LINKS]!;
    const ball = b.sphere(RADIUS, { at: v3.addScaled(end, along, RADIUS), mass: WEIGHT, material: weight });
    b.chain(points, { radius: 0.022, linkMass: LINK_MASS, material: link, from: b.anchorBody(), to: ball });
    b.visual(b.anchorBody(), { type: 'box', half: [0.35, 0.05, 0.12] }, { pos: v3.add(pivot, [0, 0.06, 0]), material: post });

    // With the default alpha of 0.99 the chain creeps back from its first stretch for minutes.
    b.params({ iterations: 20, alpha: 0.95 });
    b.camera({ target: [0, pivot[1] * 0.5, 0], distance: 13, yaw: 0.15, pitch: 0.05 });
    return b.build();
  },
};
