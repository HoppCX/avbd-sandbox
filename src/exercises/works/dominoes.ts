// Dominoes in an arch on a table, with a gap in the bend that would take seven at the usual distance. Four lie ready, turned as four places in the
// bend want them, and three are enough. The scene pushes the first one. The judge wants to see the row run through from there, with nobody's help.
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const HALF: Vec3 = [0.025, 0.2, 0.1];
const SPACING = 0.18;
/** The row: a straight piece, half a circle, a straight piece. */
const RADIUS = 1.1;
const STRAIGHT = 0.3;
/** Places at the usual distance, and those of them that are empty. */
const PLACES = 23;
const GAP = [9, 15] as const;
/** Top of the table, and half its size. */
const TOP = 0.8;
const TABLE: Vec3 = [1.25, 0.03, 0.98];
const MIDDLE = -0.4;
const BALL = 0.1;
const BLOCK: Vec3 = [0.08, 0.1, 0.06];
/** Half the thickness of the laths, and how far they are from the middle. */
const LATH = 0.004;
const SEAT = 0.024;
/** The tick on which the first one is pushed, and how hard, m/s. */
const PUSH = 30;
const SPEED = 0.9;

/** The point of the row after so many metres, and where it goes from there. */
function row(s: number): { at: Vec3; along: Vec3 } {
  const bend = Math.PI * RADIUS;
  if (s < STRAIGHT) return { at: [-RADIUS, TOP, STRAIGHT - s], along: [0, 0, -1] };
  if (s > STRAIGHT + bend) return { at: [RADIUS, TOP, s - STRAIGHT - bend], along: [0, 0, 1] };
  const a = (s - STRAIGHT) / RADIUS;
  return { at: [-RADIUS * Math.cos(a), TOP, -RADIUS * Math.sin(a)], along: [Math.sin(a), 0, -Math.cos(a)] };
}

export const dominoes: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b);
    const wood = paint(b, 'umber', { roughness: 0.7, pattern: 1 }), bone = paint(b, 'bone', { roughness: 0.45 }), blue = paint(b, 'cerulean', { roughness: 0.45 }), red = paint(b, 'vermilion', { roughness: 0.35 });
    b.box(TABLE, { at: [0, TOP - TABLE[1], MIDDLE], motion: 'static', material: wood, friction: 0.6 });
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const tall = TOP / 2 - TABLE[1];
      b.box([0.05, tall, 0.05], { at: [x * (TABLE[0] - 0.1), tall, MIDDLE + z * (TABLE[2] - 0.1)], motion: 'static', material: wood });
    }
    const domino = (at: Vec3, along: Vec3, material: number): number =>
      b.box(HALF, { at: v3.add(at, [0, HALF[1] + 0.0003, 0]), rot: quat.fromAxisAngle([0, 1, 0], Math.atan2(-along[2], along[0])), density: 700, friction: 0.6, material });

    const before: number[] = [], behind: number[] = [];
    for (let i = 0; i < PLACES; i++) {
      if (i >= GAP[0] && i <= GAP[1]) continue;
      const { at, along } = row(0.02 + i * SPACING);
      (i < GAP[0] ? before : behind).push(domino(at, along, bone));
    }
    // Turned like the four that would share the gap evenly, but not in their order.
    const from = GAP[0] - 1, width = GAP[1] - GAP[0] + 2;
    const spares = [3, 1, 4, 2].map((k, i) => domino([-0.51 + 0.34 * i, TOP, -0.12], row(0.02 + (from + (k * width) / 5) * SPACING).along, blue));

    // The ball lies in a frame of laths on a block as high as half a domino, where the last one meets it from behind rather than from above.
    const z = row(0.02 + (PLACES - 1) * SPACING).at[2] + 0.26, seat = TOP + 2 * BLOCK[1], away = LATH + SEAT;
    b.box(BLOCK, { at: [RADIUS, TOP + BLOCK[1], z], motion: 'static', material: wood });
    for (const side of [-1, 1]) {
      b.box([away + LATH, LATH, LATH], { at: [RADIUS, seat + LATH, z + side * away], motion: 'static', material: wood });
      b.box([LATH, LATH, SEAT], { at: [RADIUS + side * away, seat + LATH, z], motion: 'static', material: wood });
    }
    const ball = b.sphere(BALL, { at: [RADIUS, seat + 2 * LATH + Math.sqrt(BALL ** 2 - SEAT ** 2) + 0.0003, z], density: 250, friction: 0.5, material: red });

    const first = row(0.02).along;
    b.script((rt) => { if (rt.tick === PUSH) rt.setBodyVelocity(before[0]!, v3.scale(first, SPEED), v3.scale(v3.cross([0, 1, 0], first), SPEED / HALF[1])); });
    b.params({ iterations: 12 });
    b.camera({ target: [0.05, 0.75, -0.35], distance: 5, yaw: 0, pitch: 0.72 });

    const all = [...before, ...spares, ...behind, ball];
    return {
      scene: b.build(), watch: all, fixed: [...before, ...behind, ball],
      judge: (look, notes) => {
        // The last ones lean on their neighbours: how far the middle has gone tells more than how low it is.
        const fallen = (i: number): boolean => v3.distance(look.at(i), look.from(i)) > 0.06;
        if (look.tick <= PUSH || notes.used === undefined) {
          notes.strokes = look.strokes();
          notes.used = spares.filter((i) => v3.distance(look.at(i), look.from(i)) > 0.05).length;
        }
        // Only what stands there when the row begins to fall counts.
        if (look.held >= 0 || look.strokes() > Number(notes.strokes)) return { fill: 0, lost: 'Hands off once time runs. The row has to do it alone.' };
        const down = look.at(ball)[1] < seat, ran = before.every(fallen);
        if (!ran && (down || behind.some(fallen))) return { fill: 0, lost: 'The row has to fall from its beginning.' };
        const fell = [...before, ...behind].filter(fallen).length;
        if (down && ran && behind.every(fallen)) return { fill: 1, done: true, value: Number(notes.used) };
        const still = lasting(notes, 'still', look.tick > PUSH + 30 && all.every((i) => look.speed(i) < 0.02), look.dt);
        return { fill: (0.9 * fell) / (before.length + behind.length), ...(still > 1 && { lost: 'The row has stopped.' }) };
      },
    };
  },
};
