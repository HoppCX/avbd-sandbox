import { describe, expect, it } from 'vitest';
// @ts-expect-error: the tools are plain JavaScript
import { durations, moments, paceAt, seam, viewAt } from '../../tools/loops/course.mjs';
// @ts-expect-error: the tools are plain JavaScript
import { animate, chunksOf, readStill } from '../../tools/loops/webp.mjs';

const chunk = (name: string, body: number[]): number[] => {
  const n = body.length;
  return [...Buffer.from(name, 'latin1'), n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255, ...body, ...(n % 2 ? [0] : [])];
};
const file = (...chunks: number[][]): Uint8Array => Uint8Array.from(chunk('RIFF', [...Buffer.from('WEBP', 'latin1'), ...chunks.flat()]));
/** The beginning of a lossy picture: frame tag, start code, sizes with a scale in the upper bits, and some data. */
const lossy = (width: number, height: number, data: number[]): number[] =>
  chunk('VP8 ', [0x30, 1, 0, 0x9d, 0x01, 0x2a, width & 255, (width >> 8) | 0x40, height & 255, height >> 8, ...data]);
const lossless = (width: number, height: number, alpha: boolean): number[] => {
  const bits = (width - 1) + (height - 1) * 2 ** 14 + (alpha ? 2 ** 28 : 0);
  return chunk('VP8L', [0x2f, bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255, 7]);
};
const u24 = (b: Uint8Array, at: number): number => b[at]! + b[at + 1]! * 256 + b[at + 2]! * 65536;

describe('animated WebP', () => {
  const canvas = { width: 640, height: 402 };
  const whole = file(lossy(640, 402, [1, 2, 3])), part = file(lossy(300, 18, [4, 5]));

  it('writes the header, the control chunk and the frames in the order of the specification', () => {
    const out: Buffer = animate([{ webp: whole, x: 0, y: 0, duration: 40 }, { webp: part, x: 258, y: 34, duration: 70_000 }], canvas);
    expect(out.toString('latin1', 0, 4)).toBe('RIFF');
    expect(out.readUInt32LE(4)).toBe(out.length - 8);
    expect(out.toString('latin1', 8, 12)).toBe('WEBP');
    const chunks: { name: string; body: Buffer }[] = chunksOf(out);
    expect(chunks.map((c) => c.name)).toEqual(['VP8X', 'ANIM', 'ANMF', 'ANMF']);
    const [head, control, first, second] = chunks.map((c) => c.body) as [Buffer, Buffer, Buffer, Buffer];
    expect([...head]).toEqual([0x02, 0, 0, 0, 0x7f, 0x02, 0, 0x91, 0x01, 0]);
    expect([...control]).toEqual([0, 0, 0, 0, 0, 0]);
    expect([0, 3, 6, 9, 12].map((at) => u24(first, at))).toEqual([0, 0, 639, 401, 40]);
    // Offsets are stored by halves.
    expect([0, 3, 6, 9, 12].map((at) => u24(second, at))).toEqual([129, 17, 299, 17, 70_000]);
    // Not blended, not cleared.
    expect([first[15], second[15]]).toEqual([2, 2]);
  });

  it('takes over the picture byte for byte, with an even length', () => {
    const out: Buffer = animate([{ webp: whole, x: 0, y: 0, duration: 40 }], canvas);
    const frame: Buffer = chunksOf(out)[2].body;
    expect([...frame.subarray(16)]).toEqual(lossy(640, 402, [1, 2, 3]));
    expect(out.length % 2).toBe(0);
  });

  it('leaves out what a frame may not contain, and says when something is transparent', () => {
    const still = file(chunk('VP8X', [0x30, 0, 0, 0, 9, 0, 0, 9, 0, 0]), chunk('ICCP', [1, 2, 3]), chunk('ALPH', [0, 9, 9]), lossy(10, 10, []), chunk('EXIF', [1]));
    const out: Buffer = animate([{ webp: still, x: 0, y: 0, duration: 1 }], { width: 10, height: 10, rounds: 3 });
    const [head, control, frame] = chunksOf(out);
    expect(head.body[0]).toBe(0x12);
    expect(control.body.readUInt16LE(4)).toBe(3);
    expect(chunksOf(frame.body, 16).map((c: { name: string }) => c.name)).toEqual(['ALPH', 'VP8 ']);
  });

  it('reads the size of lossless pictures', () => {
    expect(readStill(file(lossless(1000, 700, false)))).toMatchObject({ width: 1000, height: 700, alpha: false });
    expect(readStill(file(lossless(16384, 1, true)))).toMatchObject({ width: 16384, height: 1, alpha: true });
  });

  it('refuses what the format cannot hold', () => {
    const at = (x: number, y: number, duration = 40) => () => animate([{ webp: part, x, y, duration }], canvas);
    expect(at(3, 0)).toThrow(/half/);
    expect(at(342, 0)).toThrow(/beyond/);
    expect(at(0, 386)).toThrow(/beyond/);
    expect(at(0, 0, 2 ** 24)).toThrow(/24 bits/);
    expect(() => animate([], canvas)).toThrow();
    expect(() => readStill(Buffer.from('not a picture at all'))).toThrow();
    expect(() => readStill(whole.subarray(0, 30))).toThrow(/middle/);
  });
});

