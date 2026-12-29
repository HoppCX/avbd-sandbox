// Cloth that has lost threads. A triangle with a broken edge is cut there: each of its corners keeps its share, up to half way to the corners it
// has lost, and carries it along at its rest size. The halves of a cut lie edge to edge when it is made, and the edge stays straight along the
// threads however far they move apart.
//
// For that every vertex needs to know which way the two families of threads run through it. They are averaged over the edges that still hold
// (`weigh`) and settled per vertex (`settle`); a vertex that nothing holds any more keeps the directions it had. skin_pieces.wgsl then cuts. All of
// this is dispatched indirectly, so a whole sheet pays for none of it.
#import "types"

@group(0) @binding(0) var<uniform> info: SurfaceInfo;
@group(0) @binding(1) var<storage, read> triangles: array<u32>;
@group(0) @binding(2) var<storage, read> uvs: array<vec2f>;
@group(0) @binding(3) var<storage, read> positions: array<vec4f>;

@group(1) @binding(0) var<storage, read_write> normals: array<atomic<i32>>;
@group(1) @binding(1) var<storage, read_write> sums: array<atomic<i32>>;   // 8 per body: sum of u, their number, sum of v, their number
@group(1) @binding(2) var<storage, read> tears: array<u32>;
@group(1) @binding(3) var<storage, read> springs: array<Spring>;
@group(1) @binding(4) var<storage, read_write> settled: array<Threads>;

#import "render/skin_sheet"

/// Threads run along u and v. What the sums hold is metres per unit, up to some hundred.
const COARSE: f32 = 32768.0;
fn cornersOf(t: u32) -> vec3u { return vec3u(triangles[t * 3u], triangles[t * 3u + 1u], triangles[t * 3u + 2u]); }

fn addThread(body: u32, lane: u32, along: vec3f) {
  let v = vec3i(round(clamp(along, vec3f(-4000.0), vec3f(4000.0)) * COARSE));
  let at = body * 8u + lane;
  atomicAdd(&sums[at], v.x);
  atomicAdd(&sums[at + 1u], v.y);
  atomicAdd(&sums[at + 2u], v.z);
  atomicAdd(&sums[at + 3u], 1);
}

@compute @workgroup_size(64)
fn weigh(@builtin(global_invocation_id) id: vec3u) {
  let t = id.x;
  if (t >= info.triangleCount) { return; }
  let v = cornersOf(t);
  let p = array(positions[v.x], positions[v.y], positions[v.z]);
  if (min(p[0].w, min(p[1].w, p[2].w)) <= 0.0 || v.x == v.y) { return; }
  let uv = array(uvs[t * 3u], uvs[t * 3u + 1u], uvs[t * 3u + 2u]);
  var broken = 0u;
  for (var k = 0u; k < 3u; k++) {
    if (isBroken(tears[t * 3u + k])) { broken++; continue; }
    let j = (k + 1u) % 3u;
    let d = uv[j] - uv[k];
    let along = p[j].xyz - p[k].xyz;
    if (abs(d.y) < 0.01 * abs(d.x)) { addThread(v[k], 0u, along / d.x); addThread(v[j], 0u, along / d.x); }
    if (abs(d.x) < 0.01 * abs(d.y)) { addThread(v[k], 4u, along / d.y); addThread(v[j], 4u, along / d.y); }
  }
  // Held by two edges it still shows which way the cloth faces.
  if (broken == 1u) { addTriangle(v, p[0].xyz, p[1].xyz, p[2].xyz); }
  // Which way round u and v go, for vertices without any triangle.
  if (broken > 0u) {
    let turn = select(-1, 1, determinant(mat2x2f(uv[1] - uv[0], uv[2] - uv[0])) > 0.0);
    for (var k = 0u; k < 3u; k++) { atomicAdd(&normals[v[k] * 4u + 3u], turn); }
  }
}

fn sumAt(at: u32) -> vec4f {
  let sum = vec3f(vec3i(atomicLoad(&sums[at]), atomicLoad(&sums[at + 1u]), atomicLoad(&sums[at + 2u])));
  let count = f32(atomicLoad(&sums[at + 3u]));
  for (var k = 0u; k < 4u; k++) { atomicStore(&sums[at + k], 0); }
  return vec4f(sum / (COARSE * max(count, 1.0)), count);
}

fn across(d: vec3f) -> vec3f { return normalize(select(cross(d, vec3f(1.0, 0.0, 0.0)), cross(d, vec3f(0.0, 1.0, 0.0)), abs(d.x) > 0.7)); }

@compute @workgroup_size(64)
fn settle(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&positions)) { return; }
  let u = sumAt(i * 8u);
  let v = sumAt(i * 8u + 4u);
  let turn = atomicExchange(&normals[i * 4u + 3u], 0);
  if (u.w + v.w == 0.0 && turn == 0) { return; }
  let before = settled[i];
  // Metres per unit: as told, or as measured now or earlier.
  let size = select(vec2f(select(length(before.u.xyz), length(u.xyz), u.w > 0.0), select(length(before.v.xyz), length(v.xyz), v.w > 0.0)), info.size, info.size.x > 0.0);
  var du = u.xyz;
  var dv = v.xyz;
  if (dot(du, du) < 1e-12) { du = before.u.xyz; }
  if (dot(dv, dv) < 1e-12) { dv = before.v.xyz; }
  if (dot(du, du) < 1e-12) { du = select(vec3f(1.0, 0.0, 0.0), across(dv), dot(dv, dv) > 1e-12); }
  if (dot(dv, dv) < 1e-12) { dv = across(du); }
  du = normalize(du);
  dv = normalize(dv);
  // An old direction gives way to a new one, and threads never fold up into one.
  if (u.w == 0.0 && v.w > 0.0) { du -= dv * dot(du, dv); }
  else { dv -= du * dot(du, dv) * select(1.0, 1.0 - 0.8 / max(abs(dot(du, dv)), 0.8), v.w > 0.0); }
  du = select(across(dv), normalize(du), dot(du, du) > 1e-6);
  dv = select(across(du), normalize(dv), dot(dv, dv) > 1e-6);
  settled[i] = Threads(vec4f(du * select(size.x, size.y, size.x <= 0.0), 1.0), vec4f(dv * select(size.y, size.x, size.y <= 0.0), 1.0));
  var n = vec3i(0);
  for (var k = 0u; k < 3u; k++) { n[k] = atomicLoad(&normals[i * 4u + k]); }
  if (all(n == vec3i(0))) { addNormal(i, normalize(cross(du, dv)) * f32(select(-1, 1, turn >= 0))); }
}
