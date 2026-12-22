// Every scene render pipeline, for one sample count.

import { shader } from './gpu.ts';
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

export interface PassPipelines extends InstancePipelines { surface: GPURenderPipeline }
export interface ScenePipelines {
  depth: PassPipelines & { ground: GPURenderPipeline };
  lit: PassPipelines & { ground: GPURenderPipeline; backdrop: GPURenderPipeline };
  mask: InstancePipelines;
}

export interface SceneModules { instance: GPUShaderModule; surface: GPUShaderModule; ground: GPUShaderModule }

export async function compileScene(device: GPUDevice): Promise<SceneModules> {
  const [instance, surface, ground] = await Promise.all([
    shader(device, 'instance', renderWgsl('instance_lit')),
    shader(device, 'surface', renderWgsl('surface')),
    shader(device, 'ground', renderWgsl('ground')),
  ]);
  return { instance, surface, ground };
}

const MESH_BUFFERS: GPUVertexBufferLayout[] = [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }];

function builder(device: GPUDevice, layouts: SceneLayouts) {
  const layout = (...groups: GPUBindGroupLayout[]): GPUPipelineLayout => device.createPipelineLayout({ bindGroupLayouts: groups });
  return {
    instanceDepth: layout(layouts.instances, layouts.slot),
    instanceLit: layout(layouts.instances, layouts.slot, layouts.visibility),
    surface: layout(layouts.surface, layouts.slot, layouts.visibility, layouts.sheet),
    ground: layout(layouts.frame, layouts.slot, layouts.visibility),
    make: (d: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => device.createRenderPipelineAsync(d),
  };
}

/** Depth-only pipelines for the shadow cascades: ordinary depth, smaller is nearer to the light. */
export async function shadowPipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneModules): Promise<PassPipelines> {
  const b = builder(device, layouts);
  const depthStencil: GPUDepthStencilState = { format: DEPTH_FORMAT, depthCompare: 'less', depthWriteEnabled: true };
  const [box, mesh, surface] = await Promise.all([
    b.make({ label: 'shadow box', layout: b.instanceDepth, vertex: { module: m.instance, entryPoint: 'boxDepth' }, depthStencil }),
    b.make({ label: 'shadow mesh', layout: b.instanceDepth, vertex: { module: m.instance, entryPoint: 'meshDepth', buffers: MESH_BUFFERS }, primitive: { cullMode: 'back' }, depthStencil }),
    b.make({ label: 'shadow surface', layout: b.surface, vertex: { module: m.surface, entryPoint: 'surfaceDepth' }, depthStencil }),
  ]);
  return { box, mesh, surface };
}

/** A depth prepass that also writes which object each pixel shows. Only the traced lighting mode asks for it. */
export async function taggedPipelines(device: GPUDevice, layouts: SceneLayouts, samples: number): Promise<ScenePipelines['depth']> {
  const b = builder(device, layouts);
  const [instance, surface, ground] = await Promise.all([
    shader(device, 'tagged instance', renderWgsl('trace_prepass')),
    shader(device, 'tagged surface', renderWgsl('trace_prepass_surface')),
    shader(device, 'tagged ground', renderWgsl('trace_prepass_ground')),
  ]);
  const make = (label: string, layout: GPUPipelineLayout, vertex: GPUVertexState, primitive?: GPUPrimitiveState): Promise<GPURenderPipeline> => b.make({
    label, layout, vertex, primitive, multisample: { count: samples },
    fragment: { module: vertex.module, entryPoint: 'tag', targets: [{ format: KEY_FORMAT }] },
    depthStencil: { format: DEPTH_FORMAT, depthCompare: 'greater', depthWriteEnabled: true },
  });
  const [box, mesh, sheet, floor] = await Promise.all([
    make('tagged box', b.instanceDepth, { module: instance, entryPoint: 'boxTagged' }),
    make('tagged mesh', b.instanceDepth, { module: instance, entryPoint: 'meshTagged', buffers: MESH_BUFFERS }, { cullMode: 'back' }),
    make('tagged surface', b.surface, { module: surface, entryPoint: 'surfaceTagged' }),
    make('tagged ground', b.ground, { module: ground, entryPoint: 'ground' }),
  ]);
  return { box, mesh, surface: sheet, ground: floor };
}

