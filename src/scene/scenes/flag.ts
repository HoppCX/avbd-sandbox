// Fig. 5: a mass-spring flag of 1,500 vertices on a pole of 20 rigid segments.
//
// The pole segments are joined by ball sockets (hard linear rows) with an angular spring on top: a 'fixed' angular mode
// whose stiffness is finite. The flag hangs from two hard attachments. Wind is a script that applies `field` events every
// tick. The fields are centred out along the fly, with radii that stop short of the pole, so that only cloth is pushed.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption } from '../types.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, paint, present } from './common.ts';

const WIND: SceneOption = { id: 'wind', label: 'Wind (m/s\u00b2)', min: 0, max: 40, step: 1, value: 18, live: true };

const SEGMENTS = 20;
const SEGMENT = 0.3;
const BASE = 0.06;
const COLUMNS = 50;
const ROWS = 30;
const SPACING = 0.06;
/** Bending stiffness of the pole joints, N m/rad. */
const POLE_STIFFNESS = 12_000;

export const flag: SceneDef = {
  id: 'flag',
  title: 'Flag on a bending pole',
  category: 'paper',
  figure: 'Fig. 5',
  caption: 'A flag of 1,500 vertices and 6,000 springs, tied at two points to a pole of 20 segments. Stiff attachments, soft cloth and a springy pole share one solve.',
  hint: 'Raise the wind while it blows, let it die down, or cut the flag loose with the knife.',
  options: [WIND],
  build(options) {
    const b = new SceneBuilder();
    floor(b, [0.72, 0.75, 0.78]);
    const pole = paint(b, 'iron', { roughness: 0.35, metalness: 0.7 });
    const cloth = paint(b, 'vermilion', { roughness: 0.7, pattern: 5 });

    let previous = b.anchorBody();
    const segments: number[] = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const bottom = BASE + i * SEGMENT;
      const id = b.capsule(0.05, SEGMENT / 2, { at: [0, bottom + SEGMENT / 2, 0], mass: 0.5, material: pole });
      // The foot is clamped; every other joint resists bending with a finite stiffness.
      b.weld(previous, id, [0, bottom, 0], i === 0 ? {} : { angularStiffness: POLE_STIFFNESS });
      segments.push(id);
      previous = id;
    }

    const top = BASE + SEGMENTS * SEGMENT - 0.1;
    const height = (ROWS - 1) * SPACING;
    const hoist = 0.075;
    const sheet = b.cloth({
      origin: [hoist, top - height, 0],
      u: [SPACING, 0, 0],
      v: [0, SPACING, 0],
      nx: COLUMNS,
      ny: ROWS,
      mass: 1.2,
      radius: 0.018,
      stretch: 900,
      shear: 300,
      bend: 0,
      damping: 0.05,
      material: cloth,
    });
    // Hems: bending springs along the two rows at each long edge and up both short edges, for about 6,000 springs in all.
    const stiffen = (p: number, q: number): void => {
      b.spring(p, b.position(p), q, b.position(q), { stiffness: 120, damping: 0.02 });
    };
    for (const j of [0, 1, ROWS - 2, ROWS - 1]) for (let i = 0; i + 2 < COLUMNS; i++) stiffen(sheet.at(i, j), sheet.at(i + 2, j));
    for (const i of [0, COLUMNS - 1]) for (let j = 0; j + 2 < ROWS; j++) stiffen(sheet.at(i, j), sheet.at(i, j + 2));

    for (const j of [0, ROWS - 1]) {
      const vertex = sheet.at(0, j);
      const at = b.position(vertex);
      b.ball(segments[Math.min(SEGMENTS - 1, Math.floor((at[1] - BASE) / SEGMENT))]!, vertex, at);
    }

    const width = (COLUMNS - 1) * SPACING;
    const middle = top - height / 2;
    const dt = DEFAULT_PARAMS.dt;
    b.script((rt) => {
      const wind = present(rt, options, WIND);
      const gust = 1 + 0.25 * Math.sin(1.7 * rt.time) + 0.15 * Math.sin(4.3 * rt.time);
      // One field downwind of the pole, and its mirror image upwind to bring back a flag that has swung round.
      for (const side of [1, -1]) {
        rt.field({
          kind: 'wind',
          center: [side * (hoist + 0.75 * width), middle, 0],
          radius: 0.55 * width,
          strength: wind * gust * dt,
          direction: [1, 0, 0.12 * Math.sin(0.9 * rt.time)],
        });
      }
      // A small eddy travelling from hoist to fly makes the ripple a uniform push cannot.
      const along = (rt.time * 2.4) % width;
      rt.field({
        kind: 'wind',
        center: [hoist + 0.6 + along, middle + 0.4 * Math.sin(3 * rt.time), 0],
        radius: 0.6,
        strength: 0.8 * wind * dt,
        direction: [0, 0, Math.sin(7 * rt.time)],
      });
    });

    b.camera({ target: [1.4, 3.6, 0], distance: 10.5, yaw: 0.35, pitch: 0.04 });
    return b.build();
  },
};
