// Cloth and soft-body skins: a compute pass that builds smooth normals and cuts torn triangles into pieces, and the draws.

import { bind, computeLayout, kernel, type Kernel } from '../gpu/kernel.ts';
import type { RenderWorld } from '../sim/types.ts';
import { VIEW_CAMERA } from './frame.ts';
import { BUCKETS } from './geometry.ts';
import { areCompiled, type Pending } from '../gpu/compile.ts';
import { B, FRAGMENT, VERTEX, group, groupLayout, type Drawing } from './gpu.ts';
import { SLOT_STRIDE } from './instances.ts';
import { renderWgsl } from './modules.ts';

/** Small triangles along each edge of a triangle, as in surface.wgsl. */
const SPLIT = { skin: 3, cloth: 2 } as const;

/** Of the list of torn triangles, see skin_sheet.wgsl: arguments of three dispatches and the number of triangles. */
const TORN_HEADER = [0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0];
/** Vertices for each triangle of the sheet, and their bytes. Without its loose threads none leaves more than 12; with them the room is enough for half. */
const PIECE_VERTICES = 24, PIECE_BYTES = 16;
/** vertexCount, instanceCount, firstVertex, firstInstance. */
const DRAW_ARGS = [0, 1, 0, 0];

/** What a sheet with threads that can break has besides. */
interface Tears {
  torn: GPUBuffer;
  pieces: GPUBuffer;
  args: GPUBuffer;
}

interface Sheet {
  triangles: GPUBuffer;
  triangleCount: number;
  /** Triangles of all surfaces before this one. */
  firstTriangle: number;
  doubleSided: boolean;
  /** Index into RenderWorld.surfaces. */
  surface: number;
  alive: GPUBuffer;
  info: GPUBuffer;
  look: GPUBuffer;
  /** The list of torn triangles. */
  torn: GPUBuffer | null;
  tears: Tears | null;
  owned: GPUBuffer[];
}

interface SheetGroups { skin: GPUBindGroup; draw: GPUBindGroup; tears: Record<'sheet' | 'threads' | 'cut' | 'draw', GPUBindGroup> | null }
interface WorldGroups { place: GPUBindGroup; gather: GPUBindGroup; draw: GPUBindGroup; sheets: readonly SheetGroups[] }

type TearKernels = Record<'weigh' | 'settle' | 'cut', Kernel>;

export interface Skin {
  /** Per body: interpolated position. */
  readonly positions: GPUBuffer;
  /** Per body: smooth normal, vec4i, unnormalised. */
  readonly normals: GPUBuffer;
  /** `alive`: three body indices per triangle, NONE when torn. */
  readonly sheets: readonly {
    readonly alive: GPUBuffer; readonly triangleCount: number; readonly firstTriangle: number; readonly doubleSided: boolean;
    readonly triangles: GPUBuffer;
    /** The list of torn triangles, or null where nothing can tear. */
    readonly torn: GPUBuffer | null;
  }[];
}

