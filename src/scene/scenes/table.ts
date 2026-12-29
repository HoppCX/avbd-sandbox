// A laid table and the oldest trick with it: the cloth is pulled away, and what stands on it has no time to follow.
//
// Nothing here knows about the trick. The rod in the hem moves as fast as the option says, and the rest is friction: each dish is dragged along for as
// long as there is cloth under it, which is a tenth of a second or five.

import { SceneBuilder, clothBending, type Part } from '../builder.ts';
import type { SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { TABLE, basket, bottle, candlestick, chandelier, cutlery, glass, glaze, loaf, napkin, plate, tableware } from './table-ware.ts';
import { floor, integerOption, onAction, paint, read } from './common.ts';

const SPEED = { id: 'speed', label: 'Pull, m/s', min: 0.3, max: 12, step: 0.1, value: 8, scale: 'log' as const };
const GUESTS = integerOption('guests', 'Guests', 2, 6, 4);

/** Half the thickness of the table top, m, and how far its edge stands out under the bend of the linen. */
const THICK = 0.014;
const EDGE = 0.003;
/** Half the thickness of the linen, how far it hangs down, and the distance between its threads. */
const LINEN = 0.003;
const HANG = 0.29;
const STEP = 0.03;
/** Half the size of the flat part of the top, m. Around it runs a rounded edge, and a thread of the linen lies along the middle of the bend. */
const FLAT = { x: 32 * STEP - (Math.PI / 4) * (EDGE + LINEN), z: 16 * STEP - (Math.PI / 4) * (EDGE + LINEN) };
/** N/m^2: fullness of the hem along the edges, as the depth of its waves. */
const WAVE = { depth: 0.022, length: 0.27 };

/** Time the hands take to reach their speed, s, the way they go, and where they slow down before they let go, m. */
const JERK = 0.05;
const REACH = 1.5;
const BRAKE = 0.35;

/** Along a hem: up to `flat` on the table, then round the edge and straight down. Returns the way out from the flat part, and down. */
function over(arc: number): [out: number, down: number] {
  const r = EDGE + LINEN, turn = (Math.PI / 2) * r;
  if (arc <= 0) return [0, 0];
  if (arc < turn) return [r * Math.sin(arc / r), r * (1 - Math.cos(arc / r))];
  return [r, r + arc - turn];
}

/**
 * The corner of a cloth hangs in a fold that stands out from the corner of the table. All its threads that start at the corner stay straight and turn on
 * a cone whose rim is as long as the quarter circle they had on the flat cloth, so it is not stretched anywhere. This is that rim as a curve on the unit
 * sphere around "down": it leaves along one side of the table and comes back along the other.
 */
const FOLD = ((): Vec3[] => {
  const samples = 400;
  const loop = (size: number): { points: Vec3[]; length: number[] } => {
    const points: Vec3[] = [], length = [0];
    for (let i = 0; i <= samples; i++) {
      const t = (Math.PI / 2) * (1 - i / samples), r = size * Math.sin(2 * t);
      const x = r * Math.cos(t), z = r * Math.sin(t), n = Math.hypot(x, 1, z);
      points.push([x / n, -1 / n, z / n]);
      if (i > 0) length.push(length[i - 1]! + Math.hypot(...points[i]!.map((c, k) => c - points[i - 1]![k]!)));
    }
    return { points, length };
  };
  let low = 0, high = 3;
  for (let k = 0; k < 30; k++) {
    const size = (low + high) / 2;
    if (loop(size).length[samples]! > Math.PI / 2) high = size;
    else low = size;
  }
  const { points, length } = loop(low);
  let at = 0;
  return points.map((_, i) => {
    while (at < samples && length[at]! < (i / samples) * length[samples]!) at++;
    return points[at]!;
  });
})();

/** Where the point (u, v) of the cloth, measured from its middle, lies on the laid table. */
function draped(u: number, v: number): Vec3 {
  const sx = Math.sign(u) || 1, sz = Math.sign(v) || 1;
  const a = Math.abs(u) - FLAT.x, b = Math.abs(v) - FLAT.z;
  const top = TABLE + LINEN;
  if (a > 0 && b > 0) {
    const arc = Math.hypot(a, b), angle = Math.atan2(b, a), [out, down] = over(arc);
    const hanging = Math.max(0, arc - (Math.PI / 2) * (EDGE + LINEN));
    const d = FOLD[Math.round((angle / (Math.PI / 2)) * (FOLD.length - 1))]!;
    return [
      sx * (FLAT.x + out * Math.cos(angle) + hanging * d[0]),
      top - (down - hanging) + hanging * d[1],
      sz * (FLAT.z + out * Math.sin(angle) + hanging * d[2]),
    ];
  }
  // Waves that grow towards the hem and die away towards the corners, whose folds have a shape of their own.
  const wave = (along: number, end: number, arc: number): number => {
    const k = Math.round((2 * end) / WAVE.length), fade = Math.min(1, (end - Math.abs(along)) / 0.1);
    return WAVE.depth * Math.max(0, arc / HANG) * fade * (1 - Math.cos((Math.PI * k * (along + end)) / end));
  };
  const [outX, downX] = over(a), [outZ, downZ] = over(b);
  const x = a > 0 ? sx * (FLAT.x + outX + wave(v, FLAT.z, a)) : u;
  const z = b > 0 ? sz * (FLAT.z + outZ + (v > 0 ? 0 : wave(u, FLAT.x, b))) : v;
  return [x, top - downX - downZ, z];
}

export const table: SceneDef = {
  id: 'table',
  title: 'The laid table',
  category: 'soft',
  caption: 'Dinner is laid, and somebody pulls the cloth away. Pull fast, and friction has no time to take the dishes along. Pull slowly, and it has.',
  hint: 'Space pulls the cloth, and once it is gone lets the chandelier down on what is left. At a speed of 1 everything comes along. Or take the rod in the hem and try your own hand.',
  keys: [' '],
  options: [SPEED, GUESTS],
  build(options) {
    const speed = read(options, SPEED), guests = read(options, GUESTS);
    const b = new SceneBuilder();
    floor(b, [0.8, 0.75, 0.68], 0.8);
    const wood = paint(b, 'umber', { roughness: 0.55, pattern: 1 });
    const linen = paint(b, [0.17, 0.33, 0.5], { roughness: 0.9 });
    const w = tableware(b);

    const { x, z } = FLAT;
    const stand = b.compound([
      { shape: { type: 'box', half: [x + EDGE, THICK, z + EDGE] }, visible: false },
      { shape: { type: 'box', half: [x - 0.07, 0.04, z - 0.07] }, pos: [0, -THICK - 0.04, 0] },
      ...[-1, 1].flatMap((sx) => [-1, 1].map((sz): Part => ({
        shape: { type: 'capsule', radius: 0.027, halfLength: (TABLE - 2 * THICK) / 2 - 0.027 }, pos: [sx * (x - 0.1), -THICK - (TABLE - 2 * THICK) / 2, sz * (z - 0.1)],
      }))),
    ], { at: [0, TABLE - THICK, 0], motion: 'static', friction: 0.7, material: wood });
    // Drawn a little smaller than it is, because the linen is drawn flat between its threads and would let the edge through.
    b.visual(stand, { type: 'box', half: [x + EDGE - 0.003, THICK - 0.002, z + EDGE - 0.003] }, { material: wood });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (const [y, r] of [[0.1, 0.034], [0.16, 0.031], [0.5, 0.036]] as const) {
      b.visual(stand, { type: 'sphere', radius: r }, { pos: [sx * (x - 0.1), y - TABLE + THICK, sz * (z - 0.1)], material: wood });
    }

    // At the back the linen ends before the edge, as everybody who knows the trick will have it: what hangs there would have to climb the table first.
    const nx = 2 * Math.round((x + HANG) / STEP) + 1, back = Math.floor(z / STEP), ny = back + Math.round((z + HANG) / STEP) + 1;
    const cloth = b.cloth({
      origin: [(-(nx - 1) / 2) * STEP, 0, -back * STEP], u: [STEP, 0, 0], v: [0, 0, STEP], nx, ny,
      mass: 0.24 * nx * ny * STEP * STEP, radius: LINEN,
      stretch: 1500, shear: 60, ...clothBending(3e-4, STEP), bendDamping: 0.02, damping: 0.02, solid: true, self: true, air: true, tear: 60, friction: 0.07, material: linen,
      drape: (flat) => draped(flat[0], flat[2]),
    });

    // Linen hardly stretches along its threads. Tied over a few steps each, they tell the far end of the cloth at once that somebody pulls.
    for (const [reach, rows, columns] of [[5, 1, 1], [15, 3, 2]] as const) {
      for (let j = ny - 1; j >= reach; j -= rows) {
        for (let i = 0; i < nx; i += columns) {
          const from = cloth.at(i, j), to = cloth.at(i, j - reach);
          b.rope(from, b.position(from), to, b.position(to), { rest: reach * STEP * 1.004, breakForce: 200 });
        }
      }
    }

    // The rod in the hem. Hands hold it while they pull, so it goes as fast as they do, and drops when they let go.
    const front = Array.from({ length: nx }, (_, i) => cloth.at(i, ny - 1)).filter((_, i) => Math.abs((i - (nx - 1) / 2) * STEP) < x + 1e-6);
    const at = b.position(front[0]!);
    const rod = b.capsule(0.009, x + 0.03, {
      at: [0, at[1], at[2]], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], mass: 1.2, friction: 0.4, family: cloth.family, material: w.brass,
    });
    for (const v of front) b.ball(rod, v, b.position(v));

    const top = TABLE + 2 * LINEN;
    const seats: [number, number][] = [[-0.42, 1], [0.42, -1], [0.42, 1], [-0.42, -1]];
    for (const [px, side] of seats.slice(0, Math.min(4, guests))) {
      const place = (dx: number, dz: number, y = 0): Vec3 => [px + side * dx, top + y, side * (z - dz)];
      const dish = plate(b, w, place(0, 0.165));
      napkin(b, w, b.worldPoint(dish, [0, glaze.plate, 0]), side);
      cutlery(b, w, place(0.17, 0.165), side, 'knife');
      cutlery(b, w, place(-0.17, 0.165), side, 'fork');
      glass(b, w, place(0.13, 0.32));
    }
    for (const side of [-1, 1].slice(0, Math.max(0, guests - 4))) {
      plate(b, w, [side * (x - 0.14), top, 0]);
      glass(b, w, [side * (x - 0.31), top, side * 0.1]);
    }
    basket(b, w, [-0.04, top, 0.02]);
    bottle(b, w, [0.27, top, 0.03]);
    candlestick(b, w, [-0.37, top, 0.02], 0.2);
    candlestick(b, w, [0.5, top, -0.03], 0.15);
    loaf(b, w, [0.0, top, -0.25]);

    const lamp = chandelier(b, w, [0.05, 1.68, 0]);

    const m = b.memory({ last: 0, pulling: false, pulled: false, way: 0, down: false, sunk: 0, fall: 0 });
    const act = onAction((rt: SceneRuntime) => {
      if (rt.tick < 1) return;
      if (!m.pulled) m.pulling = m.pulled = true;
      else m.down = !m.down;
    });
    b.script((rt) => {
      const h = Math.max(1e-4, rt.time - m.last);
      m.last = rt.time;
      act(rt);
      if (m.pulling) {
        const start = Math.min(1, (m.way + 0.5 * speed * h) / (speed * JERK) + 0.15), stop = Math.min(1, (REACH - m.way) / BRAKE);
        const v = Math.min(speed * start, Math.max(1.2, speed * stop));
        m.way += v * h;
        rt.setBodyVelocity(rod, [0, 0, v], [0, 0, 0]);
        m.pulling = m.way < REACH;
      }
      lamp.move(rt, m, h);
    });

    b.params({ substeps: 2, iterations: 8, contactSlop: 0.0005 });
    b.camera({ target: [0.05, 0.92, 0.1], distance: 3.05, yaw: 0.42, pitch: 0.27 });
    return b.build();
  },
};
