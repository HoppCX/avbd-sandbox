// A suspension bridge that carries four lorries, each heavier than the one before, and is not strong enough for the last.
//
// The deck is a row of slabs on ball sockets, hung from two cables by ropes that break above a set force. A cable is a line of light clamps
// joined by ropes; it has to hold hundreds of times the weight of a clamp. When one hanger goes, its neighbours take over the load, and go too.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption, Vec3 } from '../types.ts';
import * as quat from '../../math/quat.ts';
import * as v3 from '../../math/vec.ts';
import { floor, onAction, paint, paints, read } from './common.ts';

const STRENGTH: SceneOption = { id: 'strength', label: 'Hanger strength (kN)', min: 5, max: 60, step: 1, value: 19 };
const LOAD: SceneOption = { id: 'load', label: 'Last lorry (t)', min: 1, max: 20, step: 0.5, value: 9 };

const SLABS = 16;
const SPAN = 16;
const DECK = 3.2;
const THICK = 0.14;
const WIDE = 1.15;
const TOWER = 7.4;
/** Height of the cables above the deck in the middle. */
const LOWEST = 0.75;
const APPROACH = 13;
const SPEED = 1.7;
const WHEEL = 0.26;

/** Height of the cables: a parabola between the tops of the towers. */
const cable = (x: number): number => DECK + LOWEST + (TOWER - DECK - LOWEST) * (2 * x / SPAN) ** 2;