export class SurfaceStage {
  readonly drawLayout: GPUBindGroupLayout;
  readonly sheetLayout: GPUBindGroupLayout;
  readonly pieceLayout: GPUBindGroupLayout;
  private readonly empty: GPUBuffer;
  /** Receives nothing. */
  private readonly sink: GPUBuffer;
  /** TORN_HEADER and DRAW_ARGS, for the start of every frame. */
  private readonly blank: GPUBuffer;
  /** Made for the first world with cloth. */
  private tearKernels: TearKernels | null = null;
  /** `threads`: what the threads around torn triangles weigh and where they lead, if anything can tear. */
  private vertices: { positions: GPUBuffer; normals: GPUBuffer; threads: { sums: GPUBuffer; ends: GPUBuffer } | null; bodies: number } | null = null;
  private bound: readonly (WorldGroups | null)[] = [];
  /** Which of the two worlds is being drawn. */
  side: 0 | 1 = 0;
  private sheets: Sheet[] = [];

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer, private readonly palette: GPUBuffer,
    private readonly layouts: Record<'place' | 'gather' | 'sheet' | 'threads' | 'weigh' | 'cut', GPUBindGroupLayout>,
    private readonly kernels: Record<'place' | 'gather', Kernel>,
  ) {
    const both = VERTEX | FRAGMENT;
    this.drawLayout = groupLayout(device, 'surface vertices', both, [B.uniform, B.uniform, [B.read, VERTEX], [B.read, VERTEX], [B.read, FRAGMENT], B.read]);
    this.sheetLayout = groupLayout(device, 'surface', both, [B.uniform, [B.read, VERTEX], [B.read, VERTEX]]);
    this.pieceLayout = groupLayout(device, 'pieces', both, [B.uniform, [B.read, VERTEX], [B.read, VERTEX], [B.read, VERTEX]]);
    // Stand in for what is optional; the shader checks a flag before it touches them.
    this.empty = device.createBuffer({ label: 'empty', size: 256, usage: GPUBufferUsage.STORAGE });
    this.sink = device.createBuffer({ label: 'sink', size: 256, usage: GPUBufferUsage.STORAGE });
    const blank = new Uint32Array([...TORN_HEADER, ...DRAW_ARGS]);
    this.blank = device.createBuffer({ label: 'blank', size: blank.byteLength, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.blank, 0, blank);
  }

  static create(device: GPUDevice, frame: GPUBuffer, palette: GPUBuffer): SurfaceStage {
    const layouts = {
      place: computeLayout(device, 'skin place', ['uniform', 'rw', 'rw', 'read', 'read']),
      gather: computeLayout(device, 'skin gather', ['uniform', 'rw', 'rw']),
      sheet: computeLayout(device, 'skin sheet', ['uniform', 'read', 'read', 'read', 'rw', 'rw']),
      threads: computeLayout(device, 'skin threads', ['uniform', 'read', 'read', 'read']),
      weigh: computeLayout(device, 'skin weigh', ['rw', 'rw', 'read', 'read', 'rw']),
      cut: computeLayout(device, 'skin cut', ['uniform', 'read', 'read', 'read', 'read', 'read', 'read', 'rw', 'rw']),
    };
    const make = (entryPoint: string, ...groups: GPUBindGroupLayout[]): Kernel =>
      kernel(device, { label: `skin ${entryPoint}`, code: renderWgsl('skin'), entryPoint, layouts: groups });
    return new SurfaceStage(device, frame, palette, layouts, { place: make('place', layouts.place), gather: make('gather', layouts.gather, layouts.sheet) });
  }

  needs(): Kernel[] { return Object.values(this.kernels); }

  /** What cutting torn cloth takes. Until it is there, torn triangles are not drawn. */
  tearNeeds(): Pending[] {
    const { device, layouts } = this;
    const make = (name: string, entryPoint: string, ...groups: GPUBindGroupLayout[]): Kernel =>
      kernel(device, { label: name, code: renderWgsl(name), entryPoint, layouts: groups });
    this.tearKernels ??= {
      weigh: make('skin_torn', 'weigh', layouts.threads, layouts.weigh), settle: make('skin_torn', 'settle', layouts.threads, layouts.weigh),
      cut: make('skin_pieces', 'main', layouts.cut),
    };
    return Object.values(this.tearKernels);
  }

  private get groups(): WorldGroups | null { return this.bound[this.side] ?? null; }

  /** Worlds that are drawn one after the other have the same surfaces, so the buffers written for one frame serve them all. */
  setWorld(...worlds: readonly (RenderWorld | null)[]): void {
    this.release();
    const world = worlds[0];
    if (!world || world.surfaces.length === 0) return;
    const { device } = this;
    const make = (label: string, size: number, usage: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const { STORAGE, UNIFORM, INDIRECT } = GPUBufferUsage;
    const tearing = world.springs !== null && world.surfaces.some((s) => s.tearSprings && s.uvs && s.triangleCount > 0);
    this.vertices = {
      positions: make('skin positions', world.bodyCapacity * 16, STORAGE), normals: make('skin normals', world.bodyCapacity * 16, STORAGE),
      threads: tearing ? { sums: make('thread sums', world.bodyCapacity * 32, STORAGE), ends: make('threads', world.bodyCapacity * 32, STORAGE) } : null,
      bodies: world.bodyCapacity,
    };
    let firstTriangle = 0;
    this.sheets = world.surfaces.flatMap((s, surface) => {
      if (s.triangleCount === 0) return [];
      const first = firstTriangle;
      firstTriangle += s.triangleCount;
      const info = make('skin info', 16, UNIFORM);
      const look = make('surface info', 32, UNIFORM);
      const alive = make('live triangles', s.triangleCount * 12, STORAGE);
      const owned = [info, look, alive], [width, height] = s.size ?? [0, 0], breaks = s.tearSprings !== null && world.springs !== null;
      device.queue.writeBuffer(info, 0, new Uint32Array([s.triangleCount, breaks ? 1 : 0]));
      device.queue.writeBuffer(info, 8, new Float32Array([width, height]));
      device.queue.writeBuffer(look, 0, new Uint32Array([s.material, s.doubleSided ? 1 : 0, s.uvs ? 1 : 0, first]));
      device.queue.writeBuffer(look, 16, new Float32Array([width, height]));
      const torn = breaks ? make('torn triangles', (TORN_HEADER.length + s.triangleCount) * 4, STORAGE | INDIRECT) : null;
      let tears: Tears | null = null;
      if (torn) owned.push(torn);
      if (torn && s.uvs) {
        tears = { torn, pieces: make('pieces', s.triangleCount * PIECE_VERTICES * PIECE_BYTES, STORAGE), args: make('pieces to draw', DRAW_ARGS.length * 4, STORAGE | INDIRECT) };
        owned.push(tears.pieces, tears.args);
      }
      return [{ surface, triangles: s.triangles, triangleCount: s.triangleCount, firstTriangle: first, doubleSided: s.doubleSided, alive, info, look, torn, tears, owned }];
    });
    this.bound = worlds.map((w) => w && this.bindWorld(w));
  }

  private bindWorld(world: RenderWorld): WorldGroups {
    const { device, frame, layouts } = this, { positions, normals, threads } = this.vertices!;
    return {
      place: bind(device, layouts.place, [frame, positions, normals, world.posesPrev, world.posesCurr]),
      gather: bind(device, layouts.gather, [frame, positions, normals]),
      draw: group(device, this.drawLayout, [frame, this.palette, positions, normals, world.materials, world.bodyInfo]),
      sheets: this.sheets.map(({ surface, info, look, alive, torn, tears }) => {
        const { triangles, uvs, tearSprings } = world.surfaces[surface]!, { springs } = world, breaks = torn && tearSprings && springs;
        return {
          skin: bind(device, layouts.sheet, [info, triangles, breaks ? tearSprings : this.empty, breaks ? springs : this.empty, alive, torn ?? this.sink]),
          draw: bind(device, this.sheetLayout, [look, alive, uvs ?? this.empty]),
          tears: tears && breaks && uvs && threads ? {
            sheet: bind(device, layouts.threads, [info, triangles, uvs, positions]),
            threads: bind(device, layouts.weigh, [normals, threads.sums, tearSprings, springs, threads.ends]),
            cut: bind(device, layouts.cut, [frame, triangles, uvs, positions, normals, threads.ends, tears.torn, tears.pieces, tears.args]),
            draw: bind(device, this.pieceLayout, [look, triangles, uvs, tears.pieces]),
          } : null,
        };
      }),
    };
  }

  encodeSkin(enc: GPUCommandEncoder): void {
    if (!this.groups || !this.vertices) return;
    for (const { torn, tears } of this.sheets) {
      if (torn) enc.copyBufferToBuffer(this.blank, 0, torn, 0, TORN_HEADER.length * 4);
      if (tears) enc.copyBufferToBuffer(this.blank, TORN_HEADER.length * 4, tears.args, 0, DRAW_ARGS.length * 4);
    }
    const pass = enc.beginComputePass({ label: 'skin' });
    const { place, gather, sheets } = this.groups;
    pass.setBindGroup(0, place);
    pass.setPipeline(this.kernels.place.pipeline);
    pass.dispatchWorkgroups(Math.ceil(this.vertices.bodies / 64));
    pass.setBindGroup(0, gather);
    pass.setPipeline(this.kernels.gather.pipeline);
    this.sheets.forEach((sheet, i) => {
      pass.setBindGroup(1, sheets[i]!.skin);
      pass.dispatchWorkgroups(Math.ceil(sheet.triangleCount / 64));
    });
    const k = this.tearKernels;
    if (k && areCompiled(Object.values(k))) {
      this.sheets.forEach(({ torn }, i) => {
        const { tears } = sheets[i]!;
        if (!torn || !tears) return;
        pass.setBindGroup(0, tears.sheet);
        pass.setBindGroup(1, tears.threads);
        pass.setPipeline(k.weigh.pipeline);
        pass.dispatchWorkgroupsIndirect(torn, 0);
        pass.setPipeline(k.settle.pipeline);
        pass.dispatchWorkgroupsIndirect(torn, 16);
        pass.setBindGroup(0, tears.cut);
        pass.setPipeline(k.cut.pipeline);
        pass.dispatchWorkgroupsIndirect(torn, 32);
      });
    }
    pass.end();
  }

  draw(pass: GPURenderPassEncoder, view: number, { pipeline }: Drawing, pieces: Drawing | null, slots: GPUBindGroup, visibility: GPUBindGroup): void {
    if (!this.groups) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.groups.draw);
    pass.setBindGroup(1, slots, [(VIEW_CAMERA + view) * BUCKETS * SLOT_STRIDE]);
    pass.setBindGroup(2, visibility);
    const { sheets } = this.groups;
    this.sheets.forEach((sheet, i) => {
      pass.setBindGroup(3, sheets[i]!.draw);
      pass.draw(sheet.triangleCount * 3 * (sheet.doubleSided ? SPLIT.cloth : SPLIT.skin) ** 2);
    });
    if (!pieces) return;
    pass.setPipeline(pieces.pipeline);
    this.sheets.forEach(({ tears }, i) => {
      const groups = sheets[i]!.tears;
      if (!tears || !groups) return;
      pass.setBindGroup(3, groups.draw);
      pass.drawIndirect(tears.args, 0);
    });
  }

  /** What encodeSkin() writes, for passes that want the drawn triangles. */
  get skin(): Skin | null { return this.vertices && { positions: this.vertices.positions, normals: this.vertices.normals, sheets: this.sheets }; }

  get debug(): { positions: GPUBuffer; normals: GPUBuffer; alive: GPUBuffer[]; pieces: (Pick<Tears, 'pieces' | 'args'> | null)[] } | null {
    return this.vertices && { positions: this.vertices.positions, normals: this.vertices.normals, alive: this.sheets.map((s) => s.alive), pieces: this.sheets.map((s) => s.tears) };
  }

  private release(): void {
    const { positions, normals, threads } = this.vertices ?? {};
    for (const b of [positions, normals, threads?.sums, threads?.ends, ...this.sheets.flatMap((s) => s.owned)]) b?.destroy();
    this.vertices = null; this.bound = []; this.sheets = [];
  }

  destroy(): void {
    this.release();
    for (const b of [this.empty, this.sink, this.blank]) b.destroy();
  }
}
