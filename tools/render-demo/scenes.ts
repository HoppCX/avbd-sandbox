// Scenes for the renderer demo.

import { BF } from '../../src/gpu/layout.ts';
import type { CameraDesc, MaterialDesc, Quat, Vec3 } from '../../src/scene/types.ts';
import { SyntheticWorld, axisAngle, hex, random } from './synthetic.ts';

export interface DemoScene { world: SyntheticWorld; camera: CameraDesc; animate?: (time: number) => void }

/** A closed, slightly squashed ball of particles, as a soft body's skin would be. */
function blob(w: SyntheticWorld, material: number, centre: Vec3, radius: number): void {
  const around = 28, rows = 14, triangles: number[] = [];
  const put = (e: number, a: number): number => {
    const bulge = 1 + 0.07 * Math.sin(3 * a) * Math.cos(e) + 0.05 * Math.sin(5 * e);
    const y = Math.max(-0.72, Math.sin(e) * 0.86 * bulge) * radius;
    return w.body([centre[0] + radius * bulge * Math.cos(e) * Math.cos(a), centre[1] + y, centre[2] + radius * bulge * Math.cos(e) * Math.sin(a)], undefined, BF.DYNAMIC | BF.PARTICLE);
  };
  const south = put(-Math.PI / 2, 0), first = south + 1;
  for (let r = 1; r < rows; r++) for (let i = 0; i < around; i++) put(-Math.PI / 2 + (r / rows) * Math.PI, (i / around) * 2 * Math.PI);
  const north = put(Math.PI / 2, 0);
  const at = (r: number, i: number): number => first + (r - 1) * around + (i % around);
  for (let i = 0; i < around; i++) {
    triangles.push(south, at(1, i), at(1, i + 1), north, at(rows - 1, i + 1), at(rows - 1, i));
    for (let r = 1; r < rows - 1; r++) triangles.push(at(r, i), at(r + 1, i), at(r, i + 1), at(r, i + 1), at(r + 1, i), at(r + 1, i + 1));
  }
  w.sheets.push({ triangles, material, doubleSided: false });
}

const waves = (t: number) => (u: number, v: number): Vec3 => {
  const z = -0.6 + Math.sin(u * 5.5 + t * 1.7) * 0.22 * (0.25 + v) + Math.sin(u * 11 + v * 4 - t * 2.3) * 0.05 * v;
  return [2.6 + u * 2.6 + Math.sin(v * 3 + t) * 0.05 * v, 3.35 - v * 2.35 + 0.1 * Math.sin(Math.PI * u) * -1.5 * (1 - v), z];
};

