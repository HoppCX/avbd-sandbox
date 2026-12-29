// A tall clay jar full of glass marbles, and somebody who throws balls at it.
//
// The jar is a shell of sherds that were cut before the first tick (src/math/voronoi.ts): fine ones on the side that the ball hits, large ones behind
// and below. Its paint is a thin layer on top, so that a broken edge shows the clay. Each sherd collides as its convex hull.

import { SceneBuilder } from '../builder.ts';
import type { MaterialDesc, SceneDef, SceneRuntime, Vec3 } from '../types.ts';
import { glue } from '../fracture.ts';
import { createRng, type Rng } from '../../math/rng.ts';
import { blockMass, blockOf, clip, pieceHull, scatter, shatter, shell, type Block, type Ring } from '../../math/voronoi.ts';
import * as v3 from '../../math/vec.ts';
import { convexHull, placedHull } from '../../math/hull.ts';
import { PIGMENT, floor, integerOption, onAction, paint, paints, read } from './common.ts';

const SHERDS = integerOption('sherds', 'Sherds', 60, 400, 170);
const STRENGTH = { id: 'strength', label: 'Strength of the clay (kPa)', min: 100, max: 1000, step: 10, value: 300 };
const MARBLES = integerOption('marbles', 'Marbles', 0, 190, 150);

const SIDES = 24;
const WALL = 0.05;
const PAINT = 0.003;
const CLAY = 2000;
const PLINTH = 0.5;

type Decor = 'clay' | 'dark' | 'rays' | 'teeth';
/** Radius and height of each circle of the jar, on the outside, and what is painted between it and the next one. */
const PROFILE: readonly [number, number, Decor][] = [
  [0.3, 0, 'dark'], [0.315, 0.06, 'dark'], [0.2, 0.13, 'clay'], [0.17, 0.2, 'clay'], [0.35, 0.4, 'rays'], [0.52, 0.64, 'dark'], [0.58, 0.74, 'clay'],
  [0.67, 0.93, 'clay'], [0.71, 1.06, 'dark'], [0.72, 1.1, 'teeth'], [0.725, 1.28, 'dark'], [0.72, 1.32, 'clay'], [0.68, 1.5, 'dark'], [0.63, 1.6, 'rays'],
  [0.45, 1.8, 'clay'], [0.3, 1.89, 'dark'], [0.215, 2.02, 'dark'], [0.2, 2.2, 'dark'], [0.23, 2.33, 'dark'], [0.31, 2.4, 'dark'], [0.32, 2.47, 'dark'],
];
/** The solid foot ends here. A hole too fine to see keeps its blocks from ending in an edge. */
const SOLID = 3;
const HOLE = 0.004;
/** The narrowest place. The foot is one piece up to here and a little beyond, and stays on its plinth. */
const WAIST = 3;

const BALL = 0.2;

const outline = (i: number): [number, number] => [PROFILE[i]![0], PROFILE[i]![1]];
const RINGS: readonly Ring[] = PROFILE.map((_, i): Ring => {
  const outer = outline(i);
  if (i <= SOLID) return { outer, inner: [HOLE, i === SOLID ? outer[1] + 0.06 : outer[1]] };
  const [r0, y0] = outline(i - 1), [r1, y1] = outline(Math.min(i + 1, PROFILE.length - 1)), length = Math.hypot(r1 - r0, y1 - y0);
  // The lip is level.
  if (i === PROFILE.length - 1) return { outer, inner: [outer[0] - 1.2 * WALL, outer[1]] };
  return { outer, inner: [outer[0] - (WALL * (y1 - y0)) / length, outer[1] + (WALL * (r1 - r0)) / length] };
});

