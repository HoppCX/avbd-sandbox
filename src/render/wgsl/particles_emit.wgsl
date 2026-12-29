// Throws up what the blows of a tick throw up. Three steps: count what all impacts together ask for, set that against what there is room for,
// and write the particles. Where a thousand bricks fall every one of them gets a little less.
#import "render/common"
#import "render/particles"
#import "impact"

struct State {
  heads: array<atomic<u32>, 3>,       // next place in the rings of dust, chips and sparks
  wanted: array<atomic<u32>, 3>,      // in sixteenths
  room: array<f32, 3>,                // how many may still be thrown up; grows every tick by what fades meanwhile
  share: array<f32, 3>,
}

@group(0) @binding(0) var<uniform> clock: Clock;
@group(0) @binding(1) var<storage, read> impacts: array<Impact>;
@group(0) @binding(2) var<storage, read> materials: array<MaterialData>;
@group(0) @binding(3) var<storage, read_write> motes: array<Mote>;
@group(0) @binding(4) var<storage, read_write> state: State;
/// Only for the helpers of render/common that no kernel here calls, so nothing has to be bound to it.
@group(1) @binding(0) var<uniform> frame: Frame;

/// Asked for by the app rather than found by the solver.
const IMPACT_BLAST: u32 = 8u;
const IMPACT_PUFF: u32 = 9u;

const MOST: vec3f = vec3f(26.0, 14.0, 22.0);

/// Dust, chips and sparks that a substance gives.
fn yieldOf(matter: u32) -> vec3f {
  switch matter {
    case MATTER_WOOD: { return vec3f(0.2, 0.7, 0.0); }
    case MATTER_BRICK: { return vec3f(1.0, 1.0, 0.0); }
    case MATTER_STONE: { return vec3f(0.8, 0.7, 0.35); }
    case MATTER_METAL: { return vec3f(0.0, 0.0, 1.0); }
    case MATTER_RUBBER: { return vec3f(0.04, 0.0, 0.0); }
    case MATTER_CLOTH: { return vec3f(0.06, 0.0, 0.0); }
    case MATTER_FLOOR: { return vec3f(0.55, 0.0, 0.3); }
    default: { return vec3f(0.0); }
  }
}

/// What side `half` of an impact throws up, as numbers of dust, chips and sparks.
fn askOf(i: Impact, half: u32) -> vec3f {
  let own = yieldOf(matterOf(half));
  switch i.kind {
    case IMPACT_HIT: {
      let other = yieldOf(matterOf((i.matters >> 16u) + (i.matters & 0xffffu) - half));
      // Sparks need metal on one side and something hard on the other.
      let struck = select(0.0, own.z * other.z, own.z == 1.0);
      let rub = i.speed + 0.5 * length(i.slide);
      return min(MOST, vec3f(
        own.x * 1.5 * log2(1.0 + i.energy / 4.0) * smoothstep(0.9, 3.5, i.speed),
        own.y * 1.1 * log2(1.0 + i.energy / 12.0) * smoothstep(1.8, 6.0, i.speed),
        struck * 1.7 * log2(1.0 + i.energy / 6.0) * smoothstep(1.5, 5.0, rub)));
    }
    case IMPACT_BREAK: { return own * vec3f(1.6, 1.5, 0.0) * smoothstep(0.02, 2.0, i.energy); }
    case IMPACT_TEAR: { return select(vec3f(0.0), vec3f(0.0, 0.7, 0.0), matterOf(half) == MATTER_CLOTH); }
    default: { return vec3f(0.0); }
  }
}

fn askOfBoth(i: Impact) -> vec3f {
  switch i.kind {
    case IMPACT_NONE: { return vec3f(0.0); }
    case IMPACT_BLAST: { return vec3f(130.0, 0.0, 0.0); }
    case IMPACT_PUFF: { return vec3f(14.0, 0.0, 0.0); }
    default: { return askOf(i, i.matters & 0xffffu) + askOf(i, i.matters >> 16u); }
  }
}

@compute @workgroup_size(64)
fn ask(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&impacts)) { return; }
  let wanted = askOfBoth(impacts[id.x]);
  for (var k = 0u; k < 3u; k++) { if (wanted[k] > 0.0) { atomicAdd(&state.wanted[k], u32(ceil(wanted[k] * 16.0))); } }
}

