// First step of the traced lighting: finds what each pixel already knows from earlier frames, and queues the rays it still needs.
//
// The prepass tells which body, spring or triangle a pixel shows, and the records tell where that was drawn in the previous frame.
// Following the surface instead of the screen means that a tumbling box keeps the light it gathered. History is only taken from
// pixels that showed the same thing at the expected place; everything else starts over.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var<storage, read> drawn: array<Drawn>;
@group(0) @binding(3) var<storage, read> last: array<Drawn>;
@group(0) @binding(4) var<storage, read> nodes: array<Aabb>;
@group(0) @binding(5) var<storage, read> extraNodes: array<Aabb>;
@group(0) @binding(6) var<storage, read_write> queue: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> queueInfo: QueueInfo;
@group(0) @binding(8) var depth: texture_2d<f32>;
@group(0) @binding(9) var keys: $KEY_TEXTURE;
@group(0) @binding(10) var lastGuide: texture_2d<u32>;                        // view depth (bits), key
@group(0) @binding(11) var lastLight: texture_2d<f32>;                        // sun, sky, rays behind each
@group(0) @binding(12) var tiles: texture_2d<f32>;
@group(0) @binding(13) var outGuide: texture_storage_2d<rg32uint, write>;
@group(0) @binding(14) var outCarried: texture_storage_2d<rgba16float, write>;
@group(0) @binding(15) var outRays: texture_storage_2d<rgba16float, write>;
@group(0) @binding(16) var outNormals: texture_storage_2d<rgba8snorm, write>;
@group(0) @binding(17) var<storage, read> hulls: array<vec4f>;

#import "render/trace_history"
#import "render/trace_queue"
#import "render/trace_surface"

struct Past { p: vec3f, n: vec3f, known: bool }

/// Where the point p of a surface, with normal n, was in the previous frame.
fn past(source: u32, p: vec3f, n: vec3f) -> Past {
  let now = drawn[source & RECORD_MASK];
  let was = last[source & RECORD_MASK];
  if (pieceOf(source) != 0u) {
    let k = pieceOf(source) - 1u;
    let turned = cornerNormalOf(was, k);
    return Past(p - cornerOf(now, k) + cornerOf(was, k), turned * select(-1.0, 1.0, dot(turned, n) >= 0.0), length(cornerOf(was, k)) > 0.0);
  }
  let kind = kindOf(now);
  if (kind != kindOf(was) || kind == KIND_NONE) { return Past(p, n, false); }
  if (isTriangle(kind)) {
    let w = barycentric(now, p);
    let m = cross(was.b - was.a, was.c - was.a);
    let side = select(-1.0, 1.0, dot(cross(now.b - now.a, now.c - now.a), n) >= 0.0);
    return Past(w.x * was.a + w.y * was.b + w.z * was.c, m * side / max(length(m), 1e-20), true);
  }
  let q = rotationOf(now);
  var local = qrotInv(q, p - now.a);
  // Springs stretch along their axis.
  if (kind == MESH_CAPSULE || kind == MESH_COIL) { local.y *= was.c.y / max(now.c.y, 1e-6); }
  return Past(was.a + qrot(rotationOf(was), local), qrot(rotationOf(was), qrotInv(q, n)), true);
}

fn wasAt(ndc: vec2f, z: f32) -> vec3f {
  return trace.lastEye.xyz + (trace.lastForward.xyz + ndc.x * trace.lastRight.xyz + ndc.y * trace.lastUp.xyz) * z;
}

/// Averages the up to four pixels of the previous frame around the point that showed the same surface.
fn history(key: u32, before: Past, footprint: f32) -> vec4f {
  if (!before.known || (trace.flags & TF_RESET) != 0u) { return vec4f(0.0); }
  let clip = trace.lastView * vec4f(before.p, 1.0);
  if (clip.w <= trace.lastEye.w) { return vec4f(0.0); }
  let size = vec2i(frame.viewport.xy);
  var at = (clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5) * frame.viewport.xy - frame.depthSample.xy;
  // Whole-pixel motion, above all none, must not soften the picture through a string of tiny interpolations.
  at = select(at, round(at), abs(at - round(at)) < vec2f(0.03));
  let corner = floor(at);
  let f = at - corner;
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var i = 0; i < 4; i++) {
    let o = vec2i(i & 1, i >> 1);
    let tap = vec2i(corner) + o;
    let w = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
    if (w <= 0.0 || any(tap < vec2i(0)) || any(tap >= size)) { continue; }
    let g = textureLoad(lastGuide, tap, 0);
    if (g.y != key) { continue; }
    let q = wasAt(pixelNdc(vec2f(tap) + frame.depthSample.xy), bitcast<f32>(g.x));
    if (abs(dot(before.n, q - before.p)) > 2.0 * footprint + 1e-4) { continue; }
    sum += textureLoad(lastLight, tap, 0) * w;
    total += w;
  }
  return select(vec4f(0.0), sum / total, total > 0.1);
}

