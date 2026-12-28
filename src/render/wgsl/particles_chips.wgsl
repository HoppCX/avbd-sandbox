// Chips are solid. They become instances after the visuals and springs, and share culling, shadows, occlusion and shading with everything else.
#import "render/common"
#import "render/particles"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> clock: Clock;
@group(0) @binding(2) var<storage, read> motes: array<Mote>;
@group(0) @binding(3) var<storage, read_write> insts: array<Inst>;

fn turned(axis: vec3f, angle: f32) -> vec4f { return vec4f(axis * sin(0.5 * angle), cos(0.5 * angle)); }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= frame.chipCount) { return; }
  let at = frame.visualCount + frame.springCount + id.x;
  let m = motes[FIRST_CHIP + id.x];
  let t = ageOf(m, clock);
  if (m.life <= 0.0 || t < 0.0 || t >= m.life) { insts[at].bound = -1.0; return; }
  let a = rand3(m.seed);
  let b = rand3(m.seed ^ 0x3c6ef372u);
  let f = flightAt(m, t, clock.gravity, clock.ground);
  // Swept away in the end, too small to see it go.
  let size = m.size * smoothstep(0.0, 0.5, m.life - t);
  var dims = size * vec3f(0.55 + 0.45 * a.x, 0.3 + 0.3 * a.y, 0.5 + 0.5 * a.z);
  if ((m.seed & MOTE_SPLINTER) != 0u) { dims = size * vec3f(1.6 + 1.8 * a.x, 0.16 + 0.12 * a.y, 0.24 + 0.2 * a.z); }
  if ((m.seed & MOTE_THREAD) != 0u) { dims = size * vec3f(2.4 + 2.0 * a.x, 0.1, 0.1); }

  // It tumbles in the air and lies flat on the ground.
  let axis = normalize(b - 0.5 + vec3f(1e-3, 0.0, 0.0));
  let lie = turned(vec3f(0.0, 1.0, 0.0), 6.28 * b.x);
  let spin = qmul(turned(axis, (6.0 + 22.0 * a.y) * t * step(0.0, 0.5 - f.rest) + 6.28 * a.x), lie);
  var out: Inst;
  out.p = f.p;
  if (f.rest > 0.5) { out.p.y += dims.y - 0.35 * m.size; }
  out.q = select(spin, lie, f.rest > 0.5);
  out.dims = vec4f(dims, a.x);
  out.bound = length(dims);
  out.rg = m.rg;
  let extra = unpack2x16float(m.bw);
  out.be = pack2x16float(vec2f(extra.x, 0.0));
  out.surf = (u32(saturate(extra.y) * 255.0) << 24u) | MESH_BOX;
  out.body = NONE;
  insts[at] = out;
}