/** One of everything, arranged like a still life. */
export function studio(): DemoScene {
  const w = new SyntheticWorld();
  const rnd = random(11);
  const clay = ['#b5533c', '#c06a4a', '#a4482f'].map((c) => w.material({ color: hex(c), roughness: 0.85, pattern: 2 }));
  const concrete = w.material({ color: hex('#a9a59c'), roughness: 0.9, pattern: 3 });
  const oak = w.material({ color: hex('#c99a62'), roughness: 0.6, pattern: 1 });
  const walnut = w.material({ color: hex('#8a5a3b'), roughness: 0.55, pattern: 1 });
  const teal = w.material({ color: hex('#2f7f86'), roughness: 0.45 });
  const ochre = w.material({ color: hex('#dba33c'), roughness: 0.5 });
  const ink = w.material({ color: hex('#2c3654'), roughness: 0.35 });
  const chalk = w.material({ color: hex('#ece7dc'), roughness: 0.8 });
  const brass = w.material({ color: hex('#d9a95b'), roughness: 0.28, metalness: 1 });
  const steel = w.material({ color: hex('#c3c7cc'), roughness: 0.32, metalness: 1 });
  const rose = w.material({ color: hex('#c9606b'), roughness: 0.75, pattern: 4 });
  const stripes = w.material({ color: hex('#cc4b34'), roughness: 0.45, pattern: 5 });
  const checker = w.material({ color: hex('#5f7fae'), roughness: 0.5, pattern: 4 });
  const hemp = w.material({ color: hex('#b69a6b'), roughness: 0.95 });
  const lamp = w.material({ color: hex('#ffb562'), roughness: 0.5, emissive: 5 });

  // Brick wall, running bond, broken off to one side.
  const half: Vec3 = [0.2, 0.1, 0.1];
  const rows: number[][] = [];
  for (let row = 0; row < 14; row++) {
    const line: number[] = [];
    const keep = 12 - Math.max(0, row - 4) * 0.75;
    for (let i = 0; i < keep; i++) {
      const x = -5.1 + i * 0.404 + (row % 2) * 0.202;
      const jitter = row > 8 ? 0.02 : 0.004;
      line.push(w.box(half, clay[Math.floor(rnd() * 3)]!, [x, 0.1 + row * 0.2005, -1.2 + (rnd() - 0.5) * jitter], axisAngle([0, 1, 0], (rnd() - 0.5) * jitter * 4)));
    }
    rows.push(line);
  }
  rows.slice(1).forEach((line, r) => line.forEach((b, i) => {
    const below = rows[r]![Math.min(i, rows[r]!.length - 1)]!;
    const force = (13 - r) * 9.81;
    w.contacts.push({ a: below, b, n: [0, 1, 0], points: [-0.1, 0.1].flatMap((x) => [-0.09, 0.09].map((z) => ({ rA: [x, 0.1, z] as Vec3, force: force * 0.25 }))) });
  }));
  for (let i = 0; i < 16; i++) {
    const a = rnd() * 6.28, r = Math.sqrt(rnd()) * 1.5;
    w.box(half, clay[i % 3]!, [-0.1 + Math.cos(a) * r * 0.8, 0.1, -0.7 + Math.sin(a) * r], axisAngle([0, 1, 0], rnd() * 3));
  }
  w.box(half, clay[0]!, [0.15, 0.285, -0.55], axisAngle([0.2, 0.3, 1], 0.5));

  // Plinth with spheres and a tower of planks.
  w.box([0.9, 0.35, 0.6], concrete, [0.6, 0.35, 1.3], axisAngle([0, 1, 0], 0.25), 0);
  w.add({ type: 'sphere', radius: 0.42 }, ink, [0.35, 1.12, 1.35]);
  w.add({ type: 'sphere', radius: 0.2 }, brass, [1.02, 0.9, 1.5]);
  w.add({ type: 'sphere', radius: 0.13 }, chalk, [0.92, 0.83, 1.05]);
  for (let layer = 0; layer < 9; layer++) {
    for (let k = -1; k <= 1; k++) {
      const turn = layer % 2 === 0;
      w.box([0.5, 0.075, 0.16], layer % 3 === 1 ? walnut : oak, [-2.6 + (turn ? 0 : k * 0.335), 0.075 + layer * 0.1505, 1.15 + (turn ? k * 0.335 : 0)], axisAngle([0, 1, 0], turn ? 0 : Math.PI / 2));
    }
  }
  w.add({ type: 'cylinder', radius: 0.28, halfLength: 0.32 }, teal, [-0.95, 0.32, 1.9]);
  w.add({ type: 'cylinder', radius: 0.34, halfLength: 0.1 }, stripes, [-1.35, 0.34, 2.75], axisAngle([1, 0, 0.25], Math.PI / 2));
  w.add({ type: 'sphere', radius: 0.3 }, stripes, [2.05, 0.3, 2.05], axisAngle([1, 0.3, 0.6], 1.1));
  w.box([0.26, 0.26, 0.26], checker, [1.95, 0.26, 0.95], axisAngle([0, 1, 0], 0.6));
  w.add({ type: 'capsule', radius: 0.16, halfLength: 0.32 }, ochre, [-0.25, 0.16, 2.6], [0.6533, 0.2706, 0.2706, 0.6533]);
  w.add({ type: 'capsule', radius: 0.12, halfLength: 0.24 }, teal, [0.55, 0.12, 2.75], [0.7071, 0, 0, 0.7071]);
  w.add({ type: 'sphere', radius: 0.11 }, lamp, [-3.75, 0.11, 0.5]);
  for (let i = 0; i < 5; i++) w.box([0.13, 0.13, 0.13], [ochre, teal, chalk, ink, ochre][i]!, [-4.3 + (i % 3) * 0.29 + Math.floor(i / 3) * 0.14, 0.13 + Math.floor(i / 3) * 0.262, 1.5], axisAngle([0, 1, 0], 0.1 * i));

  // Gallows: posts, beam, a chain of rings with a ball, a coil spring with a weight.
  const post = (x: number, z: number, top: number): number => w.box([0.07, top / 2, 0.07], walnut, [x, top / 2, z], [0, 0, 0, 1], 0);
  post(2.5, -0.6, 3.5); post(5.3, -0.6, 3.5);
  const beam = w.box([1.55, 0.06, 0.06], walnut, [3.9, 3.5, -0.6], [0, 0, 0, 1], 0);
  post(3.2, 1.6, 2.7); post(5.6, 1.6, 2.7);
  const bar = w.box([1.3, 0.06, 0.06], walnut, [4.4, 2.7, 1.6], [0, 0, 0, 1], 0);
  let y = 2.56, previous = bar;
  for (let i = 0; i < 9; i++) {
    const ring = w.add({ type: 'torus', radius: 0.085, tube: 0.022 }, i % 2 ? brass : steel, [3.75, y, 1.6], i % 2 ? [0.7071, 0, 0, 0.7071] : axisAngle([0, 0, 1], Math.PI / 2));
    w.joints.push({ a: previous, b: ring, rA: previous === bar ? [-0.65, -0.06, 0] : [0, 0, 0], rB: [0, 0, 0], peak: 1 - i / 9, hinge: false });
    previous = ring; y -= 0.126;
  }
  w.add({ type: 'sphere', radius: 0.24 }, ink, [3.75, y - 0.2, 1.6]);
  const hook = w.body([4.6, 2.64, 1.6], [0, 0, 0, 1], 0);
  const weight = w.add({ type: 'cylinder', radius: 0.17, halfLength: 0.17 }, steel, [4.6, 1.25, 1.6]);
  w.spring(hook, weight, 0.018, steel, 'spring', 1.0);
  w.springs[0]!.rB = [0, 0.17, 0];
  // Rope slung from the beam to the ground.
  const rope: number[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    rope.push(w.body([5.25 + 0.35 * Math.sin(t * 2), Math.max(0.03, 2.62 - t * 2.62 - Math.sin(t * Math.PI) * 0.35), 1.6 + t * 1.1], undefined, BF.DYNAMIC | BF.PARTICLE));
  }
  for (let i = 0; i < 24; i++) w.spring(rope[i]!, rope[i + 1]!, 0.028, hemp);

  blob(w, w.material({ color: hex('#7fb59a'), roughness: 0.35 }), [2.75, 0.3, 2.5], 0.42);

  const cloth = w.sheet(40, 36, rose, waves(0));
  void beam;
  const animate = (time: number): void => {
    const place = waves(time);
    for (let j = 0; j <= 36; j++) for (let i = 0; i <= 40; i++) w.positions[cloth + j * 41 + i] = place(i / 40, j / 36);
  };
  w.positions.forEach((p, i) => {
    w.infos[i] = [Math.max(0, p[0] + 4) * 1.2, Math.max(0, 12 - p[1] * 4), i % 9, 10 ** (-5 + (3.5 * (p[1] % 1)))];
  });
  return { world: w, camera: { target: [0.35, 1.3, 0], distance: 11.4, yaw: 0.26, pitch: 0.3, fov: 0.72 }, animate };
}

