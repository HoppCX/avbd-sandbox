// A rope-railed plank bridge: planks joined edge to edge by ball sockets, hung between two abutments, with crates hopping
// across it.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { floor, integerOption, paint, paints, read } from './common.ts';

const CRATES = integerOption('crates', 'Crates', 0, 12, 4);
const PLANKS = 28;
const SPAN = 10;
const SAG = 0.8;
const DECK = 2.6;
const WIDTH = 0.75;
const THICKNESS = 0.08;
const POST = 0.75;
/** Half the height of the boards along the edges of the deck, which keep the crates from drifting over the side. */
const KERB = 0.11;

const height = (x: number): number => (Math.abs(x) < SPAN / 2 ? DECK - SAG * (1 - (2 * x / SPAN) ** 2) : DECK);

/** Points along the parabolic sag, equally spaced by arc length, from the left abutment to the right. */
function profile(): Vec3[] {
  const samples = 2000;
  const fine: Vec3[] = Array.from({ length: samples + 1 }, (_, i) => {
    const x = (i / samples - 0.5) * SPAN;
    return [x, height(x), 0];
  });
  const lengths = [0];
  for (let i = 1; i <= samples; i++) lengths.push(lengths[i - 1]! + v3.distance(fine[i - 1]!, fine[i]!));
  const total = lengths[samples]!;
  const points: Vec3[] = [];
  let i = 1;
  for (let k = 0; k <= PLANKS; k++) {
    const s = (k / PLANKS) * total;
    while (i < samples && lengths[i]! < s) i++;
    const t = (s - lengths[i - 1]!) / (lengths[i]! - lengths[i - 1]!);
    points.push(v3.lerp(fine[i - 1]!, fine[i]!, t));
  }
  return points;
}

