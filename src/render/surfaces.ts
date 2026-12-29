// Cloth and soft-body skins: a compute pass that builds smooth normals and drops torn triangles, and the draws.

import { bind, computeLayout, kernel, type Kernel } from '../gpu/kernel.ts';
import type { RenderWorld } from '../sim/types.ts';
import { VIEW_CAMERA } from './frame.ts';
import { BUCKETS } from './geometry.ts';
import { B, FRAGMENT, VERTEX, group, groupLayout, type Drawing } from './gpu.ts';
import { SLOT_STRIDE } from './instances.ts';
import { renderWgsl } from './modules.ts';

/** Small triangles along each edge of a triangle of a soft body, as in surface.wgsl. */
const SKIN_SPLIT = 3;

interface Sheet {
  triangleCount: number;
  /** Triangles of all surfaces before this one. */
  firstTriangle: number;
  doubleSided: boolean;
  /** Index into RenderWorld.surfaces. */
  surface: number;
  alive: GPUBuffer;
  info: GPUBuffer;
  look: GPUBuffer;
}

interface WorldGroups { skin: GPUBindGroup; draw: GPUBindGroup; sheets: readonly { skin: GPUBindGroup; draw: GPUBindGroup }[] }

export interface Skin {
  /** Per body: interpolated position. */
  readonly positions: GPUBuffer;
  /** Per body: smooth normal, vec4i, unnormalised. */
  readonly normals: GPUBuffer;
  /** `alive`: three body indices per triangle, NONE when torn. */
  readonly sheets: readonly { readonly alive: GPUBuffer; readonly triangleCount: number; readonly firstTriangle: number; readonly doubleSided: boolean }[];
}