/// Position in the 4x4 Bayer matrix. Consecutive numbers are as far apart as possible, and the first four fill one corner of every 2x2 block.
fn bayer(at: vec2u) -> u32 {
  let d = at.x ^ at.y;
  return ((d & 1u) << 3u) | ((at.y & 1u) << 2u) | (d & 2u) | ((at.y & 2u) >> 1u);
}

/// Asks for rays on behalf of a pixel that is not a scout.
fn granted(at: vec2u, rays: u32, priority: u32) -> bool {
  let before = atomicAdd(&queueInfo.wanted, rays * priority);
  // Last frame's demand says nothing after a cut. The second limit catches a sudden rush.
  if ((trace.flags & TF_RESET) != 0u || f32(before) > 8.0 * trace.budget) { return false; }
  return hash11((at.x | (at.y << 13u)) ^ (trace.frameIndex * 0x9e3779b9u)) < queueInfo.share * f32(priority);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy);
  if (any(at >= vec2i(frame.viewport.xy))) { return; }
  let z = textureLoad(depth, at, 0).r;
  let packed = textureLoad(keys, at, 0).xy;
  var key = packed.x | (packed.y << 16u);
  textureStore(outRays, at, vec4f(-1.0, -1.0, 0.0, 0.0));
  // Behind the haze there is nothing left to light.
  if (key == KEY_SKY || z > frame.pool.w) {
    textureStore(outGuide, at, vec4u(bitcast<u32>(z), KEY_SKY, 0u, 0u));
    textureStore(outCarried, at, vec4f(1.0, 1.0, 0.0, 0.0));
    return;
  }
  var source = trace.empty;
  if (key >= KEY_TRIANGLE) {
    source = (trace.triangleBase + (key & RECORD_MASK)) | (pieceOf(key) << PIECE_SHIFT);
    key = KEY_TRIANGLE;
  } else if (key >= KEY_INSTANCE) {
    source = key - KEY_INSTANCE;
    if (source >= frame.visualCount) { source += trace.springBase - frame.visualCount; }
    key = source + KEY_INSTANCE;
  }
  let p = worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), z);
  let n = seenAt(source, p).n;
  textureStore(outNormals, at, vec4f(n, 0.0));
  let footprint = z / frame.right.w;
  var before = Past(p, n, true);
  if (source != trace.empty) { before = past(source, p, n); }
  var known = history(key, before, footprint);
  let shift = distance(p, before.p);
  known.z = min(known.z, sunMemory(footprint, shift));
  known.w = min(known.w, skyMemory(shift));
  textureStore(outGuide, at, vec4u(bitcast<u32>(z), key, 0u, 0u));
  textureStore(outCarried, at, known);

  // The scouts notice whatever changes. Other pixels ask for rays where that is not enough: when they are new, when the edge of a shadow
  // runs nearby, when things around them move fast, or when all is still and it only takes a little longer to get a perfect picture.
  let scout = ((bayer(id.xy) - trace.frameIndex * trace.scouts) & 15u) < trace.scouts;
  // Solvers never come to a perfect rest. A thousandth of a pixel per frame is no motion.
  let moving = max(nodes[trace.root].hi.w, extraNodes[trace.extraRoot].hi.w) > 1e-3 * frame.forward.w / frame.right.w;
  let edge = textureLoad(tiles, at / TILE, 0).z > 0.0;
  // Faces turned away from the sun need no ray, except on cloth, which lets light through. The margin allows for smooth normals.
  let faces = (trace.flags & TF_SUN) != 0u && (dot(n, frame.sun.xyz) > -0.15 || key == KEY_TRIANGLE);
  let open = (trace.flags & TF_AO) != 0u;
  let fresh = (faces && known.z < 0.5) || (open && known.w < 0.5);
  var sunRays = 0u;
  if (faces) {
    if (known.z < 0.5) { sunRays = FRESH_SUN_RAYS; }
    else if (moving) { sunRays = select(select(0u, 1u, scout), select(1u, 2u, known.z < 8.0), edge && known.z < 48.0); }
    else if (known.z < select(32.0, SETTLED, edge)) { sunRays = 1u; }
  }
  var skyRays = 0u;
  if (open) {
    if (known.w < 0.5) { skyRays = FRESH_SKY_RAYS; }
    else if (moving) { skyRays = select(0u, 1u, scout || known.w < 12.0); }
    else if (known.w < SETTLED) { skyRays = 1u; }
  }
  let rays = sunRays + skyRays;
  if (rays == 0u || !(scout || granted(id.xy, rays, select(1u, 4u, fresh)))) { return; }
  queue[atomicAdd(&queueInfo.count, 1u)] = vec2u(id.x | (id.y << 13u) | (sunRays << 26u) | (skyRays << 29u), source);
}
