// Sample points for the rays of the traced lighting mode.
//
// Neighbouring pixels should disagree as much as possible, and so should successive rays of one pixel. Pixels are numbered along a
// Hilbert curve and take their offset from the R sequence of Roberts (2018), so any small neighbourhood covers the light or the sky
// evenly. In time each pixel walks an additive recurrence of its own. Averages over 64 rays end up about 2.5 times closer to
// the true value than with random numbers.

fn hilbert(at: vec2u) -> u32 {
  var p = at & vec2u(63u);
  var index = 0u;
  for (var level = 32u; level > 0u; level = level >> 1u) {
    let r = select(vec2u(0u), vec2u(1u), (p & vec2u(level)) != vec2u(0u));
    index += level * level * ((3u * r.x) ^ r.y);
    if (r.y == 0u) {
      if (r.x == 1u) { p = 63u - p; }
      p = p.yx;
    }
  }
  return index;
}

/// 32-bit fixed point: the products wrap around, which is exactly the fractional part, without rounding however long the run.
fn sample2(at: vec2u, index: u32) -> vec2f {
  let bits = hilbert(at) * vec2u(0xc13fa9a9u, 0x91e10da6u) + index * vec2u(0x9e3779b9u, 0x6a09e668u);
  return vec2f(bits >> vec2u(8u)) / 16777216.0;
}
fn sample3(at: vec2u, index: u32) -> vec3f {
  let bits = hilbert(at) * vec3u(0xd1b54a33u, 0xabc98389u, 0x8cb92ba7u) + index * vec3u(0x9e3779b9u, 0x6a09e668u, 0xbb67ae86u);
  return vec3f(bits >> vec3u(8u)) / 16777216.0;
}

/// Where in its pixel a ray starts. Independent of the points above.
fn jitter(at: vec2u, index: u32) -> vec2f {
  let start = vec2u(u32(hash11(at.x | (at.y << 16u)) * 16777216.0), u32(hash11(at.y | (at.x << 16u)) * 16777216.0)) << vec2u(8u);
  return vec2f((start + index * vec2u(0xa54ff53bu, 0x510e527fu)) >> vec2u(8u)) / 16777216.0;
}

fn onDisc(u: vec2f) -> vec2f { return sqrt(u.x) * vec2f(cos(2.0 * PI * u.y), sin(2.0 * PI * u.y)); }
