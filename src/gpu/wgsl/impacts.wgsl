#import "types"
#import "math"
#import "impact"
// The strongest new contacts of a tick. Runs between the last dual update of a substep and the kernel that takes the new velocities, so
// `velocities` still says how things approached each other and `poses` where that ended. A contact that rests or slides has no speed of approach,
// however large its force, so there is no need to know which contacts are new.
//
// There is one slot per hash value of the lighter body. All candidates of a slot compete for it with their energy, which takes one atomic
// operation each, however many there are; the strongest of all always gets a slot.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> velocities: array<Velocity>;
@group(0) @binding(2) var<storage, read> poses: array<Pose>;
@group(0) @binding(3) var<storage, read_write> keys: array<atomic<u32>, $SLOTS>;
@group(0) @binding(4) var<storage, read_write> impacts: array<Impact, $SLOTS>;
@group(0) @binding(5) var<storage, read> matters: array<u32>;
@group(1) @binding(0) var<storage, read> manifolds: array<Manifold>;
@group(1) @binding(1) var<storage, read> bodies: array<Body>;
@group(1) @binding(2) var<storage, read> counters: array<u32>;
@group(1) @binding(0) var<storage, read> joints: array<Joint>;
@group(1) @binding(1) var<storage, read> springs: array<Spring>;
@group(1) @binding(2) var<storage, read_write> breaks: array<atomic<u32>>;

const SLOTS: u32 = $SLOTSu;
/// The first ones are for contacts, the rest for links.
const HIT_SLOTS: u32 = $HIT_SLOTSu;
const LOG_SPRING: u32 = 0x80000000u;

/// Ten bits of energy on a logarithmic scale above the index of what has it.
const INDEX_BITS: u32 = 22u;
fn keyOf(energy: f32, index: u32) -> u32 {
  return (u32(clamp((log2(energy) + 20.0) * 20.0, 1.0, 1023.0)) << INDEX_BITS) | min(index, (1u << INDEX_BITS) - 1u);
}

fn scatter(n: u32) -> u32 {
  var x = n * 0x9e3779b9u + params.tick * 0x7f4a7c15u;
  x = (x ^ (x >> 16u)) * 0x85ebca6bu;
  return x ^ (x >> 13u);
}

struct Knock { impulse: f32, speed: f32, energy: f32, at: vec3f, drift: vec3f, slide: vec3f, reach: f32 }

fn velocityOf(i: u32, r: vec3f) -> vec3f { return velocities[i].lin.xyz + cross(velocities[i].ang.xyz, r); }
/// Mean velocity during the substep, which for an impact is about the velocity after it.
fn stepOf(i: u32, r: vec3f) -> vec3f {
  return (poses[i].p.xyz - bodies[i].x0p.xyz + cross(turnSince(bodies[i].x0q, poses[i].q), r)) * params.invDt;
}

/// What manifold `m` did in this substep. The energy is zero unless something struck.
fn knockOf(m: u32) -> Knock {
  let a = manifolds[m].bodyA;
  let b = manifolds[m].bodyB;
  let n = manifolds[m].n;
  let count = min(manifolds[m].count, 4u);
  var fastest = 0.0;
  for (var c = 0u; c < count; c++) {
    if (manifolds[m].c[c].lambdaN > 0.0) {
      fastest = max(fastest, dot(velocityOf(a, manifolds[m].c[c].rA) - velocityOf(b, manifolds[m].c[c].rB), n));
    }
  }
  var k = Knock();
  // What rests can lose touch for a step and fall back, which gives it the speed of one step of gravity.
  if (fastest < $MIN_SPEED + length(params.gravity) * params.dt) { return k; }
  for (var c = 0u; c < count; c++) {
    let rA = manifolds[m].c[c].rA;
    let rB = manifolds[m].c[c].rB;
    let impulse = manifolds[m].c[c].lambdaN * params.dt;
    let before = velocityOf(a, rA) - velocityOf(b, rB);
    let endA = stepOf(a, rA);
    let endB = stepOf(b, rB);
    k.impulse += impulse;
    k.speed += impulse * dot(before, n);
    // The work of the contact force: impulse times the mean speed.
    k.energy += impulse * 0.5 * max(dot(before + endA - endB, n), 0.0);
    k.at += impulse * rA;
    k.drift += impulse * 0.5 * (endA + endB);
    k.slide += impulse * (before - dot(before, n) * n);
  }
  let share = 1.0 / max(k.impulse, 1e-20);
  k.speed *= share;
  k.at *= share;
  k.drift *= share;
  k.slide *= share;
  for (var c = 0u; c < count; c++) {
    k.reach = max(k.reach, select(0.0, distance(manifolds[m].c[c].rA, k.at), manifolds[m].c[c].lambdaN > 0.0));
  }
  return k;
}

