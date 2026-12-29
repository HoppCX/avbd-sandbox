// The view behind a vehicle, fed as the application feeds it: answers from the graphics card at every other tick, three to seven ticks late, and
// pictures that do not come at an even beat.
import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { Chase } from '../../src/app/chase.ts';
import * as quat from '../../src/math/quat.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Quat, Vec3 } from '../../src/scene/types.ts';
import { createRng } from '../../src/math/rng.ts';

const DT = 1 / 60;
const still: Quat = [0, 0, 0, 1];

interface Moment { at: Vec3; yaw: number }
type Course = (tick: number) => Moment;

/** Starts, reaches 8 m/s, turns left by a half circle and stops, over a road with bumps of 6 cm. */
function lap(bumps = 0.03): Moment[] {
  const path: Moment[] = [];
  let speed = 0, yaw = 0, x = 0, z = 0, way = 0;
  for (let tick = 0; tick <= 900; tick++) {
    const t = tick * DT;
    speed = Math.max(0, Math.min(8, t < 11 ? 5 * (t - 1) : 8 - 5 * (t - 11)));
    yaw += (t > 5 && t < 9 ? Math.PI / 4 : 0) * DT;
    x -= Math.sin(yaw) * speed * DT;
    z -= Math.cos(yaw) * speed * DT;
    way += speed * DT;
    path.push({ at: [x, 0.5 + bumps * Math.sin((2 * Math.PI * way) / 3), z], yaw });
  }
  return path;
}

/** Runs a chase and the camera over a course. `each` gets what is on the screen: the vehicle in the picture, and the camera. */
function ride(course: Course, seconds: number, each: (t: number, vehicle: Vec3, camera: OrbitCamera, dt: number) => void, calm = false): OrbitCamera {
  const rng = createRng(5), camera = new OrbitCamera(), chase = new Chase(still);
  camera.frame({ target: [0, 0.5, 0], distance: 8, yaw: 0, pitch: 0.3 });
  const answers: { due: number; tick: number }[] = [];
  let time = 0, tick = 0;
  while (time < seconds) {
    // A frame in ten takes twice as long, and none is quite like the other.
    const dt = DT * (rng.range(0, 1) < 0.1 ? 2 : rng.range(0.85, 1.15));
    time += dt;
    while ((tick + 1) * DT <= time) {
      tick++;
      if (tick % 2 === 0) answers.push({ due: tick + Math.floor(rng.range(3, 8)), tick });
    }
    while (answers[0] && answers[0].due <= tick) {
      const { tick: then } = answers.shift()!, { at, yaw } = course(then);
      chase.hear(then, at, calm ? undefined : quat.fromAxisAngle([0, 1, 0], yaw), DT);
    }
    const shown = time / DT - 1, a = course(Math.max(0, Math.floor(shown))), b = course(Math.max(0, Math.floor(shown) + 1));
    const { by, turn } = chase.update(dt, shown);
    camera.trail(by, turn, chase.pace > 0.3, dt);
    camera.update(dt);
    each(time, v3.lerp(a.at, b.at, shown - Math.floor(shown)), camera, dt);
  }
  return camera;
}

const angle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

