import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIGURES } from '../../src/lab/figures.ts';
import { SCENES } from '../../src/scene/catalog.ts';
import { colorGreedily, colorsForPairs } from '../../src/essay/coloring.ts';
import { exactStep } from '../../src/essay/figures/springs.ts';
import { hold } from '../../src/essay/hold.ts';
import { cost, descend, slope, type Landscape } from '../../src/essay/landscape.ts';
import { passesNeeded, Relay } from '../../src/essay/relay.ts';
import { box, disc, rod, wall, World, type Params } from '../../src/essay/solver.ts';
import { SERIES_COLORS } from '../../src/ui/palette.ts';

const G = 9.81, H = 1 / 60;
const run = (w: World, steps: number): void => {
  for (let i = 0; i < steps; i++) w.step();
};

function chain(links: number, link: number, bead: number, ball: number, params: Partial<Params>, weighed: boolean, angle = 0): World {
  const w = new World(params);
  w.collisions = false;
  let last = wall(0, 0, 0.1, 0.1);
  w.bodies.push(last);
  for (let i = 1; i <= links; i++) {
    const b = disc(Math.sin(angle) * i * link, -Math.cos(angle) * i * link, 0.03, i === links ? ball : bead, false);
    const f = rod(last, b, link);
    if (weighed) f.carries = ball;
    w.links.push(f);
    w.bodies.push(b);
    last = b;
  }
  return w;
}
const lengthOf = (w: World): number => w.links.reduce((sum, f) => sum + Math.hypot(f.a.q[0] - f.b!.q[0], f.a.q[1] - f.b!.q[1]), 0);