/** Four hangings: silk, striped cotton, canvas, and cotton that has been cut and torn. */
export function fabrics(): DemoScene {
  const w = new SyntheticWorld();
  const cloths = [
    w.material({ color: hex('#2f6f68'), roughness: 0.2 }), w.material({ color: hex('#8c2f2c'), roughness: 0.7, pattern: 5 }),
    w.material({ color: hex('#d8c9a8'), roughness: 0.95 }), w.material({ color: hex('#c98a2b'), roughness: 0.6, sheer: 0.7 }),
  ];
  const nu = 22, nv = 26, width = 1.7, height = 2;
  cloths.forEach((m, k) => {
    // The last one parts along a slanting cut, and a corner hangs down from a tear.
    const lower = (i: number, j: number): boolean => k === 3 && i < 15 && j < 12 + 0.45 * i;
    const cut = (a: [number, number], b: [number, number]): boolean => lower(...a) !== lower(...b) || (k === 3 && Math.min(a[0], b[0]) === 15 && Math.max(a[0], b[0]) === 16 && Math.min(a[1], b[1]) > 18);
    w.sheet(nu, nv, m, (u, v) => {
      const x = (k - 1.5) * 1.65 + (u - 0.5) * 1.3, fold = 0.11 * Math.sin(u * 17 + k) * (0.6 + 0.4 * Math.sin(v * 2.4 + 2 * u)) + 0.02 * Math.sin(9 * v + 11 * u);
      const drop = lower(Math.round(u * nu), Math.round(v * nv)) ? 1 - u / 0.68 : 0;
      return [x - 0.12 * drop, 0.12 + v * height - 0.3 * drop ** 2, fold + 0.35 * drop * (1.2 - v)];
    });
    w.weave(nu, [width, height], cut);
    w.add({ type: 'cylinder', radius: 0.02, halfLength: 0.72 }, w.material({ color: hex('#8a6a2f'), roughness: 0.3, metalness: 0.9 }), [(k - 1.5) * 1.65, 2.14, 0], axisAngle([0, 0, 1], Math.PI / 2), 0);
  });
  return { world: w, camera: { target: [0, 1.1, 0], distance: 6.4, yaw: 0.3, pitch: 0.12, fov: 0.72 } };
}

