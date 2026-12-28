// The worker's side of the Lab: owns the solvers of some variants, steps them, measures them, and writes frames.
import type { RowInfo } from '../cpu/world.ts';
import { DYNAMIC } from '../cpu/bodies.ts';
import { applyPull } from './disturb.ts';
import { createGauge, kineticEnergy, measureLinks, type Gauge, type LinkErrors } from './metrics.ts';
import { INFO_STRIDE, layoutFrame, POSE_STRIDE, STAT, type Block, type FromWorker, type LabCommand, type Pull, type ToWorker, type VariantJob } from './protocol.ts';
import { createSolver } from './solvers.ts';
import type { LabSolver, MetricDef } from './types.ts';

/** Metres. */
const OUT_OF_THIS_WORLD = 1e6;

export type Reply = (message: FromWorker, transfer?: ArrayBuffer[]) => void;

interface Runner {
  readonly job: VariantJob;
  readonly gauges: readonly Gauge[];
  readonly block: Block;
  /** Per body: weight, and the force and error of the latest tick. */
  readonly weight: Float64Array;
  readonly force: Float64Array;
  readonly error: Float64Array;
  /** Copy of the block of the latest good tick, which is all there is to show of a solver that blew up. */
  readonly last: Float32Array;
  solver: LabSolver;
  time: number;
  diverged: boolean;
}

export class LabSession {
  private runners: Runner[] = [];
  private words = 0;
  private pulls: readonly Pull[] = [];
  private readonly links: LinkErrors = { max: 0, sum: 0, count: 0 };

  constructor(private readonly reply: Reply) {}

