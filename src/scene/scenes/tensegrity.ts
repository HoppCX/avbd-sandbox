// A tensegrity tower: rigid struts that press only on each other's ends, held in shape by ropes.
//
// Each storey is a three-strut prism: two triangles of ropes, three upright ropes, and three struts that each run from a
// lower corner to the next upper corner. The upper triangle is turned 30 degrees from the lower, which is the one twist at
// which struts of fixed length and ropes that cannot stretch are rigid. The turn alternates from storey to storey, and
// struts of neighbouring storeys share their end points through ball sockets.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { floor, integerOption, onAction, paint, paints, read } from './common.ts';

const STOREYS = integerOption('storeys', 'Storeys', 1, 8, 4);
const RADIUS = 0.75;
const HEIGHT = 1.2;
const STRUT = 0.05;
const TWIST = Math.PI / 6;

export const tensegrity: SceneDef = {
  id: 'tensegrity',
  title: 'Tensegrity tower',
  category: 'machines',
  caption: 'Struts and ropes: nothing is bolted rigid, yet the tower stands and springs back when pushed.',
  hint: 'Space blows at it once more. Pull the top aside and let go, or cut a single rope and watch its storey give way.',
  keys: [' '],
  controls: { action: 'Gust of wind' },
  options: [STOREYS],
  build(options) {
    const storeys = read(options, STOREYS);
    const b = new SceneBuilder();
    floor(b);
    const struts = paints(b, ['steel', 'brass', 'copper', 'iron'], { roughness: 0.28, metalness: 1 });
    const cord = paint(b, 'bone', { roughness: 0.9 });
    const lantern = paint(b, 'blush', { roughness: 0.3, emissive: 0.15 });

    // node(level, i): corner i of the triangle at the given level. Phases alternate 0, TWIST, 0, ...
    const node = (level: number, i: number): Vec3 => {
      const angle = (level % 2) * TWIST + (2 * Math.PI * i) / 3;
      return [RADIUS * Math.cos(angle), STRUT + 0.002 + level * HEIGHT, RADIUS * Math.sin(angle)];
    };
    // The strut leaving lower corner i arrives at this upper corner; the handedness alternates with the twist.
    const arrives = (storey: number, i: number): number => (i + (storey % 2 === 0 ? 1 : 2)) % 3;

    const rods: number[][] = [];
    for (let s = 0; s < storeys; s++) {
      rods.push([0, 1, 2].map((i) => {
        const a = node(s, i);
        const c = node(s + 1, arrives(s, i));
        return b.capsule(STRUT, v3.distance(a, c) / 2 - STRUT, {
          at: v3.lerp(a, c, 0.5),
          rot: quat.fromTo([0, 1, 0], v3.sub(c, a)),
          density: 700,
          friction: 0.9,
          material: struts[s % struts.length]!,
        });
      }));
    }
    /** The body that carries a corner: the strut arriving from below, or at the base the strut leaving it. */
    const owner = (level: number, i: number): number =>
      level === 0 ? rods[0]![i]! : rods[level - 1]![[0, 1, 2].find((k) => arrives(level - 1, k) === i)!]!;

    for (let level = 1; level < storeys; level++) {
      for (const i of [0, 1, 2]) b.ball(owner(level, i), rods[level]![i]!, node(level, i));
    }
    const tie = (la: number, i: number, lb: number, k: number): void => {
      b.rope(owner(la, i), node(la, i), owner(lb, k), node(lb, k), { radius: 0.012, material: cord });
    };
    for (let level = 0; level <= storeys; level++) for (const i of [0, 1, 2]) tie(level, i, level, (i + 1) % 3);
    for (let s = 0; s < storeys; s++) for (const i of [0, 1, 2]) tie(s, i, s + 1, i);

    // A weight hung in the top storey pretensions everything beneath it.
    const top = storeys * HEIGHT;
    const centre: Vec3 = [0, top - 0.42, 0];
    const weight = b.sphere(0.15, { at: centre, mass: 6, material: lantern });
    for (const i of [0, 1, 2]) {
      const corner = node(storeys, i);
      const towards = v3.normalize(v3.sub(corner, centre));
      b.rope(owner(storeys, i), corner, weight, v3.addScaled(centre, towards, 0.15), { radius: 0.01, material: cord });
    }

    // A gust at the top. With half as much again the tower falls over.
    const push = (rt: SceneRuntime): void =>
      rt.field({ kind: 'wind', center: [0, top, 0], radius: 1.8, strength: 2, direction: [1, 0, 0.35] });
    const manual = onAction(push);
    b.script((rt) => {
      if (rt.tick === 60) push(rt);
      manual(rt);
    });

    b.params({ iterations: 20 });
    b.camera({ target: [0, top * 0.5, 0], distance: 3 + top * 1.5, yaw: 0.4, pitch: 0.14 });
    return b.build();
  },
};