@compute @workgroup_size(64)
fn strike(@builtin(global_invocation_id) gid: vec3u) {
  let m = gid.x;
  if (m >= min(counters[CNT_MANIFOLDS], params.manifoldCapacity)) { return; }
  let k = knockOf(m);
  if (k.energy <= 0.0) { return; }
  let a = manifolds[m].bodyA;
  let b = manifolds[m].bodyB;
  let massA = bodies[a].x0p.w;
  let massB = bodies[b].x0p.w;
  let light = select(b, a, massB <= 0.0 || (massA > 0.0 && massA < massB));
  atomicMax(&keys[scatter(light) % HIT_SLOTS], keyOf(k.energy, m));
}

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= HIT_SLOTS) { return; }
  let key = atomicExchange(&keys[gid.x], 0u);
  if (key == 0u) { return; }
  let m = key & ((1u << INDEX_BITS) - 1u);
  let a = manifolds[m].bodyA;
  let b = manifolds[m].bodyB;
  let k = knockOf(m);
  let seen = impacts[gid.x];
  // Substeps share the slots. The same two bodies in the next substep are the same blow, still going on.
  let same = seen.kind == IMPACT_HIT && seen.bodyA == a && seen.bodyB == b;
  if (!same && seen.energy >= k.energy) { return; }
  let carried = select(vec3f(0.0), vec3f(seen.speed, seen.impulse, seen.energy), same);
  impacts[gid.x] = Impact(poses[a].p.xyz + k.at, max(k.speed, carried.x), manifolds[m].n, k.impulse + carried.y, k.drift, k.energy + carried.z,
    k.slide, k.reach, a, b, matters[a] | (matters[b] << 16u), IMPACT_HIT);
}

struct Snap { a: u32, b: u32, at: vec3f, along: vec3f, force: f32, size: f32, speed: f32, drift: vec3f, energy: f32 }

/// What gives way sets free about the work of its last force over this share of its size.
const GIVE: f32 = 0.005;

fn snapOf(entry: u32) -> Snap {
  let i = entry & ~LOG_SPRING;
  var s: Snap;
  var rA: vec3f;
  var rB: vec3f;
  if ((entry & LOG_SPRING) != 0u) {
    s.a = springs[i].bodyA;
    s.b = springs[i].bodyB;
    rA = qrot(poses[s.a].q, springs[i].rA);
    rB = qrot(poses[s.b].q, springs[i].rB);
    s.size = springs[i].rest;
    s.force = abs(springs[i].lambda);
  } else {
    s.a = joints[i].bodyA;
    s.b = joints[i].bodyB;
    rA = qrot(poses[s.a].q, joints[i].rA);
    rB = qrot(poses[s.b].q, joints[i].rB);
    // A joint to the world has an arm that says nothing.
    s.size = 2.0 * min(length(rA), length(rB));
    s.force = max(length(joints[i].lamLin.xyz), length(joints[i].lamAng.xyz) / max(s.size, 1e-3));
  }
  let pA = poses[s.a].p.xyz + rA;
  let pB = poses[s.b].p.xyz + rB;
  let vA = velocityOf(s.a, rA);
  let vB = velocityOf(s.b, rB);
  s.at = 0.5 * (pA + pB);
  let apart = pB - pA;
  s.along = select(vec3f(0.0, 1.0, 0.0), apart / max(length(apart), 1e-9), length(apart) > 1e-6);
  s.speed = distance(vA, vB);
  s.drift = 0.5 * (vA + vB);
  s.energy = max(s.force * GIVE * s.size, 1e-6);
  return s;
}

@compute @workgroup_size(64)
fn part(@builtin(global_invocation_id) gid: vec3u) {
  let at = gid.x + 1u;
  if (at > atomicLoad(&breaks[0]) || at >= arrayLength(&breaks)) { return; }
  let slot = HIT_SLOTS + scatter(atomicLoad(&breaks[at])) % (SLOTS - HIT_SLOTS);
  atomicMax(&keys[slot], keyOf(snapOf(atomicLoad(&breaks[at])).energy, at));
}

@compute @workgroup_size(64)
fn gatherLinks(@builtin(global_invocation_id) gid: vec3u) {
  let slot = HIT_SLOTS + gid.x;
  if (slot >= SLOTS) { return; }
  let key = atomicExchange(&keys[slot], 0u);
  if (key == 0u) { return; }
  let entry = atomicLoad(&breaks[key & ((1u << INDEX_BITS) - 1u)]);
  let s = snapOf(entry);
  impacts[slot] = Impact(s.at, s.speed, s.along, s.force * params.dt, s.drift, s.energy, vec3f(0.0), 0.5 * s.size, s.a, s.b,
    matters[s.a] | (matters[s.b] << 16u), select(IMPACT_BREAK, IMPACT_TEAR, (entry & LOG_SPRING) != 0u));
}
