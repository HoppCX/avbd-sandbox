// What the page does with a running figure: its clock and curves, the camera that keeps it clear of the panels, and the mouse.
import { describe, expect, it } from 'vitest';
import { LabClient } from '../../src/lab/client.ts';
import { LabController, metricsOf } from '../../src/lab/controller.ts';
import { cameraState, eyeOf, fitCamera, NO_INSETS, row, sceneBounds, shift, underBoxes, type Box, type Rect } from '../../src/lab/framing.ts';
import { labScene } from '../../src/lab/index.ts';
import { buildFigure } from '../../src/lab/merge.ts';
import { formatMetric, sharedUnit } from '../../src/lab/metrics.ts';
import { pickBody } from '../../src/lab/pick.ts';
import type { FigureDef, VariantDef } from '../../src/lab/types.ts';
import * as v3 from '../../src/math/vec.ts';
import { cameraFrame, transformPoint } from '../../src/render/math.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import type { CameraDesc, Vec3 } from '../../src/scene/types.ts';
import { chainScene, crowdedFigure, LINKS, stackedFigure, testFigure } from './lab-figure.ts';

const open = async (change: Partial<FigureDef> = {}): Promise<LabController> => {
  const def = testFigure(change), built = buildFigure(def);
  return new LabController(built, await LabClient.open(built, metricsOf(def), { mode: 'inline' }));
};
const beats = (lab: LabController, n: number): string[] => Array.from({ length: n }, () => lab.beat());