/** A pyramid-like pile of boxes for the culling path. */
export function pile(count: number): DemoScene {
  const w = new SyntheticWorld();
  const rnd = random(5);
  const colors = ['#b5533c', '#dba33c', '#2f7f86', '#ece7dc', '#2c3654', '#c99a62'].map((c) => w.material({ color: hex(c), roughness: 0.7 }));
  const side = Math.ceil((count * 3) ** (1 / 3));
  let made = 0;
  for (let layer = 0; made < count; layer++) {
    const n = Math.max(1, side - layer);
    for (let i = 0; i < n * n && made < count; i++, made++) {
      const x = (i % n) - (n - 1) / 2, z = Math.floor(i / n) - (n - 1) / 2;
      const q: Quat = axisAngle([0, 1, 0], (rnd() - 0.5) * 0.12);
      w.box([0.48, 0.48, 0.48], colors[Math.floor(rnd() * colors.length)]!, [x, 0.48 + layer * 0.962, z], q);
    }
  }
  return { world: w, camera: { target: [0, side * 0.28, 0], distance: side * 2.1, yaw: 0.6, pitch: 0.42, fov: 0.72 } };
}

/** Bare essentials for judging shadows: a tall thin slab, a box and a ball on an empty floor. */
export function shadows(): DemoScene {
  const w = new SyntheticWorld();
  const white = w.material({ color: hex('#e9e4d8'), roughness: 0.8 });
  const red = w.material({ color: hex('#c24f38'), roughness: 0.6 });
  w.box([0.08, 2, 0.5], white, [-1, 2, 0]);
  w.box([0.4, 0.4, 0.4], red, [0.6, 0.4, 0.6], axisAngle([0, 1, 0], 0.5));
  w.add({ type: 'sphere', radius: 0.35 }, white, [1.6, 0.35, -0.3]);
  w.add({ type: 'sphere', radius: 0.12 }, red, [0.2, 1.7, 1.2]);
  return { world: w, camera: { target: [0, 0.8, 0], distance: 7, yaw: 0.35, pitch: 0.35, fov: 0.72 } };
}

