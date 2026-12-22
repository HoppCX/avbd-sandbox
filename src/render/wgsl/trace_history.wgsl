// Shared rules of the temporal accumulation.

/// Pixels per side of the tiles that remember whether a shadow's edge is near.
const TILE: i32 = 8;

const FRESH_SUN_RAYS: u32 = 4u;
const FRESH_SKY_RAYS: u32 = 2u;
/// Rays behind a pixel after which it counts as finished as long as nothing moves.
const SETTLED: f32 = 250.0;

/// How many rays the running average may span when something nearby moved by `motion` metres since the previous frame. The older
/// a ray, the further the shadow has gone since; the limit keeps that below about two pixels, but leaves enough rays to work with.
fn sunMemory(footprint: f32, motion: f32) -> f32 { return clamp(2.0 * footprint / max(motion, 1e-9), 4.0, 255.0); }
/// Ambient occlusion changes over larger distances, in proportion to its reach.
fn skyMemory(motion: f32) -> f32 { return clamp(0.03 * trace.skyReach / max(motion, 1e-9), 4.0, 255.0); }

/// Weight of an average of this many rays in the spatial filters. More rays make a better witness, but not without limit.
fn trust(rays: f32, limit: f32) -> f32 { return select(clamp(rays, 1.0, limit), 0.0, rays < 0.5); }