describe('the course of a figure', () => {
  const TICKS = 30, duration = TICKS / 60;

  it('loops: runs, rests for a moment, starts again', async () => {
    const lab = await open({ duration, end: 'loop' });
    expect(new Set(beats(lab, TICKS))).toEqual(new Set(['moved']));
    const rest = beats(lab, 90);
    expect(rest.at(-1)).toBe('restarted');
    expect(new Set(rest.slice(0, -1))).toEqual(new Set(['resting']));
    expect(lab.time).toBe(0);
    expect(lab.model.plot!.series.every((s) => s.count === 0)).toBe(true);
    expect(lab.beat()).toBe('moved');
  });

  it('holds the last picture', async () => {
    const lab = await open({ duration, end: 'hold' });
    beats(lab, TICKS);
    expect(new Set(beats(lab, 300))).toEqual(new Set(['resting']));
    expect(lab.model.plot!.series[0]!.count).toBe(TICKS);
  });

  it('goes on once the person has touched it, until it is reset', async () => {
    const lab = await open({ duration, end: 'hold' });
    beats(lab, 5);
    lab.touch();
    expect(new Set(beats(lab, 2 * TICKS))).toEqual(new Set(['moved']));
    lab.reset();
    beats(lab, TICKS);
    expect(lab.beat()).toBe('resting');
  });

  it('scrolls the plot in place when it continues past the end', async () => {
    const lab = await open({ duration, end: 'continue' });
    const { series, xRange } = lab.model.plot!, { x } = series[0]!;
    beats(lab, 5 * TICKS);
    const s = lab.model.plot!.series[0]!;
    expect(s.x).toBe(x);
    expect(lab.model.plot!.xRange).toBe(xRange);
    expect(xRange![1]).toBeCloseTo((5 * TICKS) / 60, 4);
    expect(xRange![1] - xRange![0]).toBeCloseTo(duration);
    // The visible window is covered, in order and without gaps.
    expect(s.x[0]!).toBeLessThanOrEqual(xRange![0] + 0.02);
    for (let i = 1; i < s.count; i++) expect(s.x[i]! - s.x[i - 1]!).toBeCloseTo(1 / 60, 4);
  });

  it('plots one metric and quotes the peak of another', async () => {
    const lab = await open(), seen = new Set([lab.version]);
    let peak = 0;
    for (let i = 0; i < 60; i++) {
      lab.beat();
      seen.add(lab.version);
      peak = Math.max(peak, lab.model.plot!.series[0]!.y[i]!);
    }
    seen.add((await open()).version);
    expect(seen.size).toBe(62);
    expect(peak).toBeGreaterThan(0.001);
    // The figure plots the sum over the chain's joints, and quotes the same in percent of the chain's length.
    expect(lab.quotes()[0]).toBe(formatMetric({ kind: 'stretch', of: 'chain' }, (100 * peak) / (LINKS * 0.2)));
    expect(lab.summary()).toMatch(/^Peak stretch: AVBD 10 at .+ %, VBD 10 at .+ %, VBD 2 at .+ %$/);
  });

  it('gives numbers that are to be compared one unit, unless one is far out of range', () => {
    const texts = (v: number[]): string[] => v.map((x) => formatMetric({ kind: 'penetration' }, x, sharedUnit(v)));
    expect(texts([0.44, 0.57, 1.13, 2.2, 11])).toEqual(['0.44 m', '0.57 m', '1.13 m', '2.2 m', '11 m']);
    expect(texts([0.0952, 0.0108, 0.000664])).toEqual(['95.2 mm', '10.8 mm', '0.664 mm']);
    expect(texts([16.1, 0.0167, 0.0172, 0.0346])).toEqual(['16.1 m', '16.7 mm', '17.2 mm', '34.6 mm']);
    expect(texts([NaN, NaN])).toEqual(['\u2013', '\u2013']);
  });

  it('plots a drop downwards, in the unit of the plot', async () => {
    const lab = await open({ plot: { metric: { kind: 'drop', of: 'ball' }, title: 'Height', yLabel: 'mm from the start', yScale: 'linear', yFactor: -1000, yRange: [-900, 100] } });
    beats(lab, 20);
    const { series, yRange } = lab.model.plot!, start = chainScene({ color: [1, 1, 1] }).scene.bodies[2]!.pos[1];
    expect(yRange).toEqual([-900, 100]);
    expect(series[0]!.y[19]!).toBeLessThan(-100);
    // Free fall along a circle is slower than straight down.
    expect(series[0]!.y[19]!).toBeGreaterThan(-1000 * Math.min(start, 0.5 * 9.81 * (20 / 60) ** 2 + 0.02));
  });

  it('names what sets the variants apart, so that the sliders leave it alone', async () => {
    expect([...(await open()).model.pinned!].sort()).toEqual(['iterations', 'method']);
  });

  it('gives the catalogue a scene to show', () => {
    const def = testFigure(), entry = labScene(def);
    expect(entry).toMatchObject({ id: def.id, figure: 'Fig. 7', category: 'paper' });
    expect(entry.build({}).bodies).toHaveLength(3 * chainScene({ color: [1, 1, 1] }).scene.bodies.length);
  });
});

