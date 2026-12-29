// A trebuchet whose box is still empty. Its arm runs against a beam, always at the same angle, so the ball leaves the cup always in the same
// direction, and how fast depends only on what the box holds. Four stones weigh 1, 2, 4 and 8 parts, and each of the fifteen choices throws to a
// place of its own. The drum stands where 5 parts throw to.
import * as quat from '../../math/quat.ts';
import { SceneBuilder, type Part } from '../../scene/builder.ts';
import { floor, onAction, paint } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const PIVOT = 1.6;
const LONG = 1.9;
const SHORT = 0.75;
/** Height of the arm's end while it waits, and its angle against the beam, above the horizontal. */
const LOW = 0.35;
const STOP = 0.92;
/** Half the thickness of the arm. */
const ARM = 0.055;
/** The box: half its size, the thickness of its boards, and how far below the hinge it begins. */
const BOX: Vec3 = [0.38, 0.2, 0.36];
const BOARD = 0.025;
const HANG = 0.62;
const BALL = 0.15;
const BALL_MASS = 12;
const PLAY = 0.012;
/** kg. The smallest stone, and what they are all made of, per m^3. */
const PART = 16;
const DENSITY = 2200;
/** Where the drum stands, and on what. */
const AWAY = 4.85;
const TOWER = 1.3;
const DRUM: readonly [number, number] = [0.19, 0.36];
/** Ticks for which the trestle slides away, and its speed. */
const SLIDE = 16;
const HASTE = -5;
const YAW = -0.5;
/** A group of its own for the arm: a stone on its way into the box goes past it without a jolt, which would throw the ball out of the cup. */
const BEAM = 2;

