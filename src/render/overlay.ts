// Contacts, BVH boxes, joints and tool gizmos, blended over the finished picture.

import { CNT } from '../gpu/layout.ts';
import type { RenderWorld } from '../sim/types.ts';
import { B, FRAGMENT, Source, VERTEX, drawing, group, groupLayout, type Drawing } from './gpu.ts';
import { renderWgsl } from './modules.ts';
import type { FrameInput, GizmoLine, GizmoSphere } from './types.ts';

/** Finest BVH level that is still legible; levels with more nodes are left out. */
const MAX_LEVEL_NODES = 4096;
const VERTS_PER_MANIFOLD = 48;

type Kind = 'gizmoLine' | 'gizmoSphere' | 'bvhEdge' | 'jointMark' | 'contactMark';

/** First node of the finest drawn level and the node count from there to the root. */
export function bvhLevels(leafCount: number): { first: number; count: number } {
  let first = 0, total = 0, skipped = true;
  for (let n = leafCount; ; n /= 4) {
    if (skipped && n <= MAX_LEVEL_NODES) { first = total; skipped = false; }
    total += n;
    if (n <= 1) break;
  }
  return { first, count: total - first };
}

export class OverlayStage {
  private readonly contactArgs: GPUBuffer;
  private lineBuffer: GPUBuffer | null = null;
  private sphereBuffer: GPUBuffer | null = null;
  private lineGroup: GPUBindGroup | null = null;
  private sphereGroup: GPUBindGroup | null = null;
  private frameGroup: GPUBindGroup | null = null;
  private world: RenderWorld | null = null;
  private bvhGroup: GPUBindGroup | null = null;
  private jointGroup: GPUBindGroup | null = null;
  private contactGroup: { manifolds: GPUBuffer; group: GPUBindGroup } | null = null;

