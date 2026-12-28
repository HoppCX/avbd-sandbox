// What a fingertip needs that a mouse does not: some tolerance, and a view of what it holds.
import { expect, it, vi } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { createState } from '../../src/app/state.ts';
import { Tools } from '../../src/app/tools.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import type { PickHit, SimWorld } from '../../src/sim/types.ts';

/** A world with one thin rope hanging at the given pixel column, ten metres away in the camera's plane. */
const setup = (column: number) => {
  const camera = new OrbitCamera(), state = createState();
  camera.resize(390, 800);
  camera.frame({ target: [0, 5, 0], distance: 10, yaw: 0, pitch: 0 }, true);
  const at = camera.ray(column, 400).direction, metre = 1 / camera.pixelsPerMetre();
  const pick = vi.fn(async (origin: Vec3, d: Vec3): Promise<PickHit | null> => {
    const point: Vec3 = [origin[0] - (d[0] / d[2]) * 10, origin[1] - (d[1] / d[2]) * 10, 0];
    if (Math.abs(point[0] + (at[0] / at[2]) * 10) > 4 * metre) return null;
    return { body: 7, collider: 0, point, normal: [0, 0, 1], distance: 10, local: [0, 0, 0], dynamic: true };
  });
  const world = { pick, grab: vi.fn(), moveGrab: vi.fn(), releaseGrab: vi.fn() };
  return { camera, world, tools: new Tools(state, camera, () => world as unknown as SimWorld), metre };
};

it('a finger catches what is next to it, a mouse only what is under it', async () => {
  const { tools, world } = setup(200);
  expect(await tools.begin(212, 400)).toBe(false);
  expect(await tools.begin(212, 400, true)).toBe(true);
  expect(world.grab).toHaveBeenCalledWith(7, [0, 0, 0], expect.anything());
  const far = setup(200);
  expect(await far.tools.begin(240, 400, true)).toBe(false);
});

it('what a finger holds rises above it as it moves, and not before', async () => {
  for (const finger of [true, false]) {
    const { tools, world, metre, camera } = setup(200);
    await tools.begin(200, 400, finger);
    const height = (): number => (world.moveGrab.mock.lastCall![0] as Vec3)[1];
    const { origin, direction } = camera.ray(200, 400), level = origin[1] - (direction[1] / direction[2]) * 10;
    expect(height()).toBeCloseTo(level);
    tools.move(300, 400);
    expect((height() - level) / metre).toBeCloseTo(finger ? 46 : 0, 0);
  }
});