/** Camera pipelines. The prepass writes reversed depth; the lit pass only shades fragments that won it. */
export async function scenePipelines(device: GPUDevice, layouts: SceneLayouts, m: SceneModules, samples: number): Promise<ScenePipelines> {
  const b = builder(device, layouts);
  const multisample = { count: samples };
  const write: GPUDepthStencilState = { format: DEPTH_FORMAT, depthCompare: 'greater', depthWriteEnabled: true };
  const equal: GPUDepthStencilState = { format: DEPTH_FORMAT, depthCompare: 'greater-equal', depthWriteEnabled: false };
  const culled: GPUPrimitiveState = { cullMode: 'back' };
  const color = (module: GPUShaderModule, entryPoint: string, format = SCENE_FORMAT): GPUFragmentState => ({ module, entryPoint, targets: [{ format }] });
  const box = (entryPoint: string): GPUVertexState => ({ module: m.instance, entryPoint });
  const mesh = (entryPoint: string): GPUVertexState => ({ module: m.instance, entryPoint, buffers: MESH_BUFFERS });
  const [depthBox, depthMesh, depthSurface, depthGround, litBox, litMesh, litSurface, litGround, backdrop, maskBox, maskMesh] = await Promise.all([
    b.make({ label: 'depth box', layout: b.instanceDepth, vertex: box('boxDepth'), depthStencil: write, multisample }),
    b.make({ label: 'depth mesh', layout: b.instanceDepth, vertex: mesh('meshDepth'), primitive: culled, depthStencil: write, multisample }),
    b.make({ label: 'depth surface', layout: b.surface, vertex: { module: m.surface, entryPoint: 'surfaceDepth' }, depthStencil: write, multisample }),
    b.make({ label: 'depth ground', layout: b.ground, vertex: { module: m.ground, entryPoint: 'ground' }, depthStencil: write, multisample }),
    b.make({ label: 'lit box', layout: b.instanceLit, vertex: box('boxLit'), fragment: color(m.instance, 'lit'), depthStencil: equal, multisample }),
    b.make({ label: 'lit mesh', layout: b.instanceLit, vertex: mesh('meshLit'), fragment: color(m.instance, 'lit'), primitive: culled, depthStencil: equal, multisample }),
    b.make({ label: 'lit surface', layout: b.surface, vertex: { module: m.surface, entryPoint: 'surfaceLit' }, fragment: color(m.surface, 'lit'), depthStencil: equal, multisample }),
    b.make({ label: 'lit ground', layout: b.ground, vertex: { module: m.ground, entryPoint: 'ground' }, fragment: color(m.ground, 'groundLit'), depthStencil: equal, multisample }),
    b.make({ label: 'backdrop', layout: b.ground, vertex: { module: m.ground, entryPoint: 'backdrop' }, fragment: color(m.ground, 'backdropLit'), depthStencil: equal, multisample }),
    b.make({ label: 'mask box', layout: b.instanceDepth, vertex: box('boxDepth'), fragment: color(m.instance, 'mask', MASK_FORMAT), multisample }),
    b.make({ label: 'mask mesh', layout: b.instanceDepth, vertex: mesh('meshDepth'), fragment: color(m.instance, 'mask', MASK_FORMAT), primitive: culled, multisample }),
  ]);
  return {
    depth: { box: depthBox, mesh: depthMesh, surface: depthSurface, ground: depthGround },
    lit: { box: litBox, mesh: litMesh, surface: litSurface, ground: litGround, backdrop },
    mask: { box: maskBox, mesh: maskMesh },
  };
}