@compute @workgroup_size(1)
fn settle() {
  // A ring is refilled in the time its particles live, and a third of it may go up at once.
  let rate = vec3f(f32(DUST) / 1.7, f32(CHIPS) / 4.5, f32(SPARKS) / 0.6) * clock.tick;
  let most = vec3f(f32(DUST), f32(CHIPS), f32(SPARKS)) / 3.0;
  for (var k = 0u; k < 3u; k++) {
    let wanted = f32(atomicExchange(&state.wanted[k], 0u)) / 16.0;
    let room = min(most[k], state.room[k] + rate[k]);
    let share = clock.share * min(1.0, room / max(wanted, 1.0));
    state.share[k] = share;
    state.room[k] = room - share * wanted;
  }
}

fn put(kind: u32, m: Mote) {
  let first = array<u32, 3>(0u, FIRST_CHIP, FIRST_SPARK);
  let size = array<u32, 3>(DUST, CHIPS, SPARKS);
  motes[first[kind] + atomicAdd(&state.heads[kind], 1u) % size[kind]] = m;
}

/// Somewhere in the ball of radius one, denser in the middle.
fn cloud(r: vec3f) -> vec3f {
  let z = 2.0 * r.x - 1.0;
  let a = 2.0 * PI * r.y;
  return vec3f(sqrt(max(1.0 - z * z, 0.0)) * vec2f(cos(a), sin(a)), z).xzy * r.z;
}

/// A number whose average is x.
fn rounded(x: f32, r: f32) -> u32 { return u32(floor(x + r)); }

fn colorOf(half: u32) -> vec4f {
  let material = materialOf(half);
  if (matterOf(half) == MATTER_FLOOR || material == MATERIAL_NONE) { return vec4f(clock.floor.rgb, 0.9); }
  return vec4f(materials[material].color, materials[material].roughness);
}

fn throwUp(i: Impact, half: u32, seed: u32) {
  let ask = askOf(i, half);
  if (all(ask <= vec3f(0.0))) { return; }
  let r = rand3(seed);
  let look = colorOf(half);
  let up = vec3f(0.0, 1.0, 0.0);
  // Away from the surface on the side where there is air. In doubt, upwards.
  let side = select(i.n, -i.n, i.n.y < -0.3 || (abs(i.n.y) <= 0.3 && r.x < 0.5));
  let tangent = tangentOf(i.n);
  let across = cross(i.n, tangent);
  let pace = min(i.speed, 14.0);

  // Fine dust is paler than the solid it comes from. It must never hide what happens, so many puffs are thin ones.
  let dusty = mix(look.rgb, clock.floor.rgb, 0.55);
  let puff = clamp(0.045 * pow(i.energy, 0.2), 0.012, 0.28);
  for (var k = 0u; k < rounded(ask.x * state.share[0], r.x); k++) {
    let s = seed + 97u * (k + 1u);
    let a = rand3(s);
    let b = rand3(s ^ 0x9e3779b9u);
    let around = 2.0 * PI * a.x;
    let along = tangent * cos(around) + across * sin(around);
    var v = i.drift * (0.35 + 0.4 * b.x) + along * pace * (0.15 + 0.6 * a.y * a.y) + side * pace * 0.22 * b.y + up * 0.25 * b.z;
    if (i.kind == IMPACT_BREAK) { v = i.drift * 0.4 + cloud(a) * 1.1; }
    let size = puff * (0.55 + 0.9 * a.z);
    put(0u, Mote(i.p + along * i.reach * b.x + side * size * 0.5, clock.now - b.y, v, mix(0.55, 2.1, a.z * b.z) * clamp(size / 0.12, 0.6, 1.4),
      pack2x16float(dusty.rg), pack2x16float(vec2f(dusty.b, mix(0.18, 0.28, smoothstep(2.0, 300.0, i.energy)) * (0.6 + 0.4 * b.x))), size, s));
  }

  let matter = matterOf(half);
  let grain = clamp(0.011 * pow(i.energy, 0.18), 0.004, 0.09);
  for (var k = 0u; k < rounded(ask.y * state.share[1], r.y); k++) {
    let s = (seed + 0x51ed27u + 131u * k) & ~3u;
    let a = rand3(s);
    let b = rand3(s ^ 0x9e3779b9u);
    let around = 2.0 * PI * a.x;
    let along = tangent * cos(around) + across * sin(around);
    var v = i.drift * (0.5 + 0.5 * b.x) + (side * (0.3 + a.y) + along * (0.2 + 0.9 * b.y)) * pace * 0.38 + up * (0.4 + 1.2 * b.z);
    if (i.kind != IMPACT_HIT) { v = i.drift * 0.8 + cloud(a) * 2.2 + up * 0.8; }
    let kind = select(select(0u, MOTE_THREAD, matter == MATTER_CLOTH), MOTE_SPLINTER, matter == MATTER_WOOD);
    // Many crumbs and a few pieces.
    let size = grain * (0.45 + 2.2 * a.z * a.z * a.z);
    put(1u, Mote(i.p + along * i.reach * b.x * 0.8, clock.now - b.y, v, 3.0 + 3.0 * b.x, pack2x16float(look.rg * (0.75 + 0.4 * b.z)),
      pack2x16float(vec2f(look.b * (0.75 + 0.4 * b.z), look.a)), size, s | kind));
  }

  let rubbing = normalize(i.slide + tangent * 1e-3);
  for (var k = 0u; k < rounded(ask.z * state.share[2], r.z); k++) {
    let s = seed + 0x2f6e2bu + 61u * k;
    let a = rand3(s);
    let b = rand3(s ^ 0x9e3779b9u);
    let fan = normalize(cloud(vec3f(a.xy, 1.0)) + side * 0.7 + rubbing * min(length(i.slide) / pace, 2.0));
    put(2u, Mote(i.p, clock.now - b.y, i.drift * 0.7 + fan * pace * (0.35 + 0.9 * a.z), 0.18 + 0.55 * b.x * b.x, 0u, pack2x16float(vec2f(0.0, 0.5 + 0.5 * b.z)),
      clamp(0.0016 * pow(i.energy, 0.12), 0.0008, 0.006), s));
  }
}

