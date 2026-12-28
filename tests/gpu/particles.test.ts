// Dust, chips and sparks from a list of impacts written by hand.
import { afterEach, describe, expect, it } from 'vitest';
import { readBuffer } from '../../src/gpu/kernel.ts';
import { IMPACT_CAPACITY, IMPACT_WORDS } from '../../src/gpu/passes/impacts.ts';
import { createFrameStruct } from '../../src/render/frame.ts';
import { B, FRAGMENT, VERTEX, groupLayout } from '../../src/render/gpu.ts';
import { ParticleStage } from '../../src/render/particles.ts';
import { matterCode, type Matter } from '../../src/sim/matter.ts';
import type { RenderWorld } from '../../src/sim/types.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { deviceErrors, storage, testDevice } from './helpers.ts';

const DUST_COLOR: Vec3 = [0.6, 0.57, 0.52];

interface Blow { at: Vec3; speed: number; energy: number; a: Matter; b: Matter }

async function rig() {
  const device = await testDevice(), frame = createFrameStruct();
  // A view that keeps everything: planes of zero normal and positive offset; looking along -z from 10 m away.
  frame.set('planes', [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  frame.set('eye', [0, 1, 10, 0.1]);
  frame.set('forward', [0, 0, -1, 10]);
  const frameBuffer = device.createBuffer({ size: frame.words * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(frameBuffer, 0, frame.f);
  const stage = await ParticleStage.create(device, frameBuffer, groupLayout(device, 'frame', VERTEX | FRAGMENT, [B.uniform]), groupLayout(device, 'visibility', FRAGMENT, [B.texture]));
  const impacts = storage(device, IMPACT_CAPACITY * IMPACT_WORDS * 4), materials = storage(device, new Float32Array([0.6, 0.2, 0.1, 0.8, 0, 0, 0, 0]));
  const clock = { tick: 0, tickSeconds: 1 / 60, gravity: 9.81 };
  stage.setWorld({ clock, groundY: 0, materials, impacts: { buffer: impacts, capacity: IMPACT_CAPACITY } } as unknown as RenderWorld);

  const tick = (blows: readonly Blow[] = [], share = 1): void => {
    const f = new Float32Array(IMPACT_CAPACITY * IMPACT_WORDS), u = new Uint32Array(f.buffer);
    blows.forEach((b, i) => {
      const at = i * IMPACT_WORDS;
      f.set([...b.at, b.speed, 0, -1, 0, 1, 0, 0, 0, b.energy, 0, 0, 0, 0.1], at);
      u.set([1, 0, (matterCode(b.a) << 12) | ((matterCode(b.b) << 28) >>> 0), 1], at + 16);
    });
    device.queue.writeBuffer(impacts, 0, f);
    clock.tick++;
    const enc = device.createCommandEncoder();
    stage.encodeTick(enc, share, DUST_COLOR);
    device.queue.submit([enc.finish()]);
  };
  /** Everything visible at a moment. */
  const look = async (moment: number) => {
    stage.prepare(moment, 1, DUST_COLOR);
    const enc = device.createCommandEncoder();
    stage.encodePlaces(enc, null);
    device.queue.submit([enc.finish()]);
    const [draws, live] = await Promise.all([readBuffer(device, stage.debug.draws), readBuffer(device, stage.debug.live)]);
    const n = new Uint32Array(draws), f = new Float32Array(live);
    const list = (first: number, count: number) => Array.from({ length: count }, (_, i) => {
      const at = (first + i) * 12;
      return { p: [f[at]!, f[at + 1]!, f[at + 2]!] as Vec3, radius: f[at + 3]!, alpha: f[at + 7]! };
    });
    return { dust: list(0, n[1]!), sparks: list(stage.debug.dust, n[5]!) };
  };
  /** Chips ever made, alive or not. */
  const chips = async (): Promise<number> => {
    const { motes, dust, chips: most } = stage.debug, f = new Float32Array(await readBuffer(device, motes, dust * 48, most * 48));
    return Array.from({ length: most }, (_, i) => f[i * 12 + 7]!).filter((life) => life > 0).length;
  };
  return { stage, tick, look, chips };
}

const brick: Blow = { at: [0, 0.02, 0], speed: 8, energy: 800, a: 'brick', b: 'floor' };

describe('particles', () => {
  afterEach(() => { expect(deviceErrors.splice(0)).toEqual([]); });

  it('come from what is struck, and only from hard blows', async () => {
    const made = async (blow: Blow) => {
      const r = await rig();
      for (let i = 0; i < 4; i++) r.tick([blow]);
      const { dust, sparks } = await r.look(6), chips = await r.chips();
      r.stage.destroy();
      return { dust: dust.length, sparks: sparks.length, chips };
    };
    const bricks = await made(brick);
    expect(bricks.dust).toBeGreaterThan(30);
    expect(bricks.chips).toBeGreaterThan(10);
    expect(bricks.sparks).toBe(0);
    const steel = await made({ ...brick, a: 'metal', b: 'metal' });
    expect(steel.sparks).toBeGreaterThan(20);
    expect(steel.dust + steel.chips).toBe(0);
    const tap = await made({ ...brick, speed: 0.8, energy: 5 });
    expect(tap).toEqual({ dust: 0, sparks: 0, chips: 0 });
    expect((await made({ ...brick, a: 'jelly', b: 'rubber' })).dust).toBeLessThan(5);
  });

  it('fly, stay above the ground and are gone in the end', async () => {
    const { stage, tick, look } = await rig();
    tick([brick]);
    const early = await look(3), late = await look(60);
    const spread = (list: { p: Vec3 }[]): number => list.reduce((s, d) => s + Math.hypot(d.p[0], d.p[2]), 0) / list.length;
    expect(spread(late.dust)).toBeGreaterThan(1.5 * spread(early.dust));
    for (const moment of [2, 20, 60, 110]) for (const d of (await look(moment)).dust) expect(d.p[1]).toBeGreaterThan(0);
    expect((await look(400)).dust).toEqual([]);
    stage.destroy();
  });

  it('are where they were when time goes back, and never were when it goes on from there', async () => {
    const { stage, tick, look } = await rig();
    for (let i = 0; i < 20; i++) tick(i === 3 || i === 15 ? [brick] : []);
    const key = (list: { p: Vec3; alpha: number }[]): string[] => list.map((d) => [...d.p, d.alpha].map((x) => x.toFixed(5)).join()).sort();
    const before = key((await look(10)).dust);
    expect(before.length).toBeGreaterThan(5);
    expect((await look(20)).dust.length).toBeGreaterThan(before.length);
    expect(key((await look(10)).dust)).toEqual(before);
    (stage as unknown as { world: { clock: { tick: number } } }).world.clock.tick = 10;
    tick();
    expect((await look(20)).dust.length).toBeLessThanOrEqual(before.length);
    stage.destroy();
  });

  it('a long collapse does not take more than its share', async () => {
    const { stage, tick } = await rig(), device = await testDevice();
    const rain = Array.from({ length: IMPACT_CAPACITY }, (_, i): Blow => ({ ...brick, at: [i * 0.1, 0, 0] }));
    const heads = async (): Promise<number[]> => [...new Uint32Array(await readBuffer(device, (stage as unknown as { state: GPUBuffer }).state, 0, 12))];
    for (let i = 0; i < 60; i++) tick(rain);
    const [dust] = await heads();
    for (let i = 0; i < 60; i++) tick(rain);
    const [later] = await heads();
    expect(later! - dust!).toBeGreaterThan(1500);
    expect(later! - dust!).toBeLessThan(3000); // a ring of 4096 lasts longer than the 1.7 s that dust lives on average
    for (let i = 0; i < 60; i++) tick(rain, 0);
    expect((await heads())[0]).toBe(later);
    stage.destroy();
  });
});
