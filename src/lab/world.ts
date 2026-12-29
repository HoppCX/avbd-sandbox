// A running figure as a SimWorld: every variant's bodies in one set of GPU buffers, for the renderer that draws ordinary scenes.
import { JF, JOINT, JOINT_WORDS, packScene, SF, SPRING, SPRING_WORDS, Words } from '../gpu/layout.ts';
import { MATERIAL_WORDS, packMaterial, packVisual, uploadSurface, VISUAL_WORDS } from '../gpu/render-data.ts';
import * as v3 from '../math/vec.ts';
import type { SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import type { PickHit, RenderWorld, SimOperation, SimStats, SimWorld } from '../sim/types.ts';
import { LabClient, type LabClientOptions } from './client.ts';
import { LabController, metricsOf } from './controller.ts';
import { buildFigure, type BuiltFigure } from './merge.ts';
import { pickBody, worldPoint } from './pick.ts';
import type { FigureDef } from './types.ts';

const UNSUPPORTED: ReadonlySet<SimOperation> = new Set(['spawn', 'addMaterial', 'remove', 'field', 'cut', 'link', 'setMotorSpeed']);

/** A body the mouse is holding in one of the variants. */
interface Hold {
  variant: number;
  /** Index within the variant. */
  body: number;
  /** World position of the held point when it was taken. */
  start: Vec3;
}

export class LabWorld implements SimWorld {
  readonly unsupported = UNSUPPORTED;
  readonly scene: SceneDesc;
  readonly render: RenderWorld;
  /** Curves, sub-captions, camera and quoted numbers. */
  readonly lab: LabController;
  /** The solvers run by the time create() returns. */
  readonly ready = Promise.resolve();
  readonly progress = 1;
  /** Pull on the same body in every variant at once. */
  linked = true;

  private readonly client: LabClient;
  private readonly joints: Words;
  private readonly springs: Words;
  /** Broken bits as they were last uploaded, per variant. */
  private readonly shownBroken: Uint32Array[];
  private shared: SolverParams;
  private holds: Hold[] = [];
  private local: Vec3 = [0, 0, 0];
  /** How far the mouse has moved the held point, shared by all holds. */
  private drag: Vec3 = [0, 0, 0];
  /** posesPrev equals posesCurr. */
  private still = true;
  private readonly dynamicBodies: number;

  static async create(device: GPUDevice, figure: FigureDef, options: LabClientOptions = {}): Promise<LabWorld> {
    const built = buildFigure(figure);
    return new LabWorld(device, built, await LabClient.open(built, metricsOf(figure), options));
  }

  private constructor(private readonly device: GPUDevice, private readonly figure: BuiltFigure, client: LabClient) {
    this.client = client;
    this.lab = new LabController(figure, client);
    this.scene = figure.scene;
    this.shared = { ...DEFAULT_PARAMS, ...figure.def.params };
    this.dynamicBodies = figure.scene.bodies.filter((b) => b.motion === 'dynamic').length;
    const { scene } = figure, { dt, substeps } = this.shared;
    const packed = packScene(scene, dt / substeps);
    this.joints = packed.joints;
    this.springs = packed.springs;
    this.shownBroken = client.broken.map((b) => new Uint32Array(b.length));

    const visuals = new Words(scene.visuals.length * VISUAL_WORDS), materials = new Words(scene.materials.length * MATERIAL_WORDS);
    scene.visuals.forEach((v, i) => packVisual(visuals, i * VISUAL_WORDS, v));
    scene.materials.forEach((m, i) => packMaterial(materials, i * MATERIAL_WORDS, m));
    const upload = (label: string, data: Float32Array<ArrayBuffer>): GPUBuffer => {
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
      const buffer = device.createBuffer({ label: `lab ${label}`, size: Math.max(64, data.byteLength), usage });
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    const jointCount = scene.joints.length, springCount = scene.springs.length;
    this.render = {
      generation: 1, bodyCapacity: Math.max(1, scene.bodies.length),
      posesPrev: upload('poses, previous', client.poses), posesCurr: upload('poses', client.poses),
      bodies: upload('bodies', packed.bodies.f), bodyInfo: upload('body info', client.info),
      visuals: upload('visuals', visuals.f), visualCount: scene.visuals.length,
      materials: upload('materials', materials.f), materialCount: scene.materials.length,
      surfaces: scene.surfaces.map((s) => uploadSurface(device, s)),
      springs: springCount > 0 ? upload('springs', this.springs.f) : null, springCount,
      joints: jointCount > 0 ? { buffer: upload('joints', this.joints.f), count: jointCount } : null,
      contacts: null, bvh: null, groundY: figure.groundY,
    };
  }

  /** What the sliders show: the parameters shared by the variants. lab.model.pinned lists those they do not share. */
  get params(): Readonly<SolverParams> {
    return this.shared;
  }

  get bodyCount(): number {
    return this.dynamicBodies;
  }

  /** Why the solvers stopped for good, or null. */
  get failure(): string | null {
    return this.client.failure;
  }

  /** Simulated seconds per real second that the solvers can sustain. Below 1, the figure can only run in slow motion. */
  get maxSpeed(): number {
    return this.client.maxSpeed;
  }

  /** Milliseconds per tick for each variant. */
  get costs(): number[] {
    return this.client.state.map((s) => s.ms);
  }

  get stats(): SimStats {
    const states = this.client.state;
    const sum = (key: 'contacts' | 'manifolds' | 'kineticEnergy' | 'jointsBroken' | 'jointErrorSum' | 'jointCount' | 'ms'): number => states.reduce((t, s) => t + s[key], 0);
    return {
      tick: this.client.tick, bodies: this.dynamicBodies, manifolds: sum('manifolds'), contacts: sum('contacts'), pairs: 0, colors: 0, jacobiBodies: 0,
      overflow: false, maxPenetration: Math.max(...states.map((s) => s.penetration)), maxJointError: Math.max(...states.map((s) => s.jointErrorMax)),
      meanJointError: sum('jointErrorSum') / Math.max(1, sum('jointCount')), kineticEnergy: sum('kineticEnergy'), brokenJoints: sum('jointsBroken'), gpu: null, cpuMs: sum('ms'),
    };
  }

  /** Applies to all variants, except for the parameters that tell them apart (lab.model.pinned). */
  setParams(patch: Partial<SolverParams>): void {
    const pinned = new Set<string>(this.lab.model.pinned);
    const free: Partial<SolverParams> = Object.fromEntries(Object.entries(patch).filter(([key]) => !pinned.has(key)));
    if (Object.keys(free).length === 0) return;
    this.shared = { ...this.shared, ...free };
    this.client.setParams(this.figure.variants.map(() => free));
    this.lab.retune();
  }

  /**
   * Shows the next tick if the solvers have it ready. If not, or at the end of the figure, the picture stands still: a slow
   * machine sees slow motion, never a growing delay.
   */
  step(): void {
    const beat = this.lab.beat();
    if (beat === 'moved') this.show();
    else if (beat === 'restarted') this.showStart();
    else this.standStill();
  }

  /** Starts the figure again with the present parameters. */
  reset(): void {
    // The held points are about to jump back to the start, away from the mouse.
    this.releaseGrab();
    this.lab.reset();
    this.showStart();
  }

  // Not async, so that the answer is for the poses on screen when the question was asked.
  pick(origin: Vec3, direction: Vec3): Promise<PickHit | null> {
    return Promise.resolve(pickBody(this.scene, this.client.poses, origin, direction));
  }

  grab(body: number, local: Vec3, target: Vec3): boolean {
    const variant = this.variantOf(body);
    if (this.scene.bodies[body]?.motion !== 'dynamic') return false;
    const inside = body - this.figure.variants[variant]!.bodies.start;
    const others = this.linked ? this.figure.variants.map((_, i) => i).filter((i) => i !== variant && this.figure.variants[i]!.scene.bodies[inside]?.motion === 'dynamic') : [];
    this.holds = [variant, ...others].map((i) => ({
      variant: i, body: inside, start: worldPoint(this.client.poses, this.figure.variants[i]!.bodies.start + inside, local),
    }));
    this.local = local;
    this.moveGrab(target);
    this.lab.touch();
    return true;
  }

  /** Every held body follows the same movement of the mouse, from wherever its solver had left it. */
  moveGrab(target: Vec3): void {
    const first = this.holds[0];
    if (!first) return;
    this.drag = v3.sub(target, first.start);
    this.client.pull(this.holds.map((h) => ({
      variant: h.variant, body: h.body, local: this.local, target: v3.sub(v3.add(h.start, this.drag), this.figure.variants[h.variant]!.def.offset),
    })));
  }

  releaseGrab(): void {
    if (this.holds.length === 0) return;
    this.holds = [];
    this.client.pull([]);
  }

  /** From each held point to where the mouse wants it, for drawing. The first is the body the person took hold of. */
  get pulls(): { from: Vec3; to: Vec3 }[] {
    return this.holds.map((h) => ({
      from: worldPoint(this.client.poses, this.figure.variants[h.variant]!.bodies.start + h.body, this.local), to: v3.add(h.start, this.drag),
    }));
  }

  setBodyVelocity(body: number, linVel: Vec3, angVel?: Vec3): void {
    const variant = this.variantOf(body);
    this.client.setBodyVelocity(variant, body - this.figure.variants[variant]!.bodies.start, linVel, angVel);
    this.lab.touch();
  }

  spawn(): number { return this.decline('spawn'); }
  addMaterial(): number { return this.decline('addMaterial'); }
  remove(): void { this.decline('remove'); }
  field(): void { this.decline('field'); }
  cut(): void { this.decline('cut'); }
  link(): number { return this.decline('link'); }
  setMotorSpeed(): void { this.decline('setMotorSpeed'); }

  /** Runs exactly `ticks` ticks, waiting for the solvers where necessary. For tests and for pictures of a given moment. */
  async run(ticks: number): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      await this.client.nextTick();
      if (this.failure) throw new Error(this.failure);
      this.step();
    }
  }

  readState(): Promise<{ poses: Float32Array; velocities: Float32Array }> {
    return Promise.reject(new Error('A figure in the Lab has no GPU state to read back.'));
  }

  destroy(): void {
    this.client.dispose();
    const { posesPrev, posesCurr, bodies, bodyInfo, visuals, materials, springs, joints, surfaces } = this.render;
    for (const b of [posesPrev, posesCurr, bodies, bodyInfo, visuals, materials, springs, joints?.buffer]) b?.destroy();
    for (const s of surfaces) { s.triangles.destroy(); s.tearSprings?.destroy(); s.uvs?.destroy(); }
  }

  // ----------------------------------------------------------------------------------------------------------------- internal

  private decline(what: SimOperation): never {
    throw new Error(`Figures in the Lab do not support "${what}". Check SimWorld.unsupported first.`);
  }

  private variantOf(body: number): number {
    const i = this.figure.variants.findIndex(({ bodies }) => body >= bodies.start && body < bodies.start + bodies.count);
    if (i < 0) throw new Error(`There is no body ${body}.`);
    return i;
  }

  private show(): void {
    this.copyToPrevious();
    this.device.queue.writeBuffer(this.render.posesCurr, 0, this.client.poses);
    this.device.queue.writeBuffer(this.render.bodyInfo, 0, this.client.info);
    this.still = false;
    this.showBroken();
  }

  private showStart(): void {
    for (const b of [this.render.posesPrev, this.render.posesCurr]) this.device.queue.writeBuffer(b, 0, this.client.poses);
    this.device.queue.writeBuffer(this.render.bodyInfo, 0, this.client.info);
    this.still = true;
    this.showBroken();
  }

  /** Without a new tick, the renderer would run through the last one again. */
  private standStill(): void {
    if (this.still) return;
    this.copyToPrevious();
    this.still = true;
  }

  private copyToPrevious(): void {
    const enc = this.device.createCommandEncoder({ label: 'lab poses' });
    enc.copyBufferToBuffer(this.render.posesCurr, this.render.posesPrev);
    this.device.queue.submit([enc.finish()]);
  }

  /** Marks broken joints and springs, which the renderer then leaves out. */
  private showBroken(): void {
    this.figure.variants.forEach((v, i) => {
      const now = this.client.broken[i]!, shown = this.shownBroken[i]!;
      if (now.every((word, k) => word === shown[k])) return;
      shown.set(now);
      const isBroken = (bit: number): boolean => ((now[bit >> 5]! >> (bit & 31)) & 1) === 1;
      const flag = (w: Words, at: number, bit: number, broken: boolean): void => { w.u[at] = broken ? w.u[at]! | bit : w.u[at]! & ~bit; };
      for (let k = 0; k < v.joints.count; k++) flag(this.joints, (v.joints.start + k) * JOINT_WORDS + JOINT.flags, JF.BROKEN, isBroken(k));
      for (let k = 0; k < v.springs.count; k++) flag(this.springs, (v.springs.start + k) * SPRING_WORDS + SPRING.flags, SF.BROKEN, isBroken(v.joints.count + k));
      if (this.render.joints) this.device.queue.writeBuffer(this.render.joints.buffer, 0, this.joints.f);
      if (this.render.springs) this.device.queue.writeBuffer(this.render.springs, 0, this.springs.f);
    });
  }
}
