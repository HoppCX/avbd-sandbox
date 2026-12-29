// The benchmark behind #bench: a fixed set of scenes, each timed in the same way, for numbers that can be compared between computers.
//
// Every scene first runs until its contacts have formed and the graphics card has left its power-saving clock. Then follow
//   phases    ticks whose compute passes carry timestamps, averaged by phase;
//   ticks     long runs with the queue never empty, timed from completion to completion. This is what a tick costs in all: GPU, driver, browser and
//             page. Runs with the bounded direct dispatches of passes/dispatch.ts alternate with runs without them, so that a drifting clock
//             favours neither;
//   pictures  one tick and one picture after the other in the same way, which gives the frames per second that the machine could show.
import { setDirectGroups, DIRECT_GROUPS } from '../gpu/passes/dispatch.ts';
import { GpuWorld } from '../gpu/world.ts';
import type { GpuPhase, SimWorld } from '../sim/types.ts';

export interface BenchCase { scene: string; options?: Record<string, number> }

/** Small scenes, where the number of dispatches counts, then the paper's large ones, where the number of bodies does. */
export const BENCH_CASES: readonly BenchCase[] = [
  { scene: 'wall' }, { scene: 'cards' }, { scene: 'ragdolls' }, { scene: 'trebuchet' },
  { scene: 'pile', options: { count: 6000 } }, { scene: 'pile', options: { count: 30_000 } }, { scene: 'piles', options: { count: 60_000 } },
  { scene: 'stress', options: { count: 20_000 } }, { scene: 'clothrain', options: { count: 5000 } },
];

export interface BenchRow {
  scene: string;
  title: string;
  bodies: number;
  contacts: number;
  /** GPU milliseconds per tick; null without timestamps. */
  phases: Partial<Record<GpuPhase, number>> | null;
  /** Milliseconds per tick in all, with bounded direct dispatches and with indirect ones only. */
  tick: number;
  tickIndirect: number;
  /** Of these, milliseconds the page takes to record a tick. */
  record: number;
  /** GPU milliseconds per picture. */
  picture: number | null;
  /** Frames per second with one tick each and nobody waiting for the display. */
  fps: number;
}

export interface BenchReport {
  gpu: string;
  browser: string;
  canvas: string;
  rows: readonly (BenchRow | { scene: string; title: string; skipped: string })[];
  /** Title of the scene being measured, null at the end. */
  running: string | null;
  /** Share of the scenes that are done. */
  progress: number;
  /** Something that makes the numbers doubtful. */
  doubt: string | null;
}

export interface BenchHost {
  gpu: string;
  canvas: HTMLCanvasElement;
  title(scene: string): string;
  open(scene: string, options: Record<string, number>): Promise<SimWorld | null>;
  tick(): void;
  /** Draws one picture at full quality. */
  draw(): void;
  idle(): Promise<unknown>;
  drawingMs(): number | null;
}

/** Milliseconds of ticks before measuring, and ticks at most and at least. */
const WARM_UP = 2500;
const WARM_TICKS = 240;
const WARM_LEAST = 24;
/** Ticks with timestamps per phase; the world averages over the latest twelve. */
const PHASE_TICKS = 26;
/** Milliseconds a run should take, and runs of each kind. */
const RUN = 450;
const RUNS = 3;
/** A scene is left out when the largest one before it took longer than this per tick and body, extrapolated. */
const LONGEST_TICK = 150;

const frame = (): Promise<unknown> => new Promise((resolve) => { requestAnimationFrame(resolve); });
const median = (values: readonly number[]): number => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Milliseconds per call of `submit` once the queue has been filled: from the completion of the first batch to that of the last. */
async function throughput(host: BenchHost, submit: () => void, guess: number): Promise<number> {
  const batch = Math.max(1, Math.round(RUN / 10 / guess)), batches = 9;
  const ends: number[] = [];
  let pending: Promise<unknown>[] = [];
  for (let b = 0; b < batches; b++) {
    for (let i = 0; i < batch; i++) submit();
    pending.push(host.idle().then(() => ends.push(performance.now())));
    if (pending.length >= 2) {
      await pending[0];
      pending = pending.slice(1);
    }
  }
  await Promise.all(pending);
  return (ends.at(-1)! - ends[1]!) / (batch * (ends.length - 2));
}

async function measure(host: BenchHost, scene: string, world: SimWorld): Promise<BenchRow> {
  const start = performance.now();
  let ticks = 0;
  while (ticks < WARM_TICKS && (ticks < WARM_LEAST || performance.now() - start < WARM_UP)) {
    host.tick();
    host.tick();
    host.draw();
    ticks += 2;
    await Promise.all([host.idle(), frame()]);
  }
  let guess = (performance.now() - start) / ticks;

  let phases: BenchRow['phases'] = null;
  if (world instanceof GpuWorld) {
    const { timingEvery } = world;
    world.timingEvery = 1;
    for (let i = 0; i < PHASE_TICKS; i++) {
      host.tick();
      await host.idle();
      // The readback arrives in a task of its own.
      await new Promise((resolve) => { setTimeout(resolve); });
    }
    world.timingEvery = timingEvery;
    phases = world.stats.gpu;
  }

  const direct: number[] = [], indirect: number[] = [];
  let recording = 0, recorded = 0;
  const step = (): void => {
    const t = performance.now();
    host.tick();
    recording += performance.now() - t;
    recorded++;
  };
  guess = await throughput(host, step, Math.max(0.3, guess));
  for (let run = 0; run < RUNS; run++) {
    for (const [groups, out] of run % 2 === 0 ? [[DIRECT_GROUPS, direct], [0, indirect]] as const : [[0, indirect], [DIRECT_GROUPS, direct]] as const) {
      setDirectGroups(groups);
      out.push(await throughput(host, step, guess));
    }
    host.draw();
    await frame();
  }
  setDirectGroups(DIRECT_GROUPS);

  const drawing: number[] = [];
  const pair = (): void => {
    host.tick();
    host.draw();
    const ms = host.drawingMs();
    if (ms !== null) drawing.push(ms);
  };
  const both = await throughput(host, pair, 2 * guess);
  const { stats } = world;
  return {
    scene, title: host.title(scene), bodies: stats.bodies, contacts: stats.contacts, phases, tick: median(direct), tickIndirect: median(indirect),
    record: recording / recorded, picture: drawing.length > 0 ? median(drawing) : null, fps: 1000 / both,
  };
}