/** Extent of the boxes on screen, in CSS pixels. */
function onScreen(boxes: readonly Box[], camera: CameraDesc, port: { width: number; height: number }): Rect {
  const { viewProj } = cameraFrame(cameraState(camera), port.width / port.height);
  const out: Rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const b of boxes) {
    for (let i = 0; i < 8; i++) {
      const c = transformPoint(viewProj, [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
      expect(c[3]).toBeGreaterThan(0);
      const x = ((c[0] / c[3] + 1) / 2) * port.width, y = ((1 - c[1] / c[3]) / 2) * port.height;
      out.left = Math.min(out.left, x); out.right = Math.max(out.right, x);
      out.top = Math.min(out.top, y); out.bottom = Math.max(out.bottom, y);
    }
  }
  return out;
}

describe('framing', () => {
  const box: Box = { min: [-1.5, 0, -0.4], max: [1.5, 3, 0.4] };
  const boxes = row(5, 4).map((o) => shift(box, o));
  const views: Pick<CameraDesc, 'yaw' | 'pitch' | 'fov'>[] = [{ yaw: 0, pitch: 0 }, { yaw: 0.4, pitch: 0.3 }, { yaw: -0.9, pitch: 0.8, fov: 0.4 }, { yaw: 3, pitch: 1.2, fov: 1.2 }];

  it('spaces a row evenly about the origin', () => {
    expect(row(4, 2).map((o) => o[0])).toEqual([-3, -1, 1, 3]);
    expect(row(1, 2)).toEqual([[0, 0, 0]]);
  });

  it('fits the boxes exactly into the free part of any window from any side', () => {
    for (const view of views) {
      for (const [width, height, insets] of [[1600, 1000, NO_INSETS], [1280, 800, { left: 400, top: 20, right: 40, bottom: 80 }], [390, 844, { left: 10, top: 90, right: 10, bottom: 300 }]] as const) {
        const seen = onScreen(boxes, fitCamera(boxes, view, { width, height }, insets), { width, height });
        const slack = [seen.left - insets.left, width - insets.right - seen.right, seen.top - insets.top, height - insets.bottom - seen.bottom];
        for (const s of slack) expect(s).toBeGreaterThan(-0.5);
        // Two opposite sides touch, and the other pair is balanced to within what perspective does to boxes at different depths.
        const [l, r, t, b] = slack as [number, number, number, number];
        expect(Math.min(Math.max(l, r), Math.max(t, b))).toBeLessThan(1);
      }
    }
  });

  it('keeps the variants and their sub-captions clear of all panels', async () => {
    const cases: { port: { width: number; height: number }; panels: Rect[] }[] = [
      { port: { width: 1280, height: 800 }, panels: [{ left: 20, top: 0, right: 370, bottom: 200 }, { left: 20, top: 432, right: 392, bottom: 780 }, { left: 391, top: 728, right: 888, bottom: 780 }] },
      { port: { width: 1920, height: 1080 }, panels: [{ left: 20, top: 0, right: 370, bottom: 200 }, { left: 20, top: 700, right: 392, bottom: 1060 }, { left: 1556, top: 80, right: 1900, bottom: 1060 }, { left: 700, top: 1000, right: 1200, bottom: 1060 }] },
      { port: { width: 1280, height: 800 }, panels: [{ left: 20, top: 0, right: 370, bottom: 200 }, { left: 20, top: 340, right: 392, bottom: 780 }, { left: 391, top: 728, right: 888, bottom: 780 }, { left: 916, top: 20, right: 1260, bottom: 720 }] },
      { port: { width: 390, height: 844 }, panels: [{ left: 0, top: 0, right: 390, bottom: 120 }, { left: 0, top: 740, right: 390, bottom: 844 }] },
    ];
    for (const { port, panels } of cases) for (const def of [testFigure(), crowdedFigure(), stackedFigure(), testFigure({ captions: 'row' })]) {
      const lab = await open(def), variants = buildFigure(def).variants.map((v) => v.bounds);
      const camera = lab.frame(port, panels), seen = onScreen(variants, camera, port);
      const anchors = lab.anchors(cameraState(camera), port);
      expect(eyeOf(camera)[1]).toBeGreaterThan(0.1);
      // Letters and their widths as in the interface: "(a) AVBD, 10 iterations", about 7 pixels each, and only "(a)" on a phone.
      const half = def.variants.map((v) => (port.width < 720 ? 40 : 13 + 3.5 * v.label.length));
      const parts = [seen, ...anchors.map((a, i) => ({ left: a.x - half[i]!, right: a.x + half[i]!, top: a.y, bottom: a.y + 48 }))];
      for (const part of parts) {
        expect(part.left).toBeGreaterThanOrEqual(0);
        expect(part.right).toBeLessThanOrEqual(port.width);
        expect(part.bottom).toBeLessThanOrEqual(port.height);
        for (const p of panels) expect(part.left < p.right && part.right > p.left && part.top < p.bottom && part.bottom > p.top, JSON.stringify({ part, p })).toBe(false);
      }
    }
  });

  it('shortens the sub-captions on a phone rather than the figure', async () => {
    const dock = { left: 0, top: 336, right: 844, bottom: 390 }, title = { left: 0, top: 0, right: 394, bottom: 90 }, sheet = { left: 444, top: 0, right: 844, bottom: 336 };
    const cases: { port: { width: number; height: number }; panels: Rect[]; bare?: boolean }[] = [
      { port: { width: 390, height: 650 }, panels: [], bare: false },
      // Above a sheet, and beside one with the phone on its side.
      { port: { width: 390, height: 140 }, panels: [], bare: true },
      { port: { width: 844, height: 390 }, panels: [title, sheet, dock] },
    ];
    const def = crowdedFigure(), lab = await open(def), variants = buildFigure(def).variants.map((v) => v.bounds);
    for (const { port, panels, bare } of cases) {
      const camera = lab.frame(port, panels), anchors = lab.anchors(cameraState(camera), port);
      if (bare !== undefined) expect(anchors.some((a) => a.bare), JSON.stringify(port)).toBe(bare);
      const parts = [onScreen(variants, camera, port), ...anchors.map((a) => ({ left: a.x - 13, right: a.x + 13, top: a.y, bottom: a.y + 24 }))];
      for (const part of parts) {
        expect(part.top).toBeGreaterThanOrEqual(0);
        expect(part.bottom).toBeLessThanOrEqual(port.height);
        for (const p of panels) expect(part.left < p.right && part.right > p.left && part.top < p.bottom && part.bottom > p.top, JSON.stringify({ part, p })).toBe(false);
      }
    }
  });

  it('puts sub-captions in the middle under each variant', () => {
    const port = { width: 1600, height: 1000 }, camera = fitCamera(boxes, { yaw: 0, pitch: 0 }, port, NO_INSETS);
    const spots = underBoxes(boxes, cameraState(camera), port);
    const gaps = spots.slice(1).map((s, i) => s.x - spots[i]!.x);
    expect(spots[2]!.x).toBeCloseTo(800, 3);
    // Perspective shows a little more of the outer boxes' inner sides.
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.02 * gaps[0]!);
    expect(new Set(spots.map((s) => s.y.toFixed(2))).size).toBe(1);
  });

  it('lines sub-captions up when the row is seen from an angle', () => {
    const port = { width: 1600, height: 1000 }, camera = cameraState(fitCamera(boxes, { yaw: 0.4, pitch: 0.2 }, port, NO_INSETS));
    const raw = underBoxes(boxes, camera, port), low = Math.max(...raw.map((s) => s.y));
    expect(low - Math.min(...raw.map((s) => s.y))).toBeGreaterThan(20);
    for (const s of underBoxes(boxes, camera, port, 1000)) expect(s.y).toBe(low);
    underBoxes(boxes, camera, port, 10).forEach((s, i) => expect(s.y - raw[i]!.y).toBeCloseTo(Math.min(10, low - raw[i]!.y)));
  });

  it('staggers sub-captions that have no room side by side', async () => {
    const lab = await open(crowdedFigure()), port = { width: 900, height: 700 };
    const anchors = lab.anchors(cameraState(lab.frame(port, [])), port);
    const ys = anchors.map((a) => a.y);
    expect(new Set([ys[0], ys[2], ys[4], ys[6]].map((y) => y!.toFixed(0))).size).toBe(1);
    expect(ys[1]! - ys[0]!).toBeGreaterThan(40);
    expect(ys[1]).toBeLessThan(port.height - 48);
  });

  it('puts sub-captions beside variants that stand on top of each other', async () => {
    const lab = await open(stackedFigure()), port = { width: 1280, height: 800 }, camera = lab.frame(port, []);
    const anchors = lab.anchors(cameraState(camera), port), left = onScreen(buildFigure(stackedFigure()).variants.map((v) => v.bounds), camera, port).left;
    for (const a of anchors) expect(a.x).toBeLessThan(left - 70);
    expect(anchors[1]!.y - anchors[0]!.y).toBeGreaterThan(54);
  });

  it('sets sub-captions in a row below variants that share one place', async () => {
    const three = testFigure().variants.map((v): VariantDef => ({ ...v, offset: [0, 0, 0] }));
    const lab = await open({ variants: three, captions: 'row' }), port = { width: 1280, height: 800 };
    const [a, b, c] = lab.anchors(cameraState(lab.frame(port, [])), port);
    expect(b!.x).toBeCloseTo(640, 0);
    expect(b!.x - a!.x).toBeGreaterThan(150);
    expect(c!.x - b!.x).toBeCloseTo(b!.x - a!.x);
    expect(new Set([a!.y, b!.y, c!.y]).size).toBe(1);
  });

  it('measures the extent of a scene without its ground', () => {
    const b = new SceneBuilder();
    b.ground();
    b.box([1, 2, 3], { at: [1, 5, 0] });
    const { min, max } = sceneBounds(b.build());
    expect([min, max]).toEqual([[0, 3, -3], [2, 7, 3]]);
  });
});

