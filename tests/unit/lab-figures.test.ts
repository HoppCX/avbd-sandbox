// Every figure of the Lab, run through the same solvers and gauges as on screen, checked against what the paper reports.
import { beforeAll, describe, expect, it } from 'vitest';
import { FIG11, FIG4, FIGURES, PENDULUM } from '../../src/lab/figures.ts';
import { buildFigure } from '../../src/lab/merge.ts';
import { createGauge, measureLinks } from '../../src/lab/metrics.ts';
import { createSolver } from '../../src/lab/solvers.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';

interface Result {
  /** The plotted metric after every tick. */
  plot: number[];
  /** The quoted metric after every tick. */
  quote: number[];
}

const last = (v: number[]): number => v[v.length - 1]!;
const max = (v: number[]): number => Math.max(...v);
const min = (v: number[]): number => Math.min(...v);

const done = new Map<string, Record<string, Result>>();

/** Runs every variant for the figure's duration, once, and keys the results by the variants' short names. */
function simulate(id: string): Record<string, Result> {
  const known = done.get(id);
  if (known) return known;
  const figure = FIGURES.find((f) => f.id === id)!;
  const results: Record<string, Result> = {};
  for (const v of buildFigure(figure).variants) {
    const solver = createSolver(v.def.method, v.scene, v.params, figure.stiffnessUnit);
    const plot = createGauge(figure.plot!.metric, v.scene, v.marks);
    const quote = createGauge(figure.quote!.metric, v.scene, v.marks);
    const links = { max: 0, sum: 0, count: 0 };
    const result: Result = { plot: [], quote: [] };
    for (let tick = 0; tick < figure.duration / v.params.dt; tick++) {
      solver.step();
      measureLinks(solver, v.scene, links);
      result.plot.push(plot(solver, links));
      result.quote.push(quote(solver, links));
    }
    results[v.def.short] = result;
  }
  done.set(id, results);
  return results;
}

/** Runs a figure for a group of assertions and prints the numbers they are about. */
function measured(id: string, what: string, pick: (r: Result) => number): () => Record<string, number> {
  let values: Record<string, number> = {};
  beforeAll(() => {
    values = Object.fromEntries(Object.entries(simulate(id)).map(([name, r]) => [name, pick(r)]));
    console.log(`${id} ${what}: ${Object.entries(values).map(([n, x]) => `${n} ${x.toPrecision(3)}`).join(', ')}`);
  }, 120_000);
  return () => values;
}

const mean = (values: ArrayLike<number>): number => Array.from(values).reduce((sum, v) => sum + v, 0) / values.length;

const ascending = (values: Record<string, number>, names: string[]): void => {
  for (let i = 1; i < names.length; i++) expect(values[names[i]!]!, `${names[i - 1]} < ${names[i]}`).toBeGreaterThan(values[names[i - 1]!]!);
};

describe('the figures', () => {
  it('are all well formed and keep their ids apart', () => {
    for (const figure of FIGURES) expect(() => buildFigure(figure)).not.toThrow();
    expect(new Set(FIGURES.map((f) => f.id)).size).toBe(FIGURES.length);
    expect([...new Set(FIGURES.map((f) => f.figure))]).toEqual(['Fig. 2', 'Fig. 4', 'Fig. 7', 'Fig. 8', 'Fig. 9', 'Fig. 10', 'Fig. 11', 'Fig. 15']);
  });
});

describe('Fig. 2, two springs at 10,000:1', () => {
  const stretch = measured('lab-fig2', 'longest stretch of the soft spring (m)', (r) => max(r.quote));
  it('stretches least with AVBD, then with many VBD substeps, many iterations, few substeps and few iterations', () => {
    ascending(stretch(), ['AVBD 5', 'VBD 30 sub', 'VBD 100', 'VBD 5 sub', 'VBD 5']);
    // Hanging still, the spring gives 2 cm, and at this swing a little more. The paper's drawing has VBD 5 at six block lengths, here metres.
    expect(stretch()['AVBD 5']).toBeLessThan(0.05);
    expect(stretch()['VBD 100']).toBeGreaterThan(0.2);
    expect(stretch()['VBD 5']).toBeGreaterThan(2);
  });
});