/** Things in motion among things at rest, for judging what lags behind: a tumbling box, a rolling ball, a swinging slab, a turning fan. */
export function motion(): DemoScene {
  const w = new SyntheticWorld();
  const white = w.material({ color: hex('#e9e4d8'), roughness: 0.8 }), red = w.material({ color: hex('#c24f38'), roughness: 0.6 });
  const teal = w.material({ color: hex('#2f7f86'), roughness: 0.45 }), ochre = w.material({ color: hex('#dba33c'), roughness: 0.5 });
  for (let i = 0; i < 4; i++) w.box([0.12, 0.8, 0.12], white, [-1.8 + i * 1.2, 0.8, -1.2], undefined, 0);
  w.box([2.2, 0.08, 0.2], white, [0, 1.68, -1.2], undefined, 0);
  const box = w.box([0.25, 0.25, 0.25], red, [0, 0, 0]);
  const ball = w.add({ type: 'sphere', radius: 0.3 }, ochre, [0, 0, 0]);
  const slab = w.box([0.5, 0.35, 0.04], teal, [0, 0, 0]);
  const fan = w.box([0.7, 0.03, 0.1], red, [0, 0, 0]);
  const animate = (time: number): void => {
    const set = (body: number, pos: Vec3, rot: Quat): void => { w.positions[body] = pos; w.rotations[body] = rot; };
    const a = time * 2.4;
    set(box, [1.5 * Math.cos(a), 0.75, 0.6 + 1.1 * Math.sin(a)], axisAngle([0.3, 1, 0.5], time * 5));
    set(ball, [1.4 * Math.sin(time * 1.9), 0.3, 1.9], axisAngle([0, 0, -1], (1.4 * Math.sin(time * 1.9)) / 0.3));
    const swing = 0.9 * Math.sin(time * 3.1);
    set(slab, [1.2 * Math.sin(swing), 1.6 - 1.2 * Math.cos(swing), -0.8], axisAngle([0, 0, 1], swing));
    set(fan, [-1.7, 1.1, 0.9], axisAngle([0, 1, 0], time * 7));
  };
  animate(0);
  return { world: w, camera: { target: [0, 0.6, 0.2], distance: 6.2, yaw: 0.35, pitch: 0.42, fov: 0.72 }, animate };
}

/** A cut gem standing on its point, up to 32 corners: a girdle, a ring of crown facets and a table. */
function gem(sides: number, r: number): Vec3[] {
  const ring = (n: number, radius: number, y: number, turn: number): Vec3[] =>
    Array.from({ length: n }, (_, i) => { const a = ((i + turn) / n) * 2 * Math.PI; return [radius * Math.cos(a), y, radius * Math.sin(a)]; });
  return [...ring(sides, r, 0, 0), ...ring(sides, 0.6 * r, 0.32 * r, 0.5), [0, -0.8 * r, 0]];
}

/** Broken stone: points on a squashed ball, some of them cut off by a plane. */
function rubble(rnd: () => number, half: Vec3, corners: number): Vec3[] {
  return Array.from({ length: corners }, (): Vec3 => {
    const y = 2 * rnd() - 1, a = 2 * Math.PI * rnd(), r = Math.sqrt(1 - y * y), k = 0.85 + 0.15 * rnd();
    return [half[0] * k * r * Math.cos(a), half[1] * Math.max(-0.7, Math.min(0.75, y)), half[2] * k * r * Math.sin(a)];
  });
}