/// A shell of dust that a blast drives before it: along the ground if it is near, in all directions if not.
fn ring(i: Impact, seed: u32, puffs: u32, pace: f32, size: f32, opacity: f32, life: f32) {
  let grounded = i.p.y - clock.ground < 0.5 * i.reach;
  // A shade darker than the ground, which it has to be told from.
  let color = clock.floor.rgb * 0.7;
  for (var k = 0u; k < puffs; k++) {
    let s = seed + 97u * (k + 1u);
    let a = rand3(s);
    let around = 2.0 * PI * (f32(k) + 0.8 * a.x) / f32(puffs);
    var away = vec3f(cos(around), 0.05 + 0.25 * a.y * a.y, sin(around));
    if (!grounded) { away = normalize(cloud(vec3f(a.xy, 1.0))); }
    var at = i.p + away * i.reach * 0.06;
    if (grounded) { at.y = clock.ground + size * 0.4; }
    put(0u, Mote(at, clock.now - 0.3 * a.z, away * pace * (0.8 + 0.25 * a.z), life * (0.6 + 0.6 * a.y), pack2x16float(color.rg),
      pack2x16float(vec2f(color.b, opacity * (0.7 + 0.3 * a.z))), size * (0.7 + 0.6 * a.x), s));
  }
}

@compute @workgroup_size(64)
fn emit(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&impacts)) { return; }
  let i = impacts[id.x];
  let seed = (id.x + 1u) * 7919u + clock.seed * 104729u;
  switch i.kind {
    case IMPACT_NONE: {}
    case IMPACT_BLAST: { ring(i, seed, rounded(askOfBoth(i).x * state.share[0], hash11(seed)), 0.8 * i.reach / DRAG, 0.07 * i.reach, 0.55, 1.1); }
    case IMPACT_PUFF: { ring(i, seed, rounded(askOfBoth(i).x * state.share[0], hash11(seed)), 0.9 * i.reach / DRAG, 0.16 * i.reach, 0.4, 0.6); }
    default: {
      throwUp(i, i.matters & 0xffffu, seed);
      throwUp(i, i.matters >> 16u, seed ^ 0x6a09e667u);
    }
  }
}

/// Time was turned back and goes on from here: what set out since the tick before never did.
@compute @workgroup_size(64)
fn forget(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < MOTES && motes[id.x].birth > clock.now - 1.0) { motes[id.x].life = 0.0; }
}
