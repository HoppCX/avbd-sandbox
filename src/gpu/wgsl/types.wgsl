// Shared GPU memory layout. src/gpu/layout.ts mirrors these offsets; tests/gpu/layout.test.ts proves it.

struct Params {
  gravity: vec3f,
  dt: f32,

  invDt: f32,
  alpha: f32,
  beta: f32,
  gamma: f32,

  kStart: f32,
  kMax: f32,
  vbdStiffness: f32,
  contactSlop: f32,

  flags: u32,              // PF_*
  bodyCount: u32,
  colliderCount: u32,      // broadphase colliders only; planes live in the plane list
  planeCount: u32,

  jointCount: u32,
  springCount: u32,
  tetCount: u32,
  colorLimit: u32,         // colours encoded this step; bodies with colour >= colorLimit go to the Jacobi bucket

  pairCapacity: u32,
  manifoldCapacity: u32,
  hashMask: u32,           // most slots of the manifold hash table, minus 1
  tick: u32,

  frictionScale: f32,
  linearDamping: f32,      // 1/s
  angularDamping: f32,     // 1/s
  bvhLeafCount: u32,       // colliderCount rounded up to a power of four

  // Word offsets into the combined adjacency buffer.
  adjStaticOffsets: u32,   // N + 1 words: CSR offsets of joints / springs / tets per body
  adjStaticEntries: u32,
  adjContactOffsets: u32,  // N + 1 words: CSR offsets of manifolds per body
  adjContactEntries: u32,  // two words each: manifold, body on the other side

  grabBody: u32,           // NONE when idle
  grabStiffness: f32,
  grabDamping: f32,
  grabMaxForce: f32,
  grabAnchor: vec3f,       // body local
  adjExcludeOffsets: u32,  // N + 1 words: CSR of bodies this body must not collide with (exclusions.wgsl)
  grabTarget: vec3f,       // world
  adjExcludeEntries: u32,
  contactAlpha: f32,       // alpha of contacts; `alpha` is that of joints, ropes and rods
  // Orientation in which the grabbed body is held: x, y, z of a quaternion with w >= 0. An x of 2 lets it swing.
  grabTurnX: f32,
  grabTurnY: f32,
  grabTurnZ: f32,

  // Solid surfaces, see docs/ARCHITECTURE.md, "Surfaces".
  triangleCount: u32,
  adjTriangles: u32,       // word offset into the adjacency buffer: three bodies per triangle
  meshPairs: u32,          // word offset into the mesh buffer: vec2u(collider, triangle)
  meshPairCapacity: u32,
  wind: vec3f,             // m/s
  airDensity: f32,         // kg/m^3
  time: f32,               // s, of the world: gusts depend on it
  bendCount: u32,          // they follow the tetrahedra in their buffer
  airTriangleCount: u32,
  _pad: u32,
  drift: vec3f,            // m, how far the wind has carried the air since the world began
  _pad1: u32,
}

const PF_VBD: u32 = 1u;
const PF_RESCALE: u32 = 2u;        // Eq. 14
const PF_POST_STABILIZE: u32 = 4u;

const NONE: u32 = 0xffffffffu;
const MAX_COLORS: u32 = 32u;       // 0..30 Gauss-Seidel, 31 = Jacobi overflow bucket
const JACOBI_COLOR: u32 = 31u;

/// Current iterate. The buffer holds 2N poses: [0, N) live, [N, 2N) scratch for the Jacobi bucket.
struct Pose {
  p: vec4f,                // xyz centre of mass; w = speculative margin of this substep, written by the AABB pass
  q: vec4f,                // unit quaternion xyzw
}

struct Velocity {
  lin: vec4f,              // xyz m/s
  ang: vec4f,              // xyz rad/s, world
  prevLin: vec4f,          // xyz velocity one step earlier, for adaptive initialisation
}

const BF_DYNAMIC: u32 = 1u;
const BF_KINEMATIC: u32 = 2u;
const BF_PARTICLE: u32 = 4u;       // no rotation, 3x3 solve
const BF_DEAD: u32 = 8u;           // recycled slot: no collision, not drawn

