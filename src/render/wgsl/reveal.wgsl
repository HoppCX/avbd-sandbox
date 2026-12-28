// The arrival of a scene, see reveal.ts. A piece grows out of nothing while it comes down to its place, slows down as a hand would, and turns
// the last few degrees into line. Everything that draws takes its positions from here, so shadows and occlusion follow by themselves.

struct Arrival {
  size: f32,       // 0 not there yet .. 1
  lift: f32,       // metres above its place
  turn: f32,       // radians about the vertical
}

fn revealing() -> bool { return frame.clock.x < 1e8; }

/// `p`: where the piece belongs. `seed`: 0..1, keeps neighbours from moving as one block; 0.5 for points of one continuous surface.
fn arrivalAt(p: vec3f, seed: f32) -> Arrival {
  let along = max(p.y - frame.wave.y, 0.0) + 0.4 * length(p.xz - frame.wave.xz);
  let start = frame.clock.y * saturate(along * frame.wave.w * 0.86 + 0.14 * seed);
  let t = saturate((frame.clock.x - start) * frame.clock.z);
  let left = 1.0 - t;
  return Arrival(smoothstep(0.0, 0.5, t), left * left * left * frame.clock.w, left * left * (seed - 0.5) * 0.9);
}

fn liftedBy(p: vec3f, a: Arrival) -> vec3f { return vec3f(p.x, p.y + a.lift, p.z); }
