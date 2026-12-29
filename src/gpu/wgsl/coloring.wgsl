#import "types"
#import "mesh_corners"
#import "bend"
// Incremental greedy vertex colouring (Sec. 4, "Parallelization"). Colours survive from step to step, so a round only has to
// repair the clashes that new contacts created. Each round reads one half of `colors` and writes the other.

/// `read` = 0 or 1, the half to read. `tidy` != 0 also lets bodies move down to a lower free colour.
struct Round { read: u32, tidy: u32 }

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> stage: Round;
@group(0) @binding(2) var<storage, read_write> colors: array<u32>;
@group(0) @binding(3) var<storage, read> bodies: array<Body>;
@group(0) @binding(4) var<storage, read> adjacency: array<u32>;
@group(0) @binding(5) var<storage, read> manifolds: array<Manifold>;
@group(0) @binding(6) var<storage, read> joints: array<Joint>;
@group(0) @binding(7) var<storage, read> springs: array<Spring>;
@group(0) @binding(8) var<storage, read> tets: array<Tet>;
/// During `classify`: words 0..31 count the bodies per colour, word 32 the colours that are needed without a limit.
@group(0) @binding(9) var<storage, read_write> order: array<atomic<u32>>;

const GAUSS_SEIDEL_COLORS: u32 = 0x7fffffffu;   // bits 0..30

/// Random but fixed order of the bodies. The mixing is a bijection on u32, so two bodies never tie.
fn priority(i: u32) -> u32 {
  var x = i + 0x9e3779b9u;
  x = (x ^ (x >> 16u)) * 0x85ebca6bu;
  x = (x ^ (x >> 13u)) * 0xc2b2ae35u;
  return x ^ (x >> 16u);
}

var<private> center: u32;
var<private> rank: u32;
var<private> half: u32;
var<private> above: u32;   // colours of neighbours that go first
var<private> around: u32;  // colours of all neighbours

fn look(other: u32) {
  if (other == center) { return; }
  let c = colors[half + other];
  if (c >= JACOBI_COLOR) { return; }   // fixed, dead, or in the overflow bucket
  around |= 1u << c;
  if (priority(other) > rank) { above |= 1u << c; }
}

fn survey(i: u32, readHalf: u32) {
  center = i;
  rank = priority(i);
  half = readHalf * (arrayLength(&colors) / 2u);
  above = 0u;
  around = 0u;
  let contactEnd = adjacency[params.adjContactOffsets + i + 1u];
  for (var e = adjacency[params.adjContactOffsets + i]; e < contactEnd; e++) {
    let m = adjacency[params.adjContactEntries + e];
    look(manifolds[m].bodyA);
    look(manifolds[m].bodyB);
    if (isTriangle(manifolds[m].colliderB)) {
      let v = cornersOf(manifolds[m].colliderB);
      look(v.y);
      look(v.z);
    }
  }
  let linkEnd = adjacency[params.adjStaticOffsets + i + 1u];
  for (var e = adjacency[params.adjStaticOffsets + i]; e < linkEnd; e++) {
    let entry = adjacency[params.adjStaticEntries + e];
    let index = entry & ADJ_INDEX_MASK;
    switch (entry >> ADJ_TAG_SHIFT) {
      case ADJ_JOINT: {
        if ((joints[index].flags & JF_BROKEN) == 0u) { look(joints[index].bodyA); look(joints[index].bodyB); }
      }
      case ADJ_SPRING: {
        if ((springs[index].flags & SF_BROKEN) == 0u) { look(springs[index].bodyA); look(springs[index].bodyB); }
      }
      default: {
        if ((entry >> ADJ_TAG_SHIFT) == ADJ_BEND && bendTorn(tets[index])) { continue; }
        let v = tets[index].v;
        look(v.x); look(v.y); look(v.z); look(v.w);
      }
    }
  }
}

fn solved(i: u32) -> bool { return (bodies[i].flags & (BF_DYNAMIC | BF_DEAD)) == BF_DYNAMIC; }
fn lowestFree(taken: u32) -> u32 {
  let free = ~taken & GAUSS_SEIDEL_COLORS;
  return select(countTrailingZeros(free), JACOBI_COLOR, free == 0u);
}

@compute @workgroup_size(64)
fn repair(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.bodyCount) { return; }
  let writeHalf = (1u - stage.read) * (arrayLength(&colors) / 2u);
  if (!solved(i)) { colors[writeHalf + i] = NONE; return; }
  survey(i, stage.read);
  var c = colors[half + i];
  if (c >= JACOBI_COLOR || (above & (1u << c)) != 0u) {
    c = lowestFree(above);
  } else if (stage.tidy != 0u) {
    // Contacts that ended leave gaps. Closing them keeps the number of colours, hence of dispatches, low.
    c = min(c, lowestFree(around));
  }
  colors[writeHalf + i] = c;
}

var<workgroup> tally: array<atomic<u32>, 32>;
var<workgroup> highest: atomic<u32>;

@compute @workgroup_size(1)
fn begin() {
  for (var w = 0u; w < 64u; w++) { atomicStore(&order[w], 0u); }
}

/// Reads the settled colours from half 0 and writes what the solver will use to half 1: whatever still clashes, or does not fit
/// under the limit, goes to the Jacobi bucket. Half 0 keeps the wish, so the next step can repair it.
@compute @workgroup_size(256)
fn classify(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) local: u32) {
  let i = gid.x;
  if (i < params.bodyCount) {
    var c = colors[i];
    if (c != NONE) {
      survey(i, 0u);
      if (c < JACOBI_COLOR) {
        atomicMax(&highest, c + 1u);
        if ((above & (1u << c)) != 0u || c >= params.colorLimit) { c = JACOBI_COLOR; }
      }
      atomicAdd(&tally[c], 1u);
    }
    colors[arrayLength(&colors) / 2u + i] = c;
  }
  workgroupBarrier();
  if (local < 32u) {
    let n = atomicLoad(&tally[local]);
    if (n > 0u) { atomicAdd(&order[local], n); }
  } else if (local == 32u) {
    atomicMax(&order[32], atomicLoad(&highest));
  }
}
