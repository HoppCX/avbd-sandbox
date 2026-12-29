// The rover driven as a visitor drives it: it has to be quick, steer, stop, take every obstacle of its course and stay in one piece.
import { describe, expect, it } from 'vitest';
import { rover } from '../../src/scene/scenes/rover.ts';
import { BEND, BRIDGE, FAR, JUMP, NEAR, SEESAW } from '../../src/scene/scenes/rover-course.ts';
import type { SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { Driver, type Sticks } from '../machines.ts';

/** The rover on an empty floor: without the course, everything but the ground, the car and what hangs on it. */
function alone(): SceneDesc {
  const scene = rover.build({}), kept = new Set([0, scene.follow!]);
  for (let grown = true; grown;) {
    grown = false;
    for (const { bodyA, bodyB } of scene.joints) if (kept.has(bodyA) !== kept.has(bodyB)) {
      kept.add(bodyA).add(bodyB);
      grown = true;
    }
  }
  scene.bodies.forEach((b, i) => { if (!kept.has(i)) b.pos = [b.pos[0] + 500, b.pos[1], b.pos[2]]; });
  return scene;
}

class Ride extends Driver {
  private get car(): number { return this.scene.follow!; }
  get at(): Vec3 { return this.pos(this.car); }
  get speed(): number { const v = this.vel(this.car); return Math.hypot(v[0], v[2]); }
  get nose(): Vec3 { return this.way(this.car, [0, 0, -1]); }
  get upright(): number { return this.way(this.car, [0, 1, 0])[1]; }
  /** m, with the sticks held for a while. */
  circle(sticks: Sticks): number {
    this.drive(2.5, sticks);
    return this.speed / Math.abs(this.spin(this.car)[1]);
  }
}

describe('the rover on its own', () => {
  it('stands still', () => {
    const car = new Ride(alone());
    car.drive(1);
    const start = car.at;
    car.drive(3);
    const now = car.at;
    expect(Math.hypot(now[0] - start[0], now[2] - start[2])).toBeLessThan(0.002);
    // The springs carry it at the height it was built.
    expect(Math.abs(now[1] - car.scene.bodies[car.scene.follow!]!.pos[1])).toBeLessThan(0.02);
  });

  it('is at eight metres per second in two seconds with its wheels on the ground, and stands three seconds after', () => {
    const car = new Ride(alone());
    let highest = 0, lowest = 0;
    const watch = (): void => {
      highest = Math.max(highest, car.nose[1]);
      lowest = Math.min(lowest, car.nose[1]);
    };
    car.drive(2, { y: 1 }, watch);
    expect(car.speed).toBeGreaterThan(8);
    expect(highest).toBeGreaterThan(0.03);
    expect(highest).toBeLessThan(0.12);
    car.drive(3, {}, watch);
    expect(car.speed).toBeLessThan(0.05);
    expect(lowest).toBeLessThan(-0.02);
    expect(Math.abs(car.at[0])).toBeLessThan(0.05);
    expect(car.worstJoint).toBeLessThan(0.003);
  });

  it('turns both ways in four to five metres, wider at full speed, and in reverse', () => {
    for (const x of [-1, 1]) {
      const slow = new Ride(alone()), radius = slow.circle({ x, y: 0.45 });
      expect(radius).toBeGreaterThan(4);
      expect(radius).toBeLessThan(5);
      const fast = new Ride(alone());
      fast.drive(1.2, { x, y: 1 });
      expect(Math.sign(fast.at[0])).toBe(x);
      const wide = fast.circle({ x, y: 1 });
      expect(wide).toBeGreaterThan(8);
      expect(wide).toBeLessThan(12);
      expect(fast.upright).toBeGreaterThan(0.98);
    }
    const back = new Ride(alone()), radius = back.circle({ x: 1, y: -1 });
    expect(back.at[2]).toBeGreaterThan(1);
    expect(radius).toBeLessThan(5);
  });

  it('swings its tail round on the handbrake', () => {
    /** The largest angle between where it looks and where it goes. */
    const slide = (action: boolean): number => {
      const car = new Ride(alone());
      let most = 0, upright = 1;
      car.drive(2, { y: 1 });
      car.drive(1.2, { x: 1, y: 1, action }, () => {
        const v = car.vel(car.scene.follow!), { nose } = car;
        most = Math.max(most, Math.abs(Math.atan2(v[0] * nose[2] - v[2] * nose[0], v[0] * nose[0] + v[2] * nose[2])));
        upright = Math.min(upright, car.upright);
      });
      expect(upright).toBeGreaterThan(0.97);
      return most;
    };
    expect(slide(true)).toBeGreaterThan(0.6);
    expect(slide(false)).toBeLessThan(0.15);
  });
});

/** Points along the middle of the course, about two metres apart, from the start round to the bridge and back. */
function middle(): [number, number][] {
  const way: [number, number][] = [], steps = 13;
  const bend = (z: number, sign: number): void => {
    for (let i = 1; i < steps; i++) {
      const a = (i * Math.PI) / steps;
      way.push([BEND + sign * BEND * Math.cos(a), z + sign * BEND * Math.sin(a)]);
    }
  };
  for (let z = -2; z >= FAR; z -= 2) way.push([0, z]);
  bend(FAR, -1);
  for (let z = FAR; z <= NEAR; z += 2) way.push([2 * BEND, z]);
  bend(NEAR, 1);
  for (let z = NEAR; z >= 0; z -= 2) way.push([0, z]);
  return way;
}

/** Height of the jump at a place along it, 0 beside it. */
function jumpAt(z: number): number {
  const { rise, table, fall, lip, top } = JUMP, along = z - JUMP.z;
  if (along < 0 || along > rise + table + fall) return along > -2 && along < 14 ? 0 : Infinity;
  return along < rise ? (lip * along) / rise : along < rise + table ? top : (top * (rise + table + fall - along)) / fall;
}

describe('the course', () => {
  it('stands still until somebody comes', () => {
    const scene = rover.build({}), world = new Driver(scene);
    // The planks of the bridge find their place in the first seconds.
    world.drive(4);
    const start = scene.bodies.map((_, i) => world.pos(i));
    world.drive(3);
    scene.bodies.forEach((_, i) => {
      const p = world.pos(i), q = start[i]!;
      expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), `body ${i} at ${q.map((x) => x.toFixed(1)).join(' ')}`).toBeLessThan(0.002);
    });
  });

  it.each([[0.5, 0.25, 0], [0.85, 0.1, 0.2]] as const)('is driven round at %d of full throttle', (gas, tip, leap) => {
    const scene = rover.build({}), car = new Ride(scene), way = middle(), car0 = scene.follow!;
    const seesaw = scene.bodies.findIndex((b) => b.motion === 'dynamic' && Math.abs(b.pos[2] - SEESAW.z) < 0.5 && Math.abs(b.pos[0] - 2 * BEND) < 0.1 && b.mass > 100);
    const plank = scene.bodies.findIndex((b) => b.motion === 'dynamic' && Math.abs(b.pos[2] - BRIDGE.z) < 0.3 && Math.abs(b.pos[0]) < 0.1);
    let next = 0, seconds = 0, upright = 1, air = 0, flight = 0, tipped = 0, sunk = 0, carried = 0;
    const wheels = scene.joints.flatMap((j) => (j.angular.type === 'hinge' && j.angular.motor && scene.colliders.some((c) => c.body === j.bodyB && c.shape.type === 'sphere') ? [j.bodyB] : []));
    const level = car.pos(plank)[1];
    while (next < way.length && seconds < 45) {
      // Steers for a point a little ahead, on a circle through it.
      const at = car.at, nose = car.nose, far = Math.hypot(nose[0], nose[2]);
      while (next < way.length && Math.hypot(way[next]![0] - at[0], way[next]![1] - at[2]) < 2.8) next++;
      const goal = way[Math.min(next, way.length - 1)]!, dx = goal[0] - at[0], dz = goal[1] - at[2];
      const bend = (2 * (dz * nose[0] - dx * nose[2])) / far / (dx * dx + dz * dz);
      car.drive(0.05, { x: Math.max(-1, Math.min(1, bend * 6)), y: gas }, () => {
        upright = Math.min(upright, car.upright);
        const [x, y, z] = car.at;
        flight = wheels.every((w) => { const p = car.pos(w); return p[0] > BEND && p[1] - 0.38 > jumpAt(p[2]) + 0.02; }) ? flight + 1 / 60 : 0;
        air = Math.max(air, flight);
        if (x < 1 && Math.abs(z - BRIDGE.z) < 1) carried = Math.max(carried, y);
        tipped = Math.max(tipped, Math.abs(car.way(seesaw, [0, 0, 1])[1]));
        sunk = Math.max(sunk, level - car.pos(plank)[1]);
      });
      seconds += 0.05;
    }
    console.log(`${gas}: round in ${seconds.toFixed(1)} s, least upright ${upright.toFixed(2)}, ${air.toFixed(2)} s in the air, bridge gives ${(sunk * 100).toFixed(0)} cm, joints within ${(car.worstJoint * 1000).toFixed(1)} mm`);
    expect(next).toBe(way.length);
    expect(upright).toBeGreaterThan(0.85);
    expect(car.pos(car0)[1]).toBeLessThan(0.7);
    expect(air).toBeGreaterThanOrEqual(leap);
    // The seesaw has gone from one end to the other, unless the rover was over it before, and the way led over the planks.
    expect(tipped).toBeGreaterThan(tip);
    expect(carried).toBeGreaterThan(BRIDGE.deck - BRIDGE.sag + 0.1);
    expect(car.worstJoint).toBeLessThan(0.02);
  });
});
