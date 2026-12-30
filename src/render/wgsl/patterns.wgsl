// Solid procedural surfaces, evaluated in the instance's own space so they stick to the object and continue around corners.
// Each octave of noise fades to its mean before its features shrink below two pixels.

fn hash3(p: vec3i) -> f32 {
  return hash11((u32(p.x) * 73856093u) ^ (u32(p.y) * 19349663u) ^ (u32(p.z) * 83492791u));
}

fn valueNoise(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let x0 = mix(hash3(i), hash3(i + vec3i(1, 0, 0)), w.x);
  let x1 = mix(hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(1, 1, 0)), w.x);
  let x2 = mix(hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(1, 0, 1)), w.x);
  let x3 = mix(hash3(i + vec3i(0, 1, 1)), hash3(i + vec3i(1, 1, 1)), w.x);
  return mix(mix(x0, x1, w.y), mix(x2, x3, w.y), w.z);
}

/// Centred on zero, about +-0.5. `px` is the pixel footprint in noise cells of the first octave.
fn noise(p: vec3f, px: f32, octaves: i32) -> f32 {
  var sum = 0.0;
  var amp = 0.6;
  var scale = 1.0;
  for (var i = 0; i < octaves; i++) {
    let keep = 1.0 - smoothstep(0.35, 0.8, px * scale);
    if (keep <= 0.0) { break; }
    sum += (valueNoise(p * scale + f32(i) * 17.3) - 0.5) * amp * keep;
    amp *= 0.55;
    scale *= 2.17;
  }
  return sum;
}

/// Depth 0..1 of a round air bubble that the surface has cut open: one in every third cell, somewhere inside it.
fn pore(p: vec3f, px: f32) -> f32 {
  let i = vec3i(floor(p));
  let size = hash3(i + vec3i(7, 0, 0));
  let radius = 0.06 + 0.2 * size * size;
  let keep = 1.0 - smoothstep(0.5 * radius, 1.2 * radius, px);
  if (keep <= 0.0 || hash3(i + vec3i(0, 7, 0)) > 0.34) { return 0.0; }
  let middle = radius + (1.0 - 2.0 * radius) * vec3f(hash3(i + vec3i(0, 0, 7)), hash3(i + vec3i(3, 5, 0)), hash3(i + vec3i(0, 3, 5)));
  let d = length(p - vec3f(i) - middle) / radius;
  return keep * (1.0 - smoothstep(0.5, 1.0, d));
}

/// Box-filtered square wave with period 2 and values +-1: the exact average over a pixel of width w.
fn squareWave(x: f32, w: f32) -> f32 {
  let ww = max(w, 1e-5);
  let a = (x - 0.5 * ww) * 0.5;
  let b = (x + 0.5 * ww) * 0.5;
  let ia = abs(fract(a) - 0.5);
  let ib = abs(fract(b) - 0.5);
  return clamp(2.0 * (ia - ib) / ww, -1.0, 1.0);
}

/// The normal of a surface that rises by `height` metres above the smooth one. Mikkelsen (2010): from differences between neighbouring pixels alone.
fn embossed(n: vec3f, pos: vec3f, height: f32) -> vec3f {
  let dx = dpdx(pos);
  let dy = dpdy(pos);
  let r1 = cross(dy, n);
  let r2 = cross(n, dx);
  let det = dot(dx, r1);
  let slope = sign(det) * (dpdx(height) * r1 + dpdy(height) * r2);
  // No steeper than 45 degrees, whatever the differences across an edge say.
  let steep = length(slope) / max(abs(det), 1e-20);
  return normalize(n - slope / max(abs(det), 1e-20) / max(1.0, steep));
}

