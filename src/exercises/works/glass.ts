// A glass ball on a ramp, a gap, and three boards of which none reaches across. Two of them, put half over the edges, balance; the third bridges
// what is left between them and would tip both, if their ends did not hang on ropes from the beam. The ball rolls behind the middle of the boards,
// so that it passes the ropes, and the half of a board that lies on the rock keeps it from rolling over.
import * as quat from '../../math/quat.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { PIGMENT, floor, paint } from '../../scene/scenes/common.ts';
import type { Quat, Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

/** Half of what is between the places for boards on both sides, and the height of the rock. */
const EDGE = 1.4;
const TOP = 1;
/** The rock reaches a little further than the place that boards snap to, so that one that lies half over the edge does not tip by itself. */
const BROW = 0.04;
/** Half of a board. A piece that is set by hand snaps to steps of this size and to edges, see src/app/building.ts. */
const BOARD: Vec3 = [1, 0.025, 0.34];
/** Where boards may lie on the rock: from the edge to the ramp, and as wide as they are. */
const LANE = 2 * BOARD[0];
const LIP = EDGE + BOARD[0];
const DECK = TOP + 2 * BOARD[1];
const BALL = 0.14;
/** The line of the ball. */
const TRACK = -0.155;
const SLOPE = 0.58;
const BEAM = 2.45;
/** Ticks before the gate opens, and while it rises. */
const WAIT = 60;
const RISE = 24;
/** Seconds that the ball has to lie on the cushions, and that it may get no further anywhere else. */
const REST = 1.5;
const STUCK = 3;

const X_TO_Z: Quat = quat.fromAxisAngle([1, 0, 0], Math.PI / 2);
const Y_TO_X: Quat = quat.fromAxisAngle([0, 0, 1], Math.PI / 2);

export const glass: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    const ground = floor(b, [0.72, 0.74, 0.7]);
    const rock = paint(b, 'slate', { roughness: 0.95, pattern: 3 }), dark = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const woods = [PIGMENT.ochre, [0.75, 0.52, 0.24], [0.86, 0.68, 0.38]].map((c) => paint(b, c as Vec3, { roughness: 0.65, pattern: 1 })), pale = paint(b, 'bone', { roughness: 0.7, pattern: 1 });
    const iron = paint(b, 'charcoal', { roughness: 0.4, metalness: 0.6 }), red = paint(b, 'vermilion', { roughness: 0.95 });
    const clear = paint(b, [0.8, 0.92, 0.93], { roughness: 0.06 });
    const fixed: number[] = [ground];
    const still = (half: Vec3, at: Vec3, material: number, rot?: Quat, friction = 0.7): number => {
      const body = b.box(half, { at, motion: 'static', material, friction, ...(rot && { rot }) });
      fixed.push(body);
      return body;
    };

    for (const side of [-1, 1]) {
      const at = (d: number, y: number, z: number): Vec3 => [side * (EDGE + LANE / 2 + d), y, z];
      // The boards snap to this one: half over its edge, or right on it.
      still([LANE / 2, 0.14, BOARD[2]], at(0, TOP - 0.14, 0), rock);
      still([BROW / 2, 0.14, BOARD[2]], at(-(LANE + BROW) / 2, TOP - 0.14, 0), rock);
      still([LANE / 2 - 0.01, 0.17, 0.3], at(0.01, TOP - 0.17, -BOARD[2] - 0.3), rock);
      still([LANE / 2 - 0.01, 0.2, 0.67], at(0.03, TOP - 0.48, -0.3), rock);
      still([LANE / 2 + 0.02, 0.16, 0.71], at(0.05, 0.16, -0.27), rock);
      // A kerb behind the ball. The one on the other side is a funnel for a ball that has strayed.
      const flare = side > 0 ? 0.16 : 0;
      still([BOARD[0] / 2, 0.05, 0.035], at(-LANE / 4 + 0.02, TOP + 0.05, -BOARD[2] - 0.045 - flare / 2), rock, quat.fromAxisAngle([0, 1, 0], -flare), 0.1);
    }

    // The ramp, whose lower end is as high as a board that lies in front of it.
    const down = quat.fromAxisAngle([0, 0, 1], -SLOPE), along: Vec3 = [Math.cos(SLOPE), -Math.sin(SLOPE), 0], up: Vec3 = [Math.sin(SLOPE), Math.cos(SLOPE), 0];
    const ramp = (s: number, h: number, z: number): Vec3 => [-LIP - s * along[0] + h * up[0], DECK - s * along[1] + h * up[1], z];
    still([0.53, 0.03, 0.22], ramp(0.53, -0.03, TRACK), pale, down);
    for (const z of [-1, 1]) still([0.53, 0.09, 0.015], ramp(0.53, 0.03, TRACK + z * 0.235), pale, down);
    still([0.05, 0.17, 0.18], [-LIP - 0.88, TOP + 0.12, TRACK], dark);
    const START = 0.8;
    const ball = b.sphere(BALL, { at: ramp(START, BALL + 0.0005, TRACK), density: 3000, friction: 0.5, material: clear });
    const gate = b.box([0.012, 0.14, 0.19], { at: ramp(START - BALL - 0.014, 0.142, TRACK), rot: down, motion: 'kinematic', friction: 0, material: dark });
    fixed.push(ball, gate);

    // Cushions on the other side: a sill, a flat one, and bolsters around it.
    still([0.03, DECK / 2 - TOP / 2, 0.36], [LIP + 0.03, (TOP + DECK) / 2, TRACK / 2], pale);
    const soft = (radius: number, half: number, at: Vec3, rot: Quat): void => { fixed.push(b.capsule(radius, half, { at, rot, motion: 'static', material: red, friction: 1 })); };
    soft(0.12, 0.26, [LIP + 0.76, TOP + 0.1, TRACK], X_TO_Z);
    for (const z of [-1, 1]) soft(0.07, 0.3, [LIP + 0.42, TOP + 0.06, TRACK + z * 0.3], Y_TO_X);
    still([0.35, 0.01, 0.3], [LIP + 0.41, TOP + 0.013, TRACK], red, quat.fromAxisAngle([0, 0, 1], -0.05), 1);

    // The beam above the gap, on two gallows behind it. Ropes may be tied to these.
    const beam = (half: Vec3, at: Vec3): number => b.box(half, { at, motion: 'static', material: dark, friction: 0.6 });
    beam([EDGE + 0.75, 0.06, 0.06], [0, BEAM, 0]);
    for (const x of [-EDGE - 0.5, EDGE + 0.5]) {
      beam([0.06, (BEAM + 0.18 - TOP) / 2, 0.06], [x, (BEAM + 0.18 + TOP) / 2, -0.7]);
      beam([0.05, 0.06, 0.42], [x, BEAM + 0.12, -0.34]);
    }

    for (const x of [-0.7, 0.7]) still([0.05, 0.04, 1.1], [x, 0.04, 1.87], dark);
    const boards = [1.15, 1.87, 2.59].map((z, i) => {
      const board = b.box(BOARD, { at: [0, 0.08 + BOARD[1] + 0.0004, z], density: 450, friction: 0.6, material: woods[i]! });
      for (const x of [-1, 1]) b.visual(board, { type: 'cylinder', radius: 0.04, halfLength: 0.001 }, { pos: [x * (BOARD[0] - 0.1), BOARD[1] + 0.0008, 0], material: iron });
      return board;
    });

    b.script((rt) => {
      if (rt.tick === WAIT) rt.setBodyVelocity(gate, [up[0], up[1], 0]);
      if (rt.tick === WAIT + RISE) rt.setBodyVelocity(gate, [0, 0, 0]);
    });
    b.params({ iterations: 20 });
    b.camera({ target: [-0.35, 0.95, 0.5], distance: 8, yaw: 0.2, pitch: 0.5 });
    return {
      scene: b.build(), watch: [ball, ...boards], fixed,
      judge: (look, notes) => {
        const [x, y] = look.at(ball), started = x - look.from(ball)[0] > 0.1;
        if (y < TOP) return { fill: 0, lost: 'The glass ball lies in the gorge.' };
        const there = x > LIP + BALL / 2;
        // Once the ball is on its way nobody may lend a hand, nor stop time and lay the boards anew in front of it.
        const strokes = look.strokes(), rolling = x > -LIP && !there;
        if (!rolling) notes.strokes = strokes;
        if (rolling && (boards.includes(look.held) || strokes > Number(notes.strokes ?? 0))) return { fill: 0, lost: 'The bridge has to hold without a hand.' };
        const far = Number(notes.far ?? -Infinity), onward = x > far + 0.02;
        if (onward) notes.far = x;
        if (lasting(notes, 'stuck', started && !there && !onward, look.dt) > STUCK) return { fill: 0, lost: 'The glass ball has come to rest on the way.' };
        const lain = lasting(notes, 'lain', there, look.dt);
        return { fill: 0.8 * Math.min(1, Math.max(0, (x + LIP) / (2 * LIP))) + 0.2 * Math.min(1, lain / REST), done: lain >= REST };
      },
    };
  },
};
