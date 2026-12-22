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

/** Points along the parabolic sag, equally spaced by arc length, from the left abutment to the right. */
function profile(): Vec3[] {
  const height = (x: number): number => DECK - SAG * (1 - (2 * x / SPAN) ** 2);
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
    const wood = paints(b, ['sienna', 'umber', 'ochre'], { roughness: 0.8, pattern: 1 });
    const stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const rope = paint(b, 'bone', { roughness: 0.9 });
    const post = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const boxes = paints(b, ['vermilion', 'verdigris', 'prussian', 'ochre'], { roughness: 0.6, pattern: 1 });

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
      planks.push(b.box([v3.distance(a, c) / 2 - 0.012, THICKNESS / 2, WIDTH], {
        at: centre,
        rot: quat.fromAxisAngle([0, 0, 1], Math.atan2(c[1] - a[1], c[0] - a[0])),
        mass: 9,
        friction: 0.9,
        material: wood[k % wood.length]!,
      }));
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

    const walkers = Array.from({ length: crates }, (_, i) => b.box([0.16, 0.16, 0.16], {
      at: [-SPAN / 2 - 1.4 + (i % 3) * 0.45, DECK + THICKNESS / 2 + 0.17 + Math.floor(i / 3) * 0.34, ((i % 2) - 0.5) * 0.5],
      density: 300,
      friction: 0.9,
      material: boxes[i % boxes.length]!,
    }));

    const BEAT = 52;
    b.script((rt) => {
      walkers.forEach((body, i) => {
        // Each crate hops on its own beat; the whole party turns round after thirty hops.
        const t = rt.tick - 90 - i * 23;
        if (t < 0 || t % BEAT !== 0) return;
        const direction = Math.floor(t / BEAT / 30) % 2 === 0 ? 1 : -1;
        rt.setBodyVelocity(body, [1.1 * direction, 1.9, 0], [0, 0, 0]);
      });
    });

    b.camera({ target: [0.5, 1.8, 0], distance: 14.5, yaw: 0.5, pitch: 0.25 });
    return b.build();
  },
};