  private constructor(
    private readonly device: GPUDevice, private readonly frame: GPUBuffer,
    private readonly layouts: { frame: GPUBindGroupLayout; list: GPUBindGroupLayout; world: GPUBindGroupLayout },
    private readonly pipelines: Record<Kind, Drawing>,
  ) {
    this.contactArgs = device.createBuffer({ label: 'contact overlay args', size: 16, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.contactArgs, 0, new Uint32Array([VERTS_PER_MANIFOLD, 0, 0, 0]));
  }

  static create(device: GPUDevice, frame: GPUBuffer, format: GPUTextureFormat): OverlayStage {
    const layouts = {
      frame: groupLayout(device, 'overlay frame', VERTEX | FRAGMENT, [B.uniform, [B.texture, FRAGMENT]]),
      list: groupLayout(device, 'overlay list', VERTEX | FRAGMENT, [B.read]),
      world: groupLayout(device, 'overlay world', VERTEX, [B.read, B.read, B.read, B.read]),
    };
    const source = new Source(device, 'overlay', renderWgsl('overlay'));
    const pipeline = (vertex: Kind, fragment: string, layout: GPUBindGroupLayout, rank: number): Drawing => drawing(device, source, (module) => ({
      label: vertex,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.frame, layout] }),
      vertex: { module, entryPoint: vertex },
      fragment: {
        module, entryPoint: fragment,
        targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }],
      },
    }), rank);
    return new OverlayStage(device, frame, layouts, {
      gizmoLine: pipeline('gizmoLine', 'markColor', layouts.list, 1), gizmoSphere: pipeline('gizmoSphere', 'sphereColor', layouts.list, 1),
      bvhEdge: pipeline('bvhEdge', 'markColor', layouts.list, 2), jointMark: pipeline('jointMark', 'markColor', layouts.world, 2),
      contactMark: pipeline('contactMark', 'markColor', layouts.world, 2),
    });
  }

  resize(visibility: GPUTextureView): void { this.frameGroup = group(this.device, this.layouts.frame, [this.frame, visibility]); }

  setWorld(world: RenderWorld | null): void {
    this.world = world;
    this.contactGroup = null;
    this.bvhGroup = world?.bvh ? group(this.device, this.layouts.list, [world.bvh.nodes]) : null;
    this.jointGroup = world?.joints ? group(this.device, this.layouts.world, [world.joints.buffer, world.posesPrev, world.posesCurr, world.bodies]) : null;
  }

  /** Uploads this frame's gizmos and fetches the contact count. Call before the render pass that contains draw(). */
  prepare(enc: GPUCommandEncoder, input: FrameInput): void {
    this.uploadLines(input.lines);
    this.uploadSpheres(input.spheres);
    const contacts = this.world?.contacts;
    if (!input.view.overlayContacts || !contacts || !this.world) return;
    enc.copyBufferToBuffer(contacts.counters, CNT.MANIFOLDS * 4, this.contactArgs, 4, 4);
    // Engines alternate between two manifold buffers, so check which one is current.
    if (this.contactGroup?.manifolds !== contacts.manifolds) {
      const { posesPrev, posesCurr, bodies } = this.world;
      this.contactGroup = { manifolds: contacts.manifolds, group: group(this.device, this.layouts.world, [contacts.manifolds, posesPrev, posesCurr, bodies]) };
    }
  }

  /** The marks and gizmos that `input` asks for. draw() leaves out what is not compiled yet. */
  needs({ view, lines, spheres }: FrameInput): Drawing[] {
    const wanted: Record<Kind, boolean> = {
      gizmoLine: lines.length > 0, gizmoSphere: spheres.length > 0, bvhEdge: view.overlayBvh, jointMark: view.overlayJoints, contactMark: view.overlayContacts,
    };
    return (Object.keys(wanted) as Kind[]).filter((kind) => wanted[kind]).map((kind) => this.pipelines[kind]);
  }

  draw(pass: GPURenderPassEncoder, input: FrameInput): void {
    if (!this.frameGroup) return;
    pass.setBindGroup(0, this.frameGroup);
    const { view } = input;
    const bvh = this.world?.bvh;
    if (view.overlayBvh && bvh && this.bvhGroup && this.use(pass, 'bvhEdge', this.bvhGroup)) {
      const { first, count } = bvhLevels(bvh.leafCount);
      pass.draw(6, count * 12, 0, first * 12);
    }
    if (view.overlayJoints && this.world?.joints && this.jointGroup && this.world.joints.count > 0 && this.use(pass, 'jointMark', this.jointGroup)) {
      pass.draw(6, this.world.joints.count * 4);
    }
    if (view.overlayContacts && this.contactGroup && this.use(pass, 'contactMark', this.contactGroup.group)) {
      pass.drawIndirect(this.contactArgs, 0);
    }
    if (input.spheres.length > 0 && this.sphereGroup && this.use(pass, 'gizmoSphere', this.sphereGroup)) {
      pass.draw(6, input.spheres.length);
    }
    if (input.lines.length > 0 && this.lineGroup && this.use(pass, 'gizmoLine', this.lineGroup)) {
      pass.draw(6, input.lines.length);
    }
  }

  private use(pass: GPURenderPassEncoder, kind: Kind, bindGroup: GPUBindGroup): boolean {
    const drawing = this.pipelines[kind];
    if (!drawing.compiled) return false;
    pass.setPipeline(drawing.pipeline);
    pass.setBindGroup(1, bindGroup);
    return true;
  }

  private uploadLines(lines: readonly GizmoLine[]): void {
    if (lines.length === 0) return;
    const data = new Float32Array(lines.length * 12);
    lines.forEach((l, i) => data.set([...l.a, l.width, ...l.b, 0, ...l.color, 0], i * 12));
    if (!this.lineBuffer || this.lineBuffer.size < data.byteLength) {
      this.lineBuffer?.destroy();
      this.lineBuffer = this.listBuffer('gizmo lines', data.byteLength);
      this.lineGroup = group(this.device, this.layouts.list, [this.lineBuffer]);
    }
    this.device.queue.writeBuffer(this.lineBuffer, 0, data);
  }

  private uploadSpheres(spheres: readonly GizmoSphere[]): void {
    if (spheres.length === 0) return;
    const data = new Float32Array(spheres.length * 8);
    spheres.forEach((s, i) => data.set([...s.center, s.radius, ...s.color, s.alpha], i * 8));
    if (!this.sphereBuffer || this.sphereBuffer.size < data.byteLength) {
      this.sphereBuffer?.destroy();
      this.sphereBuffer = this.listBuffer('gizmo spheres', data.byteLength);
      this.sphereGroup = group(this.device, this.layouts.list, [this.sphereBuffer]);
    }
    this.device.queue.writeBuffer(this.sphereBuffer, 0, data);
  }

  private listBuffer(label: string, bytes: number): GPUBuffer {
    return this.device.createBuffer({ label, size: Math.max(1024, bytes * 2), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  destroy(): void { this.contactArgs.destroy(); this.lineBuffer?.destroy(); this.sphereBuffer?.destroy(); }
}
