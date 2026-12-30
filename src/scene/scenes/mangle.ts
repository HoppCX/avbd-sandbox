// Blocks of jelly squeezed through two pairs of rollers.
//
// The rollers are kinematic and carry the jelly through by friction alone: seen from the axis of a roller, a block first touches it at an angle
// whose tangent has to stay below the coefficient of friction, or the block rides on the rollers instead of going between them.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption, SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import { floor, integerOption, paint, paints, present, read } from './common.ts';

const SPEED: SceneOption = { id: 'speed', label: 'Turns per minute', min: -20, max: 20, step: 1, value: 10, live: true };
const SOFTNESS = integerOption('stiffness', 'Stiffness (kPa)', 10, 200, 40);
const COUNT = integerOption('blocks', 'Blocks', 1, 10, 6);

const SIZE = 0.8;
const CELLS = 4;
/** Radius of the balls on the skin of a jelly that touch other things. */
const SKIN = 0.08;
const ROLLER = 0.62;
const WIDE = 0.78;
/** Height of the axes and clear width between the rollers, from the top down. */
const PAIRS = [[3.95, 0.62], [2.55, 0.46]] as const;

export const mangle: SceneDef = {
  id: 'mangle',
  title: 'Soft blocks through rollers',
  category: 'soft',
  caption: 'Two pairs of rollers squeeze soft elastic blocks to two thirds of their width, and then to half. Friction draws them in, and below they take their shape again.',
  hint: 'Turn the rollers faster, or backwards, while a block is between them. Space reverses them for as long as you hold it.',
  keys: [' '],
  controls: { action: 'Hold to reverse' },
  options: [SPEED, SOFTNESS, COUNT],
  build(options) {
    const mu = read(options, SOFTNESS) * 1000;
    const count = read(options, COUNT);
    const b = new SceneBuilder();
    floor(b);
    const jellies = paints(b, ['bone', 'copper', 'vermilion', 'ochre', 'oxblood'], { roughness: 0.2 });
    const steel = paint(b, 'steel', { roughness: 0.28, metalness: 1, pattern: 5 });
    const brass = paint(b, 'brass', { roughness: 0.3, metalness: 1 });
    const timber = paint(b, 'umber', { roughness: 0.8, pattern: 1 });

    const spin = (turns: number, side: number): Vec3 => [0, 0, (side * turns * 2 * Math.PI) / 60];
    const motor = b.memory({ turns: read(options, SPEED) });
    const lying = quat.fromAxisAngle([1, 0, 0], Math.PI / 2);
    const rollers = PAIRS.flatMap(([y, gap]) => [-1, 1].map((side) => {
      const at: Vec3 = [side * (ROLLER + gap / 2), y, 0];
      const id = b.capsule(ROLLER, WIDE, { at, rot: lying, motion: 'kinematic', spin: spin(motor.turns, side), friction: 1.6, visible: false });
      b.visual(id, { type: 'cylinder', radius: ROLLER, halfLength: WIDE + 0.06 }, { material: steel });
      b.visual(id, { type: 'cylinder', radius: 0.09, halfLength: WIDE + 0.34 }, { material: brass });
      return { id, side };
    }));

    // Two frames carry the axles. Panes in front and behind, which are not drawn, keep the blocks on their way.
    const fixed = { motion: 'static' as const, friction: 0 };
    const mouth = PAIRS[0][0] + 0.55;
    const board = (at: Vec3, half: Vec3, tilt = 0): void => void b.box(half, { ...fixed, at, rot: quat.fromAxisAngle([0, 0, 1], tilt), material: timber });
    for (const side of [-1, 1]) {
      const z = side * (WIDE + 0.2);
      for (const x of [-1, 1]) b.visual(b.anchorBody(), { type: 'box', half: [0.09, (mouth + 0.3) / 2, 0.06] }, { pos: [x * 0.9, (mouth + 0.3) / 2, z], material: timber });
      b.visual(b.anchorBody(), { type: 'box', half: [1.05, 0.08, 0.05] }, { pos: [0, mouth + 0.3, z], material: timber });
      b.box([4.5, 3.2, 0.1], { ...fixed, at: [2.6, 5, side * (SIZE / 2 + SKIN + 0.14)], visible: false });
    }
    // The magazine: a slide on which the blocks queue up, and a shaft as wide as one of them.
    const shaft = SIZE / 2 + SKIN + 0.05;
    const high = 1.5, slope = 0.24, reach = 0.55 * count + 0.1;
    board([-shaft - 0.04, mouth + high / 2 + 0.55, 0], [0.04, high / 2 + 0.6, WIDE]);
    board([shaft + 0.04, mouth + 0.32, 0], [0.04, 0.36, WIDE]);
    const lip: Vec3 = [shaft, mouth + 0.7, 0];
    board([lip[0] + reach * Math.cos(slope), lip[1] + reach * Math.sin(slope), 0], [reach, 0.04, WIDE], slope);
    for (const side of [-1, 1]) {
      const far = lip[0] + 1.7 * reach * Math.cos(slope), tall = lip[1] + 1.7 * reach * Math.sin(slope);
      b.visual(b.anchorBody(), { type: 'box', half: [0.07, tall / 2, 0.07] }, { pos: [far, tall / 2 - 0.05, side * (WIDE - 0.08)], material: timber });
    }
    // Below, a slide turns the blocks out to one side.
    board([0.15, 0.85, 0], [1.2, 0.04, WIDE], 0.5);
    for (const side of [-1, 1]) b.visual(b.anchorBody(), { type: 'box', half: [0.06, 0.68, 0.06] }, { pos: [1.05, 0.68, side * (WIDE - 0.08)], material: timber });

    const pitch = SIZE + 2 * SKIN + 0.03;
    for (let i = 0; i < count; i++) {
      const soft = { density: 400, mu, lambda: 5 * mu, damping: 0.02, radius: SKIN, friction: 0.9, material: jellies[i % jellies.length]! };
      // The first one is already in the shaft.
      const along = (i - 0.35) * pitch, clear = SIZE / 2 + SKIN + 0.05;
      const center: Vec3 = i === 0 ? [0, mouth + 0.62, 0]
        : [lip[0] + along * Math.cos(slope) - clear * Math.sin(slope), lip[1] + along * Math.sin(slope) + clear * Math.cos(slope), 0];
      const rot = quat.fromAxisAngle([0, 0, 1], i === 0 ? 0 : slope);
      if (i % 3 === 2) b.softBlob({ ...soft, center, rot, sphere: SIZE / 2, cells: CELLS });
      else b.softBox({ ...soft, center, rot, size: [SIZE, SIZE, SIZE], cells: [CELLS, CELLS, CELLS] });
    }

    const turn = (rt: SceneRuntime, wanted: number): void => {
      if (wanted === motor.turns) return;
      motor.turns = wanted;
      for (const { id, side } of rollers) rt.setBodyVelocity(id, [0, 0, 0], spin(wanted, side));
    };
    b.script((rt) => turn(rt, present(rt, options, SPEED) * (rt.input.action ? -1 : 1)));

    b.params({ iterations: 10, substeps: 2 });
    b.headroom(512);
    b.camera({ target: [0.9, 3.6, 0], distance: 12.8, yaw: 0.2, pitch: 0.07 });
    return b.build();
  },
};
