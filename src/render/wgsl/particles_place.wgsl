// Every frame: where dust and sparks are at the moment on show, how much light reaches them, and a list of those that can be seen.
#import "render/common"
#import "render/particles"
#import "render/particles_live"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> clock: Clock;
@group(0) @binding(2) var<storage, read> motes: array<Mote>;
@group(0) @binding(3) var<storage, read_write> live: array<Live>;
@group(0) @binding(4) var<storage, read_write> draws: array<atomic<u32>, 8>;   // two sets of arguments: dust, then sparks
@group(0) @binding(5) var shadowMap: texture_depth_2d_array;
@group(0) @binding(6) var shadowCompare: sampler_comparison;

/// One lookup is enough: a puff is larger than the penumbra around it.
fn sunAt(p: vec3f, radius: f32) -> f32 {
  if ((frame.flags & FF_SHADOWS) == 0u) { return 1.0; }
  for (var c = 0u; c < CASCADES; c++) {
    let q = frame.views[VIEW_CASCADE0 + c] * vec4f(p + frame.sun.xyz * radius * 0.5, 1.0);
    if (max(abs(q.x), abs(q.y)) < 0.96 && q.z < 1.0) {
      return textureSampleCompareLevel(shadowMap, shadowCompare, vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5), c, q.z);
    }
  }
  return 1.0;
}

fn inView(p: vec3f, radius: f32) -> bool {
  for (var i = 0u; i < 5u; i++) { if (dot(frame.planes[i].xyz, p) + frame.planes[i].w < -radius) { return false; } }
  return true;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= DUST + SPARKS) { return; }
  let dust = i < DUST;
  let m = motes[select(FIRST_SPARK + i - DUST, i, dust)];
  let t = ageOf(m, clock);
  if (m.life <= 0.0 || t < 0.0 || t >= m.life) { return; }
  let left = 1.0 - t / m.life;
  let extra = unpack2x16float(m.bw);
  if (dust) {
    let r = puffRadius(m, t);
    let p = puffAt(m, t, clock.ground);
    if (!inView(p, r)) { return; }
    let depth = dot(p - frame.eye.xyz, frame.forward.xyz);
    // The same dust spread over a larger ball, thinning out in the end. What drifts past the lens must not blind it.
    let alpha = extra.y * pow(m.size / r, 0.55) * smoothstep(0.0, 0.04, t) * smoothstep(0.0, 0.7, left) * smoothstep(0.6, 2.5, depth / r);
    if (alpha < 0.004) { return; }
    let ambient = 0.55 * frame.sky.rgb + 0.45 * frame.side.rgb + 0.3 * frame.bounce.rgb;
    let lit = vec3f(unpack2x16float(m.rg), extra.x) * (ambient + frame.sunColor.rgb * 0.62 * sunAt(p, r));
    live[atomicAdd(&draws[1], 1u)] = Live(p, r, lit, alpha, vec3f(0.0), hash11(m.seed) * 61.0 + 0.35 * t);
    return;
  }
  let now = flightAt(m, t, clock.gravity, clock.ground);
  if (!inView(now.p, 0.5)) { return; }
  // A streak as long as the shutter of a camera would make it, but never through the ground.
  let tail = flightAt(m, max(t - 0.016, 0.0), clock.gravity, clock.ground).p;
  // From yellow over orange to a dull red as it cools.
  let heat = extra.y * pow(left, 0.7);
  let glow = mix(vec3f(0.9, 0.1, 0.02), vec3f(1.0, 0.62, 0.2), heat) * (0.8 + 7.0 * heat * heat);
  live[DUST + atomicAdd(&draws[5], 1u)] = Live(now.p, m.size, glow, smoothstep(0.0, 0.25, left), tail - now.p, 0.0);
}
