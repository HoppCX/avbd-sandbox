// Cuts the triangles that have lost an edge, see skin_torn.wgsl.
#import "render/common"

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> triangles: array<u32>;
@group(0) @binding(2) var<storage, read> uvs: array<vec2f>;
@group(0) @binding(3) var<storage, read> positions: array<vec4f>;
@group(0) @binding(4) var<storage, read> threads: array<Threads>;
@group(0) @binding(5) var<storage, read> torn: TornList;
@group(0) @binding(6) var<storage, read_write> pieces: array<PieceVertex>;
@group(0) @binding(7) var<storage, read_write> drawing: Drawing;

#import "render/piece"

struct Drawing { vertices: atomic<u32>, instances: u32, firstVertex: u32, firstInstance: u32 }

/// A thread this much longer than it was holds nothing together that one could see. Only next to one that has broken.
const SPENT: f32 = 1.6;
/// Loose ends on each stretch of a border, and how thick they are, in metres.
const FRINGE: u32 = 3u;
const THREAD: f32 = 0.0018;

struct Corner { p: vec3f, uv: vec2f, threads: Threads }

/// The middle of the edge from `a` to `b`, as `a` carries it along. As long as the other half has hardly moved the two agree on one point. w says how
/// far they have parted.
fn halfWay(a: Corner, b: Corner) -> vec4f {
  let d = b.uv - a.uv;
  let mine = a.p + 0.5 * (a.threads.u.xyz * d.x + a.threads.v.xyz * d.y);
  let other = b.p - 0.5 * (b.threads.u.xyz * d.x + b.threads.v.xyz * d.y);
  let parted = apart(mine, other, restOf(a, b));
  return vec4f(mix(0.5 * (mine + other), mine, parted), parted);
}

fn restOf(a: Corner, b: Corner) -> f32 {
  let d = b.uv - a.uv;
  return length(vec2f(d.x * max(length(a.threads.u.xyz), length(b.threads.u.xyz)), d.y * max(length(a.threads.v.xyz), length(b.threads.v.xyz))));
}

fn apart(a: vec3f, b: vec3f, rest: f32) -> f32 { return smoothstep(0.08, 0.3, distance(a, b) / max(rest, 1e-9)); }

/// A stretch of torn border from `a`, which is held by a corner at `holdA`, to `b`.
struct Border { a: PieceVertex, b: PieceVertex, holdA: vec3f, holdB: vec3f, threads: Threads, parted: f32 }

var<private> out: array<PieceVertex, 12 + 4 * 3 * FRINGE>;