export const trebuchet: ExerciseWork = {
  build() {
    const b = new SceneBuilder(), frame = b.anchorBody();
    floor(b, [0.74, 0.74, 0.64], 0.6);
    const timber = paint(b, 'umber', { roughness: 0.85, pattern: 1 }), pale = paint(b, 'sienna', { roughness: 0.8, pattern: 1 }), iron = paint(b, 'charcoal', { roughness: 0.4, metalness: 0.8 });
    const stone = paint(b, 'bone', { roughness: 0.95, pattern: 3 }), masonry = paint(b, 'slate', { roughness: 0.95, pattern: 3 }), red = paint(b, 'vermilion', { roughness: 0.55 });

    // Along the arm from the hinge to the cup, and off it on the side of the cup.
    const cock = Math.asin((PIVOT - LOW) / LONG), turn = quat.fromAxisAngle([0, 0, 1], cock);
    const onArm = (s: number, off = 0): Vec3 => [-Math.cos(cock) * s - Math.sin(cock) * off, PIVOT - Math.sin(cock) * s + Math.cos(cock) * off, 0];
    const half = (LONG + SHORT) / 2, elbow = onArm(-SHORT), inner = BALL + PLAY, cup = BALL + 0.03 - half;
    const wall = (pos: Vec3, size: Vec3): Part => ({ shape: { type: 'box', half: size }, pos, density: 300 });
    const arm = b.compound([
      { shape: { type: 'box', half: [half, ARM, ARM] }, density: 600, group: BEAM },
      wall([cup, ARM + 0.02, 0], [inner + 0.04, 0.02, inner + 0.04]),
      ...[-1, 1].flatMap((side) => [wall([cup + side * (inner + 0.02), ARM + 0.1, 0], [0.02, 0.06, inner + 0.04]), wall([cup, ARM + 0.1, side * (inner + 0.02)], [inner, 0.06, 0.02])]),
    ], { at: onArm((LONG - SHORT) / 2), rot: turn, mass: 8, friction: 0.2, material: pale });
    b.hinge(frame, arm, [0, PIVOT, 0], [0, 0, 1], { limit: [-(cock + STOP), 0] });
    const ball = b.sphere(BALL, { at: onArm((LONG - SHORT) / 2 - cup, ARM + 0.041 + BALL), mass: BALL_MASS, friction: 0.2, material: masonry });

    const [bx, by, bz] = BOX, middle: Vec3 = [elbow[0], elbow[1] - HANG - by, 0];
    const box = b.compound([
      { shape: { type: 'box', half: [bx, BOARD, bz] }, pos: [0, BOARD - by, 0] },
      ...[-1, 1].flatMap((side): Part[] => [
        { shape: { type: 'box', half: [BOARD, by - BOARD, bz] }, pos: [side * (bx - BOARD), BOARD, 0] },
        { shape: { type: 'box', half: [bx - 2 * BOARD, by - BOARD, BOARD] }, pos: [0, BOARD, side * (bz - BOARD)] },
      ]),
    ], { at: middle, mass: 8, friction: 0.7, material: timber });
    b.hinge(arm, box, elbow, [0, 0, 1]);
    for (const side of [-1, 1]) b.visual(box, { type: 'box', half: [0.03, (HANG + 0.12) / 2, 0.012] }, { pos: [0, by + HANG / 2, side * (bz + 0.012)], material: iron });
    b.visual(box, { type: 'cylinder', radius: 0.025, halfLength: bz + 0.03 }, { pos: [0, by + HANG, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: iron });

    // The box stands on a trestle that slides away from the visitor.
    const under = middle[1] - by, trestle = b.box([0.2, under / 2, 0.26], { at: [elbow[0], under / 2 + 0.002, 0], motion: 'kinematic', friction: 0, material: timber });

    const beam: Vec3 = [-Math.cos(STOP) * 0.55 + Math.sin(STOP) * (ARM + 0.05), PIVOT + Math.sin(STOP) * 0.55 + Math.cos(STOP) * (ARM + 0.05), 0];
    const lean = Math.atan2(beam[0], beam[1] - PIVOT), reach = Math.hypot(beam[0], beam[1] - PIVOT);
    for (const side of [-1, 1]) {
      const z = side * 0.48;
      b.box([0.06, PIVOT / 2 + 0.03, 0.05], { at: [0, PIVOT / 2 + 0.03, z], motion: 'static', material: timber });
      b.box([1.1, 0.045, 0.06], { at: [-0.25, 0.045, side * 0.6], motion: 'static', material: timber });
      b.visual(frame, { type: 'box', half: [0.04, reach / 2 + 0.05, 0.035] }, { pos: [beam[0] / 2, (PIVOT + beam[1]) / 2, z], rot: quat.fromAxisAngle([0, 0, 1], -lean), material: timber });
      b.visual(frame, { type: 'cylinder', radius: 0.05, halfLength: 0.07 }, { pos: [0, PIVOT, z], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: iron });
    }
    b.visual(frame, { type: 'cylinder', radius: 0.05, halfLength: 0.55 }, { pos: beam, rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: pale });
    b.visual(frame, { type: 'cylinder', radius: 0.025, halfLength: 0.5 }, { pos: [0, PIVOT, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: iron });

    // Across the line of sight from the box, so that a stone that is lifted straight up and moved to the side is over it.
    const right: Vec3 = [Math.cos(YAW), 0, -Math.sin(YAW)];
    [1, 2, 4, 8].forEach((parts, i) => {
      const mass = parts * PART, h = Math.cbrt(mass / DENSITY) / 2, along = [0.95, 1.35, 1.82, 2.4][i]!;
      b.box([h, h, h], { at: [elbow[0] + right[0] * along, h + 0.0004, right[2] * along], rot: quat.fromAxisAngle([0, 1, 0], YAW), mass, friction: 0.7, mask: 0xffff & ~BEAM, material: stone });
    });

    b.box([0.21, TOWER / 2, 0.21], { at: [AWAY, TOWER / 2, 0], motion: 'static', material: masonry });
    const [radius, tall] = DRUM;
    const drum = b.box([radius, tall, radius], { at: [AWAY, TOWER + tall + 0.0004, 0], mass: 8, friction: 0.6, visible: false });
    b.visual(drum, { type: 'cylinder', radius: radius * 1.1, halfLength: tall }, { material: red });
    for (const y of [-0.6, 0.6]) b.visual(drum, { type: 'cylinder', radius: radius * 1.13, halfLength: 0.02 }, { pos: [0, y * tall, 0], material: iron });

    const slide = b.memory({ from: -1 });
    const loose = onAction((rt) => {
      if (slide.from >= 0) return;
      slide.from = rt.tick;
      rt.setBodyVelocity(trestle, [0, 0, HASTE]);
    });
    b.script((rt) => {
      loose(rt);
      if (slide.from >= 0 && rt.tick === slide.from + SLIDE) rt.setBodyVelocity(trestle, [0, 0, 0]);
    });
    b.params({ substeps: 2, iterations: 10 });
    b.camera({ target: [2.1, 1.3, 0.3], distance: 8.4, yaw: YAW, pitch: 0.2 });
    return {
      scene: b.build(), watch: [ball, drum, trestle], fixed: [ball, drum, arm, box, trestle],
      judge: (look, notes) => {
        const [x, y, z] = look.at(ball), at = look.at(drum), from = look.from(drum), loosed = Math.abs(look.at(trestle)[2] - look.from(trestle)[2]) > 0.1;
        const near = (notes.near = Math.min(Number(notes.near ?? 99), Math.hypot(x - at[0], y - at[1], z - at[2])));
        if (near > 1 && Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]) > 0.12) return { fill: 0, lost: 'The ball has to hit the drum, nothing else.' };
        if (!loosed) return { fill: 0 };
        if (near > 1 && look.held >= 0) return { fill: 0, lost: 'The machine has to throw without the help of a hand.' };
        if (at[1] < from[1] - 0.6) return { fill: 1, done: true };
        const thrown = x > look.from(box)[0] + 0.4;
        // On the ground beyond the machine, or still with it although everything has come to rest.
        const over = lasting(notes, 'over', thrown ? y < BALL + 0.1 : look.speed(ball) < 0.3 || y < BALL + 0.1, look.dt);
        if (over > (thrown ? 1 : 2)) return { fill: 0, lost: !thrown ? 'That was not weight enough to throw it.' : x < AWAY ? 'Too short.' : 'Too far.' };
        return { fill: 0.5 };
      },
    };
  },
};