/// Colours the surface and returns its relief in metres.
fn applyPattern(s: ptr<function, Surface>, pattern: u32, shape: u32, p: vec3f, dims: vec3f, seed: f32, px: f32) -> f32 {
  let least = select(min(dims.x, min(dims.y, dims.z)), dims.x, shape != MESH_BOX);
  let shift = vec3f(seed * 91.7, seed * 57.1, seed * 23.9);
  switch pattern {
    case 1u: {
      // Wood: growth rings around an axis along the longest side, sawn from a random part of the trunk.
      var g = p;
      if (shape == MESH_BOX) {
        if (dims.x >= dims.y && dims.x >= dims.z) { g = p.zxy; } else if (dims.z > dims.y) { g = p.xzy; }
      }
      let unit = clamp(least, 0.02, 0.35);
      let q = g / unit;
      let w = px / unit;
      let wobble = noise(vec3f(q.x, q.y * 0.12, q.z) * 1.1 + shift, w, 2);
      let centre = vec2f(1.6 + 2.0 * seed, 0.9 - 1.7 * seed);
      let ring = (length(q.xz + centre) + wobble * 0.9) * 3.2;
      let ringPx = w * 3.2;
      let phase = fract(ring);
      let late = smoothstep(0.25, 0.85, phase) * (1.0 - smoothstep(1.0 - clamp(1.5 * ringPx, 0.07, 0.5), 1.0, phase));
      let rings = mix(late, 0.42, smoothstep(0.25, 0.7, ringPx));
      let fibre = noise(vec3f(q.x * 16.0, q.y * 0.7, q.z * 16.0) + shift, w * 16.0, 2);
      (*s).albedo *= mix(vec3f(1.1, 1.08, 1.05), vec3f(0.78, 0.7, 0.6), rings * 0.7) * (1.0 + fibre * 0.32);
      (*s).roughness = saturate((*s).roughness + (0.5 - rings) * 0.12);
      // A step in the relief from one pixel to the next would sparkle, so its grooves are wide and soon gone.
      let groove = smoothstep(0.25, 0.65, phase) * (1.0 - smoothstep(0.65, 1.0, phase)) * (1.0 - smoothstep(0.06, 0.14, ringPx));
      return (fibre * 0.012 - groove * 0.006) * unit;
    }
    case 2u: {
      // Fired clay: cloudy body, dark iron specks, a few pale grains.
      let unit = clamp(least, 0.03, 0.4);
      let q = p / unit + shift;
      let w = px / unit;
      let cloud = noise(q * 1.7, w * 1.7, 3);
      let keep = 1.0 - smoothstep(0.35, 0.8, w * 13.0);
      let speck = valueNoise(q * 13.0);
      let dark = smoothstep(0.76, 0.9, speck) * keep;
      let pale = (1.0 - smoothstep(0.1, 0.2, speck)) * keep;
      (*s).albedo *= (1.0 + cloud * 0.42) * (1.0 - 0.45 * dark);
      (*s).albedo = mix((*s).albedo, vec3f(0.72, 0.62, 0.5), pale * 0.28);
      (*s).roughness = saturate((*s).roughness + 0.12);
      return (cloud * 0.05 - 0.012 * dark) * unit;
    }
    case 3u: {
      // Concrete: broad mottling, fine sand, small air holes.
      let unit = clamp(least, 0.05, 0.6);
      let q = p / unit + shift;
      let w = px / unit;
      let mottle = noise(q * 0.9, w * 0.9, 4);
      let sand = noise(q * 24.0, w * 24.0, 2);
      let hole = pore(q * 7.0, w * 7.0);
      (*s).albedo *= (1.0 + mottle * 0.3 + sand * 0.2) * (1.0 - 0.45 * hole);
      (*s).roughness = saturate((*s).roughness + 0.15);
      return (mottle * 0.04 + sand * 0.012 - 0.02 * hole) * unit;
    }
    case 4u: {
      var wave: f32;
      if (shape == MESH_BOX) {
        let cell = max(least / 1.5, 0.01);
        // The half-cell offset keeps every face off the cell boundaries, where rounding would make the pattern flicker.
        let q = (p + dims) / cell + 0.013;
        let w = px / cell;
        wave = squareWave(q.x, w) * squareWave(q.y, w) * squareWave(q.z, w);
      } else {
        let r = max(length(p.xz), 1e-5);
        let turn = atan2(p.z, p.x) / PI * 6.0;
        let height = select(p.y / max(dims.x, 1e-5) * 3.0, atan2(p.y, r) / PI * 6.0, shape == MESH_SPHERE);
        wave = squareWave(turn, px / r / PI * 6.0) * squareWave(height + 0.5, px / dims.x * 2.0);
      }
      (*s).albedo = mix((*s).albedo * 0.36, min((*s).albedo * 1.06 + 0.03, vec3f(1.0)), 0.5 + 0.5 * wave);
    }
    case 5u: {
      // Stripes that make rotation legible: sectors about the axis on round shapes, bands along the longest side of boxes.
      var wave: f32;
      if (shape == MESH_BOX) {
        let longest = max(dims.x, max(dims.y, dims.z));
        let along = select(select(p.z, p.y, dims.y >= longest), p.x, dims.x >= longest);
        let cell = longest / 2.5;
        wave = squareWave(along / cell + 0.5, px / cell);
      } else {
        let r = max(length(p.xz), 1e-5);
        wave = squareWave(atan2(p.z, p.x) / PI * 3.0, px / r / PI * 3.0);
      }
      // Tone on tone: two shades of one colour, and the darker one a little rougher.
      let on = 0.5 + 0.5 * wave;
      (*s).albedo *= mix(0.42, 1.0, on);
      (*s).roughness = saturate((*s).roughness + 0.14 * (1.0 - on));
    }
    default: {}
  }
  return 0.0;
}
