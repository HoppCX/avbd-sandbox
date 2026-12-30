// One large key light, a soft hemispheric studio around it, and light bounced up from the ground.

@group(2) @binding(0) var visibility: texture_2d<f32>;   // r = key light, g = ambient occlusion, b = view depth, a = packed normal or 0
@group(2) @binding(1) var bounced: texture_2d<f32>;     // light sent by what is near, see visibility.wgsl

struct Surface {
  pos: vec3f,
  n: vec3f,
  albedo: vec3f,
  roughness: f32,
  metalness: f32,
  emissive: f32,
  thin: f32,      // 0 solid .. 1 lets all light through from behind (cloth)
  jelly: f32,     // 0 solid .. 1 light wanders through the body and comes out all over
}

/// What reaches a point: shares of the key light and of the sky, and the light its neighbours send.
/// `doubt` is above zero where none of the pixels around belongs to the same surface.
struct Light { key: f32, open: f32, near: vec3f, doubt: f32 }

/// How badly an entry of the visibility texture fits a fragment. Up to one, it is taken for the same surface.
fn misfit(entry: vec4f, depth: f32, slack: f32, n: vec3f) -> f32 {
  let apart = abs(entry.b - depth) / slack;
  if (entry.a == 0.0) { return apart; }
  return apart + 4.0 * (1.0 - dot(n, normalOfCode(entry.a)));
}

/// The visibility texture is computed once per pixel, from one depth sample. A fragment on a silhouette or in a crack may belong to
/// another surface than that sample, so take the neighbour whose depth and normal agree best.
fn visibilityAt(pixel: vec2f, depth: f32, slope: f32, n: vec3f) -> Light {
  let at = vec2i(pixel);
  let top = vec2i(frame.viewport.xy) - 1;
  let slack = slope + 0.004 * depth;
  var best = textureLoad(visibility, at, 0);
  var from_ = at;
  var error = misfit(best, depth, slack, n);
  if (error > 1.0) {
    // The four next to it, then the four behind those.
    for (var i = 0; i < 8 && (i < 4 || error > 1.0); i++) {
      let k = i & 3;
      let o = vec2i(select(0, 1 - k, k == 0 || k == 2), select(0, 2 - k, k == 1 || k == 3)) * (1 + i / 4);
      let there = clamp(at + o, vec2i(0), top);
      let v = textureLoad(visibility, there, 0);
      let e = misfit(v, depth, slack, n);
      if (e < error) { error = e; best = v; from_ = there; }
    }
  }
  if ((frame.flags & FF_BOUNCE) == 0u) { return Light(best.r, best.g, vec3f(0.0), saturate(error - 1.0)); }
  let root = textureLoad(bounced, from_, 0).rgb * 2.0 - 1.0;
  return Light(best.r, best.g, root * abs(root), saturate(error - 1.0));
}

/// The same for cloth, whose folds hide each other everywhere: the average over the pixels around that fit, so that light and shade do not change
/// in steps along a fold.
fn visibilityAround(pixel: vec2f, depth: f32, slope: f32, n: vec3f) -> Light {
  let at = vec2i(pixel);
  let top = vec2i(frame.viewport.xy) - 1;
  let slack = slope + 0.004 * depth;
  var sum = vec2f(0.0);
  var near = vec3f(0.0);
  var total = 0.0;
  for (var i = 0; i < 9; i++) {
    let o = vec2i(i % 3, i / 3) - 1;
    let there = clamp(at + o, vec2i(0), top);
    let v = textureLoad(visibility, there, 0);
    let off = misfit(v, depth, slack * f32(1 + abs(o.x) + abs(o.y)), n);
    let w = f32((2 - abs(o.x)) * (2 - abs(o.y))) * saturate(2.0 - off);
    sum += v.rg * w;
    near += (textureLoad(bounced, there, 0).rgb * 2.0 - 1.0) * w;
    total += w;
  }
  if (total < 0.5) { return Light(1.0, 1.0, vec3f(0.0), 1.0); }
  near = select(vec3f(0.0), near / total, (frame.flags & FF_BOUNCE) != 0u);
  return Light(sum.x / total, sum.y / total, near * abs(near), 0.0);
}

/// Backdrop: constant below the horizon, so the ground can fade into it without a seam.
fn voidAt(dir: vec3f) -> vec3f {
  let t = smoothstep(0.0, 0.9, dir.y);
  return mix(frame.voidLow.rgb, frame.voidHigh.rgb, t);
}

/// Aerial perspective: far things dissolve into the paper.
fn haze(color: vec3f, pos: vec3f) -> vec3f {
  let ray = pos - frame.eye.xyz;
  let d = length(ray);
  let t = saturate((d - frame.pool.z) / (frame.pool.w - frame.pool.z));
  return mix(color, voidAt(ray / d), t * t * (3.0 - 2.0 * t));
}

fn ambientFrom(n: vec3f) -> vec3f {
  let up = n.y;
  let below = mix(frame.side.rgb, frame.bounce.rgb, saturate(-up));
  let toCounter = 0.5 + 0.5 * dot(n, normalize(vec3f(-frame.sun.x, 0.15, -frame.sun.z)));
  return mix(below, frame.sky.rgb, smoothstep(-0.35, 1.0, up)) + frame.sky.rgb * (frame.side.w * toCounter * toCounter * toCounter);
}