/** Hulls and thin cylinders: gems, a heap of rubble, an arch of voussoirs, coins, and solids in every pattern. */
export function stones(): DemoScene {
  const w = new SyntheticWorld(), rnd = random(23);
  const stone = ['#a9a59c', '#b8ad99', '#8f8f8c'].map((c) => w.material({ color: hex(c), roughness: 0.9, pattern: 3 }));
  const sand = w.material({ color: hex('#cbb48c'), roughness: 0.9, pattern: 3 });
  const glass = ['#8e2f45', '#2f7f86', '#37508c', '#dba33c'].map((c) => w.material({ color: hex(c), roughness: 0.16 }));
  const coin = [['#d9a95b', 0.3], ['#c3c7cc', 0.32], ['#b87350', 0.35]].map(([c, r]) => w.material({ color: hex(c as string), roughness: r as number, metalness: 1 }));
  const kinds = [{ color: hex('#c99a62'), roughness: 0.6, pattern: 1 }, { color: hex('#b5533c'), roughness: 0.85, pattern: 2 }, { color: hex('#5f7fae'), roughness: 0.5, pattern: 4 },
    { color: hex('#cc4b34'), roughness: 0.45, pattern: 5 }, { color: hex('#ece7dc'), roughness: 0.8 }].map((m) => w.material(m as MaterialDesc));

  // A semicircle of nine voussoirs on two blocks.
  const inner = 0.75, outer = 1.15, n = 9;
  for (let i = 0; i < n; i++) {
    const at = (k: number, r: number): Vec3 => { const a = ((i + k) / n) * Math.PI; return [r * Math.cos(a), r * Math.sin(a), 0]; };
    const front = [at(0.004, inner), at(0.004, outer), at(0.996, outer), at(0.996, inner)];
    w.hull(front.flatMap((p): Vec3[] => [[p[0], p[1], -0.2], [p[0], p[1], 0.2]]), sand, [-1.5, 0.5, -0.9]);
  }
  for (const x of [-1.5 - 0.95, -1.5 + 0.95]) w.box([0.26, 0.25, 0.26], stone[0]!, [x, 0.25, -0.9]);

  for (let i = 0; i < 60; i++) {
    const a = rnd() * 6.28, r = Math.sqrt(rnd()) * 1.1, size = 0.08 + 0.17 * rnd() * rnd(), high = Math.max(0, 0.65 - r * 0.62) * rnd();
    w.hull(rubble(rnd, [size * 1.3, size * 0.8, size], 7 + Math.floor(rnd() * 16)), stone[i % 3]!, [1.35 + r * Math.cos(a), size * 0.6 + high, -0.7 + r * Math.sin(a)], axisAngle([rnd() - 0.5, rnd(), rnd() - 0.5], rnd() * 6));
  }
  // Gems lie on a facet of their pavilion, or on the table.
  const lean = Math.atan2(1, 0.8);
  glass.forEach((m, i) => {
    const r = 0.2 - 0.02 * i, sides = [8, 12, 6, 15][i]!, flank = 0.8 * Math.cos(Math.PI / sides) / Math.hypot(0.8, Math.cos(Math.PI / sides));
    const down = i === 2 ? axisAngle([1, 0, 0], Math.PI) : axisAngle([0, 0, 1], Math.PI / 2 - lean);
    w.hull(gem(sides, r), m, [-0.55 + i * 0.5, i === 2 ? 0.32 * r : flank * r, 1.35 + 0.12 * (i % 2)], down);
  });
  for (let k = 0; k < 3; k++) for (let i = 0; i < 7 - 2 * k; i++) w.add({ type: 'cylinder', radius: 0.14, halfLength: 0.014 }, coin[k]!, [-2.1 + k * 0.33 + (rnd() - 0.5) * 0.02, 0.014 + i * 0.0282, 1 + (rnd() - 0.5) * 0.02], axisAngle([0, 1, 0], rnd() * 6));
  w.add({ type: 'cylinder', radius: 0.14, halfLength: 0.014 }, coin[0]!, [-1.55, 0.14, 1.5], axisAngle([1, 0, 0.35], Math.PI / 2));
  w.add({ type: 'cylinder', radius: 0.14, halfLength: 0.014 }, coin[1]!, [-1.95, 0.079, 1.42], axisAngle([0.3, 0, 1], 0.5));
  // Prisms and wedges, tumbling.
  const turning = kinds.map((m, i) => {
    const sides = 3 + i;
    const prism = Array.from({ length: 2 * sides }, (_, k): Vec3 => { const a = (k / sides) * 2 * Math.PI; return [0.19 * Math.cos(a), k < sides ? -0.24 : 0.24 - 0.1 * Math.cos(a), 0.19 * Math.sin(a)]; });
    return w.hull(prism, m, [-0.35 + i * 0.62, 0.34, 0.55], axisAngle([1, 0.4, 0.3], 0.4 + i));
  });
  const animate = (time: number): void => turning.forEach((b, i) => { w.rotations[b] = axisAngle([1, 0.4 + i * 0.2, 0.3], 0.4 + i + 2 * time); });
  return { world: w, camera: { target: [0, 0.42, 0.1], distance: 5.4, yaw: 0.12, pitch: 0.42, fov: 0.72 }, animate };
}