const PAINTED: readonly Ring[] = RINGS.map(({ outer: [r, y] }, i) => {
  const [r0, y0] = outline(Math.max(0, i - 1)), [r1, y1] = outline(Math.min(i + 1, PROFILE.length - 1)), length = Math.hypot(r1 - r0, y1 - y0);
  return { outer: [r + (PAINT * (y1 - y0)) / length, y - (i > 0 && i < PROFILE.length - 1 ? (PAINT * (r1 - r0)) / length : 0)], inner: [r, y] };
});

/** The wall and the paint on it, as blocks of one colour each. */
function painted(clay: number, dark: number): { blocks: Block[]; colors: number[]; wall: number } {
  const blocks = shell(RINGS, SIDES), wall = blocks.length, colors = blocks.map(() => clay);
  shell(PAINTED, SIDES).forEach((layer, n) => {
    const decor = PROFILE[Math.floor(n / SIDES)]![2];
    if (decor === 'clay') return;
    let block: Block | null = layer;
    if (decor !== 'dark') {
      // A triangle that stands on the lower edge, or hangs from the upper one.
      const [a, b, c, d] = layer.faces[0]! as [Vec3, Vec3, Vec3, Vec3], out = v3.cross(v3.sub(b, a), v3.sub(d, a)), up = decor === 'rays' || n % 2 === 0;
      const [left, right, tip] = up ? [a, b, v3.lerp(d, c, 0.5)] : [c, d, v3.lerp(a, b, 0.5)];
      for (const [from, to] of [[tip, left], [right, tip]] as const) {
        const normal = v3.normalize(v3.cross(v3.sub(to, from), out));
        block &&= clip(block, normal, v3.dot(normal, from));
      }
    }
    if (block) { blocks.push(block); colors.push(dark); }
  });
  return { blocks, colors, wall };
}

/** A handle on the side x > 0 or x < 0: a strap bent along these points, x and y, one block for each stretch. The first and the last sit in the wall. */
const STRAP: readonly [number, number][] = [[0.18, 2.12], [0.235, 2.17], [0.33, 2.24], [0.44, 2.22], [0.52, 2.09], [0.545, 1.92], [0.535, 1.77], [0.51, 1.69]];
function handle(side: number): Block[] {
  const across = STRAP.map((_, i): [number, number] => {
    const [a, b] = [STRAP[Math.max(0, i - 1)]!, STRAP[Math.min(STRAP.length - 1, i + 1)]!], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
  });
  const at = (i: number, out: number, z: number): Vec3 => [side * (STRAP[i]![0] + out * 0.026 * across[i]![0]), STRAP[i]![1] + out * 0.026 * across[i]![1], z * 0.055];
  const corners = (i: number): Vec3[] => [at(i, -1, -side), at(i, 1, -side), at(i, 1, side), at(i, -1, side)];
  return STRAP.slice(1).map((_, i) => blockOf([...corners(i), ...corners(i + 1)]));
}

const MARBLE = 0.075;
/**
 * Marbles poured into the jar one after the other, each where it comes to lie lowest among many places. They hardly stir when time begins, which they must
 * not: half a tonne that drops by two centimetres breaks the jar.
 */
function filling(rng: Rng, count: number, sherds: readonly Vec3[][]): Vec3[] {
  const hulls = sherds.map((points) => {
    const { vertices, faces } = convexHull(points), middle = v3.scale(vertices.reduce<Vec3>((sum, p) => v3.add(sum, p), [0, 0, 0]), 1 / vertices.length);
    return { faces, middle, reach: MARBLE + Math.max(...vertices.map((p) => v3.distance(p, middle))) };
  });
  const free = (p: Vec3): boolean => hulls.every((h) => v3.distance(p, h.middle) > h.reach || h.faces.some((f) => v3.dot(f.normal, p) - f.offset > MARBLE));
  const places: Vec3[] = [];
  while (places.length < 500) {
    const r = 0.62 * Math.sqrt(rng.next()), angle = rng.range(0, 2 * Math.PI), p: Vec3 = [r * Math.sin(angle), PLINTH + 1.25, r * Math.cos(angle)];
    if (!free(p)) continue;
    for (let step = 0.04; step > 0.001; step /= 2) { while (free([p[0], p[1] - step, p[2]])) p[1] -= step; }
    places.push(p);
  }
  const found: Vec3[] = [];
  while (found.length < count) {
    const lowest = places.reduce((best, p) => (p[1] < best[1] ? p : best));
    if (lowest[1] > PLINTH + 1.25) break;
    found.push(v3.clone(lowest));
    const [x, y, z] = lowest;
    for (const p of places) { const across = (p[0] - x) ** 2 + (p[2] - z) ** 2, d = 4 * MARBLE ** 2; if (across < d) p[1] = Math.max(p[1], y + Math.sqrt(d - across) + 1e-4); }
  }
  return found;
}

