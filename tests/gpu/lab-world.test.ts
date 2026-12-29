// A figure of the Lab in the real renderer, with its solvers in real workers.
import { afterEach, describe, expect, test } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { cameraState } from '../../src/lab/framing.ts';
import { LabWorld } from '../../src/lab/index.ts';
import { POSE_STRIDE } from '../../src/lab/protocol.ts';
import { cameraFrame, transformPoint } from '../../src/render/math.ts';
import { Renderer } from '../../src/render/renderer.ts';
import { DEFAULT_VIEW } from '../../src/render/types.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { testFigure } from '../unit/lab-figure.ts';
import { deviceErrors, testCanvas, testDevice } from './helpers.ts';

afterEach(() => { expect(deviceErrors).toEqual([]); });

const positionOf = (poses: Float32Array, body: number): Vec3 => [poses[body * POSE_STRIDE]!, poses[body * POSE_STRIDE + 1]!, poses[body * POSE_STRIDE + 2]!];

describe('LabWorld', () => {
  test('workers and in-process solvers leave the same poses on the GPU', async () => {
    const device = await testDevice();
    const worlds = [await LabWorld.create(device, testFigure(), { workers: 2 }), await LabWorld.create(device, testFigure(), { mode: 'inline' })];
    const results: Float32Array[] = [];
    for (const world of worlds) {
      await world.run(30);
      results.push(new Float32Array(await readBuffer(device, world.render.posesCurr)), new Float32Array(await readBuffer(device, world.render.posesPrev)));
      expect(world.stats).toMatchObject({ tick: 30, bodies: 27, brokenJoints: 0 });
      expect(world.maxSpeed).toBeGreaterThan(0);
      world.destroy();
    }
    expect(results[0]).toEqual(results[2]);
    expect(results[1]).toEqual(results[3]);
    // One tick apart: a swinging ball has moved by centimetres.
    const step = positionOf(results[0]!, 2).map((x, k) => Math.abs(x - positionOf(results[1]!, 2)[k]!));
    expect(Math.max(...step)).toBeGreaterThan(0.005);
    expect(Math.max(...step)).toBeLessThan(0.2);
  });

  test('stands still while waiting and at the end, instead of repeating the last step', async () => {
    const device = await testDevice(), world = await LabWorld.create(device, testFigure({ duration: 0.1, end: 'hold' }), { mode: 'inline' });
    await world.run(8);
    const [prev, curr] = await Promise.all([world.render.posesPrev, world.render.posesCurr].map((b) => readBuffer(device, b)));
    expect(new Float32Array(prev!)).toEqual(new Float32Array(curr!));
    world.reset();
    expect(positionOf(new Float32Array(await readBuffer(device, world.render.posesCurr)), 2)).toEqual(world.scene.bodies[2]!.pos.map(Math.fround));
    world.destroy();
  });

  test('pulls on the same body in every variant, or in one', async () => {
    const device = await testDevice(), world = await LabWorld.create(device, testFigure(), { mode: 'inline' });
    const per = world.scene.bodies.length / 3, ball = per + 2, at = world.scene.bodies[ball]!.pos;
    const aside = async (linked: boolean): Promise<boolean[]> => {
      world.reset();
      world.linked = linked;
      const hit = (await world.pick([at[0], at[1], 12], [0, 0, -1]))!;
      expect(hit.body).toBe(ball);
      world.grab(hit.body, hit.local, hit.point);
      world.moveGrab([hit.point[0], hit.point[1], hit.point[2] + 1]);
      expect(world.pulls).toHaveLength(linked ? 3 : 1);
      await world.run(20);
      const poses = new Float32Array(await readBuffer(device, world.render.posesCurr));
      return [0, 1, 2].map((i) => positionOf(poses, i * per + 2)[2] > 0.1);
    };
    expect(await aside(true)).toEqual([true, true, true]);
    expect(await aside(false)).toEqual([false, true, false]);
    world.destroy();
  });

  test('says what it cannot do, and refuses it', async () => {
    const world = await LabWorld.create(await testDevice(), testFigure(), { mode: 'inline' });
    const { cut, field } = { cut: () => world.cut(), field: () => world.field() };
    expect([...world.unsupported].sort()).toEqual(['addMaterial', 'cut', 'field', 'link', 'remove', 'setMotorSpeed', 'spawn']);
    expect(cut).toThrow(/do not support "cut"/);
    expect(field).toThrow(/do not support "field"/);
    world.destroy();
  });

  test('draws every variant where its bodies are, in its colour', async () => {
    const device = await testDevice(), world = await LabWorld.create(device, testFigure(), { workers: 1 });
    await world.run(30);
    const width = 480, height = 300, { canvas, read } = testCanvas(device, width, height);
    const renderer = await Renderer.create({ adapter: (await navigator.gpu.requestAdapter())!, device, timestamps: false, adapterName: 'test' }, canvas);
    renderer.setWorld(world.render);
    renderer.resize(width, height);
    const camera = cameraState(world.lab.frame({ width, height }, []));
    renderer.render({ camera, alpha: 1, time: 0, view: { ...DEFAULT_VIEW, renderScale: 1 }, reveal: Infinity, highlight: -1, lines: [], spheres: [] });
    const pixel = await read();
    const poses = new Float32Array(await readBuffer(device, world.render.posesCurr)), per = world.scene.bodies.length / 3;
    const { viewProj } = cameraFrame(camera, width / height);
    const [red, blue, ochre] = [0, 1, 2].map((i) => {
      const c = transformPoint(viewProj, positionOf(poses, i * per + 2));
      return pixel(Math.floor((c[0] / c[3] * 0.5 + 0.5) * width), Math.floor((0.5 - c[1] / c[3] * 0.5) * height));
    }) as [Vec3, Vec3, Vec3];
    expect(red[0], String(red)).toBeGreaterThan(1.5 * Math.max(red[1], red[2]));
    expect(blue[2], String(blue)).toBeGreaterThan(1.3 * blue[0]);
    expect(Math.min(ochre[0], ochre[1]), String(ochre)).toBeGreaterThan(1.5 * ochre[2]);
    renderer.destroy();
    world.destroy();
  });
});
