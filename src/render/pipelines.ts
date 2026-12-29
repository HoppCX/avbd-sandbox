// Every scene render pipeline, for one sample count.

import { compileNow } from '../gpu/compile.ts';
import { drawing, Source, type Drawing } from './gpu.ts';
import type { InstancePipelines } from './instances.ts';
import { renderWgsl } from './modules.ts';

export const SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
export const DEPTH_FORMAT: GPUTextureFormat = 'depth32float';
/** SECTORS * RINGS * 6 in ground.wgsl. */
export const GROUND_VERTICES = 48 * 28 * 6;
export const MASK_FORMAT: GPUTextureFormat = 'r8unorm';
/** Object keys, low and high half. One 32-bit channel could not be multisampled. */
export const KEY_FORMAT: GPUTextureFormat = 'rg16uint';

export interface SceneLayouts {
  frame: GPUBindGroupLayout;
  instances: GPUBindGroupLayout;
  hulls: GPUBindGroupLayout;
  slot: GPUBindGroupLayout;
  visibility: GPUBindGroupLayout;
  surface: GPUBindGroupLayout;
  sheet: GPUBindGroupLayout;
  pieces: GPUBindGroupLayout;
}

export interface PassPipelines extends InstancePipelines { surface: Drawing }
export interface ScenePipelines {
  depth: PassPipelines & { ground: Drawing };
  lit: PassPipelines & { ground: Drawing; backdrop: Drawing };
  mask: InstancePipelines;
}

/** Everything that draws hulls, made when a world first has some. */
export interface HullPipelines { shadow: Drawing; scene: Record<1 | 4, Record<'depth' | 'lit' | 'mask', Drawing>> }

export type SceneSources = Record<'instance' | 'surface' | 'ground', Source>;

export const sceneSources = (device: GPUDevice): SceneSources => ({
  instance: new Source(device, 'instance', renderWgsl('instance_lit')),
  surface: new Source(device, 'surface', renderWgsl('surface')),
  ground: new Source(device, 'ground', renderWgsl('ground')),
});

const MESH_BUFFERS: GPUVertexBufferLayout[] = [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }];

function builder(device: GPUDevice, layouts: SceneLayouts) {
  const layout = (...groups: GPUBindGroupLayout[]): GPUPipelineLayout => device.createPipelineLayout({ bindGroupLayouts: groups });
  return {
    instanceDepth: layout(layouts.instances, layouts.slot),
    instanceLit: layout(layouts.instances, layouts.slot, layouts.visibility),
    hullDepth: layout(layouts.hulls, layouts.slot),
    hullLit: layout(layouts.hulls, layouts.slot, layouts.visibility),
    surface: layout(layouts.surface, layouts.slot, layouts.visibility, layouts.sheet),
    pieces: layout(layouts.surface, layouts.slot, layouts.visibility, layouts.pieces),
    ground: layout(layouts.frame, layouts.slot, layouts.visibility),
  };
}

/** What the entry points of one source become. Boxes and hulls are generated in the vertex shader; `mesh` ones read the library. */
interface Stage { entry: string; mesh?: boolean; closed?: boolean; fragment?: string; format?: GPUTextureFormat }

function stage(device: GPUDevice, source: Source, layout: GPUPipelineLayout, { entry, mesh, closed = mesh, fragment, format }: Stage, rest: Pick<GPURenderPipelineDescriptor, 'depthStencil' | 'multisample'>, rank?: number): Drawing {
  return drawing(device, source, (module) => ({
    label: `${entry}${fragment ? ` ${fragment}` : ''}`, layout, ...rest,
    vertex: { module, entryPoint: entry, ...(mesh ? { buffers: MESH_BUFFERS } : {}) },
    ...(closed ? { primitive: { cullMode: 'back' } } : {}),
    ...(fragment ? { fragment: { module, entryPoint: fragment, targets: [{ format: format ?? SCENE_FORMAT }] } } : {}),
  }), rank);
}

