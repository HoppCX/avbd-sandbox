// Small worlds for tests of the engine, so that those do not depend on what the catalogue shows at the moment.
import * as quat from '../src/math/quat.ts';
import { SceneBuilder } from '../src/scene/builder.ts';
import type { SceneDesc, Vec3 } from '../src/scene/types.ts';

function open(): { b: SceneBuilder; material: number } {
  const b = new SceneBuilder(), material = b.material({ color: [0.7, 0.65, 0.6] });
  b.ground({ material, friction: 0.7 });
  return { b, material };
}

/** Boxes on top of each other, each 1.7 times as large as the one below it. */
function stack(): SceneDesc {
  const { b, material } = open();
  let y = 0;
  for (let i = 0; i < 7; i++) {
    const half = 0.06 * 1.7 ** i;
    // The last box arrives a moment later than the rest.
    y += half + (i === 6 ? 0.12 : 0.0005);
    b.box([half, half, half], { at: [0, y, 0], density: 500, material, friction: 0.7 });
    y += half;
  }
  b.params({ iterations: 20 });
  b.camera({ target: [0, y * 0.5, 0], distance: 1.5 + y * 1.6, yaw: 0.25, pitch: 0.08 });
  return b.build();
}

/** Eighteen layers of three long blocks, each layer turned by a quarter. It stands on friction alone. */
function tower(): SceneDesc {
  const { b, material } = open(), [length, width, height] = [0.75, 0.25, 0.15];
  for (let layer = 0; layer < 18; layer++) {
    const along = layer % 2 === 0, y = height / 2 + layer * (height + 0.0004);
    const half: Vec3 = along ? [length / 2, height / 2, width / 2 - 0.0015] : [width / 2 - 0.0015, height / 2, length / 2];
    for (let i = -1; i <= 1; i++) b.box(half, { at: along ? [0, y, i * width] : [i * width, y, 0], density: 650, friction: [0.55, 0.45], material });
  }
  b.params({ iterations: 15 });
  b.camera({ target: [0, 1.3, 0], distance: 6.6, yaw: 0.35, pitch: 0.14 });
  return b.build();
}

/** Soft blocks and wooden crates in turns. */
function soft(): SceneDesc {
  const { b, material } = open(), mu = 45_000, size = 0.9, skin = 0.02, height = size + 2 * skin, crate = 0.36;
  const pile = (x: number, blocks: number, turn: number): void => {
    let y = 0.002;
    for (let i = 0; i < blocks; i++) {
      const rot = (extra: number) => quat.fromAxisAngle([0, 1, 0], turn + i * 0.2 + extra);
      b.softBox({
        density: 250, mu, lambda: 6 * mu, damping: 0.02, radius: skin, solid: true, friction: 0.7, material,
        center: [x, y + height / 2, 0], rot: rot(0), size: [size, size, size], cells: [4, 4, 4],
      });
      y += height + 0.002;
      b.box([crate, crate, crate], { at: [x, y + crate, 0], rot: rot(0.4), density: 200, material });
      y += 2 * crate + 0.002;
    }
  };
  pile(-1.7, 2, 0);
  pile(1.7, 1, -0.3);
  b.params({ iterations: 10, substeps: 2 });
  b.headroom(512);
  b.camera({ target: [0, 2.2, 0], distance: 11.5, yaw: 0.45, pitch: 0.2 });
  return b.build();
}

/** Ten blocks on springs that are soft and ten thousand times as stiff in turns, stretched between two fixed blocks: Fig. 4 of the paper. */
export function springs(): SceneDesc {
  const { b, material } = open(), half = 0.16, gap = 0.45, pitch = 2 * half + gap, total = 12, y = 2.1, soft = 2000, tension = 400;
  const at = (i: number): number => (i - (total - 1) / 2) * pitch;
  const ids = Array.from({ length: total }, (_, i) => b.box([half, half, half], { at: [at(i), y, 0], motion: i === 0 || i === total - 1 ? 'static' : 'dynamic', mass: 2, material }));
  for (let i = 0; i + 1 < total; i++) {
    const stiffness = i % 2 === 0 ? soft : soft * 10_000, left = at(i) + half;
    // At rest as built under the tension of the line, before gravity bends it.
    b.spring(ids[i]!, [left, y, 0], ids[i + 1]!, [left + gap, y, 0], { stiffness, rest: gap - tension / stiffness, damping: 12, radius: 0.02, material });
  }
  b.params({ iterations: 5 });
  b.camera({ target: [0, 1.45, 0], distance: 9.4, yaw: 0.3, pitch: 0.14 });
  return b.build();
}

/** By name, beside the scenes of the catalogue. */
export const FIXTURES: Readonly<Record<string, () => SceneDesc>> = { 'a stack': stack, 'a tower': tower, 'soft blocks': soft };
