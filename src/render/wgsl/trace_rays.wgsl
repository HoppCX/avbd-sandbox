// Shadow and ambient occlusion rays, for the pixels queued by trace_reproject.wgsl.
//
//   sun   rays towards random points of the sun's disc. The share that arrives is the visibility, so penumbrae widen with the distance
//         of the caster without any estimate.
//   sky   cosine-distributed rays above the surface. Nearby occluders should count more than distant ones, but an any-hit query has
//         no distance to weigh. So the ray's own length is random, spread evenly such that an occluder at distance t is reached
//         with probability 1 - t / reach. The average is the same as with weights, and half of the way is saved.
//
// Output: share of sun rays that arrived, share of sky rays that did (-1 where none were sent), mean distance to what blocked the sun,
// and the largest motion of anything a ray came close to.
#import "render/common"
#import "bvh_tree"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> trace: Trace;
@group(0) @binding(2) var<storage, read> drawn: array<Drawn>;
@group(0) @binding(3) var<storage, read> nodes: array<Aabb>;
@group(0) @binding(4) var<storage, read> extraNodes: array<Aabb>;
@group(0) @binding(5) var<storage, read> queue: array<vec2u>;
@group(0) @binding(6) var<storage, read> queueInfo: QueueInfo;
@group(0) @binding(7) var depth: texture_2d<f32>;
@group(0) @binding(8) var outRays: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<storage, read> hulls: array<vec4f>;

#import "render/trace_shapes"
#import "render/trace_sampling"
#import "render/trace_history"
#import "render/trace_queue"

/// Share of the reach over which the ground occludes.
const GROUND_REACH: f32 = 0.4;

/// The surface the current pixel shows, when it is of a kind that cannot shade itself. Its own leaf is skipped.
var<private> own: u32;
/// Source of the latest leaf whose shape was tested.
var<private> tested: u32;
/// Largest motion among the leaves the ray touched.
var<private> motion: f32;

