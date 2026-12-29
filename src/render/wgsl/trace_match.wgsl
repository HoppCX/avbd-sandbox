// Hangs what is drawn onto the leaves of the physics tree.
//
// The tree sorts colliders; rays want visuals. Most of the time a collider is drawn as itself, and this pass finds that
// visual: same body, same shape, same place on the body. Every visual goes into a hash table, then every leaf looks up its
// collider. Colliders without a visual get the empty record: what nobody sees casts no shadow. Visuals no collider claims go to a second,
// much smaller tree (trace_extras.wgsl). A failed match therefore costs time, never correctness.
#import "render/trace_drawn"
#import "render/visual"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var<storage, read> visuals: array<VisualInstance>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider>;
@group(0) @binding(4) var<storage, read> leaves: array<u32>;
@group(0) @binding(5) var<storage, read_write> heads: array<atomic<u32>>;    // index + 1, 0 = empty
@group(0) @binding(6) var<storage, read_write> chain: array<u32>;
@group(0) @binding(7) var<storage, read_write> sources: array<u32>;          // per leaf: which record it stands for
@group(0) @binding(8) var<storage, read_write> claimed: array<atomic<u32>>;  // per visual: the latest frame a leaf took it

/// Hashes the exact bits: a visual and its collider are packed from the same numbers.
fn slotOf(body: u32, shape: u32, at: vec3f, dims: vec3f) -> u32 {
  var h = (body * 0x9e3779b9u) ^ shape;
  let bits = array(bitcast<vec3u>(at), bitcast<vec3u>(dims));
  for (var i = 0u; i < 2u; i++) {
    for (var k = 0u; k < 3u; k++) {
      // -0 counts as +0. Not done by adding zero, which compilers with fast maths leave out.
      h = (h ^ select(bits[i][k], 0u, bits[i][k] == 0x80000000u)) * 0x85ebca6bu;
      h ^= h >> 15u;
    }
  }
  return h & trace.hashMask;
}

/// Shapes that a collider can have and a tree can hold.
fn solid(shape: u32) -> bool { return shape <= SHAPE_CAPSULE || shape == SHAPE_CYLINDER || shape == SHAPE_HULL; }

/// Of a visual, as far as its collider knows them too. For hulls that is the bounding radius: no body has two different ones of the same size in one place.
fn dimsOf(v: VisualInstance) -> vec3f { return select(v.dims.xyz, vec3f(v.dims.y, 0.0, 0.0), v.shape == SHAPE_HULL); }

@compute @workgroup_size(64)
fn insert(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= frame.visualCount || !solid(visuals[i].shape)) { return; }
  let v = visuals[i];
  chain[i] = atomicExchange(&heads[slotOf(v.body, v.shape, v.lp.xyz, dimsOf(v))], i + 1u);
}

@compute @workgroup_size(64)
fn find(@builtin(global_invocation_id) id: vec3u) {
  let leaf = id.x;
  if (leaf >= trace.leafItems) { return; }
  sources[leaf] = trace.empty;
  let i = leaves[leaf];
  if (i >= arrayLength(&colliders)) { return; }
  let c = colliders[i];
  if (!solid(c.shape)) { return; }
  var dims = c.half.xyz;
  if (c.shape == SHAPE_HULL) { dims = vec3f(c.half.w, 0.0, 0.0); }
  else if (c.shape != SHAPE_BOX) { dims = vec3f(c.lp.w, select(c.half.y, 0.0, c.shape == SHAPE_SPHERE), 0.0); }
  // Chains are about one long. The limit guards against a scene that stacks thousands of identical visuals on one body.
  var next = atomicLoad(&heads[slotOf(c.body, c.shape, c.lp.xyz, dims)]);
  for (var step = 0u; step < 32u && next != 0u; step++) {
    let v = visuals[next - 1u];
    let turned = c.shape != SHAPE_SPHERE && abs(dot(v.lq, c.lq)) < 0.99999;
    if (v.body == c.body && v.shape == c.shape && all(v.lp.xyz == c.lp.xyz) && all(dimsOf(v) == dims) && !turned) {
      sources[leaf] = next - 1u;
      atomicStore(&claimed[next - 1u], trace.frameIndex);
      return;
    }
    next = chain[next - 1u];
  }
}