const SHADOW = { depthStencil: { format: DEPTH_FORMAT, depthCompare: 'less', depthWriteEnabled: true } } as const;
const prepass = (samples: number) => ({ multisample: { count: samples }, depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater', depthWriteEnabled: true } }) as const;
const shading = (samples: number) => ({ multisample: { count: samples }, depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater-equal', depthWriteEnabled: false } }) as const;

const TAG = { fragment: 'tag', format: KEY_FORMAT };

export function hullPipelines(device: GPUDevice, layouts: SceneLayouts): HullPipelines {
  const b = builder(device, layouts), source = new Source(device, 'hull', renderWgsl('hull_lit'));
  const scene = (samples: 1 | 4): HullPipelines['scene'][1] => {
    const write = prepass(samples), equal = shading(samples), rank = samples > 1 ? 1 : 3;
    return {
      depth: stage(device, source, b.hullDepth, { entry: 'hullDepth', closed: true }, write, rank),
      lit: stage(device, source, b.hullLit, { entry: 'hullLit', closed: true, fragment: 'litHull' }, equal, rank),
      mask: stage(device, source, b.hullDepth, { entry: 'hullDepth', closed: true, fragment: 'mask', format: MASK_FORMAT }, { multisample: write.multisample }, rank),
    };
  };
  return { shadow: stage(device, source, b.hullDepth, { entry: 'hullDepth', closed: true }, SHADOW), scene: { 4: scene(4), 1: scene(1) } };
}

/** The prepass of the traced lighting for hulls. */
export function taggedHulls(device: GPUDevice, layouts: SceneLayouts, samples: 1 | 4): Drawing {
  const source = new Source(device, 'tagged hull', renderWgsl('trace_prepass_hull'));
  return stage(device, source, builder(device, layouts).hullDepth, { entry: 'hullTagged', closed: true, ...TAG }, prepass(samples));
}

/** Depth-only pipelines for the shadow cascades: ordinary depth, smaller is nearer to the light. */
export function shadowPipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneSources): PassPipelines {
  const b = builder(device, layouts);
  return {
    box: stage(device, m.instance, b.instanceDepth, { entry: 'boxDepth' }, SHADOW),
    mesh: stage(device, m.instance, b.instanceDepth, { entry: 'meshDepth', mesh: true }, SHADOW),
    surface: stage(device, m.surface, b.surface, { entry: 'surfaceDepth' }, SHADOW),
  };
}

/** For the pieces of torn cloth, by pass and sample count. */
export interface PiecePipelines { shadow: Drawing; scene: Record<1 | 4, { depth: Drawing; lit: Drawing }> }

/** Only for worlds with cloth, and in the background: no cloth is torn when it comes up. */
export function piecePipelines(device: GPUDevice, layouts: SceneLayouts): PiecePipelines {
  const source = new Source(device, 'pieces', renderWgsl('surface_pieces')), { pieces } = builder(device, layouts);
  const scene = (samples: number, rank: number): { depth: Drawing; lit: Drawing } => ({
    depth: stage(device, source, pieces, { entry: 'pieceDepth' }, prepass(samples), rank),
    lit: stage(device, source, pieces, { entry: 'pieceLit', fragment: 'lit' }, shading(samples), rank),
  });
  return { shadow: stage(device, source, pieces, { entry: 'pieceDepth' }, SHADOW), scene: { 1: scene(1, 3), 4: scene(4, 1) } };
}

/** A depth prepass that also writes which object each pixel shows. Only the traced lighting mode asks for it. */
export async function taggedPipelines(device: GPUDevice, layouts: SceneLayouts, samples: number): Promise<ScenePipelines['depth']> {
  const b = builder(device, layouts);
  const instance = new Source(device, 'tagged instance', renderWgsl('trace_prepass'));
  const surface = new Source(device, 'tagged surface', renderWgsl('trace_prepass_surface'));
  const ground = new Source(device, 'tagged ground', renderWgsl('trace_prepass_ground'));
  const rest = prepass(samples);
  const made = {
    box: stage(device, instance, b.instanceDepth, { entry: 'boxTagged', ...TAG }, rest),
    mesh: stage(device, instance, b.instanceDepth, { entry: 'meshTagged', mesh: true, ...TAG }, rest),
    surface: stage(device, surface, b.surface, { entry: 'surfaceTagged', ...TAG }, rest),
    ground: stage(device, ground, b.ground, { entry: 'ground', ...TAG }, rest),
  };
  await compileNow(Object.values(made));
  return made;
}

/** The same for the pieces of torn cloth, by sample count. */
export function taggedPieces(device: GPUDevice, layouts: SceneLayouts): Record<1 | 4, Drawing> {
  const source = new Source(device, 'tagged pieces', renderWgsl('trace_prepass_pieces')), { pieces } = builder(device, layouts);
  const made = (samples: number, rank: number): Drawing => stage(device, source, pieces, { entry: 'pieceTagged', ...TAG }, prepass(samples), rank);
  return { 1: made(1, 3), 4: made(4, 1) };
}

/** Camera pipelines. The prepass writes reversed depth; the lit pass only shades fragments that won it. */
export function scenePipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneSources, samples: number): ScenePipelines {
  const b = builder(device, layouts);
  const multisample = { count: samples }, write = prepass(samples), equal = shading(samples);
  // Hardly anybody turns antialiasing off.
  const rank = samples > 1 ? 1 : 3;
  const mask = { fragment: 'mask', format: MASK_FORMAT };
  return {
    depth: {
      box: stage(device, m.instance, b.instanceDepth, { entry: 'boxDepth' }, write, rank),
      mesh: stage(device, m.instance, b.instanceDepth, { entry: 'meshDepth', mesh: true }, write, rank),
      surface: stage(device, m.surface, b.surface, { entry: 'surfaceDepth' }, write, rank),
      ground: stage(device, m.ground, b.ground, { entry: 'ground' }, write, rank),
    },
    lit: {
      box: stage(device, m.instance, b.instanceLit, { entry: 'boxLit', fragment: 'lit' }, equal, rank),
      mesh: stage(device, m.instance, b.instanceLit, { entry: 'meshLit', mesh: true, fragment: 'lit' }, equal, rank),
      surface: stage(device, m.surface, b.surface, { entry: 'surfaceLit', fragment: 'lit' }, equal, rank),
      ground: stage(device, m.ground, b.ground, { entry: 'ground', fragment: 'groundLit' }, equal, rank),
      backdrop: stage(device, m.ground, b.ground, { entry: 'backdrop', fragment: 'backdropLit' }, equal, rank),
    },
    mask: {
      box: stage(device, m.instance, b.instanceDepth, { entry: 'boxDepth', ...mask }, { multisample }, rank - 1),
      mesh: stage(device, m.instance, b.instanceDepth, { entry: 'meshDepth', mesh: true, ...mask }, { multisample }, rank - 1),
    },
  };
}