/// Whether anything in the main tree stops the ray. The walk is that of traceAny() in "raycast", past the records of what is drawn.
fn traceAnyDrawn(ray: Ray) -> bool {
  let inverse = raySafeInverse(ray.d);
  let top = treeTop(trace.leaves);
  var at = TreeCursor(top, 0u);
  while ((at.index << (2u * at.level)) < trace.leaves) {
    let node = nodes[levelStart(trace.leaves, at.level) + at.index];
    if (rayTouchesBox(ray.o, inverse, ray.tMin, ray.tMax, node.lo.xyz, node.hi.xyz)) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let source = u32(node.lo.w);
      if (source != own) {
        motion = max(motion, node.hi.w);
        tested = source;
        let t = raySolid(ray.o, ray.d, drawn[source]);
        if (t >= ray.tMin && t <= ray.tMax) { return true; }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
  return false;
}

/// The same walk through the second tree, whose leaves hold more kinds of shapes.
fn traceAnyExtra(ray: Ray) -> bool {
  let inverse = raySafeInverse(ray.d);
  let top = treeTop(trace.extraLeaves);
  var at = TreeCursor(top, 0u);
  while ((at.index << (2u * at.level)) < trace.extraLeaves) {
    let node = extraNodes[levelStart(trace.extraLeaves, at.level) + at.index];
    if (rayTouchesBox(ray.o, inverse, ray.tMin, ray.tMax, node.lo.xyz, node.hi.xyz)) {
      if (at.level > 0u) {
        at = TreeCursor(at.level - 1u, at.index * 4u);
        continue;
      }
      let source = u32(node.lo.w);
      if (source != own) {
        motion = max(motion, node.hi.w);
        tested = source;
        let t = rayDrawn(ray.o, ray.d, drawn[source]);
        if (t >= ray.tMin && t <= ray.tMax) { return true; }
      }
    }
    at = treeSkip(at.level, at.index, top);
  }
  return false;
}

fn blocked(ray: Ray) -> bool { return traceAnyDrawn(ray) || traceAnyExtra(ray); }

/// Lifts a point of a triangle to where the smooth surface would be (Hanika 2021), so that facets of a bent mesh do not shade their
/// neighbours where the light only grazes.
fn lift(source: u32, p: vec3f, side: vec3f) -> vec3f {
  let r = drawn[source];
  let w = saturate(barycentric(r, p));
  let corners = array(r.a, r.b, r.c);
  let bits = array(r.kind >> 4u, r.bw, r.cw);
  var out = p;
  for (var i = 0; i < 3; i++) {
    var n = unpackNormal(bits[i]);
    n *= select(-1.0, 1.0, dot(n, side) >= 0.0);
    out -= w[i] * min(dot(p - corners[i], n), 0.0) * n;
  }
  return out;
}

/// The surface at a random place within the pixel. One fixed point per pixel would draw thin shadows as dashed lines.
fn spread(source: u32, middle: Seen, z: f32, at: vec2u, index: u32) -> Seen {
  let ray = worldAt(pixelNdc(vec2f(at) + jitter(at, index)), 1.0) - frame.eye.xyz;
  let across = dot(middle.facet, ray);
  if (abs(across) < 1e-6) { return middle; }
  let depth = dot(middle.facet, middle.p - frame.eye.xyz) / across;
  // Seen edge-on, the pixel covers more of the plane than there is of the surface.
  if (depth <= 0.5 * z || depth >= 2.0 * z) { return middle; }
  return seenAt(source, frame.eye.xyz + ray * depth);
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = (group.y * 4096u + group.x) * 64u + lane;
  if (i >= queueInfo.count) { return; }
  let job = queue[i];
  let at = vec2u(job.x, job.x >> 13u) & vec2u(0x1fffu);
  let sunRays = (job.x >> 26u) & 7u;
  let skyRays = job.x >> 29u;
  let shown = job.y;
  let source = shown & RECORD_MASK;

  let z = textureLoad(depth, at, 0).r;
  let middle = seenAt(shown, worldAt(pixelNdc(vec2f(at) + frame.depthSample.xy), z));
  // Only as much as rounding needs: a larger step would carry the origin across the gap between two stacked bodies, into the upper one.
  var clear = 2e-6 * z + 1e-5;
  // The plane of a piece passes near the records of its neighbours, not through them.
  if (shown != source) { clear += 0.03 * distance(drawn[source].a, drawn[source].b); }
  let kind = kindOf(drawn[source]);
  let bent = shown == source && source != trace.empty && isTriangle(kind);
  own = select(NONE, source, source != trace.empty && kind != MESH_TORUS && kind != MESH_COIL);
  motion = 0.0;
  var out = vec4f(-1.0, -1.0, 0.0, 0.0);

  if (sunRays > 0u) {
    let l = frame.sun.xyz;
    let disc = basisOf(l);
    var arrived = 0.0;
    var distances = 0.0;
    for (var s = 0u; s < sunRays; s++) {
      let index = trace.frameIndex + s * 97u;
      let start = spread(shown, middle, z, at, index);
      // Always from the side that faces the light: thin cloth passes on what falls on its back, and solids shade the rest anyway.
      let side = select(-start.facet, start.facet, dot(start.facet, l) >= 0.0);
      var o = start.p;
      if (bent) { o = lift(source, o, side); }
      o += side * clear;
      let u = onDisc(sample2(at, index)) * frame.sun.w;
      let d = normalize(l + u.x * disc.t + u.y * disc.b);
      if (blocked(Ray(o, 0.0, d, 1e5))) {
        // The query stops at any hit, which is as good a sample of the caster's distance as the nearest one.
        distances += max(rayDrawn(o, d, drawn[tested]), 0.0);
      } else {
        arrived += 1.0;
      }
    }
    out.x = arrived / f32(sunRays);
    out.z = min(distances / max(f32(sunRays) - arrived, 1.0), 6e4);   // the largest half float is 65504
  }

  if (skyRays > 0u) {
    var open = 0.0;
    for (var s = 0u; s < skyRays; s++) {
      let index = trace.frameIndex + s * 97u;
      let start = spread(shown, middle, z, at, index);
      let o = start.p + start.facet * clear;
      let up = basisOf(start.n);
      let u = sample3(at, index);
      let h = onDisc(u.xy);
      var d = up.n * sqrt(max(1.0 - u.x, 0.0)) + h.x * up.t + h.y * up.b;
      // A smooth normal can lean past its facet. Rays into the surface itself are mirrored out of it.
      d -= start.facet * 2.0 * min(dot(d, start.facet), 0.0);
      let far = trace.skyReach * u.z;
      // The ground is not in any tree. It reflects a good deal of light itself, hence the shorter reach.
      if ((trace.flags & TF_GROUND) != 0u && d.y < 0.0 && (o.y - frame.ground.w) < -d.y * far * GROUND_REACH) { continue; }
      if (!blocked(Ray(o, 0.0, d, far))) { open += 1.0; }
    }
    out.y = open / f32(skyRays);
  }
  out.w = min(motion, 1000.0);
  textureStore(outRays, at, out);
}
