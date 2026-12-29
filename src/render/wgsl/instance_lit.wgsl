#import "render/instance"
#import "render/lighting"
#import "render/patterns"

struct Varyings {
  @builtin(position) @invariant clip: vec4f,
  @location(0) local: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) index: u32,
}

fn varyings(index: u32, inst: Inst, l: Local) -> Varyings {
  return Varyings(project(inst, l.p), l.p, l.n, index);
}

@vertex fn boxLit(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Varyings {
  let index = instanceOf(iid);
  let inst = insts[index];
  return varyings(index, inst, boxLocal(vid, inst, frame.viewers[slot.view]));
}

@vertex fn meshLit(@location(0) v: vec4f, @builtin(instance_index) iid: u32) -> Varyings {
  let index = instanceOf(iid);
  let inst = insts[index];
  return varyings(index, inst, meshLocal(v, inst));
}

struct Bevel { n: vec3f, edge: f32 }

/// Normal of a box or cylinder with rounded edges, from the position alone. `q` is how far the point lies inside each pair of
/// faces, measured from the start of the rounding. When the bevel is thinner than a pixel it can no longer be sampled, so it
/// is blended out by the share of the pixel it covers.
fn bevel(face: vec3f, p: vec3f, extents: vec3f, radius: f32, px: f32) -> Bevel {
  let q = max(abs(p) - (extents - radius), vec3f(0.0)) / radius;
  let n = normalize(q * sign(p) + face * 1e-3);
  let shown = saturate(radius / max(px, 1e-6) * 0.7);
  // Largest component away from the face: 0 on the flat, 1 at the edge line.
  let away = q * (1.0 - abs(face));
  let edge = max(away.x, max(away.y, away.z));
  return Bevel(normalize(mix(face, n, shown)), edge * edge * shown);
}

@fragment fn lit(v: Varyings) -> @location(0) vec4f {
  let inst = insts[v.index];
  let px = max(length(dpdx(v.local)), length(dpdy(v.local)));
  let depthSlope = fwidth(viewDepth(v.clip.z));
  let shape = inst.surf & 255u;
  let dims = inst.dims.xyz;
  // At a silhouette the pixel centre can lie outside the triangle. On an edge-on face, extrapolating to it lands metres away.
  var local = v.local;
  if (shape == MESH_BOX) { local = clamp(local, -dims, dims); }

  var n = v.normal;
  var edge = 0.0;
  switch shape {
    case MESH_BOX: {
      let least = min(dims.x, min(dims.y, dims.z));
      let b = bevel(v.normal, local, dims, clamp(0.09 * least, 0.0008, 0.06), px);
      n = b.n; edge = b.edge;
    }
    case MESH_SPHERE: { n = normalize(local); }
    case MESH_CAPSULE: { n = normalize(local - vec3f(0.0, clamp(local.y, -dims.y, dims.y), 0.0)); }
    case MESH_CYLINDER: {
      // Same rounding in the (radius, height) plane.
      let rho = max(length(local.xz), 1e-6);
      let radial = local.xz / rho;
      let cap = abs(v.normal.y) > 0.5;
      let face = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, sign(v.normal.y), 0.0), cap);
      let b = bevel(face, vec3f(rho, local.y, 0.0), vec3f(dims.xy, 1.0), clamp(0.07 * min(dims.x, dims.y), 0.0008, 0.05), px);
      n = vec3f(radial.x * b.n.x, b.n.y, radial.y * b.n.x); edge = b.edge;
    }
    case MESH_TORUS: { n = normalize(local - vec3f(local.x, 0.0, local.z) / max(length(local.xz), 1e-6) * dims.x); }
    default: { n = normalize(v.normal); }
  }

  return finished(inst, shape, dims, local, n, edge, px, v.clip, depthSlope);
}

/// Colour of a point at `local` on an instance, with normal `n` there; `edge` 0..1 is how far it lies on a rounded edge. `shape` and `dims` are for the patterns.
fn finished(inst: Inst, shape: u32, dims: vec3f, local: vec3f, n: vec3f, edge: f32, px: f32, clip: vec4f, depthSlope: f32) -> vec4f {
  let depth = viewDepth(clip.z);
  let world = inst.p + qrot(inst.q, local);
  var s: Surface;
  let be = unpack2x16float(inst.be);
  s.albedo = vec3f(unpack2x16float(inst.rg), be.x);
  s.emissive = be.y;
  s.roughness = f32(inst.surf >> 24u) / 255.0;
  s.metalness = f32((inst.surf >> 16u) & 255u) / 255.0;
  s.thin = 0.0;
  s.jelly = 0.0;
  let pattern = (inst.surf >> 8u) & 255u;
  var relief = 0.0;
  if (pattern != 0u && pattern < THIN) { relief = applyPattern(&s, pattern, shape, local, dims, inst.dims.w, px); }
  // Edges catch a little more light than a flat face: handling wears pigment thin there.
  s.albedo = mix(s.albedo, min(s.albedo * 1.35 + 0.035, vec3f(1.0)), edge * 0.55);
  s.pos = world;
  let smooth_ = qrot(inst.q, n);
  let vis = visibilityAt(clip.xy, depth, depthSlope, smooth_);
  s.n = embossed(smooth_, world, relief);
  var color = haze(shade(s, vis), world);
  // A wire thinner than a pixel is drawn one pixel wide, and as much fainter against the sheet as it is too wide.
  if (pattern >= THIN) { color = mix(frame.voidLow.rgb, color, f32(pattern - THIN) / 127.0); }
  return vec4f(toPicture(color), 1.0);
}
