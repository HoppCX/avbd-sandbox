// The track loader does its work with nothing but tracks, cylinders and friction: it has to drive, to turn, to hold what it lifts, and to fill the tray.
import { beforeAll, describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { loader } from '../../src/scene/scenes/loader-machine.ts';
import { stones } from '../../src/scene/scenes/loader.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { Driver } from '../machines.ts';

const AHEAD: Vec3 = [0, 0, -1];
/** The machine by itself on a level floor. */
function alone(): { drive: Driver; machine: ReturnType<typeof loader>; strayed: () => number } {
  const b = new SceneBuilder();
  b.ground({ friction: 0.45 });
  const machine = loader(b);
  b.params({ substeps: 2 });
  const drive = new Driver(b.build());
  // In the first moments the springs of the idlers take up what slack the tracks were built with.
  drive.drive(1);
  drive.worstJoint = 0;
  /** How far the worst shoe has moved sideways out of its track, m. */
  const strayed = (): number => {
    const right = drive.way(machine.chassis, [1, 0, 0]), at = drive.pos(machine.chassis);
    const aside = machine.shoes.map((s) => v3.dot(v3.sub(drive.pos(s), at), right));
    const built = machine.shoes.map((s) => drive.scene.bodies[s]!.pos[0]);
    return Math.max(...aside.map((x, i) => Math.abs(x - built[i]!)));
  };
  return { drive, machine, strayed };
}

describe('the machine', () => {
  it('stands still, drives straight ahead and back, and stops', () => {
    const { drive, machine: { chassis } } = alone();
    const start = drive.pos(chassis);
    drive.drive(5);
    expect(v3.distance(start, drive.pos(chassis))).toBeLessThan(0.005);
    expect(v3.length(drive.vel(chassis))).toBeLessThan(0.002);
    drive.drive(3, { y: 1 });
    const [x, , z] = drive.pos(chassis);
    expect(z - start[2]).toBeLessThan(-4);
    expect(Math.abs(x - start[0])).toBeLessThan(0.15);
    drive.drive(1.5);
    expect(v3.length(drive.vel(chassis))).toBeLessThan(0.02);
    drive.drive(2, { y: -1 });
    expect(drive.pos(chassis)[2]).toBeGreaterThan(z + 1);
    expect(drive.worstJoint).toBeLessThan(0.004);
  }, 60_000);

  it('turns on the spot both ways without losing a track', () => {
    const { drive, machine: { chassis }, strayed } = alone();
    const start = drive.pos(chassis);
    let turned = 0, worst = 0;
    const watch = (): void => {
      turned -= drive.spin(chassis)[1] * drive.world.params.dt;
      worst = Math.max(worst, strayed());
    };
    drive.drive(4, { x: 1 }, watch);
    expect(turned).toBeGreaterThan(Math.PI / 2);
    const right = turned;
    drive.drive(5, { x: -1 }, watch);
    expect(turned).toBeLessThan(right - Math.PI / 2);
    expect(Math.hypot(drive.pos(chassis)[0] - start[0], drive.pos(chassis)[2] - start[2])).toBeLessThan(1.2);
    expect(worst).toBeLessThan(0.02);
    expect(drive.worstJoint).toBeLessThan(0.004);
  }, 60_000);

  it('lifts with a level bucket, holds it without sinking, and tips it as told', () => {
    const { drive, machine: { bucket } } = alone();
    const nose = (): number => Math.asin(drive.way(bucket, AHEAD)[1]);
    let tilt = 0;
    drive.drive(4, { ry: 1 }, () => { tilt = Math.max(tilt, Math.abs(nose())); });
    expect(tilt).toBeLessThan(0.03);
    const high = drive.pos(bucket)[1];
    expect(high).toBeGreaterThan(2.4);
    drive.drive(5);
    expect(Math.abs(drive.pos(bucket)[1] - high)).toBeLessThan(0.002);
    drive.drive(1.5, { rx: 1 });
    expect(nose()).toBeCloseTo(-0.8, 1);
    drive.drive(2.2, { rx: -1 });
    expect(nose()).toBeCloseTo(0.6, 1);
    drive.drive(4, { ry: -1 });
    expect(nose()).toBeCloseTo(0.6, 1);
    expect(drive.worstJoint).toBeLessThan(0.004);
  }, 60_000);
});

describe('the yard', () => {
  let scene: SceneDesc, drive: Driver, heap: number[], chassis: number, bucket: number, pan: number;
  beforeAll(() => {
    scene = findScene('loader')!.build({});
    drive = new Driver(scene);
    chassis = scene.follow!;
    const heaviest = (mass: number): number => scene.bodies.findIndex((b) => Math.abs(b.mass - mass) < 1e-9);
    bucket = heaviest(300);
    pan = heaviest(200);
    const first = scene.bodies.findIndex((b, i) => i > bucket && b.motion === 'static') + 3;
    heap = stones().map((_, i) => first + i);
  });
  /** Stones that lie less than `reach` from the middle of a body, and at least 0.4 m above the ground if `lifted`. */
  const near = (body: number, reach: number, lifted: boolean): number =>
    heap.filter((s) => v3.distance(drive.pos(s), drive.pos(body)) < reach && (!lifted || drive.pos(s)[1] > 0.4)).length;
  /** Drives and steers towards a point on the ground, as a visitor does who looks where he is going. */
  const headFor = (x: number, z: number, seconds: number, y: number, ry = 0): void => {
    for (let t = 0; t < seconds; t += 0.1) {
      const [px, , pz] = drive.pos(chassis), nose = drive.way(chassis, AHEAD);
      const off = Math.atan2(nose[0] * (z - pz) - nose[2] * (x - px), nose[0] * (x - px) + nose[2] * (z - pz));
      drive.drive(0.1, { x: Math.max(-1, Math.min(1, 2 * off)), y: Math.abs(off) > 0.4 ? 0 : y, ry });
    }
  };

  it('has a heap that lies still', () => {
    const before = heap.map((s) => drive.pos(s));
    drive.drive(3);
    const moved = heap.map((s, i) => v3.distance(drive.pos(s), before[i]!)).sort((p, q) => p - q);
    expect(moved.at(-1)).toBeLessThan(0.12);
    expect(moved[Math.floor(0.9 * moved.length)]).toBeLessThan(0.01);
  }, 60_000);

  it('digs a load, carries it to the tray and weighs it', () => {
    const empty = drive.pos(pan)[1];
    drive.drive(3.4, { y: 1 });
    drive.drive(0.8, { y: 0.6, rx: -0.6, ry: 0.3 });
    drive.drive(1, { y: 0.1, rx: -1, ry: 0.3 });
    drive.drive(2.2, { y: -1, ry: 0.6 });
    drive.drive(2.5, { ry: 1 });
    const load = near(bucket, 1.2, true);
    expect(load).toBeGreaterThan(25);
    const high = drive.pos(bucket)[1];
    drive.drive(2);
    expect(Math.abs(drive.pos(bucket)[1] - high)).toBeLessThan(0.005);

    const [tx, , tz] = drive.pos(pan);
    headFor(tx, tz, 3, 0);
    for (let i = 0; i < 40 && v3.distance(drive.pos(chassis), [tx, 0.8, tz]) > 3.1; i++) headFor(tx, tz, 0.1, 0.6);
    drive.drive(0.8);
    expect(near(bucket, 1.2, true)).toBeGreaterThan(0.85 * load);
    drive.drive(1.8, { rx: 1 });
    drive.drive(2);
    const filled = near(pan, 1.6, false);
    console.log(`${load} stones lifted, ${filled} in the tray, which sank by ${(empty - drive.pos(pan)[1]).toFixed(2)} m; joints ${(drive.worstJoint * 1000).toFixed(1)} mm`);
    expect(filled).toBeGreaterThan(0.7 * load);
    expect(drive.pos(pan)[1]).toBeLessThan(empty - 0.08);
    expect(drive.worstJoint).toBeLessThan(0.008);
  }, 120_000);
});
