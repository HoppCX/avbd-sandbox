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
/// Orthonormal tangent for a unit normal; continuous except near n = -Y.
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
