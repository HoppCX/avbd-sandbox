import { expect, test } from 'vitest';
import { bind, computeLayout, createKernel, readBuffer } from '../../src/gpu/kernel.ts';
import * as L from '../../src/gpu/layout.ts';
import { storage, testDevice } from './helpers.ts';

type Fields = Record<string, number>;

/** Writes each field's expected word offset + 1 through WGSL, then checks it landed exactly there. */
async function check(struct: string, words: number, fields: Fields, aliases: Record<string, string> = {}): Promise<void> {
  const device = await testDevice();
  const writes = Object.entries(fields).map(([name, offset]) => {
    const path = aliases[name] ?? name;
    return `probe(&seen, ${offset}u); out[1].${path} = ${kind(path)}(${offset + 1});`;
  });
  function kind(path: string): string {
    const u = ['flags', 'pairA', 'pairB', 'bodyA', 'bodyB', 'colliderA', 'colliderB', 'count', 'material', 'body', 'shape', 'groupMask', 'family', 'feature', 'c[0].feature'];
    const uParams = /Count$|Capacity$|^adj|hashMask|tick|colorLimit|grabBody|meshPairs/;
    return u.includes(path) || (struct === 'Params' && uParams.test(path)) || path === 'v.x' ? 'u32' : 'f32';
  }
  const layout = computeLayout(device, struct, ['rw']);
  const kernel = await createKernel(device, {
    label: `layout ${struct}`,
    layouts: [layout],
    code: `#import "types"
      @group(0) @binding(0) var<storage, read_write> out: array<${struct}>;
      fn probe(p: ptr<function, u32>, v: u32) { *p += v; }
      @compute @workgroup_size(1) fn main() { var seen = 0u; ${writes.join('\n')} }`,
  });
  const buffer = storage(device, words * 4 * 3);
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(kernel);
  pass.setBindGroup(0, bind(device, layout, [buffer]));
  pass.dispatchWorkgroups(1);
  pass.end();
  device.queue.submit([enc.finish()]);
  const bytes = await readBuffer(device, buffer);
  const f = new Float32Array(bytes), u = new Uint32Array(bytes);
  for (const [name, offset] of Object.entries(fields)) {
    const at = words + offset;
    const isU = kind(aliases[name] ?? name) === 'u32';
    expect([name, isU ? u[at] : f[at]]).toEqual([name, offset + 1]);
  }
}

test('Params', () => check('Params', L.PARAMS_WORDS, L.PARAMS, { gravity: 'gravity.x', grabAnchor: 'grabAnchor.x', grabTarget: 'grabTarget.x', wind: 'wind.x', drift: 'drift.x' }));
test('Body', () => check('Body', L.BODY_WORDS, L.BODY, { x0p: 'x0p.x', mass: 'x0p.w', x0q: 'x0q.x', yp: 'yp.x', gravityScale: 'yp.w', yq: 'yq.x', inertia: 'inertia.x', radius: 'inertia.w' }));
test('Collider', () => check('Collider', L.COLLIDER_WORDS, L.COLLIDER, { lp: 'lp.x', radius: 'lp.w', lq: 'lq.x', half: 'half.x', bound: 'half.w', friction: 'friction.x', rest: 'rest.x' }));
test('Contact', () => check('Contact', L.CONTACT_WORDS, L.CONTACT, { rA: 'rA.x', rB: 'rB.x', c0: 'c0.x' }));
test('Manifold', () => check('Manifold', L.MANIFOLD_WORDS, L.MANIFOLD, { n: 'n.x', friction: 'friction.x', contacts: 'c[0].rA.x' }));
test('Joint', () => check('Joint', L.JOINT_WORDS, L.JOINT, {
  rA: 'rA.x', rB: 'rB.x', qA: 'qA.x', qB: 'qB.x', limits: 'limits.x', lamLin: 'lamLin.x', lamAng: 'lamAng.x', kLin: 'kLin.x', kAng: 'kAng.x', c0Lin: 'c0Lin.x', c0Ang: 'c0Ang.x',
}));
test('Spring', () => check('Spring', L.SPRING_WORDS, L.SPRING, { rA: 'rA.x', rB: 'rB.x' }));
test('Tet', () => check('Tet', L.TET_WORDS, L.TET, { v: 'v.x', dm0: 'dm0.x', dm1: 'dm1.x', dm2: 'dm2.x' }));
