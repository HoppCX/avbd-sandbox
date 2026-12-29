// Fig. 14: thousands of jointed rigid bodies falling onto a large cloth.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import { createRng, type Rng } from '../../math/rng.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { PIGMENT, countOption, floor, integerOption, paint, read } from './common.ts';

const BODIES = countOption('count', 'Bodies', 500, 35_000, 2000, 6000);
const CLOTH = integerOption('cloth', 'Cloth vertices per side', 30, 150, 100);

const SPAN = 8;
const HEIGHT = 2.6;

/** A hub with four limbs on ball joints: five bodies, four joints. */
function jack(b: SceneBuilder, at: Vec3, rng: Rng, material: number): void {
  const rot = quat.fromEuler(rng.range(0, 2 * Math.PI), rng.range(-0.2, 0.2), rng.range(-0.2, 0.2));
  const hub = b.box([0.07, 0.07, 0.07], { at, rot, density: 250, material });
  for (const axis of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const) {
    const out = quat.rotate(rot, [...axis]);
    const limb = b.capsule(0.035, 0.065, {
      at: v3.addScaled(at, out, 0.177),
      rot: quat.fromTo([0, 1, 0], out),
      density: 250,
      material,
    });
    b.ball(hub, limb, v3.addScaled(at, out, 0.074));
  }
}

/** Across the shower, from left to right. */
const SWEEP = [PIGMENT.oxblood, PIGMENT.vermilion, PIGMENT.ochre, PIGMENT.sage, PIGMENT.verdigris, PIGMENT.prussian];
const TONES = 11;
const tone = (i: number): Vec3 => {
  const t = (i / TONES) * (SWEEP.length - 1), k = Math.floor(t);
  return v3.lerp([...SWEEP[k]!], [...SWEEP[k + 1]!], t - k);
};

export const clothrain: SceneDef = {
  id: 'clothrain',
  title: 'Rain on a sheet',
  category: 'paper',
  figure: 'Fig. 14',
  caption: 'Thousands of jointed bodies fall on a sheet of 10,000 vertices pinned at its corners. Cloth, joints and contacts are solved together.',
  hint: 'Raise the body count toward the figure, or cut a corner free.',
  options: [BODIES, CLOTH],
  build(options) {
    const stars = Math.round(read(options, BODIES) / 5);
    const side = read(options, CLOTH);
    const b = new SceneBuilder();
    const rng = createRng(14);
    floor(b, [0.66, 0.68, 0.66]);
    const sheet = paint(b, [0.42, 0.5, 0.56], { roughness: 0.8 });
    const tones = Array.from({ length: TONES }, (_, i) => paint(b, tone(i), { roughness: 0.45 }));

    const spacing = SPAN / (side - 1);
    const edge = 2;
    b.cloth({
      origin: [-SPAN / 2, HEIGHT, -SPAN / 2],
      u: [spacing, 0, 0],
      v: [0, 0, spacing],
      nx: side,
      ny: side,
      mass: 60,
      radius: 0.68 * spacing,
      stretch: 30_000,
      shear: 8000,
      bend: 0,
      damping: 0.5,
      material: sheet,
      friction: 0.6,
      pin: (i, j) => (i <= edge || i >= side - 1 - edge) && (j <= edge || j >= side - 1 - edge),
    });

    const perSide = Math.min(13, Math.max(5, Math.round(Math.cbrt(stars) * 1.3)));
    const cell = 0.62;
    for (let n = 0; n < stars; n++) {
      const i = n % perSide;
      const k = Math.floor(n / perSide) % perSide;
      const layer = Math.floor(n / (perSide * perSide));
      const x = (i - (perSide - 1) / 2) * cell;
      const across = Math.min(TONES - 1, Math.floor((i / perSide) * TONES));
      jack(b, [x + 0.6, HEIGHT + 0.7 + layer * 0.45, (k - (perSide - 1) / 2) * cell], rng, tones[across]!);
    }

    b.headroom(512);
    b.camera({ target: [0, 1.9, 0], distance: 13.5, yaw: 0.5, pitch: 0.38 });
    return b.build();
  },
};