describe('picking', () => {
  const built = buildFigure(testFigure());
  const start = async (): Promise<Float32Array> => (await LabClient.open(built, [], { mode: 'inline' })).poses;
  const eye = eyeOf({ target: [0, 1.4, 0], distance: 12, yaw: 0, pitch: 0 });

  it('finds the ball of the variant under the mouse, in its own coordinates', async () => {
    const poses = await start();
    for (const v of built.variants) {
      const ball = v.bodies.start + (v.marks.ball as readonly number[])[0]!, at = built.scene.bodies[ball]!.pos;
      const hit = pickBody(built.scene, poses, eye, v3.sub(at, eye))!;
      expect(hit).toMatchObject({ body: ball, dynamic: true });
      expect(v3.length(hit.local)).toBeCloseTo(0.25, 5);
      expect(v3.distance(hit.point, at)).toBeCloseTo(0.25, 5);
      expect(v3.dot(hit.normal, v3.sub(hit.point, at))).toBeCloseTo(0.25, 5);
    }
  });

  it('forgives a near miss of something thin, but reports a clear miss as the floor or nothing', async () => {
    const poses = await start(), v = built.variants[1]!;
    const link = v.bodies.start + 5, at = built.scene.bodies[link]!.pos;
    const past = (off: number): ReturnType<typeof pickBody> => pickBody(built.scene, poses, eye, v3.sub(v3.add(at, [off, off, 0] as Vec3), eye));
    expect(past(0.06)?.dynamic).toBe(true);
    expect(past(0.6)?.dynamic ?? false).toBe(false);
  });

  it('meets the flat ends of a cylinder, its round side and the slope of a wedge', () => {
    const b = new SceneBuilder();
    b.cylinder(0.5, 1, { at: [0, 0, 0] });
    b.hull([[-1, 0, -1], [1, 0, -1], [-1, 1, -1], [-1, 0, 1], [1, 0, 1], [-1, 1, 1]], { at: [5, 0, 0] });
    const scene = b.build(), at = new Float32Array(scene.bodies.length * 8);
    scene.bodies.forEach((d, i) => { at.set(d.pos, i * 8); at.set(d.rot, i * 8 + 4); });
    const down = (x: number, z: number): ReturnType<typeof pickBody> => pickBody(scene, at, [x, 9, z], [0, -1, 0]);
    expect(down(0.3, 0.3)).toMatchObject({ body: 0, distance: 8, normal: [0, 1, 0] });
    expect(pickBody(scene, at, [-9, 0.9, 0], [1, 0, 0])).toMatchObject({ body: 0, distance: 8.5, normal: [-1, 0, 0] });
    const slope = down(5, 0)!;
    expect(slope.body).toBe(1);
    slope.normal.forEach((x, k) => expect(x * Math.sqrt(5)).toBeCloseTo([1, 2, 0][k]!, 6));
    // Forgives a little, but not a corner of the box around it.
    expect(down(0.45, 0.45)).toBeNull();
    expect(pickBody(scene, at, [0, 0, 0], [0, 1, 0])).toBeNull();
  });
});
