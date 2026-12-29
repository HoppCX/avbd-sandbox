import type { WorldBuffers } from '../buffers.ts';
import { PARAMS } from '../layout.ts';

/**
 * Up to this many workgroups it is cheaper to send all that could be needed and let the surplus return at once: browsers put a validation
 * dispatch of their own before every indirect one, and a small scene would make hundreds of them per tick. Software adapters are the exception:
 * they run a kernel to its end even after a return, and lose up to half their speed in scenes of a thousand bodies.
 */
export const DIRECT_GROUPS = 32;
let directGroups = DIRECT_GROUPS;
/** For the benchmark (src/app/bench.ts), which compares the choice with none at all. */
export function setDirectGroups(groups: number): void { directGroups = groups; }

/** Offset of a slot of the indirect buffer in bytes. */
export const argOffset = (slot: number): number => slot * 16;

/** Runs a kernel with workgroups of 64 over the items counted in an indirect slot. `most` is what the CPU knows about their number. */
export function dispatchCounted(pass: GPUComputePassEncoder, buffers: WorldBuffers, slot: number, most: number): void {
  const groups = Math.ceil(most / 64);
  if (groups <= directGroups) pass.dispatchWorkgroups(groups);
  else pass.dispatchWorkgroupsIndirect(buffers.indirect, argOffset(slot));
}

/** Bounds on what the GPU counts: pairs of colliders, and those plus every collider on every plane and all pairs with triangles. */
export function mostPairs({ caps, paramWords: { u } }: WorldBuffers): number {
  const n = u[PARAMS.colliderCount]!;
  return Math.min(caps.pairs, (n * (n - 1)) / 2);
}
export function mostManifolds({ caps, paramWords: { u } }: WorldBuffers): number {
  const n = u[PARAMS.colliderCount]!;
  return Math.min(caps.manifolds, (n * (n - 1)) / 2 + n * u[PARAMS.planeCount]! + caps.meshPairs);
}
