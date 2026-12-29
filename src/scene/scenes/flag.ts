// Fig. 5: a mass-spring flag of 1,500 vertices on a pole of 20 rigid segments.
//
// The pole segments are joined by ball sockets (hard linear rows) with an angular spring on top: a 'fixed' angular mode
// whose stiffness is finite. The flag hangs from two hard attachments. The air pushes on its triangles, and gusts travel along it.

import { SceneBuilder, clothBending } from '../builder.ts';
import type { SceneDef, SceneOption, Vec3 } from '../types.ts';
import { floor, paint, present, read } from './common.ts';

const WIND: SceneOption = { id: 'wind', label: 'Wind (m/s)', min: 0, max: 12, step: 1, value: 9, live: true };

const SEGMENTS = 20;
const SEGMENT = 0.3;
const BASE = 0.06;
const COLUMNS = 50;
const ROWS = 30;
const SPACING = 0.06;
/** Half the thickness of the bunting, a little more than it is drawn. */
const THICK = 0.006;
/** N/m of its threads. */
const STRETCH = 2500;
/** Flexural rigidity, N m. As stiff as canvas: softer cloth rolls up more tightly in a storm than cells of this size can show. */
const RIGIDITY = 8e-3;
/** Bending stiffness of the pole joints, N m/rad. */
const POLE_STIFFNESS = 25_000;

export const flag: SceneDef = {
  id: 'flag',
  title: 'Flag on a bending pole',
  category: 'paper',
  figure: 'Fig. 5',
  caption: 'A flag of 1,500 vertices and nearly 6,000 springs, tied at two points to a pole of 20 segments. Hard joints, soft cloth and a springy pole share one solve, and the wind pushes on every triangle.',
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
      mass: 1.7,
      radius: THICK,
      stretch: STRETCH,
      shear: 500,
      ...clothBending(RIGIDITY, SPACING),
      bendDamping: 0.01,
      damping: 0.02,
      solid: true,
      self: true,
      air: true,
      friction: 0.3,
      material: cloth,
    });

    // A rope is sewn into the hoist, which has to carry the whole pull of the flag between the two points.
    for (let j = 0; j + 1 < ROWS; j++) {
      const [p, q] = [sheet.at(0, j), sheet.at(0, j + 1)];
      b.spring(p, b.position(p), q, b.position(q), { stiffness: 5 * STRETCH, firm: true, damping: 0.02 });
    }
    for (const j of [0, ROWS - 1]) {
      const vertex = sheet.at(0, j);
      const at = b.position(vertex);
      b.ball(segments[Math.min(SEGMENTS - 1, Math.floor((at[1] - BASE) / SEGMENT))]!, vertex, at);
    }

    const blow = (speed: number, time: number): Vec3 => {
      const turn = 0.16 * Math.sin(0.55 * time) + 0.07 * Math.sin(1.3 * time);
      return [speed * Math.cos(turn), 0, speed * Math.sin(turn)];
    };
    b.script((rt) => rt.setWind?.(blow(present(rt, options, WIND), rt.time)));

    // The wind changes the speed of threads this light by metres per second in every step. Short steps leave less of it to be undone.
    b.params({ substeps: 5, iterations: 5, wind: blow(read(options, WIND), 0) });
    b.camera({ target: [1.4, 3.6, 0], distance: 10.5, yaw: 0.35, pitch: 0.04 });
    return b.build();
  },
};
