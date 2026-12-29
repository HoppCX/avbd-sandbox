// Runs a scene with its script on the CPU solver. What the script throws in is part of the scene from the start: it waits far away, without weight, for its time.
import { CpuWorld } from '../../src/cpu/world.ts';
import { solidProperties } from '../../src/scene/builder.ts';
import { defaultOptions } from '../../src/scene/catalog.ts';
import type { SceneDef, SceneDesc, SceneRuntime, SpawnSpec, Vec3 } from '../../src/scene/types.ts';

export interface Play { scene: SceneDesc; world: CpuWorld; run(ticks: number): void; at(body: number): Vec3 }

const nothing = (): void => {};
const still = { x: 0, y: 0, action: false };

export function play(def: SceneDef, options: Record<string, number> = {}, ticks = 600): Play {
  const chosen = { ...defaultOptions(def), ...options };
  const scene = def.build(chosen);
  const specs: SpawnSpec[] = [];
  const rehearsal = def.build(chosen);
  for (let tick = 0; tick < ticks; tick++) {
    rehearsal.update?.({ tick, time: tick / 60, input: still, setBodyVelocity: nothing, setMotorSpeed: nothing, field: nothing, spawn: (s) => void specs.push(s) });
  }
  const waiting = specs.map(({ shape, density = 1000, friction = 0.6 }, i) => {
    const { volume, moments } = solidProperties(shape);
    const body = scene.bodies.push({
      pos: [0, 500 + 10 * i, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'dynamic',
      mass: density * volume, inertia: moments.map((m) => m * density) as Vec3, gravityScale: 0,
    }) - 1;
    scene.colliders.push({ body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: friction, frictionDynamic: friction, group: 1, mask: 0xffff, family: 0 });
    return body;
  });
  const world = new CpuWorld(scene);
  const { x, v } = world.bodies;
  const field: SceneRuntime['field'] = ({ center, radius, strength, direction = [0, 0, 0] }) => {
    const length = Math.hypot(...direction);
    scene.bodies.forEach((b, i) => {
      const share = 1 - ((x[3 * i]! - center[0]) ** 2 + (x[3 * i + 1]! - center[1]) ** 2 + (x[3 * i + 2]! - center[2]) ** 2) / radius ** 2;
      if (b.motion === 'dynamic' && share > 0) for (let k = 0; k < 3; k++) v[3 * i + k]! += ((direction[k]! / length) * strength * share);
    });
  };
  const spawn: SceneRuntime['spawn'] = ({ pos, linVel = [0, 0, 0] }) => {
    const body = waiting.shift()!;
    x.set(pos, 3 * body);
    v.set(linVel, 3 * body);
    world.bodies.gravityScale[body] = 1;
  };
  return {
    scene, world, at: (body) => world.bodies.position(body),
    run: (n) => {
      for (let i = 0; i < n; i++) {
        scene.update?.({
          tick: world.tick, time: world.time, input: still, spawn, field,
          setBodyVelocity: (b, l, a) => world.setBodyVelocity(b, l, a), setMotorSpeed: (j, s) => world.setMotorSpeed(j, s),
        });
        world.step();
      }
    },
  };
}