describe('the two-dimensional solver of the article', () => {
  it('lets a free body fall as implicit Euler does', () => {
    const w = new World(), b = disc(0, 0, 0.1, 3);
    w.bodies.push(b);
    run(w, 60);
    expect(b.v[1]).toBeCloseTo(-G, 9);
    expect(b.q[1]).toBeCloseTo((-G * H * H * 60 * 61) / 2, 9);
  });

  it('stretches a spring by weight over stiffness', () => {
    const w = new World({ iterations: 20 }), top = wall(0, 0, 0.1, 0.1), b = disc(0, -1, 0.1, 2, false);
    w.collisions = false;
    w.bodies.push(top, b);
    w.links.push(rod(top, b, 1, 500));
    run(w, 1200);
    expect(-b.q[1] - 1).toBeCloseTo((2 * G) / 500, 6);
  });

  it('carries a ball a thousand times as heavy as a link, and knows its weight', () => {
    const w = chain(14, 0.1, 0.08, 80, {}, true);
    run(w, 600);
    expect(lengthOf(w) / 1.4 - 1).toBeLessThan(0.003);
    const weight = (80 + 13 * 0.08) * G;
    expect(Math.abs(w.links[0]!.rows[0]!.lambda / weight - 1)).toBeLessThan(0.05);
  });

  it('gains no energy in a swing with that ball', () => {
    const w = chain(14, 0.1, 0.08, 80, {}, true, -1.25), ball = w.bodies.at(-1)!, start = ball.q[1];
    let highest = -Infinity;
    for (let i = 0; i < 900; i++) {
      w.step();
      if (i > 60) highest = Math.max(highest, ball.q[1]);
    }
    expect(highest).toBeLessThan(start + 0.01);
  });

  // Figure 7 and what the text beside it says.
  it('sags without memory between the steps, and less the more is kept', () => {
    const sag = [0, 0.5, 0.9, 0.99].map((gamma) => {
      const w = chain(6, 0.25, 0.2, 5.2, { gamma }, false);
      run(w, 600);
      return lengthOf(w) / 1.5 - 1;
    });
    expect(sag[0]).toBeGreaterThan(0.4);
    expect([...sag].sort((a, b) => b - a)).toEqual(sag);
    expect(sag[3]).toBeLessThan(0.04);
  });

  // Figures 4 and 6, after Fig. 2 of the paper, with five passes.
  describe('repeats the three blocks of the paper', () => {
    const SOFT = 400;
    const blocks = (ratio: number, params: Partial<Params>) => {
      const world = new World({ iterations: 5, guess: 'free', ...params }), top = wall(0, 0, 0.2, 0.2), middle = disc(0, -0.72, 0.1, 1, false), low = disc(0, -1.24, 0.1, 1, false);
      world.collisions = false;
      world.bodies.push(top, middle, low);
      const stiff = rod(middle, low, 0.52, SOFT * ratio, 4);
      world.links.push(rod(top, middle, 0.72, SOFT, 4), stiff);
      return { world, middle, low, stiff, hand: null };
    };
    const VBD: Partial<Params> = { fixedStiffness: Infinity };
    const stretch = (c: ReturnType<typeof blocks>, step: () => void): { most: number; last: number } => {
      let most = 0;
      for (let i = 0; i < 900; i++) {
        step();
        most = Math.max(most, -0.72 - c.middle.q[1]);
      }
      return { most, last: -0.72 - c.middle.q[1] };
    };
    const rest = (2 * G) / SOFT;

    it('exactly, where both blocks are solved together', () => {
      const c = blocks(1000, {}), s = stretch(c, () => exactStep(c, 1000));
      expect(s.last).toBeCloseTo(rest, 6);
      // A load that is let go stretches a spring to twice what it does at rest, less what damping and implicit Euler swallow.
      expect(s.most).toBeGreaterThan(1.5 * rest);
      expect(s.most).toBeLessThan(2 * rest);
    });
    it.each([1000, 10_000])('with AVBD at 1 : %i', (ratio) => {
      const c = blocks(ratio, {}), reference = blocks(ratio, {});
      const s = stretch(c, () => c.world.step()), r = stretch(reference, () => exactStep(reference, ratio));
      expect(s.most).toBeCloseTo(r.most, 2);
      expect(Math.abs(s.last / rest - 1)).toBeLessThan(0.05);
      // It never needs the true stiffness.
      expect(c.stiff.rows[0]!.k).toBeLessThan(0.1 * SOFT * ratio);
    });
    it('with VBD, ten times too far', () => {
      const c = blocks(1000, VBD), s = stretch(c, () => c.world.step());
      expect(s.last / rest).toBeGreaterThan(9);
      const hundred = blocks(10_000, { ...VBD, iterations: 100 });
      expect(stretch(hundred, () => hundred.world.step()).last / rest).toBeGreaterThan(4);
    });
    it('and VBD ends at the exact solution if it is given the passes', () => {
      const c = blocks(1000, { ...VBD, iterations: 4000 }), reference = blocks(1000, {});
      for (let i = 0; i < 60; i++) {
        c.world.step();
        exactStep(reference, 1000);
        expect(c.middle.q[1]).toBeCloseTo(reference.middle.q[1], 5);
      }
    });
  });

  it('keeps a tower upright, and the floor feels its weight', () => {
    const w = new World();
    w.bodies.push(wall(0, -0.5, 6, 1));
    for (let i = 0; i < 8; i++) w.bodies.push(box(0, 0.15 + 0.3 * i, 0.5, 0.3, 5));
    run(w, 600);
    expect(w.bodies.at(-1)!.q[1]).toBeGreaterThan(2.25 - 0.025);
    expect(Math.abs(w.bodies.at(-1)!.q[0])).toBeLessThan(0.002);
    const push = w.contacts.filter((c) => c.a === w.bodies[0]).reduce((sum, c) => sum + c.rows[0]!.lambda, 0);
    expect(Math.abs(push / (8 * 5 * G) - 1)).toBeLessThan(0.02);
  });

  // Figure 9.
  it.each([[0.3, 0.5], [0.4, 0.45], [0.5, 0.4], [0.6, 0.2], [0.35, 0]])('holds or slides on a slope of %f with friction %f as Coulomb says', (angle, mu) => {
    const w = new World(), ground = wall(0.5 * Math.sin(angle), -0.5 * Math.cos(angle), 40, 1, angle);
    const block = box(-0.2 * Math.sin(angle), 0.2 * Math.cos(angle), 0.62, 0.4, 10, angle);
    ground.mu = block.mu = mu;
    w.bodies.push(ground, block);
    run(w, 30);
    const speed = (): number => -(block.v[0] * Math.cos(angle) + block.v[1] * Math.sin(angle));
    const before = speed();
    run(w, 60);
    const expected = Math.max(0, G * (Math.sin(angle) - mu * Math.cos(angle)));
    expect(speed() - before).toBeCloseTo(expected, 1);
    if (expected === 0) expect(Math.abs(speed())).toBeLessThan(0.002);
  });

  // Figure 10 and the list below it.
  describe('with parts taken away, five passes', () => {
    const growing = (params: Partial<Params>): number => {
      const w = new World({ iterations: 5, ...params });
      w.bodies.push(wall(0, -0.5, 6, 1));
      let y = 0, side = 0.25;
      for (let i = 0; i < 4; i++) {
        w.bodies.push(box(0, y + side / 2, side, side, 1000 * side ** 3));
        y += side;
        side *= 1.7;
      }
      const top = w.bodies.at(-1)!, start = top.q[1];
      run(w, 600);
      return start - top.q[1];
    };
    const ball = (params: Partial<Params>, weighed: boolean): number => {
      const w = chain(12, 0.18, 0.2, 200, { iterations: 5, ...params }, weighed);
      run(w, 600);
      return lengthOf(w) / (12 * 0.18) - 1;
    };
    it('needs the remembered force', () => {
      expect(growing({})).toBeLessThan(0.04);
      expect(growing({ multiplier: false })).toBeGreaterThan(0.5);
      expect(ball({ multiplier: false }, true)).toBeGreaterThan(0.2);
    });
    it('needs the memory between steps, less so with twenty passes', () => {
      expect(growing({ gamma: 0 })).toBeGreaterThan(0.5);
      expect(growing({ gamma: 0, iterations: 20 })).toBeLessThan(growing({ gamma: 0 }) / 2);
    });
    it('misses the growth of the stiffness only where the first guess is bad', () => {
      expect(ball({}, true)).toBeLessThan(0.01);
      expect(ball({ beta: 0 }, true)).toBeLessThan(0.01);
      expect(ball({ beta: 0 }, false)).toBeGreaterThan(0.2);
    });
  });
});

