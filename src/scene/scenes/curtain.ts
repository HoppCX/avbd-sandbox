// A hanging curtain that can be torn or cut, with a few things to roll into it.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { floor, integerOption, onAction, paint, paints, read, rollingSpin, PIGMENT } from './common.ts';

const DETAIL = integerOption('columns', 'Vertices across', 20, 140, 72);
const WIDTH = 4.4;
/** How much wider the cloth is than the rail it hangs from: the surplus falls into folds. */
const FULLNESS = 1.3;
const DROP = 3.4;
const TOP = 3.7;

/** Places points by arc length along z = a (cos(2 pi folds x / WIDTH) - 1), with `a` chosen so that the curve takes up all the cloth. */
function pleats(folds: number): (arc: number) => [x: number, z: number] {
  const samples = 4000;
  const curve = (a: number): number[] => {
    const lengths = [0];
    let z = 0;
    for (let i = 1; i <= samples; i++) {
      const next = a * (Math.cos((2 * Math.PI * folds * i) / samples) - 1);
      lengths.push(lengths[i - 1]! + Math.hypot(WIDTH / samples, next - z));
      z = next;
    }
    return lengths;
  };
  let low = 0, high = WIDTH;
  for (let k = 0; k < 30; k++) {
    const a = (low + high) / 2;
    if (curve(a)[samples]! > WIDTH * FULLNESS) high = a;
    else low = a;
  }
  const lengths = curve(low);
  return (arc) => {
    let i = 1;
    while (i < samples && lengths[i]! < arc) i++;
    const x = ((i - 1 + Math.min(1, (arc - lengths[i - 1]!) / (lengths[i]! - lengths[i - 1]!))) / samples) * WIDTH;
    return [x - WIDTH / 2, low * (Math.cos((2 * Math.PI * folds * x) / WIDTH) - 1)];
  };
}

export const curtain: SceneDef = {
  id: 'curtain',
  title: 'Tearing curtain',
  category: 'soft',
  caption: 'A curtain hung from rings. Its threads break when pulled too hard, and the knife parts them cleanly.',
  hint: 'Choose the cut tool and slice across the cloth. Space rolls a heavy ball through it.',
  keys: [' '],
  controls: { action: 'Roll a ball through' },
  options: [DETAIL],
  build(options) {
    const columns = read(options, DETAIL);
    const b = new SceneBuilder();
    floor(b);
    const cloth = paint(b, 'oxblood', { roughness: 0.75, pattern: 5 });
    const brass = paint(b, 'brass', { roughness: 0.28, metalness: 1 });
    const toys = paints(b, ['verdigris', 'bone', 'prussian'], { roughness: 0.5, pattern: 5 });

    const step = (WIDTH * FULLNESS) / (columns - 1);
    const rows = Math.round(DROP / step) + 1;
    const rings = Math.max(4, Math.round(columns / 6));
    const hooks = new Set(Array.from({ length: rings }, (_, i) => Math.round((i * (columns - 1)) / (rings - 1))));
    const fold = pleats(rings - 1);
    b.cloth({
      origin: [-WIDTH / 2, TOP - (rows - 1) * step, 0],
      u: [step, 0, 0],
      v: [0, step, 0],
      nx: columns,
      ny: rows,
      mass: 3.5,
      radius: 0.45 * step,
      stretch: 4000,
      shear: 1200,
      bend: 40,
      damping: 0.08,
      solid: true,
      air: true,
      tear: 90,
      material: cloth,
      pin: (i, j) => j === rows - 1 && hooks.has(i),
      drape: (flat, i) => {
        const [x, z] = fold(i * step);
        return [x, flat[1], z];
      },
    });

    const anchor = b.anchorBody();
    b.visual(anchor, { type: 'capsule', radius: 0.035, halfLength: WIDTH / 2 + 0.2 }, {
      pos: [0, TOP + 0.09, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], material: brass,
    });
    for (const i of hooks) {
      b.visual(anchor, { type: 'torus', radius: 0.06, tube: 0.012 }, {
        pos: [fold(i * step)[0], TOP + 0.055, fold(i * step)[1]], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], material: brass,
      });
    }

    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 5 - row; i++) {
        b.box([0.18, 0.18, 0.18], { at: [-1 + (i + row * 0.5) * 0.4, 0.181 + row * 0.362, -1.2], density: 250, material: toys[(i + row) % toys.length]! });
      }
    }

    // A draught, to show what the thing is made of. After ten seconds it leaves the cloth to whoever cuts it.
    const dt = DEFAULT_PARAMS.dt;
    b.script((rt) => {
      if (rt.time > 10) return;
      const strength = 1.7 * Math.sin((rt.time / 10) * Math.PI);
      rt.field({ kind: 'wind', center: [1.7 * Math.sin(1.1 * rt.time), 1.2, 0], radius: 2, strength: strength * dt, direction: [0.3, 0, Math.sin(2.1 * rt.time) + 0.4] });
    });
    b.script(onAction((rt) => {
      const velocity: [number, number, number] = [0, 1.5, -9];
      rt.spawn({
        shape: { type: 'sphere', radius: 0.35 },
        pos: [0, 0.9, 3.5],
        linVel: velocity,
        angVel: rollingSpin(velocity, 0.35),
        density: 2000,
        material: { color: [...PIGMENT.bone], roughness: 0.3 },
      });
    }));

    b.camera({ target: [0, 1.8, 0], distance: 9.5, yaw: 0.35, pitch: 0.1 });
    return b.build();
  },
};