  handle(message: ToWorker): void {
    try {
      this.dispatch(message);
    } catch (e) {
      this.reply({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  private dispatch(m: ToWorker): void {
    switch (m.type) {
      case 'load':
        this.load(m.variants, m.metrics);
        this.reply({ type: 'ready' });
        return;
      case 'step':
        this.step(m.frame, m.commands);
        this.reply({ type: 'frame', epoch: m.epoch, frame: m.frame }, [m.frame]);
        return;
      case 'params':
        this.runners.forEach((r, i) => {
          Object.assign(r.job.params, m.patches[i]);
          r.solver.setParams(m.patches[i]!);
        });
        return;
      case 'pull':
        this.pulls = m.pulls;
        return;
      case 'reset':
        this.pulls = [];
        for (const r of this.runners) {
          r.solver = createSolver(r.job.method, r.job.scene, r.job.params, r.job.stiffnessUnit);
          this.begin(r);
        }
    }
  }

  private begin(r: Runner): void {
    r.time = 0;
    r.diverged = false;
    r.last.fill(0);
    this.writePoses(r, r.last, r.block.poses - r.block.stats);
  }

  private load(jobs: readonly VariantJob[], metrics: readonly MetricDef[]): void {
    const { blocks, words } = layoutFrame(jobs.map((j) => j.scene), metrics.length);
    this.words = words;
    this.runners = jobs.map((job, i): Runner => {
      const n = job.scene.bodies.length, g = Math.hypot(...job.params.gravity) || 9.81;
      return {
        job, block: blocks[i]!, solver: createSolver(job.method, job.scene, job.params, job.stiffnessUnit),
        gauges: metrics.map((m) => createGauge(m, job.scene, job.marks)),
        weight: Float64Array.from(job.scene.bodies, (b) => b.mass * g), force: new Float64Array(n), error: new Float64Array(n),
        last: new Float32Array(blocks[i]!.end - blocks[i]!.stats), time: 0, diverged: false,
      };
    });
    for (const r of this.runners) this.begin(r);
  }

  private step(buffer: ArrayBuffer, commands: readonly LabCommand[]): void {
    const f = new Float32Array(buffer), u = new Uint32Array(buffer);
    if (f.length !== this.words) throw new Error('The frame does not fit the figure.');
    for (const c of commands) {
      const { bodies } = this.runners[c.variant]!.solver;
      bodies.v.set(c.linVel, 3 * c.body);
      if (c.angVel) bodies.w.set(c.angVel, 3 * c.body);
    }
    for (const r of this.runners) {
      r.time += r.job.params.dt;
      if (!r.diverged) this.advance(r, f, u);
      if (!r.diverged) continue;
      // The picture of its last good tick, with the flag set. Time goes on, so that the figure still ends.
      f.set(r.last, r.block.stats);
      f[r.block.stats + STAT.time] = r.time;
    }
  }

  private advance(r: Runner, f: Float32Array, u: Uint32Array): void {
    const { solver, job, block } = r;
    const start = performance.now();
    for (const p of this.pulls) if (this.runners[p.variant] === r) applyPull(solver.bodies, p.body, p.local, p.target, job.params.dt);
    solver.step();
    const ms = performance.now() - start;

    if (!this.writePoses(r, f, block.poses)) {
      r.diverged = true;
      r.last[STAT.diverged] = 1;
      r.last.fill(NaN, block.metrics - block.stats, block.poses - block.stats);
      return;
    }
    measureLinks(solver, job.scene, this.links);
    const { contacts, manifolds } = this.tally(r);
    this.writeInfo(r, f);
    const s = block.stats;
    f[s + STAT.time] = r.time;
    f[s + STAT.ms] = ms;
    f[s + STAT.diverged] = 0;
    f[s + STAT.penetration] = solver.maxPenetration();
    f[s + STAT.jointErrorMax] = this.links.max;
    f[s + STAT.jointErrorSum] = this.links.sum;
    f[s + STAT.jointCount] = this.links.count;
    f[s + STAT.jointsBroken] = this.writeBroken(r, u);
    f[s + STAT.kineticEnergy] = kineticEnergy(solver.bodies);
    f[s + STAT.contacts] = contacts;
    f[s + STAT.manifolds] = manifolds;
    r.gauges.forEach((gauge, i) => { f[block.metrics + i] = gauge(solver, this.links); });
    r.last.set(f.subarray(block.stats, block.end));
  }

  /** Returns false if the solver blew up: a pose is not a number, or a body is out of this world. */
  private writePoses({ solver, job }: Runner, f: Float32Array, start: number): boolean {
    const { x, q, count } = solver.bodies;
    const [ox, oy, oz] = job.offset;
    let largest = 0;
    for (let i = 0; i < count; i++) {
      const at = start + i * POSE_STRIDE;
      f[at] = x[3 * i]! + ox; f[at + 1] = x[3 * i + 1]! + oy; f[at + 2] = x[3 * i + 2]! + oz; f[at + 3] = 0;
      f[at + 4] = q[4 * i]!; f[at + 5] = q[4 * i + 1]!; f[at + 6] = q[4 * i + 2]!; f[at + 7] = q[4 * i + 3]!;
      for (let k = 0; k < POSE_STRIDE; k++) largest = Math.max(largest, Math.abs(f[at + k]!));
    }
    return largest < OUT_OF_THIS_WORLD;
  }

  /** Adds up force and error per body over all constraint rows. The rows of a contact, or of a joint's position, act as one force. */
  private tally({ solver, job, force, error }: Runner): { contacts: number; manifolds: number } {
    force.fill(0);
    error.fill(0);
    const { joints, springs } = job.scene;
    let kind: RowInfo['kind'] | null = null, index = -1, triple = -1, a = 0, b = 0, f2 = 0, e2 = 0;
    let contacts = 0, manifolds = 0;
    const flush = (): void => {
      const f = Math.sqrt(f2), e = Math.sqrt(e2);
      force[a]! += f; force[b]! += f;
      error[a] = Math.max(error[a]!, e); error[b] = Math.max(error[b]!, e);
      f2 = e2 = 0;
    };
    solver.visitRows((row) => {
      // Angular rows are in N m and radians and cannot be added to the rest.
      if (row.kind === 'tet' || (row.kind === 'joint' && row.row > 2)) return;
      const group = Math.floor(row.row / 3);
      if (row.kind !== kind || row.index !== index || group !== triple) {
        flush();
        if (row.kind === 'contact') {
          contacts++;
          if (kind !== 'contact' || row.index !== index) manifolds++;
        }
        ({ kind, index, bodyA: a, bodyB: b } = row);
        triple = group;
      }
      f2 += row.lambda ** 2;
      if (row.kind === 'contact') { if (row.row % 3 === 0) e2 = Math.max(0, row.error) ** 2; }
      else if (row.kind === 'joint') { if (joints[row.index]!.linearStiffness === Infinity) e2 += row.error ** 2; }
      else if (springs[row.index]!.mode === 'rod') e2 = row.error ** 2;
      else if (springs[row.index]!.mode === 'rope') e2 = Math.max(0, row.error) ** 2;
    });
    flush();
    return { contacts, manifolds };
  }

  /** The same display values as src/gpu/wgsl/finish_info.wgsl, with the variant in place of the solver colour. */
  private writeInfo({ solver, job, block, weight, force, error }: Runner, f: Float32Array): void {
    const { v, flags, count } = solver.bodies;
    for (let i = 0; i < count; i++) {
      const at = block.info + i * INFO_STRIDE, dynamic = (flags[i]! & DYNAMIC) !== 0;
      f[at] = Math.hypot(v[3 * i]!, v[3 * i + 1]!, v[3 * i + 2]!);
      f[at + 1] = dynamic ? force[i]! / weight[i]! : 0;
      f[at + 2] = dynamic ? job.index : -1;
      f[at + 3] = dynamic ? error[i]! : 0;
    }
  }

  private writeBroken({ solver, job, block }: Runner, u: Uint32Array): number {
    const { joints, springs } = job.scene;
    u.fill(0, block.broken, block.end);
    let broken = 0;
    const mark = (bit: number): void => { u[block.broken + (bit >> 5)]! |= 1 << (bit & 31); broken++; };
    for (let i = 0; i < joints.length; i++) if (solver.isJointBroken(i)) mark(i);
    for (let i = 0; i < springs.length; i++) if (solver.isSpringBroken(i)) mark(joints.length + i);
    return broken;
  }
}
