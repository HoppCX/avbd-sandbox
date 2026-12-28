/// All components finite and below 1e9 in magnitude. Works on the bits, because WGSL lets compilers assume that NaN and infinity do not
/// occur, and those for Metal do: they fold ordinary comparisons away.
fn sane(v: vec3f) -> bool {
  return all((bitcast<vec3u>(v) & vec3u(0x7fffffffu)) < vec3u(0x4e6e6b28u));
}
fn qmul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}
fn qconj(q: vec4f) -> vec4f { return vec4f(-q.xyz, q.w); }
fn qrot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn qrotInv(q: vec4f, v: vec3f) -> vec3f { return qrot(qconj(q), v); }
/// Columns are the rotated basis vectors.
fn qmat(q: vec4f) -> mat3x3f {
  let x2 = q.x + q.x; let y2 = q.y + q.y; let z2 = q.z + q.z;
  let xx = q.x * x2; let xy = q.x * y2; let xz = q.x * z2;
  let yy = q.y * y2; let yz = q.y * z2; let zz = q.z * z2;
  let wx = q.w * x2; let wy = q.w * y2; let wz = q.w * z2;
  return mat3x3f(
    vec3f(1.0 - (yy + zz), xy + wz, xz - wy),
    vec3f(xy - wz, 1.0 - (xx + zz), yz + wx),
    vec3f(xz + wy, yz - wx, 1.0 - (xx + yy)));
}
/// Eq. 20, angular part: the rotation vector taking b to a, small-angle form, shortest arc.
fn qdiff(a: vec4f, b: vec4f) -> vec3f {
  let d = qmul(a, qconj(b));
  return select(2.0, -2.0, d.w < 0.0) * d.xyz;
}
/// Eq. 21, angular part.
fn qadd(q: vec4f, dw: vec3f) -> vec4f {
  return normalize(q + 0.5 * qmul(vec4f(dw, 0.0), q));
}
/// Exact rotation vector of a * b^-1 (shortest arc). qdiff is 2 sin(t/2) instead of t, which drains spin from fast rotors.
/// WGSL guarantees only 4096 ulp for atan2 and 2^-11 for sin, so the usual range has its own series: t = 4 atan(tan(t/4)).
fn qlog(a: vec4f, b: vec4f) -> vec3f {
  let d = qmul(a, qconj(b));
  let v = select(d.xyz, -d.xyz, d.w < 0.0) / (1.0 + abs(d.w));
  let t = dot(v, v);
  if (t < 0.16) {
    return v * (4.0 + t * (-4.0 / 3.0 + t * (4.0 / 5.0 + t * (-4.0 / 7.0 + t * (4.0 / 9.0 + t * (-4.0 / 11.0 + t * (4.0 / 13.0)))))));
  }
  let r = sqrt(t);
  return v * (4.0 * atan(r) / r);
}
/// Rotates q by the world rotation vector w, exactly for any angle.
fn qexp(q: vec4f, w: vec3f) -> vec4f {
  let x = 0.25 * dot(w, w);
  if (x < 2.0) {
    let s = 0.5 + x * (-1.0 / 12.0 + x * (1.0 / 240.0 + x * (-1.0 / 10080.0 + x * (1.0 / 725760.0))));
    let c = 1.0 + x * (-0.5 + x * (1.0 / 24.0 + x * (-1.0 / 720.0 + x * (1.0 / 40320.0 + x * (-1.0 / 3628800.0)))));
    return normalize(qmul(vec4f(w * s, c), q));
  }
  let half_angle = sqrt(x);
  return normalize(qmul(vec4f(w * (0.5 * sin(half_angle) / half_angle), cos(half_angle)), q));
}
/// Orthonormal tangent for a unit normal, continuous in either half of the sphere. It jumps where n.y changes sign, so whatever is kept
/// in this basis from step to step has to be carried over as a world vector.
fn tangentOf(n: vec3f) -> vec3f {
  let s = select(-1.0, 1.0, n.y >= 0.0);
  let a = -1.0 / (s + n.y);
  let b = n.x * n.z * a;
  return vec3f(1.0 + s * n.x * n.x * a, -s * n.x, s * b);
}
/// Rows: n, t, b with b = n x t.
struct Basis { n: vec3f, t: vec3f, b: vec3f }
fn basisOf(n: vec3f) -> Basis {
  let t = tangentOf(n);
  return Basis(n, t, cross(n, t));
}