/// Two tall, narrow lamps on the floor behind the scene, one on either side: they draw a line of light along whatever is round and polished.
fn strips(r: vec3f, roughness: f32) -> f32 {
  let flat = max(length(r.xz), 1e-4);
  let back = normalize(-frame.sun.xz);
  let across = vec2f(-back.y, back.x);
  let shine = (1.0 - roughness) * (1.0 - roughness);
  let edge = vec2f(0.982 - 0.6 * roughness, 0.997 - 0.1 * roughness);
  let lamps = smoothstep(edge.x, edge.y, dot(r.xz / flat, normalize(back + 0.75 * across)))
    + 0.7 * smoothstep(edge.x, edge.y, dot(r.xz / flat, normalize(back * 0.35 - across)));
  let tall = smoothstep(-0.12 - 0.3 * roughness, 0.06, r.y) * (1.0 - smoothstep(0.62 - 0.3 * roughness, 0.8, r.y));
  return lamps * tall * flat * shine;
}

/// What a glossy surface sees: the ambient studio with a dark band along the horizon, which gives polished things their contours, a long
/// overhead softbox opposite the key, and the strip lights, all blurred by roughness.
fn studio(r: vec3f, roughness: f32) -> vec3f {
  let across = normalize(vec3f(-frame.sun.x, 0.9, -frame.sun.z));
  let spread = mix(0.05, 0.9, roughness);
  let box = smoothstep(0.78 - spread, 0.86 + 0.5 * spread, dot(r, across)) * (1.0 - 0.6 * roughness);
  let shine = (1.0 - roughness) * (1.0 - roughness);
  let away = (r.y + 0.04) / (0.09 + 0.5 * roughness);
  let band = 1.0 - 0.6 * shine * exp(-away * away);
  return ambientFrom(r) * band + frame.sky.rgb * (box * 1.6 + strips(r, roughness) * frame.heart.w);
}

/// Split-sum environment BRDF, analytic fit by Karis (2014).
fn environmentBrdf(f0: vec3f, roughness: f32, nv: f32) -> vec3f {
  let r = roughness * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
  let a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  let ab = vec2f(-1.04, 1.04) * a + r.zw;
  return f0 * ab.x + ab.y;
}

/// Stands in for the light between nearby surfaces where it has not been gathered: brightens and tints occluded areas. Jimenez et al. (2016).
fn multiBounce(ao: f32, albedo: vec3f) -> vec3f {
  if ((frame.flags & FF_BOUNCE) != 0u) { return vec3f(ao); }
  let a = 2.0404 * albedo - 0.3324;
  let b = -4.7951 * albedo + 0.6417;
  let c = 2.7552 * albedo + 0.6903;
  return max(vec3f(ao), ((ao * a + b) * ao + c) * ao);
}

fn shade(s: Surface, vis: Light) -> vec3f {
  let v = normalize(frame.eye.xyz - s.pos);
  let l = frame.sun.xyz;
  let nv = max(abs(dot(s.n, v)), 1e-3);
  let nl = dot(s.n, l);
  let lit = saturate(nl);
  let f0 = mix(vec3f(0.04), s.albedo, s.metalness);
  let diffuse = s.albedo * (1.0 - s.metalness);

  // The key is an area light: widening the lobe by its size stands in for integrating over it.
  let a = clamp(s.roughness * s.roughness + frame.sun.w * 0.5, 0.004, 1.0);
  let h = normalize(l + v);
  let nh = saturate(dot(s.n, h));
  let a2 = a * a;
  let d = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  let g = 0.5 / mix(2.0 * lit * nv, lit + nv, a);
  // Rough pigment has no mirror-like sheen at grazing angles; without this limit, edge-on faces sparkle.
  let f90 = max(vec3f(1.0 - s.roughness), f0);
  let f = f0 + (f90 - f0) * pow(1.0 - saturate(dot(v, h)), 5.0);
  // sunColor is the radiance of a white matte surface, so irradiance is pi times that.
  let key = frame.sunColor.rgb * (vis.key * mix(1.0, vis.open, 0.25));
  // What passes through does not come back, but something light behind it shows. Up to DEFAULT_SHEER (render-data.ts) pigments are meant as seen.
  let kept = 0.5 + 0.5 * min(1.0, (1.0 - s.thin) / 0.58);
  var color = key * lit * (diffuse * kept + min(d * g * f * PI, vec3f(4.0)));

  // Light from behind has gone through the pigment instead of coming off it, which deepens the colour, and the threads scatter it a little forwards.
  // Behind a second layer `vis.key` is zero: there the shadow map tells no cloth from a wall.
  let stained = mix(vec3f(1.0), s.albedo / max(max(s.albedo.r, max(s.albedo.g, s.albedo.b)), 1e-3), 0.5);
  let glow = 0.35 * pow(saturate(-dot(v, l)), 6.0);
  color += key * s.thin * (saturate(-nl) * 0.92 + glow * saturate(0.4 - 2.0 * nl)) * diffuse * stained;

  if (s.jelly > 0.0) {
    // What entered on the lit side has crossed the body: little of it, and deeper in colour, where the body is thick, more towards its outline and
    // where the eye looks towards the light.
    let across = saturate(0.6 - 0.6 * nl) * mix(0.5, 1.3, (1.0 - nv) * (1.0 - nv)) + 0.6 * pow(saturate(dot(v, -l)), 3.0);
    color += frame.sunColor.rgb * s.jelly * across * vis.open * 0.55 * s.albedo * mix(s.albedo, vec3f(1.0), 0.25);
  }

  let ao = multiBounce(vis.open, diffuse);
  color += (mix(ambientFrom(s.n), ambientFrom(-s.n) * stained, 0.35 * s.thin) * ao + vis.near) * diffuse;
  let r = reflect(-v, s.n);
  let specAo = saturate(pow(nv + vis.open, exp2(-16.0 * s.roughness - 1.0)) - 1.0 + vis.open);
  color += studio(r, s.roughness) * environmentBrdf(f0, s.roughness, nv) * specAo;
  return color + s.albedo * s.emissive;
}
