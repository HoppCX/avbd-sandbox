// Block LDL^T for the symmetric positive definite 6x6 systems of Eq. 4, no pivoting (Sec. 3.5).

/// Lower triangle and inverse pivots of a 3x3 LDL^T.
struct Ldl3 { l: vec3f, inv: vec3f }   // l = (l10, l20, l21)

/// `floors` are the smallest pivots allowed. A pivot is what remains after subtracting almost equal numbers when a stiff row
/// dominates a light body, and f32 can round it to zero or below; the floor turns that into a short step instead of a blow-up.
fn ldl3(a: mat3x3f, floors: vec3f) -> Ldl3 {
  let d0 = max(a[0][0], floors.x);
  let l10 = a[0][1] / d0;
  let l20 = a[0][2] / d0;
  let d1 = max(a[1][1] - l10 * a[0][1], floors.y);
  let m21 = a[1][2] - l20 * a[0][1];
  let l21 = m21 / d1;
  let d2 = max(a[2][2] - l20 * a[0][2] - l21 * m21, floors.z);
  return Ldl3(vec3f(l10, l20, l21), 1.0 / vec3f(d0, d1, d2));
}

fn ldl3Solve(f: Ldl3, b: vec3f) -> vec3f {
  let y1 = b.y - f.l.x * b.x;
  let y2 = b.z - f.l.y * b.x - f.l.z * y1;
  let z = vec3f(b.x, y1, y2) * f.inv;
  let x1 = z.y - f.l.z * z.z;
  return vec3f(z.x - f.l.x * x1 - f.l.y * z.z, x1, z.z);
}

const PIVOT_FLOOR: f32 = 1e-6;
fn diagonalOf(a: mat3x3f) -> vec3f { return vec3f(a[0][0], a[1][1], a[2][2]); }

fn solve3(a: mat3x3f, b: vec3f) -> vec3f { return ldl3Solve(ldl3(a, PIVOT_FLOOR * diagonalOf(a)), b); }

struct Step6 {
  linear: vec3f,
  angular: vec3f,
  follow: mat3x3f,         // if the turn has to change by d after all, the best translation changes by -follow * d
}

/// Solves [ll al^T; al aa] [linear; angular] = [fl; fa]. `al` maps a translation to a torque.
fn solve6(ll: mat3x3f, al: mat3x3f, aa: mat3x3f, fl: vec3f, fa: vec3f) -> Step6 {
  let top = ldl3(ll, PIVOT_FLOOR * diagonalOf(ll));
  // w = al ll^-1, one row of al at a time.
  let la = transpose(al);
  let w = mat3x3f(ldl3Solve(top, la[0]), ldl3Solve(top, la[1]), ldl3Solve(top, la[2]));
  let s = aa - transpose(w) * la;
  let angular = ldl3Solve(ldl3(s, PIVOT_FLOOR * diagonalOf(aa)), fa - fl * w);
  return Step6(ldl3Solve(top, fl) - w * angular, angular, w);
}