/** Runs all cases and reports after each. Resolves early when `stop` says so. */
export async function runBench(host: BenchHost, cases: readonly BenchCase[], publish: (report: BenchReport) => void, stop: () => boolean): Promise<void> {
  const { width, height } = host.canvas;
  let report: BenchReport = {
    gpu: host.gpu, browser: browserName(navigator.userAgent), canvas: `${width} \u00d7 ${height}`, rows: [], running: null, progress: 0, doubt: null,
  };
  const update = (patch: Partial<BenchReport>): void => publish(report = { ...report, ...patch });
  const onHide = (): void => { if (document.hidden) update({ doubt: 'The page was in the background for a while, where browsers slow it down. Run it again to be sure.' }); };
  document.addEventListener('visibilitychange', onHide);
  /** The slowest scene so far, in milliseconds per body and tick. */
  let slowest = 0;
  for (const [i, { scene, options = {} }] of cases.entries()) {
    if (stop()) break;
    const title = host.title(scene);
    update({ running: title, progress: i / cases.length });
    if ((options.count ?? 0) * slowest > LONGEST_TICK) {
      update({ rows: [...report.rows, { scene, title, skipped: `${options.count!.toLocaleString('en')} bodies would take more than ${LONGEST_TICK} ms per tick here` }] });
      continue;
    }
    const world = await host.open(scene, options);
    if (!world) {
      update({ rows: [...report.rows, { scene, title, skipped: 'could not be loaded, probably for lack of graphics memory' }] });
      continue;
    }
    const row = await measure(host, scene, world);
    // Small scenes spend their time on the number of dispatches, not on bodies.
    if (row.bodies > 3000) slowest = Math.max(slowest, row.tick / row.bodies);
    update({ rows: [...report.rows, row] });
  }
  document.removeEventListener('visibilitychange', onHide);
  update({ running: null, progress: 1 });
}

/** "Chrome 143 on Windows": what the numbers depend on, and nothing more. */
export function browserName(agent: string): string {
  const found = /(Edg|OPR|Firefox|Chrome)\/(\d+)/g, all = [...agent.matchAll(found)];
  const pick = all.find(([, name]) => name !== 'Chrome') ?? all[0];
  const safari = /Version\/([\d.]+).*Safari/.exec(agent);
  const name = pick ? `${{ Edg: 'Edge', OPR: 'Opera' }[pick[1]!] ?? pick[1]} ${pick[2]}` : safari ? `Safari ${safari[1]}` : 'Unknown browser';
  const system = /Windows|Android|iPhone|iPad|Mac OS X|CrOS|Linux/.exec(agent)?.[0];
  return system ? `${name} on ${{ 'Mac OS X': 'macOS', CrOS: 'ChromeOS' }[system] ?? system}` : name;
}

export const PHASE_NAMES: readonly (readonly [GpuPhase, string])[] = [
  ['broadphase', 'Broad'], ['narrowphase', 'Narrow'], ['coloring', 'Colour'], ['init', 'Init'], ['primal', 'Primal'], ['dual', 'Dual'], ['finish', 'Finish'],
];

/** The table as plain text, in columns that survive an e-mail. */
export function benchText(report: BenchReport): string {
  const ms = (x: number | null | undefined): string => (x === null || x === undefined ? '-' : x.toFixed(x >= 10 ? 1 : 2));
  const head = ['scene', 'bodies', 'contacts', ...PHASE_NAMES.map(([, name]) => name.toLowerCase()), 'gpu', 'tick', 'tick/0', 'record', 'picture', 'fps'];
  const lines = report.rows.map((r) => ('skipped' in r ? [r.scene, `(${r.skipped})`] : [
    r.scene, String(r.bodies), String(r.contacts), ...PHASE_NAMES.map(([phase]) => ms(r.phases?.[phase])), ms(r.phases ? totalOf(r.phases) : null),
    ms(r.tick), ms(r.tickIndirect), ms(r.record), ms(r.picture), r.fps.toFixed(0),
  ]));
  const widths = head.map((name, c) => Math.max(name.length, ...lines.map((l) => (l.length === 2 && c === 1 ? 0 : l[c]?.length ?? 0))));
  const row = (cells: readonly string[]): string => cells.map((cell, c) => (c === 0 ? cell.padEnd(widths[c]!) : cell.padStart(widths[c]!))).join('  ').trimEnd();
  return [
    'AVBD Sandbox, benchmark', `${report.gpu}, ${report.browser}, ${report.canvas} pixels`, 'Milliseconds per tick of 1/60 s. tick/0: DIRECT_GROUPS 0 instead of 32.',
    '', row(head), ...lines.map(row), ...(report.doubt ? ['', report.doubt] : []),
  ].join('\n');
}

export const totalOf = (phases: Partial<Record<GpuPhase, number>>): number => Object.values(phases).reduce((sum, ms) => sum + ms, 0);
