// Mergeable summary of a set of colliders: bounds of the centres, their mean and spread, and the typical size.

/// Coordinates of an empty box: lo = +FAR, hi = -FAR. Large enough to lose every overlap test, small enough to survive arithmetic.
const FAR: f32 = 1e18;

struct Stats {
  lo: vec3f,
  count: f32,
  hi: vec3f,
  logSize: f32,            // mean of log2(largest extent)
  mean: vec3f,
  _p0: f32,
  m2: vec3f,               // sum of squared deviations from the mean
  _p1: f32,
}

fn emptyStats() -> Stats {
  return Stats(vec3f(FAR), 0.0, vec3f(-FAR), 0.0, vec3f(0.0), 0.0, vec3f(0.0), 0.0);
}

/// Merging means and deviations (Chan et al.) rather than raw sums of squares keeps the spread accurate far from the origin.
fn mergeStats(a: Stats, b: Stats) -> Stats {
  if (a.count == 0.0) { return b; }
  if (b.count == 0.0) { return a; }
  let n = a.count + b.count;
  let d = b.mean - a.mean;
  let w = b.count / n;
  return Stats(min(a.lo, b.lo), n, max(a.hi, b.hi), mix(a.logSize, b.logSize, w), a.mean + d * w, 0.0, a.m2 + b.m2 + d * d * (a.count * w), 0.0);
}

/// Region that the Morton grid resolves well, written by bvh_bounds.wgsl.
struct Region {
  center: vec3f,
  logSize: f32,
  half: vec3f,
  _p0: f32,
}
