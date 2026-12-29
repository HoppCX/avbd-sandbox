// A road on a causeway, and a wall across it. Behind the wall a bank leads down again; in front of it there is none, but two long boards that reach the
// top, each wide enough for the wheels of one side. The causeway ends in a drop on all sides, so nothing leads around.
import * as quat from '../../math/quat.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint } from '../../scene/scenes/common.ts';
import { CENTRE, drivenRover } from '../../scene/scenes/rover-vehicle.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

/** Height of the causeway, half its width between the kerbs, and where it begins and ends. The rover drives towards -Z. */
const DECK = 0.45;
const WIDTH = 2.3;
const BEGIN = 5.6;
const END = -6.5;
const KERB = 0.45;
/** The far end is higher, for those who arrive in a hurry. */
const STOP = 0.65;
/** Friction of what no wheel should climb. */
const SMOOTH = 0.02;
/** The wall stands from z = 0 to z = -THICK. The bank behind it is level as far as CREST, so that a board may stick out, and ends at FOOT. */
const WALL = 0.8;
const THICK = 0.4;
const CREST = -1.1;
const FOOT = -3.8;
const BOARD: Vec3 = [0.5, 0.05, 1.4];
const CRATE = 0.27;
/** Seconds for which the rover has to stay on the other side, and after which it does not get up again. */
const STAY = 1;
const GIVE_UP = 4;

export const rover: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b, [0.72, 0.74, 0.7]);
    const road = paint(b, 'bone', { roughness: 0.95, pattern: 3 }), stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const grass = paint(b, 'sage', { roughness: 0.95 }), wood = paint(b, 'ochre', { roughness: 0.65, pattern: 1 }), crate = paint(b, 'prussian', { roughness: 0.7, pattern: 1 });
    const still = { motion: 'static' } as const;
    const middle = (BEGIN + END) / 2, half = (BEGIN - END) / 2;
    b.box([WIDTH + 0.2, DECK / 2, half + 0.2], { ...still, at: [0, DECK / 2, middle], material: road, friction: 0.9 });
    for (const side of [-1, 1]) b.box([0.1, KERB / 2, half], { ...still, at: [side * (WIDTH + 0.1), DECK + KERB / 2, middle], material: stone, friction: SMOOTH });
    for (const [z, tall] of [[BEGIN + 0.1, KERB], [END - 0.1, STOP]] as const) b.box([WIDTH + 0.2, tall / 2, 0.1], { ...still, at: [0, DECK + tall / 2, z], material: stone, friction: SMOOTH });
    // Its face is smooth, so that no wheel climbs it, and its top is not.
    b.box([WIDTH + 0.2, WALL / 2 - 0.05, THICK / 2], { ...still, at: [0, DECK + WALL / 2 - 0.05, -THICK / 2], material: stone, friction: SMOOTH });
    b.box([WIDTH + 0.2, 0.05, THICK / 2], { ...still, at: [0, DECK + WALL - 0.05, -THICK / 2], material: stone, friction: 0.8 });
    b.box([WIDTH, WALL / 2, (-THICK - CREST) / 2], { ...still, at: [0, DECK + WALL / 2, (CREST - THICK) / 2], material: grass, friction: 0.9 });
    const run = CREST - FOOT, angle = Math.atan2(WALL, run), deep = 0.4;
    b.box([WIDTH, deep, Math.hypot(run, WALL) / 2], {
      ...still, at: [0, DECK + WALL / 2 - deep * Math.cos(angle), (FOOT + CREST) / 2 + deep * Math.sin(angle)], rot: quat.fromAxisAngle([1, 0, 0], -angle), material: grass, friction: 0.9,
    });

    // Where the road goes on.
    const pole = b.box([0.02, 0.8, 0.02], { ...still, at: [-WIDTH - 0.1, DECK + KERB + 0.8, END + 0.5], material: crate });
    b.visual(pole, { type: 'box', half: [0.008, 0.17, 0.27] }, { pos: [0, 0.61, 0.29], material: crate });

    const { chassis, wheels, parts } = drivenRover(b, {
      at: [0, DECK, 4.3], drive: 6.5, torque: 60,
      materials: { body: paint(b, 'vermilion', { roughness: 0.4, metalness: 0.2 }), trim: paint(b, 'bone', { roughness: 0.5 }), tyre: paint(b, 'charcoal', { roughness: 0.95 }), hub: paint(b, 'ochre', { roughness: 0.4, metalness: 0.6 }) },
    });

    const lying = (x: number, z: number, turn: number): void => {
      b.box(BOARD, { at: [x, DECK + BOARD[1] + 0.0004, z], rot: quat.fromAxisAngle([0, 1, 0], turn), density: 350, friction: 0.9, material: wood });
    };
    lying(1.25, 1.75, -0.12);
    lying(-1.05, 1.8, 0.5);
    const box = (x: number, y: number, z: number, turn: number): void => {
      b.box([CRATE, CRATE, CRATE], { at: [x, DECK + y + CRATE + 0.0008, z], rot: quat.fromAxisAngle([0, 1, 0], turn), density: 220, friction: 0.7, material: crate });
    };
    box(-1.35, 2 * BOARD[1], 1.2, 0.4);
    box(-0.2, 0, 0.4, 0.2);
    b.camera({ target: [0.3, 0.7, 0.1], distance: 12.6, yaw: 1.15, pitch: 0.52 });
    return {
      scene: b.build(), watch: [chassis, ...wheels], fixed: parts,
      judge: (look, notes) => {
        const [x, y, z] = look.at(chassis), start = look.from(chassis)[2];
        if (y < DECK + 0.35 && (Math.abs(x) > WIDTH || z > BEGIN || z < END)) return { fill: 0, lost: 'The rover has gone over the edge.' };
        // Only positions are known, but the wheels hang below the chassis when it stands, and point to the sky when it lies on its back.
        const above = y - wheels.reduce((sum, w) => sum + look.at(w)[1] / wheels.length, 0), upright = above > 0.15;
        if (lasting(notes, 'over', above < -0.15 && look.speed(chassis) < 0.05, look.dt) >= GIVE_UP) return { fill: 0, lost: 'The rover lies on its back.' };
        // It has to get there on its wheels, not in front of a crate or on a board that the hand carries.
        if (z > -0.3 + 1) notes.helped = false;
        else if (look.held >= 0 && z > FOOT) notes.helped = true;
        if (notes.helped) return { fill: 0, say: 'without your hand' };
        const stayed = lasting(notes, 'stayed', z < FOOT && upright && y < DECK + CENTRE + 0.25, look.dt);
        return { fill: (Math.min(1, Math.max(0, (start - z) / (start - FOOT))) * 3 + Math.min(1, stayed / STAY)) / 4, done: stayed >= STAY };
      },
    };
  },
};
