// Strokes against a world that only takes notes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { createState, type ToolId } from '../../src/app/state.ts';
import { Tools, quantity } from '../../src/app/tools.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { PickHit, SimWorld } from '../../src/sim/types.ts';

const HIT: PickHit = { body: 7, collider: 0, point: [0, 1, 0], normal: [0, 0, 1], distance: 10, local: [0, 0, 0.5], dynamic: true };

const setup = (tool: ToolId, hit: PickHit | null = HIT) => {
  const state = createState(), camera = new OrbitCamera(), act = vi.fn();
  camera.resize(1000, 700);
  camera.frame({ target: [0, 1, 0], distance: 10, yaw: 0, pitch: 0 }, true);
  state.tool.value = tool;
  let marks = 0;
  const world = {
    params: DEFAULT_PARAMS, stats: { brokenJoints: 0 }, held: null as unknown, pick: vi.fn(async () => hit), grab: vi.fn(), moveGrab: vi.fn(), releaseGrab: vi.fn(), turnGrab: vi.fn(),
    spawn: vi.fn(() => 9), remove: vi.fn(), field: vi.fn(), cut: vi.fn(), link: vi.fn(() => 0), past: { mark: vi.fn(() => ({ tick: marks++ })) },
  };
  const tools = new Tools(state, camera, () => world as unknown as SimWorld, act);
  const answer = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { state, camera, world, tools, act, answer };
};

afterEach(() => vi.restoreAllMocks());

describe('a stroke', () => {
  it('takes hold at once of what the pointer was already over', async () => {
    const { tools, world, answer, act } = setup('grab');
    tools.point({ x: 500, y: 350 });
    tools.update(0.016);
    await answer();
    tools.update(0.016);
    expect(tools.highlight).toBe(7);
    expect(tools.cursor).toBe('grab');
    world.pick.mockClear();
    const taken = tools.begin(501, 350);
    // Before anything has been awaited.
    expect(world.grab).toHaveBeenCalledWith(7, HIT.local, HIT.point);
    expect(world.pick).not.toHaveBeenCalled();
    expect(act).toHaveBeenCalled();
    expect(await taken).toBe(true);
    tools.end();
    expect(world.releaseGrab).toHaveBeenCalled();
    expect(tools.takeBack()).toEqual({ tick: 0 });
    expect(tools.takeBack()).toBeUndefined();
  });

  it('leaves the ground to the camera', async () => {
    const { tools, world } = setup('grab', { ...HIT, dynamic: false });
    expect(await tools.begin(500, 350)).toBe(false);
    expect(world.grab).not.toHaveBeenCalled();
    expect(tools.takeBack()).toBeUndefined();
  });

  it('turns what is held, from the way it lies', async () => {
    const { tools, world } = setup('grab');
    await tools.begin(500, 350);
    tools.turn(100, 0);
    expect(world.turnGrab).not.toHaveBeenCalled(); // nobody knows yet how it lies
    world.held = { rotation: [0, 0, 0, 1], mass: 3, force: 10, strain: 0.1 };
    tools.turn(100, 0);
    const [x, y, z, w] = world.turnGrab.mock.lastCall![0] as number[];
    expect(2 * Math.atan2(y!, w!)).toBeCloseTo(1.2);
    expect(Math.hypot(x!, z!)).toBeCloseTo(0);
    tools.update(0.016);
    expect(tools.lines[0]).toMatchObject({ a: HIT.local, bodyA: 7 });
  });
});

describe('a throw', () => {
  it('leaves when the button is let go, and harder the longer it was held', async () => {
    const speed = async (held: number): Promise<number> => {
      const { tools, world, answer } = setup('throw');
      expect(await tools.begin(500, 350)).toBe(true);
      for (let t = 0; t < held; t += 0.05) { tools.update(0.05); await answer(); }
      expect(world.spawn).not.toHaveBeenCalled();
      tools.end();
      return v3.length((world.spawn.mock.lastCall as unknown as [{ linVel: Vec3 }])[0].linVel);
    };
    expect(await speed(0)).toBeCloseTo(25);
    expect(await speed(0.8)).toBeGreaterThan(35);
    expect(await speed(5)).toBeCloseTo(75);
  });
});

describe('the ghost of a body', () => {
  it('stands exactly where the body will be', async () => {
    const { tools, world, answer } = setup('spawn');
    // The ground, wherever the pointer is.
    world.pick.mockImplementation((async (from: Vec3, along: Vec3) => ({ ...HIT, normal: [0, 1, 0], distance: -from[1] / along[1], point: v3.addScaled(from, along, -from[1] / along[1]) })) as never);
    tools.point({ x: 500, y: 500 });
    tools.update(0.016);
    await answer();
    tools.update(0.016);
    const middle = (points: readonly Vec3[]): Vec3 => v3.scale(points.reduce((sum, p) => v3.add(sum, p), [0, 0, 0] as Vec3), 1 / points.length);
    const ghost = middle(tools.lines.flatMap((l) => [l.a, l.b]));
    await tools.begin(500, 500);
    const { pos } = (world.spawn.mock.lastCall as unknown as [{ pos: Vec3 }])[0];
    expect(v3.distance(ghost, pos)).toBeLessThan(1e-6);
  });
});

describe('the knife', () => {
  it('cuts once, along the line from the first point to the last', async () => {
    const { tools, world } = setup('cut');
    await tools.begin(300, 350);
    for (const x of [400, 500, 700]) tools.move(x, 350);
    tools.update(0.016);
    expect(tools.blade).not.toBeNull();
    expect(world.cut).not.toHaveBeenCalled();
    tools.end();
    expect(world.cut).toHaveBeenCalledTimes(1);
    const [eye, a, b] = world.cut.mock.lastCall as unknown as [Vec3, Vec3, Vec3];
    expect(a[0]).toBeLessThan(eye[0]);
    expect(b[0]).toBeGreaterThan(eye[0]);
  });

  it('does nothing on a click, or when it is called off', async () => {
    const { tools, world } = setup('cut');
    await tools.begin(300, 350);
    tools.end();
    await tools.begin(300, 350);
    tools.move(600, 350);
    tools.cancel();
    expect(world.cut).not.toHaveBeenCalled();
    expect(tools.takeBack()).toBeUndefined();
  });
});

it('writes weights and forces the way one says them', () => {
  expect([quantity(0.02, 'kg'), quantity(3.21, 'kg'), quantity(48.2, 'kg'), quantity(1234, 'kg'), quantity(4567, 'N')]).toEqual(['20\u2009g', '3.2\u2009kg', '48\u2009kg', '1.2\u2009t', '4.6\u2009kN']);
});
