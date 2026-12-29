// What makes a thin surface look woven: two families of threads that pass over and under each other, their gloss, and a hem along the outer rim.
// Everything is given in metres on the cloth at rest, and fades to its mean before it is finer than two pixels.

struct Fabric {
  along: vec3f,            // the threads that run along u and v, as they lie on the surface
  across: vec3f,
  over: vec2f,             // how much of either family is seen here
  n: vec3f,                // normal with the relief of the threads
  shade: f32,              // darker in the gaps, in the hem, and from thread to thread
}

/// Fine for silk, coarse for canvas. Coarser than in life, as everything on a plate is drawn a little too large.
fn pitchOf(roughness: f32) -> f32 { return mix(0.002, 0.0075, saturate(roughness)); }

/// Width of the hem and of its seam, metres.
const HEM: f32 = 0.016;
const SEAM: f32 = 0.003;

fn fabricAt(n: vec3f, pos: vec3f, at: vec2f, size: vec2f, roughness: f32) -> Fabric {
  let dx = dpdx(pos);
  let dy = dpdy(pos);
  let ax = dpdx(at);
  let ay = dpdy(at);
  let turn = select(-1.0, 1.0, ax.x * ay.y - ax.y * ay.x >= 0.0);
  let du = (dx * ay.y - dy * ax.y) * turn;
  let dv = (dy * ax.x - dx * ay.x) * turn;
  let along = du - n * dot(du, n);
  let across = dv - n * dot(dv, n);
  let t = along / max(length(along), 1e-12);
  let b = across / max(length(across), 1e-12);

  let pitch = pitchOf(roughness);
  let q = at / pitch;
  let px = vec2f(length(vec2f(ax.x, ay.x)), length(vec2f(ax.y, ay.y)));      // metres of cloth per pixel, along u and along v
  let w = px / pitch;
  let keep = 1.0 - smoothstep(0.22, 0.5, max(w.x, w.y));
  // The thread along u lies on top where this is above zero: plain weave.
  let turns = sin(PI * q);
  let top = turns.x * turns.y;
  let over = saturate(0.5 + 2.2 * top * keep);
  // Across its own axis a thread is round. |cos| is the distance to the gaps on either side.
  let gap = mix(abs(turns.x), abs(turns.y), over);
  let lean = mix(cos(PI * q.x) * sign(turns.x), cos(PI * q.y) * sign(turns.y), over);
  let relief = 0.42 * keep * lean * abs(lean);
  let bent = normalize(n + mix(t, b, over) * relief * saturate(roughness + 0.25));

  // No two threads took up the same amount of dye, and none does so evenly along its length.
  let streaks = noise(vec3f(q.x * 0.37, q.y * 0.012, 3.0), max(w.x * 0.37, w.y * 0.012), 3) + noise(vec3f(q.x * 0.012, q.y * 0.37, 9.0), max(w.y * 0.37, w.x * 0.012), 3);
  var shade = 1.0 + 0.16 * roughness * streaks;
  shade *= mix(1.0, 0.62 + 0.5 * sqrt(gap), keep * (0.35 + 0.65 * roughness));

  // Turned over and sewn down.
  let rim = min(at, size - at);
  let depth = min((HEM - rim) / px, vec2f(HEM) / px);
  let hem = saturate(max(depth.x, depth.y) + 0.5) * min(1.0, HEM / max(px.x, px.y));
  let seam = max(saturate((0.5 * SEAM - abs(rim.x - HEM)) / px.x + 0.5) * min(1.0, SEAM / px.x) * step(HEM, rim.y + SEAM),
    saturate((0.5 * SEAM - abs(rim.y - HEM)) / px.y + 0.5) * min(1.0, SEAM / px.y) * step(HEM, rim.x + SEAM));
  shade *= (1.0 - 0.16 * hem) * (1.0 - 0.35 * seam);
  return Fabric(t, b, vec2f(over, 1.0 - over), bent, shade);
}

/// Light glancing off the threads. A thread shines wherever it runs square to the direction half way between eye and light (Kajiya and Kay 1989), so
/// the gloss runs across the folds of silk and is all but gone on canvas.
fn sheen(f: Fabric, s: Surface, roughness: f32, vis: Light, toEye: vec3f) -> vec3f {
  let gloss = (1.0 - roughness) * (1.0 - roughness);
  if (dot(f.over, vec2f(1.0)) == 0.0 || gloss < 1e-3) { return vec3f(0.0); }
  let l = frame.sun.xyz;
  let h = normalize(l + toEye);
  let exponent = mix(6.0, 45.0, gloss);
  let c = vec2f(dot(f.along, h), dot(f.across, h));
  let lobe = pow(max(vec2f(1.0) - c * c, vec2f(0.0)), vec2f(exponent));
  // Satin: the threads along v lie on top most of the time.
  let family = f.over * vec2f(0.55, 1.0);
  let facing = saturate(dot(s.n, l) * 1.2) * saturate(0.3 + dot(s.n, h));
  let tint = mix(vec3f(1.0), s.albedo / max(max(s.albedo.r, max(s.albedo.g, s.albedo.b)), 1e-3), 0.6);
  return frame.sunColor.rgb * tint * (vis.key * facing * gloss * 0.7 * dot(lobe, family));
}
