// Cloth and soft-body skins, pulled straight from the buffers that skin.wgsl prepared.
#import "render/common"

struct SurfaceDraw {
  material: u32, doubleSided: u32, hasUv: u32, firstTriangle: u32,
  size: vec2f,             // metres of the whole sheet along u and v, or 0
}
struct DrawSlot { draw: u32, view: u32, _p0: u32, _p1: u32 }

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> palette: array<vec4f, 51>;
@group(0) @binding(2) var<storage, read> positions: array<vec4f>;
@group(0) @binding(3) var<storage, read> normals: array<vec4i>;
@group(0) @binding(4) var<storage, read> materials: array<MaterialData>;
@group(0) @binding(5) var<storage, read> bodyInfo: array<vec4f>;
@group(1) @binding(0) var<uniform> slot: DrawSlot;
@group(3) @binding(0) var<uniform> surface: SurfaceDraw;
@group(3) @binding(1) var<storage, read> alive: array<u32>;
@group(3) @binding(2) var<storage, read> uvs: array<vec2f>;

#import "render/palette"
#import "render/lighting"
#import "render/patterns"
#import "render/fabric"

const TORN: vec4f = vec4f(0.0, 0.0, -1.0, 1.0);   // behind the clip volume

/// Meshes are coarse: each triangle is drawn as so many smaller ones along each edge, on a curved patch, so that outlines and folds are round. Cloth
/// has more triangles than soft bodies to begin with.
const SPLIT_SKIN: u32 = 3u;    // SPLIT in surfaces.ts
const SPLIT_CLOTH: u32 = 2u;

struct Point { pos: vec3f, weights: vec3f, triangle: u32, torn: bool }

/// Weights of the corners at point `k` of small triangle `i`. Row r has 2r + 1 of them, alternately upright and upside down.
fn weightsAt(i: u32, k: u32, split: u32) -> vec3f {
  let r = u32(sqrt(f32(i) + 0.5));
  let q = i - r * r;
  let c = q / 2u;
  let flipped = (q & 1u) == 1u;
  let row = r + select(0u, 1u, k == 1u || (k == 2u && !flipped));
  let at = c + select(0u, 1u, k == 2u || (k == 1u && flipped));
  return vec3f(f32(split - row), f32(row - at), f32(at)) / f32(split);
}

fn normalOf(body: u32) -> vec3f {
  let n = vec3f(normals[body].xyz);
  return n / max(length(n), 1.0);
}

/// Curved PN triangle, Vlachos et al. (2001): it meets the corners and their normals, and depends along an edge on nothing but that edge.
fn curved(p: array<vec3f, 3>, n: array<vec3f, 3>, w: vec3f) -> vec3f {
  var edges = vec3f(0.0);
  var sum = vec3f(0.0);
  var middle = vec3f(0.0);
  for (var a = 0u; a < 3u; a++) {
    let b = (a + 1u) % 3u;
    let d = p[b] - p[a];
    let nearA = p[a] + (d - dot(d, n[a]) * n[a]) / 3.0;
    let nearB = p[b] - (d - dot(d, n[b]) * n[b]) / 3.0;
    sum += p[a] * w[a] * w[a] * w[a] + 3.0 * w[a] * w[b] * (w[a] * nearA + w[b] * nearB);
    edges += (nearA + nearB) / 6.0;
    middle += p[a] / 3.0;
  }
  return sum + 6.0 * w.x * w.y * w.z * (1.5 * edges - 0.5 * middle);
}

fn pointOf(vid: u32) -> Point {
  let split = select(SPLIT_SKIN, SPLIT_CLOTH, surface.doubleSided != 0u);
  let triangle = vid / (3u * split * split);
  let b = vec3u(alive[triangle * 3u], alive[triangle * 3u + 1u], alive[triangle * 3u + 2u]);
  if (b.x == NONE) { return Point(vec3f(0.0), vec3f(0.0), 0u, true); }
  let w = weightsAt((vid / 3u) % (split * split), vid % 3u, split);
  let p = array(positions[b.x].xyz, positions[b.y].xyz, positions[b.z].xyz);
  return Point(curved(p, array(normalOf(b.x), normalOf(b.y), normalOf(b.z)), w), w, triangle, false);
}

@vertex fn surfaceDepth(@builtin(vertex_index) vid: u32) -> @builtin(position) @invariant vec4f {
  let p = pointOf(vid);
  if (p.torn) { return TORN; }
  return frame.views[slot.view] * vec4f(p.pos, 1.0);
}

struct Varyings {
  @builtin(position) @invariant clip: vec4f,
  @location(0) pos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) bary: vec3f,
  @location(4) @interpolate(flat) corners: vec3u,
  @location(5) info: vec4f,
}

@vertex fn surfaceLit(@builtin(vertex_index) vid: u32) -> Varyings {
  var out: Varyings;
  let p = pointOf(vid);
  out.clip = TORN;
  if (p.torn) { return out; }
  let first = p.triangle * 3u;
  out.pos = p.pos;
  out.clip = frame.views[slot.view] * vec4f(p.pos, 1.0);
  out.bary = p.weights;
  out.corners = vec3u(alive[first], alive[first + 1u], alive[first + 2u]);
  for (var k = 0u; k < 3u; k++) {
    let body = out.corners[k];
    out.normal += normalOf(body) * p.weights[k];
    out.info += bodyInfo[body] * p.weights[k];
    if (surface.hasUv != 0u) { out.uv += uvs[first + k] * p.weights[k]; }
  }
  return out;
}

