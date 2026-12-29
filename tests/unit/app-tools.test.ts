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

  it('keeps hold of a body when the world goes back in time, unless it was not there yet', async () => {
    const { tools, world } = setup('grab');
    await tools.begin(500, 350);
    world.grab.mockClear();
    tools.holdOn();
    expect(world.grab).toHaveBeenCalledWith(7, HIT.local, expect.anything());
    expect(tools.holding).toBe(true);
    world.grab.mockReturnValue(false);
    tools.holdOn();
    expect(tools.holding).toBe(false);
    world.grab.mockClear();
    tools.holdOn();
    expect(world.grab).not.toHaveBeenCalled();
  });

  it('does not reach for the ground at the horizon', async () => {
    const { tools, world } = setup('spawn', { ...HIT, dynamic: false, distance: 359_000, point: [359_000, 0, 0] });
    expect(await tools.begin(500, 350)).toBe(false);
    expect(world.spawn).not.toHaveBeenCalled();
  });

  it('pins a link in the air rather than to the ground far behind', async () => {
    const { tools, world, answer } = setup('link');
    await tools.begin(500, 350);
    world.pick.mockResolvedValue({ ...HIT, body: 0, dynamic: false, distance: 80, point: [30, 0, -70] });
    tools.move(700, 300);
    tools.end();
    await answer();
    const [start, end] = world.link.mock.calls[0] as unknown as [PickHit, PickHit];
    expect(start.body).toBe(7);
    expect(end.body).toBe(-1);
    expect(v3.distance(start.point, end.point)).toBeLessThan(10);
  });

  it('leaves the ground to the camera, and the past alone while it does', async () => {
    const { tools, world, act } = setup('grab', { ...HIT, dynamic: false });
    expect(await tools.begin(500, 350)).toBe(false);
    expect(world.grab).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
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

describe('a resting pointer', () => {
  /** Picks during a second of frames. */
  const picks = async ({ tools, world, answer }: ReturnType<typeof setup>): Promise<number> => {
    world.pick.mockClear();
    for (let i = 0; i < 60; i++) {
      tools.update(1 / 60);
      await answer();
    }
    return world.pick.mock.calls.length;
  };

  it('asks again and again while the world moves, and hardly ever while everything stands still', async () => {
    const rig = setup('grab'), { tools, state, camera, world, answer } = rig;
    tools.point({ x: 500, y: 350 });
    expect(await picks(rig)).toBe(60);
    state.playing.value = false;
    expect(await picks(rig)).toBeLessThanOrEqual(2);
    expect(tools.highlight).toBe(7);
    // Another view, another place or another scene is another question.
    for (const change of [() => camera.orbit(20, 0), () => tools.point({ x: 510, y: 350 }), () => tools.clear()]) {
      change();
      camera.update(1);
      world.pick.mockClear();
      tools.update(0.001);
      await answer();
      expect(world.pick).toHaveBeenCalledTimes(1);
    }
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
    const { tools, world, act } = setup('cut');
    await tools.begin(300, 350);
    tools.end();
    await tools.begin(300, 350);
    tools.move(600, 350);
    tools.cancel();
    expect(world.cut).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
    expect(tools.takeBack()).toBeUndefined();
  });
});

it('writes weights and forces the way one says them', () => {
  expect([quantity(0.02, 'kg'), quantity(3.21, 'kg'), quantity(48.2, 'kg'), quantity(1234, 'kg'), quantity(4567, 'N')]).toEqual(['20\u2009g', '3.2\u2009kg', '48\u2009kg', '1.2\u2009t', '4.6\u2009kN']);
});

describe('building while time stands still', () => {
  const BOX = { body: 7, shape: { type: 'box' as const, half: [0.5, 0.5, 0.5] as Vec3 }, pos: [0, 0, 0] as Vec3, rot: [0, 0, 0, 1] as [number, number, number, number], frictionStatic: 0.4, frictionDynamic: 0.4, group: 1, mask: 1, family: 0 };
  const GROUND: PickHit = { body: 0, collider: 0x40000000, point: [0.04, 0, 0.03], normal: [0, 1, 0], distance: 10, local: [0, 0, 0], dynamic: false, rotation: [0, 0, 0, 1] };
  const TOP: PickHit = { body: 7, collider: 0, point: [0.1, 1, 0], normal: [0, 1, 0], distance: 10, local: [0.1, 0.5, 0], dynamic: true, rotation: [0, 0, 0, 1] };

  const site = (tool: ToolId, hit: PickHit) => {
    const all = setup(tool, hit), move = vi.fn(async () => {});
    all.state.playing.value = false;
    all.camera.frame({ target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0.5 }, true);
    const material = { color: [1, 0, 0] as Vec3 }, body = { mass: 700, motion: 'dynamic' };
    Object.assign(all.world, { move, part: vi.fn((collider: number) => (collider === 0 ? { collider: BOX, body, material, alone: true, added: false } : null)) });
    const at = (p: Vec3): [number, number] => {
      // Where a point of the world is on the screen, found by halving.
      const { right, up } = all.camera.basis(), away = (x: number, y: number): Vec3 => { const { origin, direction } = all.camera.ray(x, y); const to = v3.sub(p, origin); return v3.sub(to, v3.scale(direction, v3.dot(to, direction))); };
      let x = 500, y = 350;
      for (let i = 0; i < 60; i++) { const d = away(x, y); x += 30 * v3.dot(d, right); y -= 30 * v3.dot(d, up); }
      return [x, y];
    };
    return { ...all, move, at };
  };
  const spawned = (world: { spawn: { mock: { calls: unknown[][] } } }): { pos: Vec3; motion: string; density: number; shape: unknown }[] => world.spawn.mock.calls.map((c) => c[0] as never);

  it('sets one piece for a click, when the button is let go, and takes it back as one', async () => {
    const { tools, world, state } = site('spawn', GROUND);
    state.toolOptions.value = { ...state.toolOptions.value, spawn: { ...state.toolOptions.value.spawn, fixed: true } };
    expect(await tools.begin(500, 350)).toBe(true);
    expect(world.spawn).not.toHaveBeenCalled();
    tools.end();
    expect(spawned(world)).toHaveLength(1);
    expect(spawned(world)[0]).toMatchObject({ pos: [0, 0.25, 0], motion: 'static' });
    expect(tools.takeBack()).toBeDefined();
    expect(tools.takeBack()).toBeUndefined();
  });

  it('sets what was chosen when the button went down, although the next piece has been chosen by the time the graphics card answers', async () => {
    const { tools, world, state, answer } = site('spawn', GROUND);
    let tell: (hit: PickHit | null) => void = () => {};
    world.pick.mockImplementation(() => new Promise((resolve) => void (tell = resolve)));
    const choose = (shape: 'gem' | 'sphere'): void => { state.toolOptions.value = { ...state.toolOptions.value, spawn: { ...state.toolOptions.value.spawn, shape } }; };
    choose('gem');
    void tools.begin(500, 350);
    tools.end();
    choose('sphere');
    tell(GROUND);
    await answer();
    expect(spawned(world).map((s) => (s.shape as { type: string }).type)).toEqual(['hull']);
  });

  it('sets a row for a stroke', async () => {
    const { tools, world, at } = site('spawn', GROUND);
    await tools.begin(500, 350);
    tools.move(...at([1.5, 0.25, 0]));
    tools.update(0.016);
    expect(tools.lines).toHaveLength(4 * 12);
    tools.end();
    expect(spawned(world).map((s) => s.pos[0])).toEqual([0, 0.5, 1, 1.5].map((x) => expect.closeTo(x, 5)));
    expect(world.past.mark).toHaveBeenCalledTimes(1);
  });

  it('copies the piece under the pointer, down to its weight', async () => {
    const { tools, world, state, answer } = site('spawn', TOP);
    expect(tools.copyPiece()).toBe(false);
    tools.point({ x: 500, y: 350 });
    tools.update(0.016);
    await answer();
    expect(tools.copyPiece()).toBe(true);
    expect(state.toolOptions.value.spawn).toMatchObject({ size: 1, density: 700, copy: { friction: 0.4, look: { color: [1, 0, 0] } } });
    await tools.begin(500, 350);
    tools.end();
    expect(spawned(world)[0]).toMatchObject({ pos: [0, 1.5, 0], density: 700, shape: BOX.shape });
  });

  it('carries a body to another place instead of pulling at it', async () => {
    const { tools, world, move, answer } = site('grab', TOP);
    await tools.begin(500, 350);
    expect(world.grab).not.toHaveBeenCalled();
    world.pick.mockResolvedValue({ ...GROUND, point: [3.04, 0, 0.02] });
    tools.move(700, 350);
    tools.update(0.016);
    await answer();
    expect(world.pick).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 7);
    tools.end();
    expect(move).toHaveBeenCalledTimes(1);
    const [body, pos] = move.mock.calls[0] as unknown as [number, Vec3];
    expect(body).toBe(7);
    expect(pos[1]).toBeCloseTo(0.5);
    expect(pos[0] * 2).toBeCloseTo(Math.round(pos[0] * 2));
  });

  it('carries it there as well when the hand is quicker than the graphics card', async () => {
    const { tools, world, move, answer } = site('grab', TOP), there = { ...GROUND, point: [3.04, 0, 0.02] as Vec3 };
    const answers: ((hit: PickHit | null) => void)[] = [];
    const settle = async (hit: PickHit | null): Promise<void> => { answers.shift()!(hit); await answer(); };
    world.pick.mockImplementation(() => new Promise((resolve) => void answers.push(resolve)));
    // Over before it is known what was taken.
    void tools.begin(500, 350);
    tools.move(700, 350);
    tools.end();
    expect(move).not.toHaveBeenCalled();
    await settle(TOP);
    expect(world.pick).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 7);
    await settle(there);
    expect(move).toHaveBeenCalledTimes(1);
    const [body, pos] = move.mock.calls[0] as unknown as [number, Vec3];
    expect(body).toBe(7);
    expect(pos[0]).toBeGreaterThan(1);
    // Over before it is known where it goes.
    void tools.begin(500, 350);
    await settle(TOP);
    tools.move(700, 350);
    tools.end();
    expect(move).toHaveBeenCalledTimes(1);
    await settle(there);
    expect(move).toHaveBeenCalledTimes(2);
    expect(tools.waiting).toBe(false);
    // A click moves nothing, and neither does a stroke that was called off.
    void tools.begin(500, 350);
    tools.end();
    await settle(TOP);
    void tools.begin(500, 350);
    tools.move(700, 350);
    tools.cancel();
    await settle(TOP);
    expect(answers).toHaveLength(0);
    expect(move).toHaveBeenCalledTimes(2);
  });
});
