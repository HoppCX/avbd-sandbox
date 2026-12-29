// Fig. 9: two heavy balls joined by a chain of 50 bodies, draped over a fixed bar.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as v3 from '../../math/vec.ts';
import { floor, paint } from './common.ts';

const LINKS = 50;
const LINK = 0.08;
const WIRE = 0.025;
const BAR = 0.25;
const BAR_HEIGHT = 2.95;
const BALL = 0.42;
/** Angle of the two hanging lengths from the vertical. It keeps the balls apart at the start. */
const SPLAY = 0.24;

export const chains: SceneDef = {
  id: 'chains',
  title: 'Two weights on a chain',
  category: 'paper',
  figure: 'Fig. 9',
  caption: 'Two heavy balls hang over a bar from the ends of a light 50-link chain. They swing into each other while the chain holds its length.',
  hint: 'Pull one ball down and let go: the other has to rise by the same amount.',
  build() {
    const b = new SceneBuilder();
    floor(b);
    const bar = paint(b, 'ochre', { roughness: 0.6, pattern: 1 });
    const link = paint(b, 'vermilion', { roughness: 0.4, metalness: 0.3 });
    const weight = paint(b, 'iron', { roughness: 0.4, metalness: 0.7, pattern: 5 });

    b.capsule(BAR, 0.9, { at: [0, BAR_HEIGHT, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], motion: 'static', material: bar, friction: 0.3 });

    // Path in the YZ plane: up one side, over the top of the bar, down the other.
    const reach = BAR + WIRE + 0.004;
    const arc = reach * (Math.PI - 2 * SPLAY);
    const side = (LINKS * LINK - arc) / 2;
    const tangent = (sign: number): Vec3 => [0, BAR_HEIGHT + reach * Math.sin(SPLAY), sign * reach * Math.cos(SPLAY)];
    const hanging = (sign: number): Vec3 => [0, -Math.cos(SPLAY), sign * Math.sin(SPLAY)];
    const path = (s: number): Vec3 => {
      if (s < side) return v3.addScaled(tangent(-1), hanging(-1), side - s);
      if (s > side + arc) return v3.addScaled(tangent(1), hanging(1), s - side - arc);
      const theta = Math.PI - SPLAY - (s - side) / reach;
      return [0, BAR_HEIGHT + reach * Math.sin(theta), reach * Math.cos(theta)];
    };
    const points = Array.from({ length: LINKS + 1 }, (_, i) => path(i * LINK));

    const ends = [-1, 1].map((sign) => {
      const tip = points[sign < 0 ? 0 : LINKS]!;
      return b.sphere(BALL, { at: v3.addScaled(tip, hanging(sign), BALL), mass: 200, material: weight, friction: 0.5 });
    });
    b.chain(points, { radius: WIRE, linkMass: 0.04, material: link, friction: 0.3, from: ends[0]!, to: ends[1]! });

    b.camera({ target: [0, 1.55, 0], distance: 7, yaw: 1.15, pitch: 0.24 });
    return b.build();
  },
};