describe('course of a loop', () => {
  it('goes on by whole ticks at an even pace', () => {
    expect(moments({ first: 10, ticks: 8, fps: 30 })).toEqual([10, 12, 14, 16]);
    expect(moments({ ticks: 1, pace: 0.125, fps: 30 })).toEqual([0, 0.25, 0.5, 0.75]);
  });

  it('slows down softly and never stands still', () => {
    const pace = [[0, 1], [10, 0.2], [20, 0.2], [30, 1]] as const;
    expect([-1, 0, 5, 10, 15, 25, 30, 99].map((t) => paceAt(pace, t))).toEqual([1, 1, 0.6, 0.2, 0.2, 0.6, 1, 1].map((x) => expect.closeTo(x, 9)));
    const steps: number[] = moments({ ticks: 60, pace, fps: 30 }).map((t: number, i: number, all: number[]) => (i === 0 ? 1 : t - all[i - 1]!));
    expect(Math.min(...steps)).toBeCloseTo(0.4, 5);
    expect(() => moments({ ticks: 60, pace: [[0, 1], [10, 0]], fps: 30 })).toThrow(/above 0/);
  });

  it('leads the camera through its keys without overshooting', () => {
    const key = (at: number, distance: number) => ({ at, target: [distance, 0, 0], distance, yaw: 0, pitch: 0.1 });
    const keys = [key(0, 4), key(0.3, 8), key(1, 9)];
    for (const { at, distance } of keys) expect(viewAt(keys, at).distance).toBeCloseTo(distance, 9);
    const way: number[] = Array.from({ length: 101 }, (_, i) => viewAt(keys, i / 100).target[0]);
    for (let i = 1; i < way.length; i++) expect(way[i]).toBeGreaterThanOrEqual(way[i - 1]!);
    // Softly at both ends, without a stop in between.
    expect(way[1]! - way[0]!).toBeLessThan(0.02);
    expect(way[100]! - way[99]!).toBeLessThan(0.02);
    expect(way[31]! - way[30]!).toBeGreaterThan(0.02);
    expect(viewAt([{ target: [1, 2, 3], distance: 5, yaw: 1, pitch: 0 }], 0.7)).toEqual({ target: [1, 2, 3], distance: expect.closeTo(5, 9), yaw: 1, pitch: 0 });
  });

  it('gives every frame its time, and fades only the end', () => {
    const stay: number[] = durations(24, 24);
    expect(stay.reduce((a, b) => a + b)).toBe(1000);
    expect(new Set(stay)).toEqual(new Set([41, 42]));
    expect([0, 6, 7, 8, 9].map((i) => seam(i, 10, 3))).toEqual([0, 0, 0.25, 0.5, 0.75]);
  });
});
