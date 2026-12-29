// What the captions promise.
import { describe, expect, it } from 'vitest';
import { arch } from '../../src/scene/scenes/arch.ts';
import { jenga } from '../../src/scene/scenes/jenga.ts';
import { letters } from '../../src/scene/scenes/letters.ts';
import { mangle } from '../../src/scene/scenes/mangle.ts';
import { rover } from '../../src/scene/scenes/rover.ts';
import { suspension } from '../../src/scene/scenes/suspension.ts';
import { tensegrity } from '../../src/scene/scenes/tensegrity.ts';
import { wordToNumber } from '../../src/scene/glyphs.ts';
import { play, type Play } from './scene-rig.ts';

const LONG = 240_000;
const dynamic = ({ scene }: Play): number[] => scene.bodies.flatMap((b, i) => (b.motion === 'dynamic' && b.gravityScale > 0 ? [i] : []));
const strayed = (p: Play, i: number): number => Math.hypot(...p.at(i).map((x, k) => x - p.scene.bodies[i]!.pos[k]!));
const broken = ({ scene, world }: Play): number => scene.joints.filter((_, j) => world.isJointBroken(j)).length;

describe('letters', () => {
  it('stand by themselves, and the first ball knocks bricks out towards the viewer', () => {
    const p = play(letters, {}, 90);
    p.run(38);
    expect(broken(p)).toBe(0);
    expect(Math.max(...dynamic(p).map((i) => strayed(p, i)))).toBeLessThan(0.04);
    p.run(50);
    expect(broken(p)).toBeGreaterThan(15);
    const flying = dynamic(p).filter((i) => p.at(i)[2] > 0.5);
    expect(flying.length).toBeGreaterThan(8);
    // The other letters do not notice.
    const others = dynamic(p).filter((i) => p.scene.bodies[i]!.pos[0] < -1.5);
    expect(Math.max(...others.map((i) => strayed(p, i)))).toBeLessThan(0.04);
  }, LONG);
  it('stand in any word', () => {
    for (const word of ['PRF7', '2!Y9']) {
      const p = play(letters, { word: wordToNumber(word) }, 38);
      p.run(38);
      expect(broken(p), word).toBeLessThan(3);
      expect(Math.max(...dynamic(p).map((i) => strayed(p, i))), word).toBeLessThan(0.1);
    }
  }, LONG);
});

it('arch: stands when the centring has gone', () => {
  const p = play(arch);
  p.run(420);
  const centring = p.scene.bodies.findIndex((b) => b.motion === 'kinematic');
  expect(p.at(centring)[1]).toBeLessThan(-2.6);
  expect(Math.max(...dynamic(p).map((i) => strayed(p, i)))).toBeLessThan(0.06);
  const before = dynamic(p).map(p.at);
  p.run(300);
  expect(Math.max(...dynamic(p).map((i, k) => Math.hypot(...p.at(i).map((x, a) => x - before[k]![a]!))))).toBeLessThan(0.002);
}, LONG);

it('block tower: the rod eases one block out, and the tower stands', () => {
  const p = play(jenga);
  p.run(360);
  const moved = dynamic(p).filter((i) => strayed(p, i) > 0.1);
  expect(moved).toHaveLength(1);
  expect(p.at(moved[0]!)[0]).toBeGreaterThan(0.5);
}, LONG);

it('tensegrity: sways and comes back', () => {
  const p = play(tensegrity);
  p.run(59);
  const weight = p.scene.bodies.findIndex((b) => b.mass === 6), [x, y, z] = p.at(weight);
  const sway = (): number => Math.hypot(p.at(weight)[0] - x, p.at(weight)[2] - z);
  p.run(22);
  expect(sway()).toBeGreaterThan(0.12);
  p.run(500);
  expect(sway()).toBeLessThan(0.1);
  expect(p.at(weight)[1]).toBeGreaterThan(y - 0.05);
  expect(broken(p)).toBe(0);
}, LONG);

it('rover: shows the course by itself and ends in the crates, upright', () => {
  const p = play(rover);
  p.run(480);
  const chassis = p.scene.follow!;
  expect(p.at(chassis)[2]).toBeLessThan(-14);
  const [x, , z] = p.world.bodies.q.slice(4 * chassis, 4 * chassis + 3);
  expect(1 - 2 * (x! * x! + z! * z!)).toBeGreaterThan(0.6);
}, LONG);

it('mangle: a block goes through both pairs of rollers and is itself again', () => {
  const p = play(mangle, { blocks: 1 });
  const all = dynamic(p);
  const span = (k: number): number => { const at = all.map((i) => p.at(i)[k]!); return Math.max(...at) - Math.min(...at); };
  const built = [span(0), span(1), span(2)];
  const middle = (): number => all.reduce((sum, i) => sum + p.at(i)[1], 0) / all.length;
  const skin = 2 * (p.scene.colliders.find((c) => c.body === all[0])!.shape as { radius: number }).radius;
  // When its middle is level with the axles, it is as wide there as the rollers leave it.
  for (const [axle, gap] of [[3.95, 0.62], [2.55, 0.46]] as const) {
    for (let i = 0; i < 400 && middle() > axle; i++) p.run(1);
    const x = all.filter((i) => Math.abs(p.at(i)[1] - axle) < 0.12).map((i) => p.at(i)[0]);
    expect(Math.abs(Math.max(...x) - Math.min(...x) + skin - gap)).toBeLessThan(0.02);
  }
  for (let i = 0; i < 300 && Math.max(...all.map((b) => p.at(b)[1])) > 1.4; i++) p.run(1);
  expect(Math.max(...all.map((b) => p.at(b)[1]))).toBeLessThan(1.4);
  p.run(150);
  const volume = (s: number[]): number => s[0]! * s[1]! * s[2]!;
  expect(all.every((i) => p.at(i).every(Number.isFinite))).toBe(true);
  expect(volume([span(0), span(1), span(2)])).toBeGreaterThan(0.85 * volume(built));
}, LONG);

describe('suspension bridge', () => {
  const lorries = (p: Play): number[] => dynamic(p).filter((i) => p.scene.bodies[i]!.mass > 550);
  const snapped = ({ scene, world }: Play): number => scene.springs.filter((_, i) => world.isSpringBroken(i)).length;
  it('carries three lorries and goes down with the fourth, rope by rope', () => {
    const p = play(suspension);
    p.run(400);
    expect(snapped(p)).toBe(0);
    expect(broken(p)).toBe(0);
    p.run(140);
    expect(snapped(p)).toBeGreaterThan(20);
    expect(lorries(p).filter((i) => p.at(i)[1] < 2)).toHaveLength(4);
  }, LONG);
  it('lets all of them pass if the last one is lighter', () => {
    const p = play(suspension, { load: 6 });
    p.run(1020);
    expect(snapped(p)).toBe(0);
    expect(Math.min(...lorries(p).map((i) => p.at(i)[0]))).toBeGreaterThan(8);
    expect(Math.min(...lorries(p).map((i) => p.at(i)[1]))).toBeGreaterThan(3.4);
  }, LONG);
});
