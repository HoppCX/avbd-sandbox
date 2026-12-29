// Triangles of solid surfaces, as src/gpu/layout.ts packs them into the mesh buffer, 20 words each: docs/ARCHITECTURE.md, "Surfaces".
//
//   0  three bodies          3  flags
//   4  the triangle across each edge, NONE at a rim           7  family
//   8  three springs that hold it, or NONE                   11  friction
//  12  where the corners lie on the flat sheet, 3 x (u, v)
//  18  half the thickness   19  what the threads add to the unit of stiffness of a contact

const TRIANGLE_WORDS: u32 = 20u;
const MESH_SELF: u32 = 8u;         // the surface touches itself
const MESH_CLOSED: u32 = 16u;      // it has an inside, away from its normals
const MESH_TORN: u32 = 32u;        // rewritten every substep

/// Vertices within so many thicknesses, or cells, of a triangle on the flat sheet are its neighbourhood, which it does not touch.
const NEIGHBOURHOOD: f32 = $NEIGHBOURHOOD;
/// How far two parts of a cloth look ahead for each other, as a share of the way they make towards each other in a step.
const SELF_LOOK: f32 = 1.5;

/// The distance that a vertex keeps from the triangles of its own cloth, see src/scene/mesh.ts.
fn ownGap(thickness: f32, cell: f32) -> f32 { return max(thickness, $OWN_GAP * cell); }

/// The gap up to which a sheet and one of its own vertices make contact. It moves as a whole, so only what its parts do towards each other counts, and that
/// is taken from the step before: bodies still hold the x^t of then.
fn selfMargin(both: f32, gap: f32, towards: f32) -> f32 { return min(both, SELF_LOOK * towards + 0.5 * gap); }
