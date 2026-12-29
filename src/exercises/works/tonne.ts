// A platform on two springs, and seven iron weights of which only four together make a tonne. The platform is a real balance: how far it has sunk is what
// lies on it, so a load that somebody holds up or presses down does not count.
import * as quat from '../../math/quat.ts';
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

/** From left to right, kg. 170, 210, 280 and 340 are the only ones that make a tonne. */
export const WEIGHTS = [340, 110, 420, 210, 360, 170, 280] as const;
const WANTED = 1000;
/** Seconds for which it all has to rest. */
const REST = 2;
const IRON = 7200;
/** Half the width of every weight. */
const HALF = 0.15;
/** Half the height of a weight of so many kilograms. */
export const tall = (mass: number): number => mass / (IRON * 8 * HALF * HALF);
/** Where the weights stand at the beginning: three to the left, four to the right. */
export const stand = (i: number): Vec3 => [i < 3 ? -2.5 + i * 0.42 : 1.66 + (i - 3) * 0.42, tall(WEIGHTS[i]!) + 0.0004, 0];

export const DECK = { top: 0.86, half: [1.02, 0.045, 0.3] as Vec3 };
const DECK_MASS = 60;
const BACK = -0.44;
const BEAM = 2.35;
const POST = 0.07;
const GRAVITY = 9.81;
/** How far a tonne pulls the platform down, metres. */
const SINK = 0.36;
const STIFFNESS = (WANTED * GRAVITY) / SINK;
/** What the springs bear while it swings, kg. */
const LIMIT = 1280;
/** The balance and the weights that lie there may differ by so much, kg. */
const DOUBT = 25;

export const exactlyATonne: ExerciseWork = {
  build() {
    const b = new SceneBuilder();
    floor(b);
    const wood = paint(b, 'umber', { roughness: 0.8, pattern: 1 }), plank = paint(b, 'bone', { roughness: 0.75, pattern: 1 }), stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 });
    const iron = paint(b, 'charcoal', { roughness: 0.5, metalness: 0.4 }), ring = paint(b, 'slate', { roughness: 0.4, metalness: 0.3 });
    const chalk = paint(b, 'chalk', { roughness: 0.8 }), red = paint(b, 'vermilion', { roughness: 0.5 }), steel = paint(b, 'slate', { roughness: 0.35, metalness: 0.6 });

    const [hx, hy, hz] = DECK.half, middle = DECK.top - hy, side = hx + POST + 0.02;
    for (const x of [-side, side]) {
      b.box([POST, BEAM / 2 - 0.05, POST], { at: [x, BEAM / 2 + 0.05, BACK], motion: 'static', material: wood });
      b.box([0.17, 0.05, 0.2], { at: [x, 0.05, BACK], motion: 'static', material: stone });
    }
    b.box([side + 0.2, 0.07, 0.08], { at: [0, BEAM + 0.07, BACK], motion: 'static', material: wood });

    // The deck runs along the posts and cannot tilt.
    const reach = (hz - 0.02 - (BACK - 0.06)) / 2;
    const deck = b.compound([{ shape: { type: 'box', half: [hx, hy, reach] }, pos: [0, 0, hz - 0.02 - reach] }], { at: [0, middle, 0.02], mass: DECK_MASS, material: plank, friction: 0.9 });
    b.slider(b.anchorBody(), deck, [0, middle, BACK], [0, 1, 0]);
    for (const x of [-0.7, 0.7]) {
      const length = BEAM - DECK.top;
      b.spring(b.anchorBody(), [x, BEAM, BACK], deck, [x, DECK.top, BACK], {
        stiffness: STIFFNESS / 2, rest: length - (DECK_MASS * GRAVITY) / STIFFNESS, damping: 1900, radius: 0.021, breakForce: ((LIMIT + DECK_MASS) * GRAVITY) / 2, material: steel,
      });
    }

    // A scale on the left post with a red mark for a tonne, and a needle on the deck.
    const face = BACK + POST;
    b.visual(b.anchorBody(), { type: 'box', half: [0.13, SINK / 2 + 0.06, 0.008] }, { pos: [-side, middle - SINK / 2, face + 0.008], material: chalk });
    for (let i = 0; i <= 4; i++) {
      const last = i === 4;
      b.visual(b.anchorBody(), { type: 'box', half: [last ? 0.13 : 0.05, last ? 0.018 : 0.006, 0.004] }, { pos: [-side - (last ? 0 : 0.08), middle - (SINK * i) / 4, face + 0.019], material: last ? red : iron });
    }
    b.visual(deck, { type: 'box', half: [0.08, 0.018, 0.012] }, { pos: [-hx - 0.08, 0, face + 0.02], material: red });

    const weights = WEIGHTS.map((mass, i) => {
      const h = tall(mass), [x, y, z] = stand(i);
      const body = b.compound([
        { shape: { type: 'box', half: [HALF, h, HALF] }, material: iron }, { shape: { type: 'box', half: [0.055, 0.05, 0.02] }, pos: [0, h + 0.05, 0], density: 0, visible: false },
      ], { at: [x, y, z], mass, friction: 0.7 });
      b.visual(body, { type: 'torus', radius: 0.05, tube: 0.014 }, { pos: [0, h + 0.045, 0], rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: ring });
      return body;
    });

    // A weight on its way soon hangs still, as if in thick air.
    b.params({ iterations: 20, linearDamping: 3, angularDamping: 4 });
    b.camera({ target: [0.2, 1.05, 0], distance: 7, yaw: 0.12, pitch: 0.16 });
    return {
      scene: b.build(), watch: [deck, ...weights], fixed: [deck],
      judge: (seen, notes) => {
        if (seen.stats.brokenJoints > 0) return { fill: 0, lost: 'That was too much, and the springs have snapped.' };
        const at = seen.at(deck), before = Array.isArray(notes.on) ? notes.on : WEIGHTS.map(() => 0);
        const on = weights.map((body, i) => {
          const [x, y, z] = seen.at(body), over = Math.abs(x) < hx && z > BACK && z < hz && y > at[1];
          // In the hand, or on its way: as it was. The one that is being lifted does not weigh in any more, though.
          return over && body !== seen.held ? (seen.speed(body) < 0.25 ? 1 : before[i]!) : over || seen.speed(body) > 0.25 ? before[i]! : 0;
        });
        notes.on = on;
        const moves = (notes.moves = Number(notes.moves ?? 0) + on.filter((x, i) => x !== before[i]).length);
        const load = WEIGHTS.reduce((sum, mass, i) => sum + (weights[i] !== seen.held ? mass * on[i]! : 0), 0), felt = ((seen.from(deck)[1] - at[1]) / SINK) * WANTED;
        const rested = lasting(notes, 'rested', load === WANTED && !weights.includes(seen.held) && Math.abs(felt - load) < DOUBT && seen.speed(deck) < 0.05, seen.dt);
        return { fill: load > WANTED ? 0 : (load / WANTED) * 0.8 + 0.2 * Math.min(1, rested / REST), done: rested >= REST, value: moves, say: load > 0 ? `${load.toLocaleString('en')} kg` : '' };
      },
    };
  },
};