describe('Fig. 4, a bridge of springs', () => {
  const sag = measured('lab-fig4', 'deepest sag (m)', (r) => max(r.quote));
  // Between the fixed blocks. In the paper's drawing the bridges sag by about 0, 0, 1, 7 and 67 per cent of it.
  const span = (FIG4.blocks - 1) * 2 * FIG4.half[0] + (FIG4.blocks / 2 - 1) * FIG4.gap;
  it('hangs as the reference with AVBD, sags with 100 iterations of VBD and collapses with 5', () => {
    ascending(sag(), ['Reference', 'AVBD 5', 'AVBD 1', 'VBD 100', 'VBD 5']);
    expect(sag().Reference! / span).toBeLessThan(0.03);
    expect((sag()['AVBD 5']! - sag().Reference!) / span).toBeLessThan(0.01);
    expect((sag()['AVBD 1']! - sag().Reference!) / span).toBeLessThan(0.05);
    expect(sag()['VBD 100']! / span).toBeGreaterThan(0.08);
    expect(sag()['VBD 5']! / span).toBeGreaterThan(0.4);
  });
  it('has a reference that no longer depends on the solver', () => {
    const { scene, marks } = buildFigure(FIGURES.find((f) => f.id === 'lab-fig4')!).variants[0]!, gauge = createGauge({ kind: 'drop', of: 'middle' }, scene, marks);
    const sagOf = (method: 'avbd' | 'vbd', iterations: number): number => {
      const solver = createSolver(method, scene, { ...DEFAULT_PARAMS, method, iterations });
      let most = 0;
      for (let tick = 0; tick < 60; tick++) { solver.step(); most = Math.max(most, gauge(solver, { max: 0, sum: 0, count: 0 })); }
      return most;
    };
    expect(sagOf('avbd', 300) / sagOf('vbd', 10_000)).toBeCloseTo(1, 1);
  });
});

describe('Fig. 7, a pendulum at 50,000:1', () => {
  const stretch = measured('lab-fig7', 'largest stretch (%)', (r) => max(r.quote));
  // With the ball on the floor the chain is this much longer than built.
  const floored = (100 * (PENDULUM.pivot - PENDULUM.links * PENDULUM.linkLength - 2 * PENDULUM.ballRadius)) / (PENDULUM.links * PENDULUM.linkLength);
  it('stretches least with AVBD, more with VBD, still more with XPBD in substeps, and lets the ball reach the floor with XPBD in iterations and sequential impulse', () => {
    ascending(stretch(), ['AVBD 20', 'AVBD 5', 'VBD 20', 'VBD 5', 'XPBD 20 sub', 'XPBD 50 it']);
    expect(stretch()['AVBD 20']).toBeLessThan(0.1);
    expect(stretch()['AVBD 5']).toBeLessThan(0.5);
    // The published limit of the method: N (M / m) g h^2, twice that at the lowest point (baselines.test.ts).
    const { links, linkLength, linkMass, ballMass } = PENDULUM, h = DEFAULT_PARAMS.dt / 20;
    expect(stretch()['XPBD 20 sub']! / ((200 * (ballMass / linkMass) * 9.81 * h * h * links) / (links * linkLength))).toBeCloseTo(1, 1);
    expect(stretch()['XPBD 20 sub']).toBeLessThan(0.8 * floored);
    for (const name of ['XPBD 50 it', 'SI 50']) expect(stretch()[name], name).toBeGreaterThan(0.95 * floored);
  });
});

describe('Fig. 8, constraint error while swinging', () => {
  const error = measured('lab-fig8', 'largest mean joint error (m)', (r) => max(r.quote));
  it('is lowest with AVBD, by the orders of magnitude in the caption', () => {
    ascending(error(), ['AVBD 20', 'VBD 20', 'XPBD 20 sub']);
    expect(error()['AVBD 20']).toBeLessThan(0.0015);
    expect(error()['VBD 20']).toBeCloseTo(0.2, 1);
    expect(error()['XPBD 20 sub']).toBeCloseTo(2.3, 0);
  });
});

describe('Fig. 9, two heavy balls on a chain', () => {
  const height = measured('lab-fig9', 'final height of the lower ball (m)', (r) => last(r.plot));
  const stretch = measured('lab-fig9', 'largest stretch (%)', (r) => max(r.quote));
  it('drops the balls to the floor with the dual methods and holds them with the primal ones', () => {
    for (const name of ['SI 20', 'XPBD 20 sub']) expect(height()[name], name).toBeLessThan(0.5);
    for (const name of ['VBD 20', 'AVBD 20', 'AVBD 5']) expect(height()[name], name).toBeGreaterThan(3);
  });
  it('quotes a stretch that is smallest with AVBD and largest where the chain fails', () => {
    ascending(stretch(), ['AVBD 20', 'AVBD 5', 'VBD 20', 'SI 20', 'XPBD 20 sub']);
    expect(stretch()['AVBD 20']).toBeLessThan(1);
    expect(stretch()['SI 20']).toBeGreaterThan(30);
  });
});

