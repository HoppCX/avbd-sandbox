// Half a tonne of iron on a light chain, a hand's breadth above a dish of printer's ink. As VBD the joints are springs of a fixed stiffness: the chain
// gives by its load over that stiffness, whatever the number of sweeps, and the weight hangs in the ink. AVBD learns the force, and a few sweeps do.
import { SceneBuilder } from '../../scene/builder.ts';
import { floor, paint } from '../../scene/scenes/common.ts';
import type { Vec3 } from '../../scene/types.ts';
import { lasting } from '../score.ts';
import type { ExerciseWork } from '../types.ts';

const LINKS = 36;
const LINK = 0.037;
const RADIUS = 0.25;
/** Of the ink. The dish stands on a plinth. */
const LEVEL = 0.34;
/** Between the weight and the ink, metres. The chain gives 0.18 with VBD at any count, and with AVBD 0.12 divided by the number of sweeps. */
const GAP = 0.05;
/** 1/s. Without it, a chain with very few sweeps may bounce for ever or not, depending on how it began. */
const DRAG = 3;
/** Seconds for which the weight has to stay clear. */
const HOLD = 5;
/** Half the way between the posts, and half their thickness. */
const SPAN = 0.68;
const POST = 0.05;

export const sweeps: ExerciseWork = {
  build() {
    const b = new SceneBuilder(), stand = b.anchorBody();
    floor(b);
    const timber = paint(b, 'umber', { roughness: 0.8, pattern: 1 }), stone = paint(b, 'slate', { roughness: 0.95, pattern: 3 }), iron = paint(b, 'charcoal', { roughness: 0.35, metalness: 0.7 });
    const steel = paint(b, 'slate', { roughness: 0.3, metalness: 0.8 }), ink = paint(b, 'vermilion', { roughness: 0.45 });

    const top = LEVEL + GAP + 2 * RADIUS + LINKS * LINK, beam = top + 0.09;
    for (const side of [-1, 1]) {
      b.box([POST, beam / 2, POST], { at: [side * SPAN, beam / 2, 0], motion: 'static', material: timber });
      b.box([0.075, 0.04, 0.3], { at: [side * SPAN, 0.04, 0], motion: 'static', material: timber });
    }
    b.box([SPAN + 0.16, 0.055, 0.065], { at: [0, beam + 0.055, 0], motion: 'static', material: timber });
    b.visual(stand, { type: 'cylinder', radius: 0.022, halfLength: 0.05 }, { pos: [0, beam - 0.045, 0], material: iron });

    b.visual(stand, { type: 'cylinder', radius: 0.34, halfLength: (LEVEL - 0.06) / 2 }, { pos: [0, (LEVEL - 0.06) / 2, 0], material: stone });
    b.visual(stand, { type: 'cylinder', radius: 0.5, halfLength: 0.035 }, { pos: [0, LEVEL - 0.037, 0], material: stone });
    b.visual(stand, { type: 'torus', radius: 0.49, tube: 0.018 }, { pos: [0, LEVEL - 0.008, 0], material: stone });
    b.visual(stand, { type: 'cylinder', radius: 0.485, halfLength: 0.01 }, { pos: [0, LEVEL - 0.01, 0], material: ink });

    const points = Array.from({ length: LINKS + 1 }, (_, i): Vec3 => [0, top - i * LINK, 0]);
    const weight = b.sphere(RADIUS, { at: [0, LEVEL + GAP + RADIUS, 0], mass: 500, material: iron });
    b.chain(points, { radius: 0.013, linkMass: 0.1, material: steel, from: stand, to: weight });

    b.params({ method: 'vbd', iterations: 10, linearDamping: DRAG });
    // To the right of the caption, because the inspector is open and moves everything to the left.
    b.camera({ target: [-0.44, 1.06, 0.16], distance: 4.8, yaw: 0.35, pitch: 0.13 });
    return {
      scene: b.build(), watch: [weight],
      judge: (look, notes) => {
        const { method, iterations } = look.params, settings = `${method} ${iterations}`, clear = look.from(weight)[1] - look.at(weight)[1] < GAP;
        const dry = lasting(notes, 'dry', clear && notes.settings === settings, look.dt);
        notes.settings = settings;
        return { fill: dry / HOLD, done: dry >= HOLD, value: iterations, say: dry >= 1 ? `clear for ${Math.floor(dry)} s` : '' };
      },
    };
  },
};