export class SurfaceStage {
  readonly drawLayout: GPUBindGroupLayout;
  readonly sheetLayout: GPUBindGroupLayout;
  private readonly empty: GPUBuffer;
  private vertices: { positions: GPUBuffer; normals: GPUBuffer; bodies: number } | null = null;
  private bound: readonly (WorldGroups | null)[] = [];
  /** Which of the two worlds is being drawn. */
  side: 0 | 1 = 0;
  private sheets: Sheet[] = [];

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer, private readonly palette: GPUBuffer,
    private readonly layouts: { shared: GPUBindGroupLayout; sheet: GPUBindGroupLayout },
    private readonly kernels: Record<'place' | 'gather', Kernel>,
  ) {
    const both = VERTEX | FRAGMENT;
    this.drawLayout = groupLayout(device, 'surface vertices', both, [B.uniform, B.uniform, [B.read, VERTEX], [B.read, VERTEX], [B.read, FRAGMENT], B.read]);
    this.sheetLayout = groupLayout(device, 'surface', both, [B.uniform, [B.read, VERTEX], [B.read, VERTEX]]);
    // Stands in for optional inputs; the shader checks a flag before reading them.
    this.empty = device.createBuffer({ label: 'empty', size: 256, usage: GPUBufferUsage.STORAGE });
  }

  static create(device: GPUDevice, frame: GPUBuffer, palette: GPUBuffer): SurfaceStage {
    const layouts = {
      shared: computeLayout(device, 'skin', ['uniform', 'read', 'read', 'rw', 'rw']),
      sheet: computeLayout(device, 'skin sheet', ['uniform', 'read', 'read', 'read', 'rw']),
    };
    const make = (entryPoint: string): Kernel =>
      kernel(device, { label: `skin ${entryPoint}`, code: renderWgsl('skin'), entryPoint, layouts: [layouts.shared, layouts.sheet] });
    return new SurfaceStage(device, frame, palette, layouts, { place: make('place'), gather: make('gather') });
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  private get groups(): WorldGroups | null { return this.bound[this.side] ?? null; }

  /** Worlds that are drawn one after the other have the same surfaces, so the buffers written for one frame serve them all. */
  setWorld(...worlds: readonly (RenderWorld | null)[]): void {
    this.release();
    const world = worlds[0];
    if (!world || world.surfaces.length === 0) return;
    const { device } = this;
    const make = (label: string, size: number, usage: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.vertices = {
      positions: make('skin positions', world.bodyCapacity * 16, GPUBufferUsage.STORAGE), normals: make('skin normals', world.bodyCapacity * 16, GPUBufferUsage.STORAGE),
      bodies: world.bodyCapacity,
    };
    let firstTriangle = 0;
    this.sheets = world.surfaces.flatMap((s, surface) => {
      if (s.triangleCount === 0) return [];
      const first = firstTriangle;
      firstTriangle += s.triangleCount;
      const info = make('skin info', 16, GPUBufferUsage.UNIFORM);
      const look = make('surface info', 16, GPUBufferUsage.UNIFORM);
      const alive = make('live triangles', s.triangleCount * 12, GPUBufferUsage.STORAGE);
      device.queue.writeBuffer(info, 0, new Uint32Array([s.triangleCount, s.tearSprings && world.springs ? 1 : 0, 0, 0]));
      device.queue.writeBuffer(look, 0, new Uint32Array([s.material, s.doubleSided ? 1 : 0, s.uvs ? 1 : 0, first]));
      return [{ surface, triangleCount: s.triangleCount, firstTriangle: first, doubleSided: s.doubleSided, alive, info, look }];
    });
    this.bound = worlds.map((w) => w && this.bindWorld(w));
  }

  private bindWorld(world: RenderWorld): WorldGroups {
    const { device, frame } = this, { positions, normals } = this.vertices!;
    return {
      skin: bind(device, this.layouts.shared, [frame, world.posesPrev, world.posesCurr, positions, normals]),
      draw: group(device, this.drawLayout, [frame, this.palette, positions, normals, world.materials, world.bodyInfo]),
      sheets: this.sheets.map(({ surface, info, look, alive }) => {
        const s = world.surfaces[surface]!, tears = world.springs ? s.tearSprings : null;
        return {
          skin: bind(device, this.layouts.sheet, [info, s.triangles, tears ?? this.empty, tears ? world.springs! : this.empty, alive]),
          draw: bind(device, this.sheetLayout, [look, alive, s.uvs ?? this.empty]),
        };
      }),
    };
  }

  encodeSkin(enc: GPUCommandEncoder): void {
    if (!this.groups || !this.vertices) return;
    const pass = enc.beginComputePass({ label: 'skin' });
    const { skin, sheets } = this.groups;
    pass.setBindGroup(0, skin);
    pass.setBindGroup(1, sheets[0]!.skin);
    pass.setPipeline(this.kernels.place.pipeline);
    pass.dispatchWorkgroups(Math.ceil(this.vertices.bodies / 64));
    pass.setPipeline(this.kernels.gather.pipeline);
    this.sheets.forEach((sheet, i) => {
      pass.setBindGroup(1, sheets[i]!.skin);
      pass.dispatchWorkgroups(Math.ceil(sheet.triangleCount / 64));
    });
    pass.end();
  }

  draw(pass: GPURenderPassEncoder, view: number, { pipeline }: Drawing, slots: GPUBindGroup, visibility: GPUBindGroup): void {
    if (!this.groups) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.groups.draw);
    pass.setBindGroup(1, slots, [(VIEW_CAMERA + view) * BUCKETS * SLOT_STRIDE]);
    pass.setBindGroup(2, visibility);
    const { sheets } = this.groups;
    this.sheets.forEach((sheet, i) => {
      pass.setBindGroup(3, sheets[i]!.draw);
      pass.draw(sheet.triangleCount * 3 * (sheet.doubleSided ? 1 : SKIN_SPLIT ** 2));
    });
  }

  /** What encodeSkin() writes, for passes that want the drawn triangles. */
  get skin(): Skin | null { return this.vertices && { positions: this.vertices.positions, normals: this.vertices.normals, sheets: this.sheets }; }

  get debug(): { positions: GPUBuffer; normals: GPUBuffer; alive: GPUBuffer[] } | null {
    return this.vertices && { positions: this.vertices.positions, normals: this.vertices.normals, alive: this.sheets.map((s) => s.alive) };
  }

  private release(): void {
    this.vertices?.positions.destroy(); this.vertices?.normals.destroy();
    for (const { info, look, alive } of this.sheets) for (const b of [info, look, alive]) b.destroy();
    this.vertices = null; this.bound = []; this.sheets = [];
  }

  destroy(): void { this.release(); this.empty.destroy(); }
}