describe('the view behind a vehicle', () => {
  it('keeps up with it without a judder', () => {
    const path = lap(), course: Course = (tick) => path[Math.min(tick, path.length - 1)]!;
    let before: Vec3 | null = null, drift: Vec3 | null = null, jerk = 0, far = 0, hop = 0, low = Infinity, high = -Infinity, sum = 0, frames = 0;
    ride(course, 14.5, (t, vehicle, camera, dt) => {
      const { target } = camera.state(), off = v3.sub(target, vehicle), flat: Vec3 = [off[0], 0, off[2]];
      far = Math.max(far, v3.length(flat));
      if (before) {
        // How fast the vehicle slides over the screen, and how much that changes from one picture to the next.
        const slide = v3.scale(v3.sub(flat, before), 1 / dt);
        if (drift) {
          const change = v3.distance(slide, drift);
          jerk = Math.max(jerk, change);
          sum += change;
          frames++;
        }
        drift = slide;
      }
      before = flat;
      if (t > 3 && t < 10.5) [low, high] = [Math.min(low, target[1]), Math.max(high, target[1])];
      hop = Math.max(hop, Math.abs(off[1]));
    });
    console.log(`off by ${far.toFixed(2)} m at most, change of slide ${jerk.toFixed(3)} m/s at most, ${(sum / frames).toFixed(4)} on average; rises ${((high - low) * 1000).toFixed(0)} of 60 mm`);
    expect(far).toBeLessThan(0.6);
    // 0.25 m/s for a sixtieth of a second are 4 mm, half a pixel at this distance.
    expect(jerk).toBeLessThan(0.25);
    expect(sum / frames).toBeLessThan(0.03);
    expect(high - low).toBeLessThan(0.012);
    expect(hop).toBeLessThan(0.05);
  });

  it('swings round behind it in a bend, softly, and is back behind it after', () => {
    const path = lap(), course: Course = (tick) => path[Math.min(tick, path.length - 1)]!;
    let last = 0, rate = 0, fastest = 0, sharpest = 0, behind = 0;
    const camera = ride(course, 14.5, (t, _vehicle, view, dt) => {
      const { eye, target } = view.state(), yaw = Math.atan2(eye[0] - target[0], eye[2] - target[2]);
      const now = angle(yaw - last) / dt;
      fastest = Math.max(fastest, Math.abs(now));
      sharpest = Math.max(sharpest, Math.abs(now - rate));
      [last, rate] = [yaw, now];
      behind = Math.max(behind, Math.abs(angle(path[Math.min(900, Math.round(t / DT))]!.yaw - yaw)));
    });
    const { eye, target } = camera.state();
    expect(Math.abs(angle(Math.atan2(eye[0] - target[0], eye[2] - target[2]) - path.at(-1)!.yaw))).toBeLessThan(0.002);
    expect(behind).toBeLessThan(0.75);
    expect(fastest).toBeLessThan(0.9);
    expect(sharpest).toBeLessThan(0.12);
  });

  it('stands perfectly still behind a vehicle that does', () => {
    let last = '', changes = 0;
    ride(() => ({ at: [0, 0.5, 0], yaw: 0 }), 3, (_t, _vehicle, camera) => {
      const now = JSON.stringify(camera.state());
      if (last && now !== last) changes++;
      last = now;
    });
    expect(changes).toBe(0);
  });

  it('does not swing for those who want less motion', () => {
    const path = lap(), course: Course = (tick) => path[Math.min(tick, path.length - 1)]!;
    const { eye, target } = ride(course, 14.5, () => {}, true).state();
    expect(Math.atan2(eye[0] - target[0], eye[2] - target[2])).toBeCloseTo(0, 6);
    expect(v3.distance(target, path.at(-1)!.at)).toBeLessThan(0.05);
  });

  it('leaves the view to whoever turns it, and comes back some seconds later without a jerk', () => {
    const round: Course = (tick) => {
      const yaw = tick * DT * 0.5;
      return { at: [-12 * (1 - Math.cos(yaw)), 0.5, -12 * Math.sin(yaw)], yaw };
    };
    let grabbed = false, away = 0, last = 0, fastest = 0, held = 0;
    ride(round, 16, (t, _vehicle, camera, dt) => {
      if (t > 4 && !grabbed) {
        grabbed = true;
        camera.orbit(-250, 0);
      }
      const { eye, target } = camera.state(), yaw = Math.atan2(eye[0] - target[0], eye[2] - target[2]);
      if (t > 5 && t < 7.5) held = Math.max(held, Math.abs(angle(yaw - last)) / dt);
      if (t > 8) fastest = Math.max(fastest, Math.abs(angle(yaw - last)) / dt);
      last = yaw;
      away = Math.abs(angle(t * 0.5 - yaw));
    });
    expect(held).toBeLessThan(0.01);
    expect(fastest).toBeLessThan(2.5);
    expect(away).toBeLessThan(0.45);
  });

  it('goes back in time with the picture, and to the start with a new world', () => {
    const chase = new Chase(still), dt = DT, at = (tick: number): Vec3 => [0, 0.5, -8 * tick * DT];
    let z = 0;
    const move = (shown: number): void => { z += chase.update(dt, shown).by[2]; };
    for (let tick = 0; tick <= 240; tick++) {
      if (tick % 2 === 0) chase.hear(tick, at(tick), still, DT);
      move(tick - 0.5);
    }
    expect(Math.abs(z - at(239.5)[2])).toBeLessThan(0.1);
    // Twice as fast backwards as it came.
    for (let shown = 239; shown >= 60; shown -= 2) {
      chase.hear(Math.floor(shown) + 1, at(Math.floor(shown) + 1), still, DT);
      move(shown);
      expect(Math.abs(z - at(shown)[2])).toBeLessThan(0.7);
    }
    for (let i = 0; i < 90; i++) move(60);
    expect(Math.abs(z - at(60)[2])).toBeLessThan(0.02);
    // A leap: it glides there instead of running on.
    chase.hear(1, at(0), still, DT);
    for (let i = 0; i < 180; i++) move(0);
    expect(Math.abs(z)).toBeLessThan(0.01);
  });
});
