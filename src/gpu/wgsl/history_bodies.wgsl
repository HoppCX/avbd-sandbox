#import "types"
#import "math"
#import "history"
// Where the bodies were and how they moved. 36 bytes each: position f32, rotation to 2e-6 rad, velocities and display values f16.

@group(0) @binding(0) var<uniform> place: Place;
@group(0) @binding(1) var<storage, read_write> kept: array<u32>;
@group(0) @binding(2) var<storage, read_write> poses: array<Pose>;
@group(0) @binding(3) var<storage, read_write> velocities: array<Velocity>;
@group(0) @binding(4) var<storage, read_write> bodies: array<Body>;
@group(0) @binding(5) var<storage, read_write> info: array<vec4f>;

const STEPS: f32 = 524287.0;       // 2^19 - 1
const REACH: f32 = 0.70710678;     // no component but the largest exceeds this
const DEAD: u32 = 0x80000000u;

/// The three smaller components in 20 bits each, then two bits for the largest one, which is made positive and left out.
fn packTurn(q0: vec4f) -> vec2u {
  let q = q0 / max(length(q0), 1e-9);
  let size = abs(q);
  var largest = 0u;
  for (var c = 1u; c < 4u; c++) { if (size[c] > size[largest]) { largest = c; } }
  let side = select(1.0, -1.0, q[largest] < 0.0);
  var parts: array<u32, 3>;
  for (var c = 0u; c < 3u; c++) {
    let v = side * q[(largest + 1u + c) & 3u] / REACH;
    parts[c] = u32(i32(round(clamp(v, -1.0, 1.0) * STEPS)) + 524287);
  }
  return vec2u(parts[0] | (parts[1] << 20u), (parts[1] >> 12u) | (parts[2] << 8u) | (largest << 28u));
}

fn unpackTurn(w: vec2u) -> vec4f {
  let parts = vec3u(w.x & 0xfffffu, (w.x >> 20u) | ((w.y & 0xffu) << 12u), (w.y >> 8u) & 0xfffffu);
  let largest = (w.y >> 28u) & 3u;
  let v = (vec3f(parts) - STEPS) / STEPS * REACH;
  var q: vec4f;
  q[largest] = sqrt(max(1.0 - dot(v, v), 0.0));
  for (var c = 0u; c < 3u; c++) { q[(largest + 1u + c) & 3u] = v[c]; }
  return q;
}

fn half4(v: vec4f) -> vec2u {
  let c = clamp(v, vec4f(-65504.0), vec4f(65504.0));
  return vec2u(pack2x16float(c.xy), pack2x16float(c.zw));
}

@compute @workgroup_size(64)
fn keep(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= place.bodyCount) { return; }
  let at = place.tick + i * KEPT_BODY;
  let p = bitcast<vec3u>(poses[i].p.xyz);
  let turn = packTurn(poses[i].q);
  let line = half4(vec4f(velocities[i].lin.xyz, info[i].y));
  let spin = half4(vec4f(velocities[i].ang.xyz, info[i].w));
  kept[at] = p.x;
  kept[at + 1u] = p.y;
  kept[at + 2u] = p.z;
  kept[at + 3u] = turn.x;
  kept[at + 4u] = turn.y | select(0u, DEAD, (bodies[i].flags & BF_DEAD) != 0u);
  kept[at + 5u] = line.x;
  kept[at + 6u] = line.y;
  kept[at + 7u] = spin.x;
  kept[at + 8u] = spin.y;
}

@compute @workgroup_size(64)
fn restore(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= place.bodyCount) { return; }
  let at = place.tick + i * KEPT_BODY;
  let turn = kept[at + 4u];
  poses[i] = Pose(vec4f(bitcast<vec3f>(vec3u(kept[at], kept[at + 1u], kept[at + 2u])), 0.0), unpackTurn(vec2u(kept[at + 3u], turn)));
  let line = vec4f(unpack2x16float(kept[at + 5u]), unpack2x16float(kept[at + 6u]));
  let spin = vec4f(unpack2x16float(kept[at + 7u]), unpack2x16float(kept[at + 8u]));
  // A tick may have several substeps. The velocity of the last but one lies that much closer to the end of the tick.
  var before = velocities[i].prevLin;
  if (place.previous >= 0.0) { before = vec4f(mix(line.xyz, velocities[i].lin.xyz, place.previous), 0.0); }
  velocities[i] = Velocity(vec4f(line.xyz, 0.0), vec4f(spin.xyz, 0.0), before);
  bodies[i].flags = (bodies[i].flags & ~BF_DEAD) | select(0u, BF_DEAD, (turn & DEAD) != 0u);
  info[i] = vec4f(length(line.xyz), line.w, info[i].z, spin.w);
}

/// After restore(), before the contacts come back: x^t of the last substep, which their anchors refer to, follows from v = (x - x^t) / h.
@compute @workgroup_size(64)
fn stepBack(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= place.bodyCount) { return; }
  bodies[i].x0p = vec4f(poses[i].p.xyz - place.dt * velocities[i].lin.xyz, bodies[i].x0p.w);
  bodies[i].x0q = qexp(poses[i].q, -place.dt * velocities[i].ang.xyz);
}
