const MODE_MATERIAL: u32 = 0u;
const MODE_SOLVER: u32 = 1u;
const MODE_LOAD: u32 = 3u;
const MODE_ERROR: u32 = 4u;
const RAMP_STOPS: u32 = 6u;

/// 0..1 position on the ramp of the current mode. color.ts repeats these formulas for the legend.
fn rampPosition(mode: u32, info: vec4f) -> f32 {
  switch mode {
    case 2u: { return 1.0 - exp(-info.x / 5.0); }
    case 3u: { return saturate((log2(1.0 + max(info.y, 0.0)) - frame.span.x) * frame.span.y); }
    default: { return saturate((log2(max(info.w, 1e-9)) * 0.30103 - frame.span.x) * frame.span.y); }
  }
}

fn rampColor(mode: u32, t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.0) * f32(RAMP_STOPS - 1u);
  let i = min(u32(x), RAMP_STOPS - 2u);
  let base = 32u + (mode - 2u) * RAMP_STOPS + i;
  // Blending square roots of linear light is close to perceptual.
  let c = mix(sqrt(palette[base].rgb), sqrt(palette[base + 1u].rgb), x - f32(i));
  return c * c;
}

fn neutralColor() -> vec3f { return palette[32u + 3u * RAMP_STOPS].rgb; }

/// Colour of a body in the non-material modes.
fn bodyColor(mode: u32, info: vec4f, flags: u32) -> vec3f {
  if ((flags & BF_DYNAMIC) == 0u) { return neutralColor(); }
  if (mode == MODE_SOLVER) {
    if (info.z < 0.0) { return neutralColor(); }
    return palette[min(u32(info.z + 0.5), 31u)].rgb;
  }
  return rampColor(mode, rampPosition(mode, info));
}