describe('the smaller calculations', () => {
  it('finds the lowest point of the landscape', () => {
    for (const k of [5, 100, 2000]) {
      for (const y of [[0.9, -0.8], [-1.4, 0.3], [0.3, -0.2]] as const) {
        const land: Landscape = { inertia: 25, y, length: 1, k };
        const low = descend(land, y).at(-1)!;
        expect(Math.hypot(...slope(land, ...low))).toBeLessThan(1e-4);
        for (let a = 0; a < 6.28; a += 0.4) expect(cost(land, low[0] + 0.01 * Math.cos(a), low[1] + 0.01 * Math.sin(a))).toBeGreaterThan(cost(land, ...low));
      }
    }
  });

  it('solves the row of beads exactly, and bead by bead towards the same place', () => {
    const r = new Relay(16, 400);
    r.u[0] = 1;
    const exact = r.exact();
    for (let i = 1; i <= 16; i++) expect((1 + 800) * exact[i]! - 400 * (exact[i - 1]! + exact[i + 1]!)).toBeCloseTo(0, 9);
    r.pass();
    // The first bead goes almost half the way, the next almost half of that.
    expect(r.u[1]).toBeCloseTo(0.5, 2);
    expect(r.u[2]).toBeCloseTo(0.25, 2);
    for (let i = 0; i < 2000; i++) r.pass();
    expect(r.error(exact)).toBeLessThan(1e-9);
  });

  it('needs nearly four times the passes for twice the beads', () => {
    const ratio = passesNeeded(32, 400, 0.01) / passesNeeded(16, 400, 0.01);
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(4);
  });

  it('moves the load from the spring to the multiplier', () => {
    const last = (mode: Parameters<typeof hold>[2]) => hold(100, 1, mode, 10).at(-1)!;
    expect(last('memory').lambda).toBeCloseTo(100, 0);
    expect(last('growing').C).toBeLessThan(last('memory').C);
    // A spring alone gives the same answer in every pass, and it is too small.
    expect(new Set(hold(100, 1, 'spring', 10).map((p) => p.C)).size).toBe(1);
    expect(last('spring').k * last('spring').C).toBeCloseTo(50, 6);
  });

  it('gives neighbours different colours and keeps those it can', () => {
    const pairs = [[0, 1], [1, 2], [2, 0], [2, 3], [3, 4]] as const;
    const colors = colorGreedily(5, pairs);
    for (const [i, j] of pairs) expect(colors[i]).not.toBe(colors[j]);
    expect(Math.max(...colors)).toBe(2);
    expect(colorGreedily(5, pairs.slice(2), colors)).toEqual(colors);
    // Body 2 has three contacts.
    expect(colorsForPairs(pairs, () => true)).toBeGreaterThanOrEqual(3);
  });
});

describe('how-it-works.html', () => {
  const html = readFileSync(new URL('../../how-it-works.html', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../../src/essay/main.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../src/essay/essay.css', import.meta.url), 'utf8');
  it('links to scenes that exist', () => {
    const known = new Set([...SCENES, ...FIGURES].map((s) => s.id));
    const used = [...html.matchAll(/#scene=([\w-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(15);
    for (const id of used) expect(known, id).toContain(id);
  });
  it('calls them by their names', () => {
    const titles = new Map([...SCENES, ...FIGURES].map((s) => [s.id, s.title]));
    for (const [, id, text] of html.matchAll(/<a href="\.\/#scene=([\w-]+)">([^<]+)<\/a>/g)) expect(text).toBe(titles.get(id!));
  });
  it('has a drawing for every figure, in order', () => {
    const ids = [...html.matchAll(/<figure id="([\w-]+)"/g)].map((m) => m[1]!);
    expect(ids).toEqual([...main.matchAll(/^ {2}'(fig-\w+)':/gm)].map((m) => m[1]!));
    expect([...html.matchAll(/<figcaption><b>Figure (\d+)\./g)].map((m) => Number(m[1]))).toEqual(ids.map((_, i) => i + 1));
  });
  it('colours bodies like the rest of the program', () => {
    expect([...css.matchAll(/--c\d: (#[0-9a-f]{6})/g)].map((m) => m[1])).toEqual([...SERIES_COLORS]);
  });
});