export const suspension: SceneDef = {
  id: 'suspension',
  title: 'Suspension bridge',
  category: 'machines',
  caption: 'Four lorries, each heavier than the one before, drive onto a bridge that hangs by ropes. When one rope snaps, its neighbours have to take over.',
  hint: 'Cut a hanger while they cross, or make the hangers stronger and see how much the bridge can bear. Space stops the lorries.',
  keys: [' '],
  controls: { action: 'Stop or start the lorries' },
  options: [LOAD, STRENGTH],
  build(options) {
    const heaviest = read(options, LOAD) * 1000;
    const hanger = read(options, STRENGTH) * 1000;
    const b = new SceneBuilder();
    floor(b, [0.7, 0.74, 0.74]);
    const stone = paint(b, [0.68, 0.63, 0.55], { roughness: 0.9, pattern: 3 });
    const iron = paint(b, 'vermilion', { roughness: 0.45, metalness: 0.2 });
    const wire = paint(b, 'charcoal', { roughness: 0.5, metalness: 0.6 });
    const deck = paints(b, ['slate', [0.38, 0.42, 0.46]], { roughness: 0.85, pattern: 3 });
    const bodies = paints(b, ['verdigris', 'ochre', 'teal', 'prussian'], { roughness: 0.4 });
    const cargo = paint(b, 'umber', { roughness: 0.8, pattern: 1 });
    const tyre = paint(b, 'charcoal', { roughness: 0.95 });

    const anchor = b.anchorBody();
    // Those who make it across are stopped at the end.
    b.box([0.1, 0.35, WIDE], { at: [SPAN / 2 + APPROACH - 0.1, DECK + THICK / 2 + 0.35, 0], motion: 'static', material: iron });
    for (const side of [-1, 1]) {
      b.box([APPROACH / 2, (DECK + THICK / 2) / 2, WIDE + 0.35], { at: [side * (SPAN / 2 + APPROACH / 2 + 0.01), (DECK + THICK / 2) / 2, 0], motion: 'static', friction: 0.9, material: stone });
      for (const z of [-1, 1]) {
        b.box([APPROACH / 2, 0.09, 0.05], { at: [side * (SPAN / 2 + APPROACH / 2 + 0.01), DECK + THICK / 2 + 0.09, z * WIDE], motion: 'static', friction: 0.2, material: stone });
        b.box([0.14, TOWER / 2, 0.14], { at: [side * (SPAN / 2 + 0.2), TOWER / 2 + 0.1, z * (WIDE + 0.3)], motion: 'static', material: iron });
        // The outer end of the cable, from the tower to the ground of the abutment, only looks as if it did something.
        const top: Vec3 = [side * (SPAN / 2 + 0.2), TOWER, z * (WIDE + 0.3)], end: Vec3 = [side * (SPAN / 2 + 5.4), DECK + 0.1, z * (WIDE + 0.3)];
        b.visual(anchor, { type: 'cylinder', radius: 0.035, halfLength: v3.distance(top, end) / 2 }, { pos: v3.lerp(top, end, 0.5), rot: quat.fromTo([0, 1, 0], v3.normalize(v3.sub(end, top))), material: wire });
      }
      for (const y of [DECK + 2.6, TOWER - 0.1]) b.visual(anchor, { type: 'box', half: [0.1, 0.12, WIDE + 0.3] }, { pos: [side * (SPAN / 2 + 0.2), y, 0], material: iron });
    }

    const pitch = SPAN / SLABS;
    const slabs = Array.from({ length: SLABS }, (_, i) => b.compound([
      { shape: { type: 'box', half: [pitch / 2 - 0.012, THICK / 2, WIDE + 0.12] } },
      ...[-1, 1].map((z) => ({ shape: { type: 'box' as const, half: [pitch / 2 - 0.012, 0.09, 0.05] as Vec3 }, pos: [0, THICK / 2 + 0.09, z * WIDE] as Vec3, material: iron, friction: 0.2 })),
    ], { at: [(i - (SLABS - 1) / 2) * pitch, DECK, 0], mass: 240, friction: 0.9, material: deck[i % 2]! }));
    // The far end lies on a ledge. Fixed at both ends, the deck itself would be stretched like a cable, and tear.
    b.box([0.14, 0.12, WIDE], { at: [SPAN / 2 - 0.13, DECK - THICK / 2 - 0.123, 0], motion: 'static', friction: 0.3, material: stone });
    // Between the slabs it resists bending, which spreads the load of an axle over several hangers.
    for (const z of [-0.95, 0.95]) b.ball(anchor, slabs[0]!, [-SPAN / 2, DECK, z]);
    for (let i = 1; i < SLABS; i++) {
      b.weld(slabs[i - 1]!, slabs[i]!, [(i - SLABS / 2) * pitch, DECK, 0], { angularStiffness: 3e5, breakForce: 150_000, breakTorque: 60_000 });
    }

    for (const side of [-1, 1]) {
      const z = side * (WIDE + 0.12);
      const top = (end: number): Vec3 => [end * (SPAN / 2 + 0.2), TOWER, side * (WIDE + 0.3)];
      let from = anchor, at = top(-1);
      for (let i = 0; i < SLABS; i++) {
        const x = (i - (SLABS - 1) / 2) * pitch;
        const point: Vec3 = [x, cable(x), z];
        const clamp = b.sphere(0.06, { at: point, mass: 12, material: wire });
        b.rope(from, at, clamp, point, { radius: 0.035, material: wire });
        b.rope(clamp, point, slabs[i]!, [x, DECK, z], { radius: 0.014, material: wire, breakForce: hanger });
        from = clamp;
        at = point;
      }
      b.rope(from, at, anchor, top(1), { radius: 0.035, material: wire });
    }

    // The lorries wait in line on the left. What they carry grows with its weight.
    const motors: number[] = [];
    [0.22, 0.33, 0.55, 1].forEach((share, k) => {
      const mass = Math.max(700, heaviest * share);
      const family = b.newFamily();
      const x = -SPAN / 2 - 1.3 - k * 2.75;
      const floorAt = DECK + THICK / 2 + WHEEL;
      const load = 0.16 + 0.3 * Math.cbrt(mass / 9000);
      const lorry = b.compound([
        { shape: { type: 'box', half: [1.0, 0.09, 0.5] }, material: tyre },
        { shape: { type: 'box', half: [0.27, 0.34, 0.5] }, pos: [0.76, 0.4, 0], material: bodies[k]! },
        { shape: { type: 'box', half: [0.7, load, 0.52] }, pos: [-0.27, 0.11 + load, 0], material: cargo },
      ], { at: [x, floorAt + 0.1, 0], mass: mass * 0.86, family, friction: 0.6 });
      for (const end of [-0.62, 0.62]) {
        for (const z of [-0.6, 0.6]) {
          const hub: Vec3 = [x + end, floorAt, z];
          const wheel = b.sphere(WHEEL, { at: hub, mass: mass * 0.035, friction: 1.1, family, visible: false });
          b.visual(wheel, { type: 'cylinder', radius: WHEEL, halfLength: 0.09 }, { rot: quat.fromAxisAngle([1, 0, 0], Math.PI / 2), material: tyre });
          b.visual(wheel, { type: 'box', half: [0.15, 0.03, 0.095] }, { material: deck[0]! });
          // Rolling towards +X turns a wheel negatively about +Z.
          motors.push(b.hinge(lorry, wheel, hub, [0, 0, 1], { motor: { speed: 0, maxTorque: mass * 0.8 } }));
        }
      }
    });

    const drive = b.memory({ stopped: false, speed: 0 });
    const toggle = onAction(() => { drive.stopped = !drive.stopped; });
    b.script((rt) => {
      toggle(rt);
      // They pull away and brake gently: 1.5 m/s per second.
      const wanted = drive.stopped || rt.tick < 20 ? 0 : SPEED;
      drive.speed += Math.max(-0.025, Math.min(0.025, wanted - drive.speed));
      for (const joint of motors) rt.setMotorSpeed(joint, -drive.speed / WHEEL);
    });

    b.params({ substeps: 4, iterations: 10 });
    b.headroom(512);
    b.camera({ target: [-2.4, 4.8, 1.2], distance: 25, yaw: 0.42, pitch: 0.1 });
    return b.build();
  },
};
