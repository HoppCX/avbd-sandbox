// Dust, chips and sparks. A particle is written once, when something strikes, and never again: where it is at any moment follows from how it set
// out. So slow motion, standing still and going back in time need nothing but another moment, and nothing has to be moved between frames.
// src/render/particles.ts mirrors the numbers.

struct Mote {
  p: vec3f,                // where it set out
  birth: f32,              // ticks
  v: vec3f,                // m/s
  life: f32,               // seconds, 0 = nothing here
  rg: u32,                 // linear colour, half floats
  bw: u32,                 // blue; dust: opacity, chips: roughness, sparks: heat
  size: f32,               // radius, metres
  seed: u32,               // chips: the low bits say MOTE_SPLINTER or MOTE_THREAD
}

struct Clock {
  now: f32,                // the moment on show, ticks
  tick: f32,               // seconds per tick
  gravity: f32,            // m/s^2, downwards
  ground: f32,             // height, far below everything where there is none
  share: f32,              // of what would be thrown up, see Quality.particles
  seed: u32,
  _p0: f32, _p1: f32,
  floor: vec4f,            // colour of the ground, linear
}

const DUST: u32 = $DUSTu;
const CHIPS: u32 = $CHIPSu;
const SPARKS: u32 = $SPARKSu;
const FIRST_CHIP: u32 = DUST;
const FIRST_SPARK: u32 = DUST + CHIPS;
const MOTES: u32 = DUST + CHIPS + SPARKS;

const MOTE_SPLINTER: u32 = 1u;
const MOTE_THREAD: u32 = 2u;

/// Seconds in which the air stops a puff of dust.
const DRAG: f32 = 0.32;

/// Three independent numbers in 0..1.
fn rand3(n: u32) -> vec3f { return vec3f(hash11(n), hash11(n ^ 0x5bd1e995u), hash11(n ^ 0x27d4eb2fu)); }

fn ageOf(m: Mote, clock: Clock) -> f32 { return (clock.now - m.birth) * clock.tick; }

/// Radius of a puff: it swells fast and then hardly.
fn puffRadius(m: Mote, t: f32) -> f32 { return m.size * (1.0 + 2.6 * (1.0 - exp(-t / 0.45)) + 0.35 * t); }

/// Dust shoots out, is stopped by the air, and sinks.
fn puffAt(m: Mote, t: f32, ground: f32) -> vec3f {
  let r = rand3(m.seed);
  let sink = vec3f(0.0, -0.1, 0.0);
  let curl = vec3f(sin(6.3 * r.x + 1.7 * t), 0.4 * sin(6.3 * r.y + 1.3 * t), sin(6.3 * r.z + 1.5 * t)) - sin(6.3 * vec3f(r.x, 0.0, r.z));
  var p = m.p + (m.v - sink) * (DRAG * (1.0 - exp(-t / DRAG))) + sink * t + curl * m.size * 0.7;
  p.y = max(p.y, ground + 0.3 * puffRadius(m, t));
  return p;
}

struct Flight { p: vec3f, v: vec3f, /** 0 in the air .. 1 at rest on the ground */ rest: f32 }

/// A thrown grain: parabolas between bounces, each lower than the last. `t` seconds after it set out.
fn flightAt(m: Mote, t: f32, gravity: f32, ground: f32) -> Flight {
  var p = m.p;
  var v = m.v;
  var left = t;
  let level = ground + 0.35 * m.size;
  if (gravity > 0.1) {
    for (var bounce = 0u; bounce < 4u; bounce++) {
      let drop = max(p.y - level, 0.0);
      let down = sqrt(v.y * v.y + 2.0 * gravity * drop);
      let time = (v.y + down) / gravity;
      if (left < time) { break; }
      left -= time;
      p = vec3f(p.x + v.x * time, level, p.z + v.z * time);
      if (bounce == 3u) { return Flight(p, vec3f(0.0), 1.0); }
      v = vec3f(v.x * 0.55, 0.36 * down, v.z * 0.55);
      if (v.y < 0.25) { return Flight(p, vec3f(0.0), 1.0); }
    }
  }
  return Flight(p + v * left - vec3f(0.0, 0.5 * gravity * left * left, 0.0), v - vec3f(0.0, gravity * left, 0.0), 0.0);
}