/// Each particle's class fills its Voronoi share of the surrounding triangles, with a one-pixel blend between shares.
fn classColor(v: Varyings, px: vec3f) -> vec3f {
  let c = array(bodyColor(MODE_SOLVER, bodyInfo[v.corners.x], BF_DYNAMIC), bodyColor(MODE_SOLVER, bodyInfo[v.corners.y], BF_DYNAMIC),
    bodyColor(MODE_SOLVER, bodyInfo[v.corners.z], BF_DYNAMIC));
  let top = max(v.bary.x, max(v.bary.y, v.bary.z));
  let w = saturate(1.0 - (top - v.bary) / max(px, vec3f(1e-4)));
  return (c[0] * w.x + c[1] * w.y + c[2] * w.z) / (w.x + w.y + w.z);
}

@fragment fn lit(v: Varyings) -> @location(0) vec4f {
  let baryPx = fwidth(v.bary);
  let uvPx = max(length(dpdx(v.uv)), length(dpdy(v.uv)));
  let depth = viewDepth(v.clip.z);
  let depthSlope = fwidth(depth);
  let geometric = cross(dpdx(v.pos), dpdy(v.pos));

  let m = materials[surface.material];
  let toEye = frame.eye.xyz - v.pos;
  // Smooth normals turn to whichever side is seen; the geometric normal decides which side that is.
  var n = normalize(v.normal + vec3f(0.0, 1e-9, 0.0));
  let seen = select(-geometric, geometric, dot(geometric, toEye) >= 0.0);
  if (dot(n, seen) < 0.0) { n = -n; }
  // At a silhouette the smooth normal may already have turned away from the eye that still sees the surface.
  let v_ = normalize(toEye);
  n = normalize(n + v_ * max(0.04 - dot(n, v_), 0.0));

  var s: Surface;
  s.pos = v.pos;
  s.n = n;
  s.albedo = m.color;
  s.roughness = m.roughness;
  s.metalness = select(0.0, m.metalness, frame.colorMode == MODE_MATERIAL);
  s.emissive = select(0.0, m.emissive, frame.colorMode == MODE_MATERIAL);
  s.thin = select(0.0, m.sheer, surface.doubleSided != 0u);
  s.jelly = 1.0 - f32(surface.doubleSided);
  if (frame.colorMode == MODE_SOLVER) { s.albedo = classColor(v, baryPx); }
  else if (frame.colorMode != MODE_MATERIAL) { s.albedo = rampColor(frame.colorMode, rampPosition(frame.colorMode, v.info)); }
  else if (surface.hasUv != 0u && m.pattern != 0u) { clothPattern(&s, m.pattern, v.uv, uvPx); }
  var f = Fabric(vec3f(0.0), vec3f(0.0), vec2f(0.0), n, 1.0);
  if (surface.doubleSided != 0u && surface.hasUv != 0u && surface.size.x > 0.0) {
    f = fabricAt(n, v.pos, v.uv * surface.size, surface.size, s.roughness);
    if (frame.colorMode == MODE_MATERIAL) { s.albedo *= f.shade; }
    // The gloss of threads is not that of a smooth sheet, see sheen().
    s.roughness = mix(s.roughness, 1.0, 0.85);
  }
  var vis = visibilityAround(v.clip.xy, depth, depthSlope, n);
  // Where the light only grazes a triangle, or falls on its back, it shades itself, in facets that the smooth normals do not have. Those already
  // darken there. Cloth turns away from the light sooner than its smooth normals say where it folds.
  let across = dot(n, frame.sun.xyz);
  let facet = dot(seen, frame.sun.xyz) / max(length(seen), 1e-20);
  let grazing = min(abs(across), select(facet, max(facet * sign(across), 0.0) + 0.5 * abs(across), surface.doubleSided != 0u));
  vis.key = mix(1.0, vis.key, smoothstep(0.0, mix(0.2, 0.4, s.jelly), grazing) * (1.0 - vis.doubt));
  s.n = f.n;
  var color = shade(s, vis) + sheen(f, s, m.roughness, vis, v_);
  // Woven fuzz scatters a little light at grazing angles.
  let rim = pow(1.0 - saturate(abs(dot(n, v_))), 4.0);
  color += s.albedo * ambientFrom(n) * rim * 0.35 * f32(surface.doubleSided) * vis.open;
  return vec4f(toPicture(haze(color, v.pos)), 1.0);
}

/// Patterns in texture space: checks and bands for woven cloth, and noise for the rest. UVs run 0..1 over the sheet.
fn clothPattern(s: ptr<function, Surface>, pattern: u32, uv: vec2f, px: f32) {
  switch pattern {
    case 4u: {
      let a = squareWave(uv.x * 10.0, px * 10.0) * 0.5 + 0.5;
      let b = squareWave(uv.y * 10.0, px * 10.0) * 0.5 + 0.5;
      // Gingham: the two thread directions multiply.
      let paper = vec3f(0.9, 0.87, 0.8);
      (*s).albedo = mix(paper, (*s).albedo, 0.12 + 0.42 * (a + b));
    }
    case 5u: { (*s).albedo = mix((*s).albedo, vec3f(0.88, 0.85, 0.78), 0.5 + 0.5 * squareWave(uv.x * 12.0, px * 12.0)); }
    default: { (*s).albedo *= 1.0 + 0.4 * noise(vec3f(uv * 40.0, 0.0), px * 40.0, 3); }
  }
}