/// Loose ends of the threads that ran across: thin, tapering, no two alike, and hanging a little. They come out as the cut opens.
fn fray(at: u32, border: Border, cell: f32, seed: u32) {
  let run = border.b.p - border.a.p;
  let long_ = length(run);
  let u = normalize(border.threads.u.xyz);
  let v = normalize(border.threads.v.xyz);
  let middle = 0.5 * (border.a.p + border.b.p - border.holdA - border.holdB);
  for (var k = 0u; k < FRINGE; k++) {
    let random = vec4f(hash11(seed + 4u * k), hash11(seed + 4u * k + 1u), hash11(seed + 4u * k + 2u), hash11(seed + 4u * k + 3u));
    let s = (f32(k) + 0.15 + 0.7 * random.x) / f32(FRINGE);
    let base = border.a.p + s * run;
    // Of the two families the one that is cut more squarely frays more.
    let steep = vec2f(length(cross(run, u)), length(cross(run, v)));
    let alongU = random.y * (steep.x + steep.y) < steep.x;
    var way = select(v, u, alongU);
    way *= select(-1.0, 1.0, dot(way, middle) >= 0.0);
    let sideways = select(u, v, alongU) * (random.z - 0.5) * 1.7 - vec3f(0.0, 0.35, 0.0);
    let reach = cell * border.parted * mix(0.05, 0.24, random.w);
    let half = run / max(long_, 1e-9) * min(0.5 * THREAD, 0.1 * long_);
    let code = select(border.a.code, border.b.code, distance(base, border.holdB) < distance(base, border.holdA)) | LOOSE;
    out[at + 3u * k] = PieceVertex(base - half, code);
    out[at + 3u * k + 1u] = PieceVertex(base + half, code);
    out[at + 3u * k + 2u] = PieceVertex(base + normalize(way + sideways) * reach, code);
  }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= torn.count) { return; }
  let item = torn.list[id.x];
  let t = item & ((1u << BROKEN_SHIFT) - 1u);
  let v = vec3u(triangles[t * 3u], triangles[t * 3u + 1u], triangles[t * 3u + 2u]);
  var c: array<Corner, 3>;
  for (var k = 0u; k < 3u; k++) { c[k] = Corner(positions[v[k]].xyz, uvs[t * 3u + k], threads[v[k]]); }
  var open = vec3<bool>(((item >> BROKEN_SHIFT) & 1u) != 0u, ((item >> BROKEN_SHIFT) & 2u) != 0u, ((item >> BROKEN_SHIFT) & 4u) != 0u);
  var rest = vec3f(0.0);
  for (var k = 0u; k < 3u; k++) {
    let j = (k + 1u) % 3u;
    rest[k] = restOf(c[k], c[j]);
    if (distance(c[k].p, c[j].p) > SPENT * rest[k]) { open[k] = true; }
  }
  // `after[k]` lies half way from corner k to the next one, `before[k]` to the one before it.
  var after: array<vec4f, 3>;
  var before: array<vec4f, 3>;
  for (var k = 0u; k < 3u; k++) {
    after[k] = halfWay(c[k], c[(k + 1u) % 3u]);
    before[k] = halfWay(c[k], c[(k + 2u) % 3u]);
  }
  var borders: array<Border, 4>;
  var sides = 0u;
  var n = 0u;
  let count = countOneBits(select(0u, 1u, open.x) | select(0u, 2u, open.y) | select(0u, 4u, open.z));
  if (count == 1u) {
    // A slit from the middle of the broken edge to the corner that holds both sides.
    let i = select(select(2u, 1u, open.y), 0u, open.x);
    let j = (i + 1u) % 3u;
    let k = (i + 2u) % 3u;
    out[0] = PieceVertex(c[i].p, codeOf(t, i, SELF)); out[1] = PieceVertex(after[i].xyz, codeOf(t, i, NEXT)); out[2] = PieceVertex(c[k].p, codeOf(t, k, SELF));
    out[3] = PieceVertex(before[j].xyz, codeOf(t, j, LAST)); out[4] = PieceVertex(c[j].p, codeOf(t, j, SELF)); out[5] = PieceVertex(c[k].p, codeOf(t, k, SELF));
    borders[0] = Border(out[1], out[2], c[i].p, c[i].p, c[i].threads, after[i].w);
    borders[1] = Border(out[3], out[5], c[j].p, c[j].p, c[j].threads, before[j].w);
    n = 6u;
    sides = 2u;
  } else if (count == 2u) {
    // Corners i and j are still tied to each other, k is alone.
    let i = select(select(2u, 1u, !open.y), 0u, !open.x);
    let j = (i + 1u) % 3u;
    let k = (i + 2u) % 3u;
    let a = PieceVertex(c[i].p, codeOf(t, i, SELF));
    let b = PieceVertex(after[j].xyz, codeOf(t, j, NEXT));
    out[0] = a; out[1] = PieceVertex(c[j].p, codeOf(t, j, SELF)); out[2] = b;
    out[3] = a; out[4] = b; out[5] = PieceVertex(before[i].xyz, codeOf(t, i, LAST));
    out[6] = PieceVertex(c[k].p, codeOf(t, k, SELF)); out[7] = PieceVertex(after[k].xyz, codeOf(t, k, NEXT)); out[8] = PieceVertex(before[k].xyz, codeOf(t, k, LAST));
    borders[0] = Border(b, out[5], c[j].p, c[i].p, c[i].threads, min(after[j].w, before[i].w));
    borders[1] = Border(out[7], out[8], c[k].p, c[k].p, c[k].threads, min(after[k].w, before[k].w));
    n = 9u;
    sides = 2u;
  } else {
    // Three shares that meet in the middle of the longest edge, which is the diagonal of a cell of the weave: so all cuts run along threads.
    let i = select(select(2u, 1u, rest.y >= rest.z), 0u, rest.x >= max(rest.y, rest.z));
    let j = (i + 1u) % 3u;
    let k = (i + 2u) % 3u;
    let d = 0.5 * (c[i].uv + c[j].uv) - c[k].uv;
    let mine = c[k].p + c[k].threads.u.xyz * d.x + c[k].threads.v.xyz * d.y;
    let theirs = 0.5 * (after[i].xyz + before[j].xyz);
    let middle = PieceVertex(mix(theirs, mine, apart(mine, theirs, rest[i])), codeOf(t, k, FAR_SIDE));
    out[0] = PieceVertex(c[i].p, codeOf(t, i, SELF)); out[1] = PieceVertex(after[i].xyz, codeOf(t, i, NEXT)); out[2] = PieceVertex(before[i].xyz, codeOf(t, i, LAST));
    out[3] = PieceVertex(c[j].p, codeOf(t, j, SELF)); out[4] = PieceVertex(after[j].xyz, codeOf(t, j, NEXT)); out[5] = PieceVertex(before[j].xyz, codeOf(t, j, LAST));
    let corner = PieceVertex(c[k].p, codeOf(t, k, SELF));
    out[6] = corner; out[7] = PieceVertex(after[k].xyz, codeOf(t, k, NEXT)); out[8] = middle;
    out[9] = corner; out[10] = middle; out[11] = PieceVertex(before[k].xyz, codeOf(t, k, LAST));
    borders[0] = Border(out[1], out[2], c[i].p, c[i].p, c[i].threads, min(after[i].w, before[i].w));
    borders[1] = Border(out[4], out[5], c[j].p, c[j].p, c[j].threads, min(after[j].w, before[j].w));
    borders[2] = Border(out[7], middle, c[k].p, c[k].p, c[k].threads, after[k].w);
    borders[3] = Border(middle, out[11], c[k].p, c[k].p, c[k].threads, before[k].w);
    n = 12u;
    sides = 4u;
  }
  // Cloth in shreds has enough borders without a fringe, and there would be no room for it.
  if (torn.count * (12u + 4u * 3u * FRINGE) <= arrayLength(&pieces)) {
    let cell = min(rest.x, min(rest.y, rest.z));
    for (var k = 0u; k < sides; k++) {
      if (borders[k].parted <= 0.0) { continue; }
      fray(n, borders[k], cell, (t * 4u + k) * 64u);
      n += 3u * FRINGE;
    }
  }
  let first = atomicAdd(&drawing.vertices, n);
  for (var k = 0u; k < n; k++) { pieces[first + k] = out[k]; }
}
