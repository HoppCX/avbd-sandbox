#import "rows"
// Stable Neo-Hookean tetrahedron (Smith et al. 2018). The energy density
//   mu/2 (|F|^2 - 3) + lambda/2 (J - 1 - mu/lambda)^2
// is expanded into mu/2 (|F|^2 - 3) - mu (J - 1) + lambda/2 (J - 1)^2 plus a constant. The first two terms keep their full stiffness
// and the last one is the row C = J - 1 whose stiffness follows Eq. 16. Splitting it like this leaves the rest shape free
// of stress at every k, whereas ramping lambda in the original form would let the body shrink while k is below lambda.

struct TetShape {
  f: mat3x3f,        // deformation gradient
  cof: mat3x3f,      // dJ/dF
  j: f32,
}

fn tetShape(t: Tet, x0: vec3f, x1: vec3f, x2: vec3f, x3: vec3f) -> TetShape {
  let ds = mat3x3f(x1 - x0, x2 - x0, x3 - x0);
  let f = ds * mat3x3f(t.dm0, t.dm1, t.dm2);
  let cof = mat3x3f(cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1]));
  return TetShape(f, cof, dot(f[0], cof[0]));
}

/// dF/dx_i = (.) g_i^T: the rest-space gradient of vertex i's shape function.
fn tetGradient(t: Tet, i: u32) -> vec3f {
  if (i == 0u) {
    return -vec3f(t.dm0.x + t.dm0.y + t.dm0.z, t.dm1.x + t.dm1.y + t.dm1.z, t.dm2.x + t.dm2.y + t.dm2.z);
  }
  return vec3f(t.dm0[i - 1u], t.dm1[i - 1u], t.dm2[i - 1u]);
}

/// Unit of the volumetric stiffness (Pa). As for every other row S = 1 / (h^2 J M^-1 J^T); here the row carries the volume V, so
/// k V plays the part of k. `inverseMasses` holds 1/m per vertex, 0 for fixed ones.
fn tetUnit(t: Tet, inverseMasses: vec4f) -> f32 {
  var w = 0.0;
  for (var i = 0u; i < 4u; i++) { let g = tetGradient(t, i); w += inverseMasses[i] * dot(g, g); }
  return params.invDt * params.invDt / max(t.volume * w, 1e-30);
}
