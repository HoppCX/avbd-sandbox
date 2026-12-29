// What stands on the laid table, and what hangs over it. Everything is turned on a lathe out of discs, balls and rings, and collides as a few boxes.

import type { Part, SceneBuilder } from '../builder.ts';
import type { SceneRuntime, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import { paint } from './common.ts';

/** Height of the bare table top, m. */
export const TABLE = 0.76;

/** Heights at which something can be set down on a dish. */
export const glaze = { plate: 0.018 } as const;

const FRICTION = 0.25;
/** The linen is drawn as deep as this below what stands on it, so the feet of the dishes reach down that far. */
const LINEN = 0.0025;

export interface Ware {
  china: number; line: number; glass: number; wine: number; green: number; label: number; brass: number; steel: number; wax: number; flame: number;
  napkin: number; wicker: number; crust: number; orange: number; apple: number; pear: number;
}

export const tableware = (b: SceneBuilder): Ware => ({
  china: paint(b, 'chalk', { roughness: 0.22 }),
  line: paint(b, 'prussian', { roughness: 0.25 }),
  glass: paint(b, [0.8, 0.86, 0.86], { roughness: 0.08 }),
  wine: paint(b, 'oxblood', { roughness: 0.08 }),
  green: paint(b, [0.13, 0.22, 0.15], { roughness: 0.1 }),
  label: paint(b, 'bone', { roughness: 0.8 }),
  brass: paint(b, 'ochre', { roughness: 0.28, metalness: 0.9 }),
  steel: paint(b, [0.78, 0.78, 0.77], { roughness: 0.25, metalness: 0.9 }),
  wax: paint(b, 'bone', { roughness: 0.5 }),
  flame: paint(b, [1, 0.72, 0.32], { emissive: 5 }),
  napkin: paint(b, 'vermilion', { roughness: 0.9 }),
  wicker: paint(b, 'sienna', { roughness: 0.8 }),
  crust: paint(b, [0.7, 0.45, 0.22], { roughness: 0.8 }),
  orange: paint(b, [0.88, 0.5, 0.15], { roughness: 0.5 }),
  apple: paint(b, 'vermilion', { roughness: 0.3 }),
  pear: paint(b, 'sage', { roughness: 0.45 }),
});

/** Two boxes across each other: a disc with eight corners, on which a dish stands as steadily as on its rim. */
const disc = (radius: number, bottom: number, top: number, density?: number): Part[] => [0, Math.PI / 4].map((angle) => ({
  shape: { type: 'box', half: [radius * Math.SQRT1_2, (top - bottom) / 2, radius * Math.SQRT1_2] },
  pos: [0, (top + bottom) / 2, 0], rot: quat.fromAxisAngle([0, 1, 0], angle), visible: false, ...(density === undefined ? {} : { density }),
}));

type Turned =
  | [kind: 'disc', radius: number, bottom: number, top: number, material: number]
  | [kind: 'ring', radius: number, tube: number, y: number, material: number]
  | [kind: 'ball', radius: number, y: number, material: number];

/** Draws what a lathe would make. */
function turn(b: SceneBuilder, body: number, pieces: readonly Turned[]): void {
  for (const p of pieces) {
    if (p[0] === 'disc') b.visual(body, { type: 'cylinder', radius: p[1], halfLength: (p[3] - p[2]) / 2 }, { pos: [0, (p[2] + p[3]) / 2, 0], material: p[4] });
    else if (p[0] === 'ring') b.visual(body, { type: 'torus', radius: p[1], tube: p[2] }, { pos: [0, p[3], 0], material: p[4] });
    else b.visual(body, { type: 'sphere', radius: p[1] }, { pos: [0, p[2], 0], material: p[3] });
  }
}

export function plate(b: SceneBuilder, w: Ware, at: Vec3): number {
  const body = b.compound(disc(0.13, 0, glaze.plate), { at, mass: 0.55, friction: FRICTION });
  turn(b, body, [
    ['disc', 0.08, -LINEN, 0.007, w.china], ['disc', 0.092, 0.006, 0.0115, w.china], ['disc', 0.126, 0.0095, 0.0145, w.china],
    ['ring', 0.126, 0.0035, 0.0145, w.china], ['ring', 0.115, 0.0016, 0.0142, w.line], ['ring', 0.088, 0.0022, 0.0142, w.china],
  ]);
  return body;
}

/** Folded twice, with a pale border along the open side. */
export function napkin(b: SceneBuilder, w: Ware, at: Vec3, side: number): number {
  const body = b.box([0.037, 0.007, 0.062], {
    at: [at[0], at[1] + 0.007, at[2]], rot: quat.fromAxisAngle([0, 1, 0], side * 0.5), mass: 0.05, friction: 1.5, visible: false,
  });
  for (const [dx, y, half] of [[0, -0.0045, 0.037], [0.001, 0, 0.0355], [0.002, 0.0045, 0.0335]] as const) {
    b.visual(body, { type: 'box', half: [half, 0.0021, 0.062 - (0.037 - half)] }, { pos: [dx, y, 0], material: w.napkin });
  }
  for (const [x, wide] of [[-0.024, 0.0022], [-0.018, 0.0008]] as const) b.visual(body, { type: 'box', half: [wide, 0.0003, 0.0585] }, { pos: [x, 0.0068, 0], material: w.china });
  return body;
}

export function cutlery(b: SceneBuilder, w: Ware, at: Vec3, side: number, kind: 'knife' | 'fork'): number {
  // The handle points at the guest, who sits towards +Z of this frame.
  const body = b.box([0.009, 0.004, 0.1], { at: [at[0], at[1] + 0.004, at[2]], rot: quat.fromAxisAngle([0, 1, 0], side > 0 ? 0 : Math.PI), mass: 0.06, friction: FRICTION, visible: false });
  const lying = quat.fromAxisAngle([1, 0, 0], Math.PI / 2);
  b.visual(body, { type: 'capsule', radius: 0.0045, halfLength: kind === 'knife' ? 0.04 : 0.055 }, { pos: [0, 0, kind === 'knife' ? 0.054 : 0.04], rot: lying, material: w.steel });
  if (kind === 'knife') b.visual(body, { type: 'box', half: [0.0085, 0.0012, 0.056] }, { pos: [0.001, -0.001, -0.042], material: w.steel });
  else {
    b.visual(body, { type: 'box', half: [0.0115, 0.0015, 0.013] }, { pos: [0, 0, -0.03], material: w.steel });
    for (const i of [-1.5, -0.5, 0.5, 1.5]) b.visual(body, { type: 'box', half: [0.0013, 0.0015, 0.028] }, { pos: [i * 0.0068, 0, -0.07], material: w.steel });
  }
  return body;
}

/** A glass of red wine. */
export function glass(b: SceneBuilder, w: Ware, at: Vec3): number {
  const body = b.compound([
    ...disc(0.037, 0, 0.008, 6000),
    { shape: { type: 'capsule', radius: 0.006, halfLength: 0.035 }, pos: [0, 0.045, 0], visible: false, density: 2000 },
    { shape: { type: 'capsule', radius: 0.036, halfLength: 0.024 }, pos: [0, 0.137, 0], visible: false, density: 350 },
  ], { at, friction: FRICTION });
  turn(b, body, [
    ['disc', 0.035, -LINEN, 0.003, w.glass], ['disc', 0.016, 0.003, 0.006, w.glass], ['disc', 0.004, 0.005, 0.085, w.glass], ['ball', 0.0065, 0.045, w.glass],
    ['ball', 0.036, 0.115, w.wine], ['disc', 0.036, 0.115, 0.138, w.wine], ['disc', 0.0362, 0.138, 0.142, w.glass],
    ['ring', 0.0352, 0.0014, 0.1435, w.glass], ['ring', 0.0344, 0.0014, 0.147, w.glass],
  ]);
  return body;
}

export function bottle(b: SceneBuilder, w: Ware, at: Vec3): number {
  const body = b.compound([
    // Heavy at the foot, as bottles are: thick glass, and somebody has poured already.
    ...disc(0.041, 0, 0.05, 2600), ...disc(0.041, 0.05, 0.19, 700),
    { shape: { type: 'capsule', radius: 0.015, halfLength: 0.055 }, pos: [0, 0.24, 0], visible: false, density: 700 },
  ], { at, friction: FRICTION });
  turn(b, body, [
    ['disc', 0.039, -LINEN, 0.19, w.green], ['ring', 0.035, 0.004, 0.004, w.green], ['ball', 0.039, 0.19, w.green], ['disc', 0.0145, 0.21, 0.305, w.green],
    ['ring', 0.0145, 0.003, 0.295, w.green], ['disc', 0.0155, 0.262, 0.29, w.wine], ['disc', 0.0396, 0.055, 0.145, w.label], ['disc', 0.0398, 0.062, 0.066, w.wine],
    ['disc', 0.0398, 0.134, 0.138, w.wine],
  ]);
  return body;
}

export function candlestick(b: SceneBuilder, w: Ware, at: Vec3, height: number): number {
  const candle = 0.17;
  const body = b.compound([
    ...disc(0.052, 0, 0.014, 6500),
    { shape: { type: 'capsule', radius: 0.012, halfLength: height / 2 - 0.012 }, pos: [0, height / 2, 0], visible: false, density: 2500 },
    { shape: { type: 'capsule', radius: 0.012, halfLength: candle / 2 }, pos: [0, height + candle / 2, 0], visible: false, density: 900 },
  ], { at, friction: FRICTION });
  turn(b, body, [
    ['disc', 0.05, -LINEN, 0.008, w.brass], ['ring', 0.046, 0.004, 0.008, w.brass], ['disc', 0.034, 0.008, 0.016, w.brass], ['ball', 0.02, 0.018, w.brass],
    ['disc', 0.007, 0.02, height, w.brass], ['ball', 0.013, 0.32 * height, w.brass], ['ball', 0.016, 0.55 * height, w.brass], ['ball', 0.011, 0.72 * height, w.brass],
    ['disc', 0.026, height - 0.008, height - 0.003, w.brass], ['ring', 0.026, 0.0025, height - 0.004, w.brass], ['disc', 0.0145, height - 0.004, height + 0.018, w.brass],
    ['disc', 0.0105, height, height + candle, w.wax],
  ]);
  flame(b, body, w, [0, height + candle, 0]);
  return body;
}

function flame(b: SceneBuilder, body: number, w: Ware, at: Vec3): void {
  b.visual(body, { type: 'capsule', radius: 0.0065, halfLength: 0.007 }, { pos: [at[0], at[1] + 0.013, at[2]], material: w.flame });
  b.visual(body, { type: 'capsule', radius: 0.0035, halfLength: 0.012 }, { pos: [at[0], at[1] + 0.024, at[2]], material: w.flame });
}

/** A basket of coils, with loose fruit in it. */
export function basket(b: SceneBuilder, w: Ware, at: Vec3): number {
  const slats = 8, lean = 0.45, side = 0.05, foot = 0.075;
  const body = b.compound([
    ...disc(foot + 0.012, 0, 0.014),
    ...Array.from({ length: slats }, (_, i): Part => {
      const angle = (2 * Math.PI * i) / slats, out = foot + 0.004 + (side / 2) * Math.sin(lean) + 0.006;
      return {
        shape: { type: 'box', half: [Math.tan(Math.PI / slats) * (out + 0.014), side / 2, 0.006] }, visible: false,
        pos: [out * Math.sin(angle), 0.022 + (side / 2) * Math.cos(lean), out * Math.cos(angle)],
        rot: quat.mul(quat.fromAxisAngle([0, 1, 0], angle), quat.fromAxisAngle([1, 0, 0], lean)),
      };
    }),
  ], { at, mass: 0.7, friction: FRICTION });
  turn(b, body, [
    ['disc', foot, -LINEN, 0.012, w.wicker],
    ...Array.from({ length: 7 }, (_, i): Turned => ['ring', foot + 0.006 + 0.0043 * i, 0.0052, 0.008 + 0.0088 * i, w.wicker]),
  ]);
  const fruit: [number, number, number, number, number][] = [
    [0.036, 0.046, 0.3, 0.052, w.orange], [0.035, 0.046, 2.4, 0.051, w.apple], [0.036, 0.046, 4.5, 0.052, w.orange], [0.033, 0.038, 1.35, 0.108, w.apple], [0.03, 0.038, 3.45, 0.105, w.pear],
  ];
  for (const [radius, out, angle, y, material] of fruit) {
    const ball = b.sphere(radius, { at: [at[0] + out * Math.sin(angle), at[1] + y, at[2] + out * Math.cos(angle)], density: 850, friction: 0.5, material });
    b.visual(ball, { type: 'capsule', radius: 0.0018, halfLength: 0.006 }, { pos: [0, radius + 0.003, 0], material: w.wicker });
  }
  return body;
}

export function loaf(b: SceneBuilder, w: Ware, at: Vec3): number {
  const body = b.box([0.12, 0.024, 0.026], { at: [at[0], at[1] + 0.024, at[2]], rot: quat.fromAxisAngle([0, 1, 0], 0.12), density: 300, friction: 0.35, visible: false });
  b.visual(body, { type: 'capsule', radius: 0.028, halfLength: 0.1 }, { pos: [0, 0.004, 0], rot: quat.fromAxisAngle([0, 0, 1], Math.PI / 2), material: w.crust });
  return body;
}

export interface Lamp { move(rt: SceneRuntime, m: { down: boolean; sunk: number; fall: number }, h: number): void }

/** Hangs on a hook that lets go like a hand and winds back up like a winch. */
export function chandelier(b: SceneBuilder, w: Ware, at: Vec3): Lamp {
  const radius = 0.33, arms = 6, wire = 0.009, candle = 0.09, above = 1.25;
  const round = (i: number, r: number, y: number): Vec3 => [r * Math.sin((2 * Math.PI * i) / arms), y, r * Math.cos((2 * Math.PI * i) / arms)];
  const flat = (i: number): Part['rot'] => quat.mul(quat.fromAxisAngle([0, 1, 0], (2 * Math.PI * i) / arms), quat.fromAxisAngle([1, 0, 0], Math.PI / 2));
  const body = b.compound([
    { shape: { type: 'capsule', radius: 0.03, halfLength: 0.09 }, pos: [0, 0.06, 0], visible: false },
    ...[0, 1, 2].map((i): Part => ({ shape: { type: 'capsule', radius: wire, halfLength: radius }, rot: flat(i)!, material: w.brass })),
    ...Array.from({ length: arms }, (_, i): Part => ({
      shape: { type: 'capsule', radius: wire, halfLength: radius / 2 }, pos: round(i + 0.5, radius * Math.cos(Math.PI / arms), 0), rot: flat(i + 2)!, visible: false,
    })),
    ...Array.from({ length: arms }, (_, i): Part => ({ shape: { type: 'capsule', radius: 0.014, halfLength: candle / 2 }, pos: round(i, radius, 0.03 + candle / 2), visible: false })),
  ], { at, mass: 6, friction: 0.4 });
  turn(b, body, [
    ['ring', radius, wire, 0, w.brass], ['ball', 0.036, 0, w.brass], ['ball', 0.016, -0.045, w.brass], ['disc', 0.009, 0, 0.17, w.brass],
    ['ball', 0.022, 0.07, w.brass], ['ball', 0.028, 0.115, w.brass], ['ring', 0.016, 0.004, 0.178, w.brass],
  ]);
  for (let i = 0; i < arms; i++) {
    b.visual(body, { type: 'cylinder', radius: 0.028, halfLength: 0.003 }, { pos: round(i, radius, 0.014), material: w.brass });
    b.visual(body, { type: 'cylinder', radius: 0.015, halfLength: 0.012 }, { pos: round(i, radius, 0.024), material: w.brass });
    b.visual(body, { type: 'cylinder', radius: 0.011, halfLength: candle / 2 }, { pos: round(i, radius, 0.03 + candle / 2), material: w.wax });
    flame(b, body, w, round(i, radius, 0.03 + candle));
  }
  const end: Vec3 = [at[0], at[1] + 0.18, at[2]], hook = b.compound([], { at: [end[0], end[1] + above, end[2]], motion: 'kinematic' });
  b.visual(hook, { type: 'sphere', radius: 0.02 }, { material: w.brass });
  b.rope(hook, [end[0], end[1] + above, end[2]], body, end, { radius: 0.004, material: w.brass });
  const depth = at[1] - TABLE - 0.06;
  return {
    move(rt, m, h) {
      if (!m.down && m.sunk <= 0) return;
      m.fall = m.down ? m.fall + 9.81 * h : -0.5;
      let v = m.fall;
      if (m.down && m.sunk >= depth) v = m.fall = 0;
      const next = Math.min(depth, Math.max(0, m.sunk + v * h));
      rt.setBodyVelocity(hook, [0, -(next - m.sunk) / h, 0]);
      m.sunk = next;
    },
  };
}
