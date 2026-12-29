// The crane has to do what its driver wants: lift, hold still, put down where it is meant to, and swing the ball. And to stand by itself, unless overdone.
import { describe, expect, it } from 'vitest';
import { findScene } from '../../src/scene/catalog.ts';
import type { Hold, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { Driver } from '../machines.ts';

/** What the script of the scene keeps in mind. */
interface Crab { angle: number; out: number; length: number; slew: number }

/** A driver who can find a place, given as in the scene by the angle round the mast and the distance from it. */
class Operator {
  readonly scene: SceneDesc;
  readonly driver: Driver;
  readonly hold: Hold;
  readonly crab: Crab;

  constructor(courses: number) {
    this.scene = findScene('crane')!.build({ courses });
    this.driver = new Driver(this.scene);
    [this.hold, this.crab] = this.scene.memory as [Hold, Crab];
  }

  /** The dynamic body that was built next to this place. */
  near(angle: number, out: number, y: number): number {
    const at: Vec3 = [out * Math.sin(angle), y, -out * Math.cos(angle)];
    const far = this.scene.bodies.map((b) => (b.motion === 'dynamic' ? v3.distance(b.pos, at) : Infinity));
    return far.indexOf(Math.min(...far));
  }

  go(angle: number, out: number): void {
    const { crab, driver } = this;
    const push = (x: number): number => Math.max(-1, Math.min(1, x));
    for (let i = 0; i < 900 && (Math.abs(angle - crab.angle) > 0.004 || Math.abs(out - crab.out) > 0.01 || Math.abs(crab.slew) > 0.01); i++) {
      driver.drive(1 / 60, { x: push(3 * (angle - crab.angle) - 2.4 * crab.slew), y: push(1.5 * (out - crab.out)) });
    }
    driver.drive(3);
  }

  pick(): void {
    for (let i = 0; i < 500 && this.hold.body < 0; i++) this.driver.drive(1 / 60, { ry: -1 });
    this.driver.drive(0.3);
  }

  hoist(length: number): void {
    while (this.crab.length > length) this.driver.drive(1 / 60, { ry: 1 });
    this.driver.drive(1);
  }

  /** How far a body has moved from where it was built. */
  moved(body: number): number { return v3.distance(this.driver.pos(body), this.scene.bodies[body]!.pos); }
  get upright(): number { return this.driver.way(1, [0, 1, 0])[1]; }
}

// Up to a minute of the crane's time each, on the processor.
describe('the crane', { timeout: 240_000 }, () => {
  it('lifts a stone, holds it still, and lays it across the two piers', () => {
    const op = new Operator(4), { driver, hold } = op;
    const lintel = op.near(0.95, 6.2, 0.2);
    op.pick();
    expect(hold.body).toBe(lintel);
    op.hoist(3);
    const before = driver.pos(lintel);
    let stray = 0;
    driver.drive(10, {}, () => { stray = Math.max(stray, v3.distance(driver.pos(lintel), before)); });
    expect(before[1]).toBeGreaterThan(4);
    expect(stray).toBeLessThan(0.004);

    op.go(0.2, 6.2);
    for (let i = 0; i < 420 && driver.pos(lintel)[1] > 2.165; i++) driver.drive(1 / 60, { ry: -0.4 });
    driver.drive(0.5);
    driver.drive(1 / 60, { action: true });
    expect(hold.body).toBe(-1);
    driver.drive(2, { ry: 1 });
    driver.drive(2);
    // The magnet has left, and the stone lies on both piers: 0.16 m of foundation, two stones of 0.9 m, and half of its own 0.4 m.
    expect(driver.pos(lintel)[1]).toBeCloseTo(2.16, 1);
    expect(driver.way(lintel, [0, 1, 0])[1]).toBeGreaterThan(0.999);
    expect(v3.length(driver.vel(lintel))).toBeLessThan(0.005);
    expect(Math.hypot(driver.pos(lintel)[0] - 6.2 * Math.sin(0.2), driver.pos(lintel)[2] + 6.2 * Math.cos(0.2))).toBeLessThan(0.15);
    expect(op.upright).toBeGreaterThan(0.9999);
    expect(driver.worstJoint).toBeLessThan(0.003);
  });

  it('brings a swinging load to rest soon after the stick is let go', () => {
    const op = new Operator(4), { driver, scene } = op;
    const trolley = scene.bodies.findIndex((b) => b.mass === 160), magnet = scene.bodies.findIndex((b) => b.mass === 320);
    const lag = (): number => { const p = driver.pos(trolley), q = driver.pos(magnet); return Math.hypot(p[0] - q[0], p[2] - q[2]); };
    op.pick();
    op.hoist(3.6);
    let widest = 0;
    driver.drive(4, { x: -1 }, () => { widest = Math.max(widest, lag()); });
    expect(widest).toBeGreaterThan(0.2);
    driver.drive(7);
    widest = 0;
    driver.drive(2, {}, () => { widest = Math.max(widest, lag()); });
    expect(widest).toBeLessThan(0.06);
  });

  it('stands still with everything around it, and falls over when it holds the iron too far out', () => {
    const op = new Operator(4), { driver, scene, hold } = op;
    driver.drive(3);
    scene.bodies.forEach((b, i) => { if (b.motion === 'dynamic') expect(op.moved(i), `body ${i}`).toBeLessThan(0.004); });
    op.go(1.95, 4.4);
    op.pick();
    expect(scene.bodies[hold.body]!.mass).toBeGreaterThan(5000);
    op.hoist(3.6);
    driver.drive(2);
    expect(op.upright).toBeGreaterThan(0.9995);
    driver.drive(10, { y: 1 });
    expect(op.upright).toBeLessThan(0.9);
  });

  it('knocks bricks off the chimney with the ball', () => {
    const op = new Operator(8), { driver, scene, hold } = op;
    const ball = op.near(-1.75, 7.2, 0.5);
    op.go(-1.75, 7.2);
    op.pick();
    expect(hold.body).toBe(ball);
    op.hoist(6.4);
    const bricks = scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' && i > ball ? [i] : []));
    expect(bricks).toHaveLength(72);
    for (const i of bricks) expect(op.moved(i)).toBeLessThan(0.004);
    let speed = 0;
    driver.drive(5, { x: 1 }, () => { speed = Math.max(speed, v3.length(driver.vel(ball))); });
    driver.drive(1);
    expect(speed).toBeGreaterThan(3);
    expect(bricks.filter((i) => op.moved(i) > 0.3).length).toBeGreaterThan(8);
    expect(op.upright).toBeGreaterThan(0.999);
  });
});