/// Constant during the iterations. Written once per step by the init pass.
struct Body {
  x0p: vec4f,              // x^t; w = mass (0 for static / kinematic)
  x0q: vec4f,
  // The free motion of the step. During collision detection the way h v and the turn h w, from the init pass on the inertial target y (Eq. 2) and
  // the turn that leads to it, a rotation vector.
  yp: vec4f,               // w = gravity scale
  yr: vec4f,
  inertia: vec4f,          // principal moments; w = characteristic radius (for rotational scaling)
  flags: u32,              // BF_*
  _p0: u32, _p1: u32, _p2: u32,
}

const SHAPE_BOX: u32 = 0u;
const SHAPE_SPHERE: u32 = 1u;
const SHAPE_CAPSULE: u32 = 2u;     // along local Y
const SHAPE_PLANE: u32 = 3u;
const SHAPE_CYLINDER: u32 = 4u;    // along local Y, flat caps
const SHAPE_HULL: u32 = 7u;        // 5 and 6 are only drawn

/// Marks a vertex of a solid surface. Planes touch its collider; everything else meets the triangles instead (narrow-mesh.wgsl).
const SURFACE_GROUP: u32 = 0x8000u;

struct Collider {
  lp: vec4f,               // body-local position; w = radius (sphere, capsule, cylinder), 0 for others
  lq: vec4f,               // body-local rotation
  half: vec4f,             // box half extents; capsule, cylinder: y = half length; hull: largest coordinates; w = bounding radius about lp
  body: u32,
  shape: u32,              // SHAPE_* ; NONE = disabled
  groupMask: u32,          // low 16 group, high 16 mask; SURFACE_GROUP
  family: u32,
  friction: vec2f,         // static, dynamic
  hull: u32,               // its record (hull.wgsl), in vec4f from the start of the collider buffer; of a vertex of a solid surface these two are restOf()
  sizes: u32,              // vertices, faces, edges, triangles of the hull, 8 bits each
}

struct Aabb {
  lo: vec4f,
  hi: vec4f,
}

/// Contact convention (Eq. 15): the normal n points from body A towards body B, and
/// C = [n t b]^T (pA - pB), so C.x > 0 is penetration depth and the normal multiplier obeys 0 <= lambda < inf.
struct Contact {
  rA: vec3f,               // witness point on A minus A's centre of mass, world axes, at x^t
  lambdaN: f32,
  rB: vec3f,
  lambdaT: f32,
  c0: vec3f,               // C*(x^t) in (n, t, b)
  lambdaB: f32,
  kN: f32,
  kT: f32,
  kB: f32,
  feature: u32,            // low 31 bits: feature key; high bit CONTACT_STICK
}
const CONTACT_STICK: u32 = 0x80000000u;

struct Manifold {
  bodyA: u32,
  bodyB: u32,
  colliderA: u32,          // colliderA < colliderB always; planes use index PLANE_BIT | plane
  colliderB: u32,
  n: vec3f,
  count: u32,
  friction: vec2f,         // combined static, dynamic
  massScale: f32,          // effective mass / dt^2 along the constraint: unit of stiffness
  _p0: f32,
  c: array<Contact, 4>,
}
const PLANE_BIT: u32 = 0x40000000u;
/// Collider B is a triangle of a solid surface. bodyB is then its first vertex, the other two are in the adjacency buffer (params.adjTriangles), and
/// rB holds the weights of the three in the point of contact instead of an arm.
const TRIANGLE_BIT: u32 = 0x20000000u;

const JF_LIN_X: u32 = 1u;
const JF_LIN_Y: u32 = 2u;
const JF_LIN_Z: u32 = 4u;
const JF_SLIDER_LIMIT: u32 = 8u;
const JF_ANG_SHIFT: u32 = 4u;      // two bits: 0 free, 1 fixed, 2 hinge, 3 cone
const JF_HINGE_LIMIT: u32 = 64u;
const JF_MOTOR: u32 = 128u;
const JF_LIN_HARD: u32 = 256u;
const JF_ANG_HARD: u32 = 512u;
const JF_BROKEN: u32 = 1024u;
const JF_COLLIDE: u32 = 2048u;     // the two bodies collide although the joint holds
const JF_LOCKED: u32 = JF_LIN_X | JF_LIN_Y | JF_LIN_Z | JF_LIN_HARD;   // all of them: the anchors coincide

