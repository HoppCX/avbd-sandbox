// The course of the rover: two straights and two bends, driven clockwise. Its slopes are long boxes that run into each other and into the floor, so a
// wheel only ever meets the outside of them and never an edge that stands up.

import type { SceneBuilder } from '../builder.ts';
import type { Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { createRng } from '../../math/rng.ts';
import { paint, paints } from './common.ts';

/** The straights run along z at x = 0, away from the start, and at x = 2 BEND, back again. The bends are half circles round (BEND, FAR) and (BEND, NEAR). */
export const BEND = 9;
export const FAR = -22;
export const NEAR = 30;
/** How far the logs stand out of the ground. */
const LOG = 0.09;
/** Half the width of the way over ramps and planks. */
const HALF = 1.35;

/** Middle of the hanging bridge, half its span, its height above the ground and how far it sags. */
export const BRIDGE = { z: 17, half: 4, deck: 1, sag: 0.45 };
/** Where the jump starts to rise, its lengths and heights in the direction of travel (+z). */
export const JUMP = { z: -15, rise: 3.2, table: 3.2, fall: 4, lip: 0.95, top: 0.5 };
/** Pivot of the seesaw, half its length. */
export const SEESAW = { z: 12, half: 3.4, height: 0.5 };

export function course(b: SceneBuilder): { plank: number; bridge: number[] } {
  const rng = createRng(41);
  const earth = paint(b, 'sienna', { roughness: 0.95, pattern: 3 });
  const stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
  const pale = paint(b, 'bone', { roughness: 0.8 });
  const boards = paints(b, ['ochre', 'sienna'], { roughness: 0.8, pattern: 1 });
  const dark = paint(b, 'umber', { roughness: 0.85, pattern: 1 });
  const water = paint(b, 'cerulean', { roughness: 0.2 });
  const flags = paints(b, ['vermilion', 'prussian'], { roughness: 0.8 });
  const rope = paint(b, 'bone', { roughness: 0.9 });
  const other = 2 * BEND;

  const solid = (half: Vec3, at: Vec3, material: number, rot = quat.identity()): number =>
    b.box(half, { at, rot, motion: 'static', friction: 0.9, material });
  /** A slab whose upper face climbs from (z0, y0) to (z1, y1). */
  const slope = (x: number, z0: number, y0: number, z1: number, y1: number, material: number, half = HALF, thick = 0.16): void => {
    const angle = Math.atan2(y1 - y0, Math.abs(z1 - z0)), way = Math.sign(z1 - z0), length = Math.hypot(z1 - z0, y1 - y0) / 2;
    const rot = quat.fromAxisAngle([1, 0, 0], -way * angle);
    solid([half, thick, length], v3.sub([x, (y0 + y1) / 2, (z0 + z1) / 2], quat.rotate(rot, [0, thick, 0])), material, rot);
  };
  const line = (body: number, p: Vec3, q: Vec3, radius: number, material: number): void =>
    b.visual(body, { type: 'cylinder', radius, halfLength: v3.distance(p, q) / 2 }, { pos: v3.lerp(p, q, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(v3.sub(q, p))), material });
  const scenery = b.anchorBody();
  const flat = (half: Vec3, pos: Vec3, material: number, rot = quat.identity()): void => b.visual(scenery, { type: 'box', half }, { pos, rot, material });

  // A stripe across the way under the start.
  for (let i = 0; i < 12; i++) for (let k = 0; k < 2; k++) {
    if ((i + k) % 2 === 0) flat([0.15, 0.004, 0.15], [-1.65 + 0.3 * i, 0.003, -2.2 - 0.3 * k], pale);
  }

  // Bumps: logs across the way, then the round backs of stones that lift one side after the other. Nothing with an edge.
  for (let i = 0; i < 6; i++) {
    b.capsule(0.24, HALF, { at: [0, LOG - 0.24, -6 - i * 1.05], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), motion: 'static', friction: 0.9, material: boards[i & 1]! });
  }
  for (let i = 0; i < 9; i++) {
    const side = i % 2 === 0 ? -1 : 1, height = rng.range(0.1, 0.17), radius = rng.range(0.9, 1.3);
    b.sphere(radius, { at: [side * rng.range(0.75, 0.95), height - radius, -13.6 - i * 0.68], motion: 'static', friction: 0.9, material: stone });
  }

  // The far bend is banked. Neighbouring slabs lie in planes that meet in a hollow edge, on which nothing catches.
  const slabs = 16, bank = 0.24, inner = BEND - 1.8, outer = BEND + 3, middle = (inner + outer) / 2, thickness = 0.12;
  const half: Vec3 = [(outer - inner) / 2 / Math.cos(bank), thickness, outer * Math.tan(Math.PI / slabs / 2) + 0.02];
  for (let i = 0; i < slabs; i++) {
    const phi = Math.PI - ((i + 0.5) * Math.PI) / slabs;
    const place = (r: number, y: number): Vec3 => [BEND + Math.cos(phi) * r, y, FAR - Math.sin(phi) * r];
    const rot = quat.mul(quat.fromAxisAngle([0, 1, 0], phi), quat.fromAxisAngle([0, 0, 1], bank));
    const top = place(middle, Math.tan(bank) * (middle - inner));
    solid(half, v3.sub(top, quat.rotate(rot, [0, thickness, 0])), boards[i & 1]!, rot);
    for (const r of [outer - 0.25, middle + 0.3]) line(scenery, place(r, 0), place(r, (r - inner) * Math.tan(bank) - 0.12), 0.06, dark);
    if (i > 0 && i < slabs - 1) continue;
    // At both ends a slab that rises from the floor to the edge of the first one, from the inside to the outside ever steeper.
    const way = i === 0 ? 1 : -1, corner = (x: number): Vec3 => v3.add(top, quat.rotate(rot, [x, 0, -way * half[2]]));
    const low = corner(-half[0]), high = corner(half[0]), run = 7;
    const down = v3.sub([high[0], 0, high[2] + run], high), across = v3.scale(v3.normalize(v3.sub(high, low)), -way);
    const normal = v3.normalize(v3.cross(down, across)), along = v3.cross(across, normal);
    solid([half[0], thickness, run / 2], v3.addScaled(v3.addScaled(v3.lerp(low, high, 0.5), along, run / 2), normal, -thickness), earth, quat.fromBasis(across, normal, along));
  }

  // The jump, on the way back: a ramp, a table a little lower and a long way down.
  const jump = { a: JUMP.z, b: JUMP.z + JUMP.rise, c: JUMP.z + JUMP.rise + JUMP.table, d: JUMP.z + JUMP.rise + JUMP.table + JUMP.fall };
  slope(other, jump.a, 0, jump.b, JUMP.lip, boards[0]!);
  solid([HALF - 0.001, JUMP.top / 2, (JUMP.table + 0.6) / 2], [other, JUMP.top / 2, (jump.b + jump.c - 0.6) / 2], earth);
  slope(other, jump.d, 0, jump.c, JUMP.top, earth, HALF, 0.28);
  for (const s of [-1, 1]) line(scenery, [other + s * (HALF - 0.1), 0, jump.b - 0.12], [other + s * (HALF - 0.1), JUMP.lip - 0.1, jump.b - 0.12], 0.06, dark);

  // The seesaw rests on its near end, where it is a little heavier.
  const tilt = Math.asin(SEESAW.height / SEESAW.half) - 0.004;
  const lie = quat.fromAxisAngle([1, 0, 0], -tilt);
  const pivot: Vec3 = [other, SEESAW.height + 0.06, SEESAW.z];
  const plank = b.compound([
    { shape: { type: 'box', half: [HALF, 0.05, SEESAW.half] }, material: boards[0]!, density: 170 },
    ...[-1, 1].map((s) => ({ shape: { type: 'box' as const, half: [0.05, 0.08, SEESAW.half] as Vec3 }, pos: [s * (HALF - 0.05), 0.1, 0] as Vec3, material: dark, density: 170 })),
    { shape: { type: 'box', half: [HALF - 0.12, 0.012, 0.1] }, pos: [0, 0.05, -SEESAW.half + 0.3], material: dark, density: 5000 },
  ], { at: pivot, rot: lie, friction: 0.9 });
  const trestle = solid([0.09, 0.16, 0.09], [other - HALF - 0.2, 0.16, SEESAW.z], dark);
  solid([0.09, 0.16, 0.09], [other + HALF + 0.2, 0.16, SEESAW.z], dark);
  for (const s of [-1, 1]) {
    const x = other + s * (HALF + 0.2);
    for (const k of [-1, 1]) line(scenery, [x, 0, SEESAW.z + k * 0.5], [x, pivot[1] + 0.05, SEESAW.z], 0.06, dark);
  }
  line(scenery, [other - HALF - 0.32, pivot[1], pivot[2]], [other + HALF + 0.32, pivot[1], pivot[2]], 0.05, stone);
  b.hinge(trestle, plank, pivot, [1, 0, 0], { motor: { speed: 0, maxTorque: 90 }, collide: true });

  // A frame with clubs hanging in the way, on the last piece of the straight.
  const gate = NEAR - 7, beam = 2.9;
  const portal = solid([2.1, 0.09, 0.09], [other, beam + 0.09, gate], dark);
  for (const s of [-1, 1]) solid([0.09, beam / 2, 0.09], [other + s * 2, beam / 2, gate], dark);
  for (let i = 0; i < 7; i++) {
    const x = other + (i - 3) * 0.46, top: Vec3 = [x, beam - 0.02, gate];
    const club = b.compound([
      { shape: { type: 'capsule', radius: 0.03, halfLength: 0.55 }, pos: [0, 0.75, 0], material: pale, density: 300 },
      { shape: { type: 'capsule', radius: 0.1, halfLength: 0.26 }, material: flags[i & 1]!, density: 250 },
    ], { at: [x, beam - 1.42, gate], friction: 0.3 });
    b.ball(portal, club, top);
  }

  // Crates straight ahead where the near bend begins, for whoever cannot resist.
  const crates = paints(b, ['verdigris', 'bone', 'ochre'], { roughness: 0.7, pattern: 1 });
  const cube = 0.3;
  for (let row = 0; row < 4; row++) for (let i = 0; i < 7 - row; i++) {
    b.box([cube, cube, cube], { at: [other + (i - (6 - row) / 2) * (2 * cube + 0.02), cube + row * 2 * cube, NEAR + 9.5], density: 45, friction: 0.55, material: crates[(i + 2 * row) % 3]! });
  }

  // The bridge: two mounds of stone, a river, and planks that hang between them, joined edge to edge.
  const { z: mid, half: reach, deck, sag } = BRIDGE;
  const banks = [-1, 1].map((s) => solid([HALF + 0.15, deck / 2, 0.7], [0, deck / 2, mid + s * (reach + 0.7)], stone));
  for (const s of [-1, 1]) slope(0, mid + s * (reach + 1.4 + 4.4), 0, mid + s * (reach + 1.38), deck, stone, HALF + 0.15, 0.56);
  const river: Vec3[] = [[-17, 0, 3], [-11, 0, 0.4], [-4, 0, 0], [2.5, 0, 0.2], [7, 0, 2], [9.5, 0, 5.5]];
  const wide = reach - 1.6, wet = 0.012, level = 0.006;
  river.forEach((p, i) => {
    const q = river[i + 1];
    b.visual(scenery, { type: 'cylinder', radius: wide, halfLength: wet }, { pos: [p[0], level, mid + p[2]], material: water });
    if (!q) return;
    const way = v3.sub(q, p);
    flat([v3.length(way) / 2, wet, wide], [(p[0] + q[0]) / 2, level, mid + (p[2] + q[2]) / 2], water, quat.fromAxisAngle([0, 1, 0], -Math.atan2(way[2], way[0])));
  });
  const planks = 18, thick = 0.05, hang = (z: number): number => deck - sag * (1 - ((z - mid) / reach) ** 2);
  const edge = Array.from({ length: planks + 1 }, (_, i): Vec3 => {
    const z = mid + reach * (1 - (2 * i) / planks);
    return [0, hang(z) - thick, z];
  });
  const way: number[] = [];
  for (let i = 0; i < planks; i++) {
    const p = edge[i]!, q = edge[i + 1]!, along = v3.normalize(v3.sub(q, p));
    way.push(b.box([HALF, thick, v3.distance(p, q) / 2 - 0.012], {
      at: v3.lerp(p, q, 0.5), rot: quat.fromTo([0, 0, -1], along), mass: 22, friction: 0.9, material: boards[i & 1]!,
    }));
  }
  for (let i = 0; i <= planks; i++) {
    const a = way[i - 1] ?? banks[1]!, c = way[i] ?? banks[0]!;
    for (const s of [-1, 1]) b.ball(a, c, v3.add(edge[i]!, [s * (HALF - 0.1), 0, 0]));
  }
  // Hand ropes on posts, which are drawn and lean with their planks.
  const tall = 0.8;
  for (const s of [-1, 1]) {
    const x = s * (HALF - 0.04);
    const posts: { body: number; top: Vec3 }[] = [];
    const bankPost = (bank: number, k: number): void => {
      const z = mid + k * (reach + 0.12);
      line(bank, v3.sub([x, deck, z], b.position(bank)), v3.sub([x, deck + tall, z], b.position(bank)), 0.045, dark);
      posts.push({ body: bank, top: [x, deck + tall, z] });
    };
    bankPost(banks[1]!, 1);
    for (let i = 2; i < planks; i += 3) {
      b.visual(way[i]!, { type: 'cylinder', radius: 0.03, halfLength: tall / 2 }, { pos: [x, tall / 2, 0], material: dark });
      posts.push({ body: way[i]!, top: b.worldPoint(way[i]!, [x, tall, 0]) });
    }
    bankPost(banks[0]!, -1);
    for (let i = 0; i + 1 < posts.length; i++) {
      const from = posts[i]!, to = posts[i + 1]!;
      b.rope(from.body, from.top, to.body, to.top, { radius: 0.016, material: rope, rest: v3.distance(from.top, to.top) * 1.012 });
    }
  }

  // Marker posts with flags: red on the left, blue on the right. They stand on a foot and can be knocked over.
  const post = (x: number, z: number, heading: number, right: boolean): void => {
    const id = b.compound([
      { shape: { type: 'box', half: [0.15, 0.03, 0.15] }, pos: [0, 0.03, 0], material: dark, density: 1500 },
      { shape: { type: 'capsule', radius: 0.02, halfLength: 0.6 }, pos: [0, 0.66, 0], material: pale, density: 300 },
    ], { at: [x, 0, z], rot: quat.fromAxisAngle([0, 1, 0], heading), friction: 0.7 });
    b.visual(id, { type: 'box', half: [0.17, 0.1, 0.006] }, { pos: [right ? 0.18 : -0.18, 1.15, 0], material: flags[right ? 1 : 0]! });
  };
  for (const z of [-4, -12.5]) for (const s of [-1, 1]) post(s * 2.1, z, 0, s > 0);
  for (const z of [JUMP.z + 1.6, 1, SEESAW.z - 5]) for (const s of [-1, 1]) post(other - s * 2.1, z, Math.PI, s > 0);
  for (let i = 0; i <= 6; i++) {
    const phi = (i * Math.PI) / 6;
    for (const [r, right] of [[BEND - 2.6, true], [BEND + 2.6, false]] as const) {
      post(BEND + r * Math.cos(phi), NEAR + r * Math.sin(phi), -phi + Math.PI, right);
    }
    if (i > 0 && i < 6) post(BEND + (BEND - 2.4) * Math.cos(phi), FAR - (BEND - 2.4) * Math.sin(phi), phi + Math.PI, true);
  }
  return { plank, bridge: way };
}
