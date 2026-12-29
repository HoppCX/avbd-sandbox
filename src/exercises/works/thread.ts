// A weight in a web of six threads, and a bell. Two knots and the eye of the weight form a triangle, which hangs from the beam and is held aside by a
// single thread to the post. Only without that one does all of it swing over to the bell. Every other thread has a neighbour that takes its place.
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const HALF_WIDTH = 2.6;
const BEAM = 3.4;
const TIMBER = 0.09;
const UNDER = BEAM - TIMBER;

/** Where the threads end. The lines of the two that carry the triangle meet above the weight, so that everything is at rest. */
export const WEB = {
  pivot: [0.2, UNDER, 0], spare: [1.15, UNDER, 0], post: [-HALF_WIDTH + TIMBER, 2.305, 0],
  high: [-0.9, 2.1, 0], side: [-1.8, 2.056, 0], eye: [-1.15, 1.4, 0],
} as const satisfies Record<string, Vec3>;

const RADIUS = 0.3;
const HOOK: Vec3 = [1.45, 1.7, 0];
/** Radius of the bell from the crown down to the lip, at equal distances. */
const PROFILE = [0.09, 0.175, 0.212, 0.23, 0.24, 0.25, 0.262, 0.278, 0.298, 0.324, 0.36];
const DISCS = 40;
const TALL = 0.62;
/** From the hook to the crown. */
const HANGER = 0.2;
/** How far the bell has to swing aside, metres at its centre of mass. */
const RUNG = 0.1;
/** Seconds after the last cut in which it may still happen. */
const PATIENCE = 6;

export const rightThread: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b);
    const wood = paint(b, 'umber', { roughness: 0.8, pattern: 1 }), stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const red = paint(b, 'vermilion', { roughness: 0.4 }), iron = paint(b, 'charcoal', { roughness: 0.5, metalness: 0.4 });
    const bronze = paint(b, [0.74, 0.52, 0.24], { roughness: 0.35, metalness: 0.6 }), thread = paint(b, 'prussian', { roughness: 0.9 });

    const timber = (half: Vec3, at: Vec3, material = wood): number => b.box(half, { at, motion: 'static', material });
    const beam = timber([HALF_WIDTH + 0.25, TIMBER, TIMBER], [0, BEAM, 0]);
    const [left] = [-1, 1].map((side) => {
      timber([0.24, 0.09, 0.42], [side * HALF_WIDTH, 0.09, 0], stone);
      return timber([TIMBER, (UNDER - 0.18) / 2, TIMBER], [side * HALF_WIDTH, (UNDER + 0.18) / 2, 0]);
    });
    timber([0.6, 0.045, 0.045], [HALF_WIDTH - TIMBER - 0.6, HOOK[1] + 0.045, 0]);

    // The bell is turned from thin discs. What it collides with is simpler.
    const step = TALL / DISCS, top = -HANGER, middle = top - TALL / 2, eighth = quat.fromAxisAngle([0, 1, 0], Math.PI / 4);
    const skirt = (rot = quat.identity()) => ({ shape: { type: 'box' as const, half: [0.25, 0.1, 0.25] as Vec3 }, pos: [0, top - TALL + 0.1, 0] as Vec3, rot });
    const bell = b.compound([
      { shape: { type: 'box', half: [0.16, TALL / 2 - 0.1, 0.16] }, pos: [0, middle + 0.1, 0] }, skirt(), skirt(eighth),
    ], { at: HOOK, mass: 24, visible: false, friction: 0.3 });
    for (let i = 0; i < DISCS; i++) {
      const along = (i / (DISCS - 1)) * (PROFILE.length - 1), k = Math.min(PROFILE.length - 2, Math.floor(along)), radius = PROFILE[k]! + (along - k) * (PROFILE[k + 1]! - PROFILE[k]!);
      b.visual(bell, { type: 'cylinder', radius, halfLength: step / 2 + 0.001 }, { pos: [0, top - (i + 0.5) * step, 0], material: bronze });
    }
    b.visual(bell, { type: 'torus', radius: 0.35, tube: 0.022 }, { pos: [0, top - TALL + 0.02, 0], material: bronze });
    b.visual(bell, { type: 'cylinder', radius: 0.03, halfLength: HANGER / 2 }, { pos: [0, -HANGER / 2, 0], material: iron });
    b.visual(bell, { type: 'sphere', radius: 0.075 }, { pos: [0, top - TALL - 0.03, 0], material: iron });
    b.ball(b.anchorBody(), bell, HOOK);

    const { pivot, spare, post, high, side, eye } = WEB;
    const weight = b.sphere(RADIUS, { at: v3.sub(eye, [0, RADIUS + 0.06, 0]), mass: 90, material: red, friction: 0.4 });
    b.visual(weight, { type: 'torus', radius: 0.05, tube: 0.014 }, { pos: [0, RADIUS + 0.03, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: iron });
    const [upper, outer] = [high, side].map((at) => b.particle(0.035, 0.6, { at, material: iron })) as [number, number];
    const look = { radius: 0.014, material: thread };
    b.rope(beam, pivot, upper, high, look);
    b.rope(beam, spare, upper, high, { ...look, rest: v3.distance(spare, high) * 1.01 });
    b.rope(left!, post, outer, side, look);
    b.rope(upper, high, outer, side, look);
    b.rope(upper, high, weight, eye, look);
    b.rope(outer, side, weight, eye, look);

    b.params({ iterations: 20 });
    b.camera({ target: [0, 1.72, 0], distance: 8, yaw: 0.28, pitch: 0.08 });
    return {
      scene: b.build(), watch: [bell, weight], fixed: [bell, weight],
      judge: (seen, notes) => {
        const at = seen.at(bell), length = v3.distance(at, HOOK) - v3.distance(seen.from(bell), HOOK), aside = Math.hypot(at[0] - HOOK[0], at[2] - HOOK[2]);
        if (length > 0.1) return { fill: 0, lost: 'The bell has been cut down.' };
        if (seen.stats.brokenJoints > seen.strokes('cut')) return { fill: 0, lost: 'One stroke parted more than one thread.' };
        if (aside > RUNG && length < 0.05) return { fill: 1, done: true };
        const waited = lasting(notes, 'waited', seen.strokes('cut') >= 3, seen.dt);
        if (waited > PATIENCE) return { fill: 0, lost: 'Three threads are cut, and the bell is silent.' };
        return { fill: aside / RUNG };
      },
    };
  },
};
