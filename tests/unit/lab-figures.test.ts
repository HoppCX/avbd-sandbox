// Every figure of the Lab, run through the same solvers and gauges as on screen, checked against what the paper reports.
import { beforeAll, describe, expect, it } from 'vitest';
import { FIG11, FIGURES, PENDULUM } from '../../src/lab/figures.ts';
import { buildFigure } from '../../src/lab/merge.ts';
import { createGauge, measureLinks } from '../../src/lab/metrics.ts';
import { createSolver } from '../../src/lab/solvers.ts';

interface Result {
  /** The plotted metric after every tick. */
  plot: number[];
  /** The quoted metric after every tick. */
  quote: number[];
}

const last = (v: number[]): number => v[v.length - 1]!;
const max = (v: number[]): number => Math.max(...v);
const min = (v: number[]): number => Math.min(...v);

/** Runs every variant for the figure's duration and keys the results by the variants' short names. */
function simulate(id: string): Record<string, Result> {
  const figure = FIGURES.find((f) => f.id === id)!;
  const results: Record<string, Result> = {};
  for (const v of buildFigure(figure).variants) {
    const solver = createSolver(v.def.method, v.scene, v.params);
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
  return results;
}

/** Runs a figure once for a group of assertions and prints the numbers they are about. */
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
  const reach = measured('lab-fig2', 'longest reach of the soft spring (m)', (r) => max(r.quote));
  it('stretches least with AVBD, then with many VBD substeps, many iterations, few substeps and few iterations', () => {
    ascending(reach(), ['AVBD 5', 'VBD 30 sub', 'VBD 100', 'VBD 5 sub', 'VBD 5']);
    expect(reach()['AVBD 5']).toBeLessThan(0.8);
    expect(reach()['VBD 5']).toBeGreaterThan(2);
  });
});

describe('Fig. 4, a bridge of springs', () => {
  const sag = measured('lab-fig4', 'deepest sag (m)', (r) => max(r.quote));
  it('sags as the reference with AVBD, more with VBD', () => {
    ascending(sag(), ['Reference', 'AVBD 5', 'AVBD 1', 'VBD 100', 'VBD 5']);
    expect(sag()['AVBD 5']! / sag().Reference!).toBeLessThan(1.08);
    expect(sag()['VBD 5']! / sag().Reference!).toBeGreaterThan(1.4);
  });
});

describe('Fig. 7, a pendulum at 50,000:1', () => {
  const stretch = measured('lab-fig7', 'largest stretch (%)', (r) => max(r.quote));
  // With the ball on the floor the chain is this much longer than built.
  const floored = (100 * (PENDULUM.pivot - PENDULUM.links * PENDULUM.linkLength - 2 * PENDULUM.ballRadius)) / (PENDULUM.links * PENDULUM.linkLength);
  it('stretches least with AVBD, more with VBD, and lets the ball reach the floor with XPBD and sequential impulse', () => {
    ascending(stretch(), ['AVBD 20', 'AVBD 5', 'VBD 20', 'VBD 5']);
    expect(stretch()['AVBD 20']).toBeLessThan(0.5);
    expect(stretch()['AVBD 5']).toBeLessThan(4);
    for (const name of ['XPBD 20 sub', 'XPBD 50 it', 'SI 50']) expect(stretch()[name], name).toBeGreaterThan(0.95 * floored);
  });
});

describe('Fig. 8, constraint error while swinging', () => {
  const error = measured('lab-fig8', 'largest mean joint error (m)', (r) => max(r.quote));
  it('is lowest with AVBD', () => ascending(error(), ['AVBD 20', 'VBD 20', 'XPBD 20 sub']));
});

describe('Fig. 9, two heavy balls on a chain', () => {
  const height = measured('lab-fig9', 'final ball height (m)', (r) => last(r.quote));
  const stretch = measured('lab-fig9', 'final stretch (%)', (r) => last(r.plot));
  it('drops the balls to the floor with the dual methods and holds them with the primal ones', () => {
    for (const name of ['SI 20', 'XPBD 20 sub']) expect(height()[name], name).toBeLessThan(0.5);
    for (const name of ['VBD 20', 'AVBD 20', 'AVBD 5']) expect(height()[name], name).toBeGreaterThan(3);
  });
  it('leaves the chain shorter with AVBD 20 than with VBD 20', () => ascending(stretch(), ['AVBD 20', 'VBD 20']));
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
  describe('beta', () => {
    const height = measured('lab-fig15-beta', 'final ball height (m)', (r) => last(r.quote));
    it('hardly matters with warm starting', () => expect(max(Object.values(height())) - min(Object.values(height()))).toBeLessThan(0.05));
  });
  describe('alpha', () => {
    // At alpha 0 this solver throws the ball far away, which the figure's hint says, so it is not part of the claim.
    // The chain hangs 2 m above the floor when it keeps its length.
    const recovered = measured('lab-fig15-alpha', 'share of the first drop made good at the end', (r) => 1 - (2 - last(r.quote)) / (2 - min(r.quote)));
    it('leaves the stretch uncorrected at 1', () => {
      expect(recovered()['alpha 1']).toBeLessThan(0.02);
      for (const name of ['alpha 0.75', 'alpha 0.95']) expect(recovered()[name], name).toBeGreaterThan(0.4);
    });
  });
  describe('gamma', () => {
    // The chain keeps quivering by about 2 cm, more than the last two values differ, so a single frame proves nothing.
    const height = measured('lab-fig15-gamma', 'mean ball height at the end (m)', (r) => mean(r.quote.slice(-Math.ceil(r.quote.length / 4))));
    it('holds the ball higher the more is carried over', () => ascending(height(), ['gamma 0', 'gamma 0.25', 'gamma 0.75', 'gamma 0.99']));
  });
  describe('iterations', () => {
    const lowest = measured('lab-fig15-iterations', 'lowest ball height (m)', (r) => min(r.plot));
    const final = measured('lab-fig15-iterations', 'final ball height (m)', (r) => last(r.plot));
    // The ball hangs 2 m above the floor when the chain keeps its length.
    it('lets the ball drop further at the start the fewer there are, and holds it with 10 or more', () => {
      expect(lowest()['iterations 2']).toBeLessThan(1.6);
      ascending(lowest(), ['iterations 2', 'iterations 5', 'iterations 10', 'iterations 20']);
      expect(lowest()['iterations 20']).toBeGreaterThan(1.95);
      for (const n of [10, 20]) expect(final()[`iterations ${n}`], `${n} iterations`).toBeGreaterThan(1.9);
    });
  });
});
