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
  slot: GPUBindGroupLayout;
  visibility: GPUBindGroupLayout;
  surface: GPUBindGroupLayout;
  sheet: GPUBindGroupLayout;
}

export interface PassPipelines extends InstancePipelines { surface: Drawing }
export interface ScenePipelines {
  depth: PassPipelines & { ground: Drawing };
  lit: PassPipelines & { ground: Drawing; backdrop: Drawing };
  mask: InstancePipelines;
}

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
    surface: layout(layouts.surface, layouts.slot, layouts.visibility, layouts.sheet),
    ground: layout(layouts.frame, layouts.slot, layouts.visibility),
  };
}

/** What the entry points of one source become. Boxes are generated in the vertex shader; `mesh` ones read the library. */
interface Stage { entry: string; mesh?: boolean; fragment?: string; format?: GPUTextureFormat }

function stage(device: GPUDevice, source: Source, layout: GPUPipelineLayout, { entry, mesh, fragment, format }: Stage, rest: Pick<GPURenderPipelineDescriptor, 'depthStencil' | 'multisample'>, rank?: number): Drawing {
  return drawing(device, source, (module) => ({
    label: `${entry}${fragment ? ` ${fragment}` : ''}`, layout, ...rest,
    vertex: { module, entryPoint: entry, ...(mesh ? { buffers: MESH_BUFFERS } : {}) },
    ...(mesh ? { primitive: { cullMode: 'back' } } : {}),
    ...(fragment ? { fragment: { module, entryPoint: fragment, targets: [{ format: format ?? SCENE_FORMAT }] } } : {}),
  }), rank);
}

/** Depth-only pipelines for the shadow cascades: ordinary depth, smaller is nearer to the light. */
export function shadowPipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneSources): PassPipelines {
  const b = builder(device, layouts);
  const rest = { depthStencil: { format: DEPTH_FORMAT, depthCompare: 'less', depthWriteEnabled: true } } as const;
  return {
    box: stage(device, m.instance, b.instanceDepth, { entry: 'boxDepth' }, rest),
    mesh: stage(device, m.instance, b.instanceDepth, { entry: 'meshDepth', mesh: true }, rest),
    surface: stage(device, m.surface, b.surface, { entry: 'surfaceDepth' }, rest),
  };
}

/** A depth prepass that also writes which object each pixel shows. Only the traced lighting mode asks for it. */
export async function taggedPipelines(device: GPUDevice, layouts: SceneLayouts, samples: number): Promise<ScenePipelines['depth']> {
  const b = builder(device, layouts);
  const instance = new Source(device, 'tagged instance', renderWgsl('trace_prepass'));
  const surface = new Source(device, 'tagged surface', renderWgsl('trace_prepass_surface'));
  const ground = new Source(device, 'tagged ground', renderWgsl('trace_prepass_ground'));
  const tag = { fragment: 'tag', format: KEY_FORMAT };
  const rest = { multisample: { count: samples }, depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater', depthWriteEnabled: true } } as const;
  const made = {
    box: stage(device, instance, b.instanceDepth, { entry: 'boxTagged', ...tag }, rest),
    mesh: stage(device, instance, b.instanceDepth, { entry: 'meshTagged', mesh: true, ...tag }, rest),
    surface: stage(device, surface, b.surface, { entry: 'surfaceTagged', ...tag }, rest),
    ground: stage(device, ground, b.ground, { entry: 'ground', ...tag }, rest),
  };
  await compileNow(Object.values(made));
  return made;
}

/** Camera pipelines. The prepass writes reversed depth; the lit pass only shades fragments that won it. */
export function scenePipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneSources, samples: number): ScenePipelines {
  const b = builder(device, layouts);
  const multisample = { count: samples };
  const write = { multisample, depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater', depthWriteEnabled: true } } as const;
  const equal = { multisample, depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater-equal', depthWriteEnabled: false } } as const;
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