/// Linear rows live in A's joint frame. Angular rows: see docs/ARCHITECTURE.md, "Joints".
struct Joint {
  bodyA: u32,
  bodyB: u32,
  flags: u32,
  mass: f32,               // kg that hang on the joint (sim/carried-mass.ts)
  rA: vec3f,               // body-local anchors
  breakForce: f32,
  rB: vec3f,
  breakTorque: f32,
  qA: vec4f,               // body-local joint frames
  qB: vec4f,
  limits: vec4f,           // hinge lo, hi (or cone twist lo, hi); slider lo, hi
  swing: f32,
  motorSpeed: f32,
  motorMaxTorque: f32,
  massScale: f32,
  stiffLin: f32,           // k* of soft rows; running mean of the force on hard ones
  stiffAng: f32,           // the same for angular rows and torque
  angScale: f32,           // effective inertia / dt^2
  peak: f32,               // latest |force| / breakForce style load, for display
  // A joint with JF_LOCKED keeps lamLin in world axes. The w of lamLin, kLin and c0Lin is then the direction of its load (joint.wgsl).
  lamLin: vec4f,           // xyz rows
  lamAng: vec4f,           // xyz rows, w = motor
  kLin: vec4f,
  kAng: vec4f,             // xyz rows, w = motor
  c0Lin: vec4f,
  c0Ang: vec4f,
}

const SF_SPRING: u32 = 0u;
const SF_ROPE: u32 = 1u;
const SF_ROD: u32 = 2u;
const SF_BROKEN: u32 = 256u;
const SF_FIRM: u32 = 512u;         // k is k* from the first step on

struct Spring {
  bodyA: u32,
  bodyB: u32,
  flags: u32,              // low byte SF_* mode
  material: u32,
  rA: vec3f,
  rest: f32,
  rB: vec3f,
  stiffness: f32,          // k* of a spring; kg that hang on a rope or rod
  damping: f32,            // of a spring; running mean of the tension of a rope or rod
  breakForce: f32,
  radius: f32,             // render only
  massScale: f32,
  lambda: f32,
  k: f32,
  c0: f32,
  load: f32,               // latest signed force, for display
  reel: f32,               // m/s by which a rope or rod gets longer
  _p0: f32, _p1: f32, _p2: f32,
}

struct Tet {
  v: vec4u,
  // Columns of Dm^-1.
  dm0: vec3f, volume: f32,
  dm1: vec3f, mu: f32,
  dm2: vec3f, lambda: f32,
  damping: f32,
  lam: f32,                // multiplier of the volumetric row
  k: f32,                  // its current stiffness
  c0: f32,
}

// Static adjacency entries: two tag bits, 30 index bits.
const ADJ_TAG_SHIFT: u32 = 30u;
const ADJ_INDEX_MASK: u32 = 0x3fffffffu;
const ADJ_JOINT: u32 = 0u;
const ADJ_SPRING: u32 = 1u;
const ADJ_TET: u32 = 2u;
const ADJ_BEND: u32 = 3u;     // index into the tetrahedra, read as a Bend

/// Atomically updated counters. Indices into array<atomic<u32>, 16>.
const CNT_PAIRS_BOX: u32 = 0u;     // box-box pairs, stored from the front of the pair buffer
const CNT_PAIRS_OTHER: u32 = 1u;   // all other pairs, stored from the back
const CNT_MANIFOLDS: u32 = 2u;
const CNT_CONTACTS: u32 = 3u;
const CNT_PREV_MANIFOLDS: u32 = 4u;
const CNT_COLORS: u32 = 5u;        // highest used colour + 1, Jacobi excluded
const CNT_JACOBI: u32 = 6u;        // bodies in the Jacobi bucket
const CNT_PAIRS_DROPPED: u32 = 7u;
const CNT_MANIFOLDS_DROPPED: u32 = 8u;
const CNT_PAIRS_MESH: u32 = 9u;    // colliders with triangles of solid surfaces
const CNT_MESH_DROPPED: u32 = 10u;

// Slots in the indirect dispatch buffer, each vec4u(x, y, z, itemCount).
const IA_PAIRS_BOX: u32 = 0u;
const IA_PAIRS_OTHER: u32 = 1u;
const IA_MANIFOLDS: u32 = 2u;
const IA_PREV_MANIFOLDS: u32 = 3u;
const IA_HASH: u32 = 4u;           // slots of the manifold hash, four per invocation
const IA_PAIRS_MESH: u32 = 5u;
const IA_COLOR0: u32 = 8u;         // 8 .. 39: one per colour