describe('Fig. 10, a growing stack', () => {
  const sunk = measured('lab-fig10', 'deepest penetration (m)', (r) => max(r.quote));
  const top = measured('lab-fig10', 'final height of the top box (m)', (r) => last(r.plot));
  it('crushes under sequential impulse and stands under AVBD', () => {
    expect(sunk()['SI 20']! / sunk()['AVBD 20']!).toBeGreaterThan(8);
    expect(top()['AVBD 20']).toBeGreaterThan(5.3);
    expect(top()['SI 20']).toBeLessThan(4);
  });
});

describe('Fig. 11, friction', () => {
  const distance = measured('lab-fig11', 'mean distance (m)', (r) => last(r.quote));
  it('stops the blocks in the same places with both solvers, where Coulomb friction says', () => {
    const { speed, coefficients } = FIG11;
    const theory = coefficients.reduce((sum, mu) => sum + (speed * speed) / (2 * mu * 9.81), 0) / coefficients.length;
    expect(distance()['SI 4']! / distance()['AVBD 4']!).toBeCloseTo(1, 2);
    expect(Math.abs(distance()['AVBD 4']! / theory - 1)).toBeLessThan(0.04);
  });
});

describe('Fig. 15, parameters', () => {
  /** Runs a sweep and checks that its fixed axis holds every curve but those that are said to leave it. */
  const drops = (key: string, what: string, pick: (r: Result) => number, leaving: string[] = []): (() => Record<string, number>) => {
    const { yRange, yFactor } = FIGURES.find((f) => f.id === `lab-fig15-${key}`)!.plot!;
    const within = measured(`lab-fig15-${key}`, 'share of the axis the curve covers', (r) => {
      const [lowest, highest] = [min(r.plot.map((d) => d * yFactor!)), max(r.plot.map((d) => d * yFactor!))];
      return Math.max(lowest / yRange![0], highest / yRange![1]);
    });
    it('fits its axis', () => { for (const [name, share] of Object.entries(within())) if (!leaving.includes(name)) expect(share, name).toBeLessThan(1); });
    return measured(`lab-fig15-${key}`, what, pick);
  };
  // The numbers in the comments are read off the paper's plot, in per cent of the chain, which here is as many metres.
  describe('beta', () => {
    const deepest = drops('beta', 'deepest drop (m)', (r) => max(r.plot));
    it('takes longer to hold the ball the smaller it is', () => {
      ascending(deepest(), ['β 1000', 'β 100', 'β 10', 'β 1']);
      // 9 and 1.6
      expect(deepest()['β 1']).toBeCloseTo(8, 0);
      expect(deepest()['β 10']).toBeLessThan(3.5);
    });
  });
  describe('alpha', () => {
    const final = drops('alpha', 'drop at the end (m)', (r) => last(r.quote), ['α 0']);
    const strayed = measured('lab-fig15-alpha', 'largest distance from the start (m)', (r) => max(r.quote.map(Math.abs)));
    it('lets errors add up at 1 and corrects them explosively at 0', () => {
      for (const name of ['α 0.75', 'α 0.95']) expect(strayed()[name], name).toBeLessThan(3.5);
      expect(final()['α 1']).toBeGreaterThan(3 * final()['α 0.95']!);
      expect(strayed()['α 0']).toBeGreaterThan(30);
    });
  });
  describe('gamma', () => {
    // The ball keeps bobbing, so a single frame proves nothing.
    const drop = drops('gamma', 'mean drop at the end (m)', (r) => mean(r.quote.slice(-Math.ceil(r.quote.length / 4))));
    it('holds the ball higher the more is carried over, and drops it to the floor at 0', () => {
      ascending(drop(), ['γ 0.99', 'γ 0.75', 'γ 0.25', 'γ 0']);
      expect(drop()['γ 0']).toBeCloseTo(PENDULUM.pivot - PENDULUM.links * PENDULUM.linkLength - 2 * PENDULUM.ballRadius, 1);
    });
  });
  describe('iterations', () => {
    const deepest = drops('iterations', 'deepest drop (m)', (r) => max(r.plot));
    it('lets the ball drop further the fewer there are', () => {
      ascending(deepest(), ['iterations 20', 'iterations 10', 'iterations 5', 'iterations 2']);
      // 14 and 1.4
      expect(deepest()['iterations 2']).toBeGreaterThan(20);
      expect(deepest()['iterations 20']).toBeLessThan(3);
    });
  });
});
