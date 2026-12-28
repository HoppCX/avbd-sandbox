// What hits what, and what gives way. src/gpu/passes/impacts.ts mirrors the layout.

const IMPACT_NONE: u32 = 0u;
const IMPACT_HIT: u32 = 1u;
const IMPACT_BREAK: u32 = 2u;      // a joint
const IMPACT_TEAR: u32 = 3u;       // a spring, rope or thread

const MATTER_WOOD: u32 = 1u;
const MATTER_BRICK: u32 = 2u;
const MATTER_STONE: u32 = 3u;
const MATTER_METAL: u32 = 4u;
const MATTER_RUBBER: u32 = 5u;
const MATTER_CARD: u32 = 6u;
const MATTER_CLOTH: u32 = 7u;
const MATTER_JELLY: u32 = 8u;
const MATTER_FLOOR: u32 = 9u;

struct Impact {
  p: vec3f,
  speed: f32,              // of approach, m/s
  n: vec3f,                // from A towards B
  impulse: f32,            // N s
  drift: vec3f,            // velocity of the place, the mean of both sides
  energy: f32,             // J taken out of the motion, or set free by what broke
  slide: vec3f,            // velocity of A relative to B along the surface
  reach: f32,              // radius of the area that touched
  bodyA: u32,
  bodyB: u32,
  matters: u32,            // of A and, in the high half, of B: material index, or MATERIAL_NONE, below the MATTER_* in the top four bits
  kind: u32,               // IMPACT_*
}
const MATERIAL_NONE: u32 = 0xfffu;
fn materialOf(half: u32) -> u32 { return half & 0xfffu; }
fn matterOf(half: u32) -> u32 { return (half >> 12u) & 15u; }
