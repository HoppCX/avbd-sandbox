#import "types"
#import "stiffness"
// Warm start of the contacts (Algorithm 1, lines 5-6). The narrowphase has already carried last step's values over.

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> counters: array<u32>;
@group(0) @binding(2) var<storage, read_write> manifolds: array<Manifold>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let m = gid.x;
  if (m >= min(counters[CNT_MANIFOLDS], params.manifoldCapacity)) { return; }
  let decay = warmLambda(contactAlpha());
  for (var c = 0u; c < min(manifolds[m].count, 4u); c++) {
    let unit = manifolds[m].massScale + loadUnit(manifolds[m].c[c].lambdaN, CONTACT_REF_ACCELERATION);
    manifolds[m].c[c].lambdaN *= decay;
    manifolds[m].c[c].lambdaT *= decay;
    manifolds[m].c[c].lambdaB *= decay;
    manifolds[m].c[c].kN = warmHard(manifolds[m].c[c].kN, unit, CONTACT_WARM_CAP * unit);
    manifolds[m].c[c].kT = warmHard(manifolds[m].c[c].kT, unit, CONTACT_WARM_CAP * unit);
    manifolds[m].c[c].kB = warmHard(manifolds[m].c[c].kB, unit, CONTACT_WARM_CAP * unit);
  }
}
