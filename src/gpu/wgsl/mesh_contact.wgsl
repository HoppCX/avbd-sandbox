// Contacts whose side B is a triangle of a solid surface. "mesh_corners" adds what needs the adjacency buffer.

/// False in worlds without solid surfaces. Their kernels then contain nothing of all this.
const MESH: bool = $MESH;

/// In the contact list of a body, in place of the body on the other side.
const TRIANGLE_ENTRY: u32 = 0x80000000u;

fn isTriangle(colliderB: u32) -> bool { return MESH && (colliderB & (TRIANGLE_BIT | PLANE_BIT)) == TRIANGLE_BIT; }
