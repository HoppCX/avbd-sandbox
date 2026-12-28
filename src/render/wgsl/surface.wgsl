// Cloth and soft-body skins, pulled straight from the buffers that skin.wgsl prepared.
#import "render/common"

struct SurfaceDraw { material: u32, doubleSided: u32, hasUv: u32, firstTriangle: u32 }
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

const TORN: vec4f = vec4f(0.0, 0.0, -1.0, 1.0);   // behind the clip volume

@vertex fn surfaceDepth(@builtin(vertex_index) vid: u32) -> @builtin(position) @invariant vec4f {
  let body = alive[vid];
  if (body == NONE) { return TORN; }
  return frame.views[slot.view] * vec4f(positions[body].xyz, 1.0);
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
  let body = alive[vid];
  out.clip = TORN;
  if (body == NONE) { return out; }
  let first = vid - vid % 3u;
  out.pos = positions[body].xyz;
  out.clip = frame.views[slot.view] * vec4f(out.pos, 1.0);
  let n = vec3f(normals[body].xyz);
  out.normal = n / max(length(n), 1.0);
  if (surface.hasUv != 0u) { out.uv = uvs[vid]; }
  out.bary = vec3f(f32(vid % 3u == 0u), f32(vid % 3u == 1u), f32(vid % 3u == 2u));
  out.corners = vec3u(alive[first], alive[first + 1u], alive[first + 2u]);
  out.info = bodyInfo[body];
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

  var s: Surface;
  s.pos = v.pos;
  s.n = n;
  s.albedo = m.color;
  s.roughness = m.roughness;
  s.metalness = select(0.0, m.metalness, frame.colorMode == MODE_MATERIAL);
  s.emissive = select(0.0, m.emissive, frame.colorMode == MODE_MATERIAL);
  s.thin = f32(surface.doubleSided);
  s.jelly = 1.0 - s.thin;
  if (frame.colorMode == MODE_SOLVER) { s.albedo = classColor(v, baryPx); }
  else if (frame.colorMode != MODE_MATERIAL) { s.albedo = rampColor(frame.colorMode, rampPosition(frame.colorMode, v.info)); }
  else if (surface.hasUv != 0u && m.pattern != 0u) { clothPattern(&s, m.pattern, v.uv, uvPx); }
  var vis = visibilityAt(v.clip.xy, depth, depthSlope, n);
  // Where the light only grazes, flat triangles shade themselves in facets that the smooth normals do not have, and those already darken there.
  vis.key = mix(1.0, vis.key, smoothstep(0.0, 0.2, abs(dot(n, frame.sun.xyz))) * (1.0 - vis.doubt));
  var color = shade(s, vis);
  // Woven fuzz scatters a little light at grazing angles.
  let rim = pow(1.0 - saturate(abs(dot(n, normalize(toEye)))), 4.0);
  color += s.albedo * ambientFrom(n) * rim * 0.35 * s.thin * vis.open;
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
