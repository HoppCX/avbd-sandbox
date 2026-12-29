// The format of the history (src/gpu/history.ts). A segment is one buffer: first what the solver has to know at its first tick beyond the
// motion of the bodies, then for every tick that motion and which links are broken.
//
//   per segment   Joint: KEPT_JOINT words, Spring: 4, Tet: 1, then { count, 7 unused words } and KEPT_MANIFOLD words per manifold
//   per tick      Body: KEPT_BODY words, then one bit per joint and one per spring, each list from a new word

/// Word offsets into the segment, and how much of everything there is.
struct Place {
  tick: u32,               // record of one tick
  joints: u32,
  springs: u32,
  tets: u32,
  manifolds: u32,
  bodyCount: u32,
  jointCount: u32,
  springCount: u32,
  tetCount: u32,
  manifoldCapacity: u32,
  brokenJoints: u32,       // from the start of the tick
  brokenSprings: u32,
  dt: f32,                 // of a substep
  previous: f32,           // restoring: share of the velocity found that becomes the one of a substep earlier; below 0: keep that one
}

const KEPT_BODY: u32 = 9u;
const KEPT_JOINT: u32 = 24u;
const KEPT_MANIFOLD: u32 = 32u;
