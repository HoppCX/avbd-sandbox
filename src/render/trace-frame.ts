// The per-frame uniform block of the traced lighting mode, next to the one every shader shares (frame.ts).

import { UniformStruct } from './uniforms.ts';

/** Mirrors TF_* in trace_drawn.wgsl. */
export const TF = { RESET: 1, SUN: 2, AO: 4, GROUND: 8 } as const;

export function createTraceStruct() {
  return new UniformStruct('Trace', {
    /** Camera of the previous frame, as in Frame. */
    lastView: 'mat4x4f',
    lastEye: 'vec4f',
    lastRight: 'vec4f',
    lastUp: 'vec4f',
    lastForward: 'vec4f',
    flags: 'u32',
    frameIndex: 'u32',
    /** First record of the springs and of the triangles, and the record that is always empty. */
    springBase: 'u32',
    triangleBase: 'u32',
    empty: 'u32',
    /** Tree over the leaves of the physics BVH: items, leaves including padding, index of the root. */
    leafItems: 'u32',
    leaves: 'u32',
    root: 'u32',
    /** Tree over everything else; `fixedItems` springs and triangles come before loose visuals. */
    fixedItems: 'u32',
    extraItems: 'u32',
    extraLeaves: 'u32',
    extraRoot: 'u32',
    hashMask: 'u32',
    /** Metres within which geometry darkens the ambient light. */
    skyReach: 'f32',
    /** Of every 4x4 pixels, how many send rays in each frame whatever happens. */
    scouts: 'u32',
    /** Rays per frame for all other pixels together. */
    budget: 'f32',
  });
}
export type TraceStruct = ReturnType<typeof createTraceStruct>;