/** Where the balls come from, seen from the jar, and where they hit it. */
const FROM = -1.15;
const TARGET: Vec3 = [0.7 * Math.sin(FROM), PLINTH + 1.08, 0.7 * Math.cos(FROM)];
const AWAY = 7;
const WOOD = { tick: 45, speed: 9, density: 600 };
const IRON = { tick: 150, speed: 20, density: 5000 };

export const amphora: SceneDef = {
  id: 'amphora',
  title: 'Broken amphora',
  category: 'structures',
  caption: 'A clay jar full of glass marbles, glued together from sherds along cracks too fine to see. A wooden ball bounces off. An iron one does not.',
  hint: 'Press Space to throw another iron ball. With stronger clay the jar falls off its plinth almost whole.',
  keys: [' '],
  options: [SHERDS, STRENGTH, MARBLES],
  build(options) {
    const b = new SceneBuilder(), rng = createRng(29);
    floor(b, [0.74, 0.7, 0.62]);
    const clay = paint(b, [0.76, 0.42, 0.25], { roughness: 0.75 }), dark = paint(b, [0.13, 0.11, 0.115], { roughness: 0.32 });
    const stone = paint(b, 'chalk', { roughness: 0.85, pattern: 3 });
    for (const [half, low, high] of [[0.5, 0, 0.12], [0.42, 0.12, PLINTH - 0.1], [0.48, PLINTH - 0.1, PLINTH]] as const) {
      b.box([half, (high - low) / 2, half], { at: [0, (low + high) / 2, 0], motion: 'static', material: stone, friction: 0.8 });
    }

    const { blocks, colors, wall } = painted(clay, dark), up: Vec3 = [0, PLINTH, 0];
    const lifted = blocks.map((block): Block => ({ ...block, faces: block.faces.map((f) => f.map((p) => v3.add(p, up))) }));
    // Seeds lie within the wall, as many on any part of it as its area asks for. Small sherds where the ball hits, and no larger ones than the neck is wide.
    const areas = PROFILE.slice(1).map(([r, y], i) => (r + PROFILE[i]![0]) * Math.hypot(r - PROFILE[i]![0], y - PROFILE[i]![1])), all = areas.reduce((x, y) => x + y);
    const foot: Vec3 = [0, PLINTH + 0.12, 0], seeds = scatter(rng, read(options, SHERDS), (random) => {
      let left = random.range(areas.slice(0, WAIST + 1).reduce((x, y) => x + y), all), i = 0;
      while (i < areas.length - 1 && left > areas[i]!) left -= areas[i++]!;
      const t = random.next(), angle = random.range(0, 2 * Math.PI), middle = (k: number): Vec3 => v3.scale([RINGS[k]!.outer[0] + RINGS[k]!.inner[0], RINGS[k]!.outer[1] + RINGS[k]!.inner[1], 0], 0.5);
      const [r, y] = v3.lerp(middle(i), middle(i + 1), t);
      return [r * Math.sin(angle), PLINTH + y, r * Math.cos(angle)];
    }, (p) => Math.min(0.4 + v3.distance(p, TARGET), 0.5 + 1.6 * Math.hypot(p[0], p[2])));
    const jar = shatter(lifted, [foot, ...seeds], 2e-5);
    const clayBears = read(options, STRENGTH) * 1000, lever = 6;
    // All of the weight stands on the narrow bottom, so potters make it thicker. Here its glue is better.
    const strength = (p: Vec3): number => clayBears * (1 + 3 * Math.min(1, Math.max(0, (PLINTH + 1 - p[1]) / 0.5)));
    const glueing = { lever, strength, density: CLAY, friction: 0.6 };
    const { bodies } = glue(b, jar, { ...glueing, paint: wall, above: (i) => i >= WAIST * SIDES, material: (i) => colors[i]! });

    for (const side of [-1, 1]) {
      const strap = handle(side).map((block): Block => ({ ...block, faces: block.faces.map((f) => f.map((p) => v3.add(p, up))) })), [first, ...rest] = strap, last = rest.pop()!;
      const pieces = rest.map((block) => ({ parts: [{ block, of: 0 }], ...blockMass(block) })), area = 0.052 * 0.11;
      const ends = strap.slice(1).map((block) => blockMass(block).centroid);
      const bonds = pieces.slice(1).map((_, i) => ({ a: i, b: i + 1, area, centre: v3.lerp(ends[i]!, ends[i + 1]!, 0.5), spread: 0.035 }));
      const links = glue(b, { pieces, bonds, seeds: [] }, { ...glueing, material: () => dark });
      for (const [root, piece] of [[first!, links.bodies[0]!], [last, links.bodies[rest.length - 1]!]] as const) {
        const { centroid } = blockMass(root), { shape, pos, rot } = placedHull(root.faces.flat());
        b.visual(piece, shape, { pos, rot, material: dark });
        const nearest = jar.seeds.reduce((best, s, i) => (v3.distance(s, centroid) < v3.distance(jar.seeds[best]!, centroid) ? i : best), 0);
        b.weld(bodies[nearest]!, piece, centroid, { breakForce: clayBears * area, breakTorque: clayBears * area * lever * 0.035 });
      }
    }

    const glass = paints(b, ['cerulean', 'verdigris', 'chalk', 'prussian', 'ochre'], { roughness: 0.12 });
    for (const p of filling(rng, read(options, MARBLES), jar.pieces.map(({ parts }) => pieceHull({ parts: parts.filter((p) => p.of < wall && p.of >= WAIST * SIDES) })))) b.sphere(MARBLE, { at: p, density: 2500, friction: 0.35, material: rng.pick(glass) });

    const looks = { wood: { color: [...PIGMENT.ochre] as Vec3, roughness: 0.7, pattern: 1 as const }, iron: { color: [...PIGMENT.charcoal] as Vec3, roughness: 0.4, metalness: 0.85 } };
    const memory = b.memory({ thrown: false });
    const shoot = (rt: SceneRuntime, { speed, density }: typeof IRON, material: MaterialDesc): void => {
      const pos: Vec3 = [TARGET[0] + AWAY * Math.sin(FROM), 1.6, TARGET[2] + AWAY * Math.cos(FROM)], time = AWAY / speed, d = v3.sub(TARGET, pos);
      const linVel: Vec3 = [d[0] / time, d[1] / time + (9.81 * time) / 2, d[2] / time];
      rt.spawn({ shape: { type: 'sphere', radius: BALL }, pos, linVel, density, friction: 0.5, material });
    };
    b.script(onAction((rt) => { memory.thrown = true; shoot(rt, IRON, looks.iron); }));
    b.script((rt) => {
      if (rt.tick === WOOD.tick && !memory.thrown) shoot(rt, WOOD, looks.wood);
      if (rt.tick === IRON.tick && !memory.thrown) shoot(rt, IRON, looks.iron);
    });

    b.params({ iterations: 15 });
    b.headroom(256);
    b.camera({ target: [0.4, 1.25, 0], distance: 6.4, yaw: -0.3, pitch: 0.16 });
    return b.build();
  },
};