export const bridge: SceneDef = {
  id: 'bridge',
  title: 'Plank bridge',
  category: 'structures',
  caption: 'Twenty-eight planks joined edge to edge sag between two stone ends while crates hop across.',
  hint: 'Cut a rope or a plank joint with the knife, or drop something heavy in the middle.',
  options: [CRATES],
  build(options) {
    const crates = read(options, CRATES);
    const b = new SceneBuilder();
    floor(b);
    // Weathered timber, quiet enough for the crates to be seen on it.
    const wood = ([[0.68, 0.56, 0.42], [0.62, 0.5, 0.37], [0.73, 0.61, 0.47], [0.65, 0.54, 0.42]] as Vec3[]).map((tone) => paint(b, tone, { roughness: 0.8, pattern: 1 }));
    const stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const rope = paint(b, 'bone', { roughness: 0.9 });
    const post = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const boxes = paints(b, ['vermilion', 'verdigris', 'prussian', 'oxblood'], { roughness: 0.6, pattern: 1 });

    const abutments = [-1, 1].map((side) => b.box([0.8, (DECK + THICKNESS / 2) / 2, WIDTH + 0.2], {
      at: [side * (SPAN / 2 + 0.85), (DECK + THICKNESS / 2) / 2, 0],
      motion: 'static',
      material: stone,
      friction: 0.8,
    }));

    const points = profile();
    const planks: number[] = [];
    for (let k = 0; k < PLANKS; k++) {
      const a = points[k]!;
      const c = points[k + 1]!;
      const centre = v3.lerp(a, c, 0.5);
      const length = v3.distance(a, c) / 2 - 0.012;
      planks.push(b.compound([
        { shape: { type: 'box', half: [length, THICKNESS / 2, WIDTH] } },
        ...[-1, 1].map((side) => ({ shape: { type: 'box' as const, half: [length, KERB, 0.03] as Vec3 }, pos: [0, THICKNESS / 2 + KERB, side * (WIDTH - 0.03)] as Vec3 })),
      ], {
        at: centre,
        rot: quat.fromAxisAngle([0, 0, 1], Math.atan2(c[1] - a[1], c[0] - a[0])),
        mass: 9,
        friction: 0.9,
        material: wood[k % wood.length]!,
      }));
    }
    for (const side of [-1, 1]) {
      for (const z of [-1, 1]) {
        b.box([0.7, KERB, 0.03], { at: [side * (SPAN / 2 + 0.95), DECK + THICKNESS / 2 + KERB + 0.001, z * (WIDTH - 0.03)], motion: 'static', material: stone });
      }
    }
    for (let k = 0; k <= PLANKS; k++) {
      const left = k === 0 ? abutments[0]! : planks[k - 1]!;
      const right = k === PLANKS ? abutments[1]! : planks[k]!;
      for (const z of [-0.6, 0.6]) b.ball(left, right, v3.add(points[k]!, [0, 0, z]));
    }

    // Posts are drawn, not simulated: one on each abutment and on every fourth plank, leaning with it. The hand ropes
    // strung between their tops are real ropes.
    for (const side of [-1, 1]) {
      const z = side * (WIDTH - 0.05);
      const endPost = (abutment: number, end: number): { body: number; top: Vec3 } => {
        const x = end * (SPAN / 2 + 0.2);
        b.visual(abutment, { type: 'cylinder', radius: 0.05, halfLength: POST / 2 }, {
          pos: [x - end * (SPAN / 2 + 0.85), DECK + POST / 2 - (DECK + THICKNESS / 2) / 2, z], material: post,
        });
        return { body: abutment, top: [x, DECK + POST, z] };
      };
      const posts = [endPost(abutments[0]!, -1)];
      for (let k = 2; k < PLANKS; k += 4) {
        const a = points[k]!;
        const c = points[k + 1]!;
        const slope = Math.atan2(c[1] - a[1], c[0] - a[0]);
        const foot = v3.lerp(a, c, 0.5);
        b.visual(planks[k]!, { type: 'cylinder', radius: 0.035, halfLength: POST / 2 }, { pos: [0, POST / 2, z], material: post });
        posts.push({ body: planks[k]!, top: [foot[0] - Math.sin(slope) * POST, foot[1] + Math.cos(slope) * POST, z] });
      }
      posts.push(endPost(abutments[1]!, 1));
      for (let i = 0; i + 1 < posts.length; i++) {
        const from = posts[i]!;
        const to = posts[i + 1]!;
        b.rope(from.body, from.top, to.body, to.top, { radius: 0.018, material: rope, rest: v3.distance(from.top, to.top) * 1.01 });
      }
    }

    // A parapet at the far end of each abutment keeps the crates from walking off: a script cannot see where they are.
    for (const side of [-1, 1]) {
      b.box([0.1, 0.4, WIDTH + 0.2], { at: [side * (SPAN / 2 + 1.68), DECK + THICKNESS / 2 + 0.4, 0], motion: 'static', material: stone });
    }

    // Single file in two lanes, spread out from the left end, so that they do not land on each other and spill.
    const starts = Array.from({ length: crates }, (_, i) => -SPAN / 2 - 1.2 + i * 0.55);
    const walkers = starts.map((x, i) => b.box([0.16, 0.16, 0.16], {
      at: [x, height(x) + THICKNESS / 2 + 0.22, i % 2 === 0 ? -0.32 : 0.32],
      density: 300,
      friction: 0.9,
      material: boxes[i % boxes.length]!,
    }));

    const BEAT = 52;
    // A script cannot see where a crate is, so it counts hops: from the start to the far end first, then end to end.
    const STRIDE = 0.38;
    const crossing = Math.round((SPAN + 2.2) / STRIDE);
    const first = starts.map((x) => Math.round((SPAN / 2 + 1.1 - x) / STRIDE));
    b.script((rt) => {
      walkers.forEach((body, i) => {
        const t = rt.tick - 90 - i * 23;
        if (t < 0 || t % BEAT !== 0) return;
        const hop = t / BEAT;
        const direction = hop < first[i]! || Math.floor((hop - first[i]!) / crossing) % 2 === 1 ? 1 : -1;
        rt.setBodyVelocity(body, [1.1 * direction, 1.7, 0], [0, 0, 0]);
      });
    });

    b.camera({ target: [0.5, 1.8, 0], distance: 14.5, yaw: 0.5, pitch: 0.25 });
    return b.build();
  },
};
