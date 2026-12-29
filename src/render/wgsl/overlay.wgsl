// Diagnostics and tool feedback, drawn on the finished picture at canvas resolution. Every mark is one screen-space quad
// whose shape (round-capped line, disc, arrow) is a signed distance in pixels, so it is smooth without multisampling.
// Parts hidden behind the scene stay visible as a faint trace.
#import "render/common"
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var visibility: texture_2d<f32>;

struct GizmoLine {
  a: vec3f, width: f32,
  b: vec3f, alpha: f32,
  color: vec3f, dash: f32,
  bodyA: u32, bodyB: u32, _p0: u32, _p1: u32,   // whose frame an end is in, NONE: the world
}
struct GizmoSphere { center: vec3f, radius: f32, color: vec3f, alpha: f32 }

@group(1) @binding(0) var<storage, read> lines: array<GizmoLine>;
@group(1) @binding(0) var<storage, read> spheres: array<GizmoSphere>;
@group(1) @binding(0) var<storage, read> nodes: array<Aabb>;
@group(1) @binding(0) var<storage, read> joints: array<Joint>;
@group(1) @binding(0) var<storage, read> springs: array<Spring>;
@group(1) @binding(0) var<storage, read> manifolds: array<Manifold>;
@group(1) @binding(1) var<storage, read> posesPrev: array<Pose>;
@group(1) @binding(2) var<storage, read> posesCurr: array<Pose>;
@group(1) @binding(3) var<storage, read> bodies: array<Body>;
struct Blade { a: vec3f, _p0: f32, b: vec3f, _p1: f32, c: vec3f, _p2: f32, color: vec3f, _p3: f32 }
@group(2) @binding(0) var<uniform> blade: Blade;

/// A clear blue: no pigment in the scenes comes close, so force arrows read on brick as well as on ink.
const FORCE: vec4f = vec4f(0.07, 0.5, 0.72, 0.95);
const LINE: u32 = 0u;
const ARROW: u32 = 1u;
/// Above this, the kind is the length of the dashes in widths, added to it.
const DASHED: f32 = 2.0;

struct Mark {
  @builtin(position) clip: vec4f,
  @location(0) along: vec2f,                              // pixels from a towards b, and across
  @location(1) invDepth: f32,
  @location(2) @interpolate(flat) shape: vec3f,           // length and width in pixels, kind
  @location(3) @interpolate(flat) color: vec4f,
}

fn nothing() -> Mark { return Mark(vec4f(0.0, 0.0, -1.0, 1.0), vec2f(0.0), 0.0, vec3f(0.0), vec4f(0.0)); }

/// Widths are in pixels of a 1080-line canvas and grow with larger ones.
fn mark(vid: u32, a0: vec3f, b0: vec3f, width0: f32, color: vec4f, kind: u32) -> Mark { return dashed(vid, a0, b0, width0, color, f32(kind)); }
fn dashed(vid: u32, a0: vec3f, b0: vec3f, width0: f32, color: vec4f, kind: f32) -> Mark {
  var a = a0;
  var b = b0;
  let near = frame.eye.w * 1.01;
  let da = dot(a - frame.eye.xyz, frame.forward.xyz);
  let db = dot(b - frame.eye.xyz, frame.forward.xyz);
  if (da < near && db < near) { return nothing(); }
  if (da < near) { a = mix(a, b, (near - da) / (db - da)); }
  if (db < near) { b = mix(b, a, (near - db) / (da - db)); }
  let ca = frame.views[0] * vec4f(a, 1.0);
  let cb = frame.views[0] * vec4f(b, 1.0);
  let toPx = 0.5 * frame.canvas.xy;
  let pa = ca.xy / ca.w * toPx;
  let pb = cb.xy / cb.w * toPx;
  let width = width0 * max(1.0, frame.canvas.y / 1080.0);
  let span = pb - pa;
  let len = length(span);
  let dir = select(vec2f(1.0, 0.0), span / max(len, 1e-5), len > 1e-3);
  let pad = width * select(0.5, 2.0, kind == f32(ARROW)) + 1.5;
  let corner = vec2f(f32(vid == 1u || vid == 2u || vid == 4u), select(-1.0, 1.0, vid == 2u || vid == 4u || vid == 5u));
  let x = mix(-pad, len + pad, corner.x);
  let y = corner.y * pad;
  let p = pa + dir * x + vec2f(-dir.y, dir.x) * y;
  let t = saturate(x / max(len, 1e-3));
  return Mark(vec4f(p / toPx, 0.5, 1.0), vec2f(x, y), mix(1.0 / ca.w, 1.0 / cb.w, t), vec3f(len, width, kind), color);
}

@fragment fn markColor(m: Mark) -> @location(0) vec4f {
  let len = m.shape.x;
  let r = 0.5 * m.shape.y;
  let x = m.along.x;
  let y = abs(m.along.y);
  var d: f32;
  if (m.shape.z < 0.5) {
    d = length(vec2f(x - clamp(x, 0.0, len), y)) - r;
  } else if (m.shape.z > DASHED) {
    let dash = (m.shape.z - DASHED) * m.shape.y;
    let along = x - 2.0 * dash * floor(clamp(x, 0.0, len) / (2.0 * dash));
    d = length(vec2f(along - clamp(along, 0.0, dash), y)) - r;
  } else {
    let head = min(7.0 * r, 0.6 * len);
    let shaft = length(vec2f(x - clamp(x, 0.0, max(len - head, 0.0)), y)) - r;
    let tip = max((y - (len - x) * 0.45) * 0.91, len - head - x);
    d = min(shaft, tip);
  }
  let at = vec2i(m.clip.xy * frame.canvas.zw * frame.viewport.xy);
  let hidden = textureLoad(visibility, at, 0).b < 0.995 / m.invDepth;
  let alpha = m.color.a * saturate(0.5 - d) * select(1.0, 0.16, hidden);
  return vec4f(m.color.rgb * alpha, alpha);
}

@vertex fn gizmoLine(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Mark {
  let l = lines[iid];
  return dashed(vid, placed(l.a, l.bodyA), placed(l.b, l.bodyB), l.width, vec4f(l.color, l.alpha), select(0.0, DASHED + l.dash, l.dash > 0.0));
}

fn placed(p: vec3f, body: u32) -> vec3f {
  if (body == NONE) { return p; }
  let pose = blendPose(posesPrev[body], posesCurr[body], frame.alpha);
  return pose.p.xyz + qrot(pose.q, p);
}

/// Where a segment goes through the blade, w = 1, or nowhere, w = 0. The same test as in gpu/wgsl/link_edit.wgsl.
fn severed(p: vec3f, q: vec3f) -> vec4f {
  let n = cross(blade.b - blade.a, blade.c - blade.a);
  let hp = dot(n, p - blade.a);
  let hq = dot(n, q - blade.a);
  if (hp * hq > 0.0 || hp == hq) { return vec4f(0.0); }
  let x = mix(p, q, hp / (hp - hq));
  let u = dot(n, cross(blade.b - blade.a, x - blade.a));
  let v = dot(n, cross(blade.c - blade.b, x - blade.b));
  let w = dot(n, cross(blade.a - blade.c, x - blade.c));
  return select(vec4f(0.0), vec4f(x, 1.0), min(u, min(v, w)) >= 0.0);
}
fn bladeMark(vid: u32, at: vec4f, width: f32) -> Mark {
  if (at.w == 0.0) { return nothing(); }
  return mark(vid, at.xyz, at.xyz, width, vec4f(blade.color, 1.0), LINE);
}
fn free(body: u32) -> bool { return (bodies[body].flags & (BF_DYNAMIC | BF_DEAD)) == BF_DYNAMIC; }

@vertex fn severedJoint(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Mark {
  let j = joints[iid];
  if ((j.flags & JF_BROKEN) != 0u) { return nothing(); }
  let middle = placed(j.rA, j.bodyA);
  let first = severed(placed(vec3f(0.0), j.bodyA), middle);
  if (free(j.bodyA) && first.w > 0.0) { return bladeMark(vid, first, 8.0); }
  if (!free(j.bodyB)) { return nothing(); }
  return bladeMark(vid, severed(middle, placed(vec3f(0.0), j.bodyB)), 8.0);
}

@vertex fn severedSpring(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Mark {
  let s = springs[iid];
  if ((s.flags & SF_BROKEN) != 0u) { return nothing(); }
  return bladeMark(vid, severed(placed(s.rA, s.bodyA), placed(s.rB, s.bodyB)), 5.0);
}

@vertex fn bvhEdge(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Mark {
  let node = nodes[iid / 12u];
  if (node.lo.x > node.hi.x) { return nothing(); }
  let edge = iid % 12u;
  let axis = edge / 4u;
  var t: vec3f;
  t[(axis + 1u) % 3u] = f32(edge & 1u);
  t[(axis + 2u) % 3u] = f32((edge >> 1u) & 1u);
  let a = mix(node.lo.xyz, node.hi.xyz, t);
  t[axis] = 1.0;
  let b = mix(node.lo.xyz, node.hi.xyz, t);
  // Leaves are drawn faint and cool, coarser levels stronger and warmer.
  var level = 0u;
  var first = 0u;
  for (var n = frame.bvhLeaves; n > 1u && iid / 12u >= first + n; n /= 4u) { first += n; level++; }
  let top = max(1.0, log2(f32(max(frame.bvhLeaves, 4u))) * 0.5);
  let h = f32(level) / top;
  let color = mix(vec3f(0.18, 0.5, 0.66), vec3f(0.86, 0.36, 0.2), h);
  return mark(vid, a, b, 0.9 + h, vec4f(color, 0.3 + 0.5 * h), LINE);
}

@vertex fn jointMark(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Mark {
  let j = joints[iid / 4u];
  if ((j.flags & JF_BROKEN) != 0u || j.bodyA == j.bodyB) { return nothing(); }
  let a = blendPose(posesPrev[j.bodyA], posesCurr[j.bodyA], frame.alpha);
  let b = blendPose(posesPrev[j.bodyB], posesCurr[j.bodyB], frame.alpha);
  let pa = a.p.xyz + qrot(a.q, j.rA);
  let pb = b.p.xyz + qrot(b.q, j.rB);
  // Colour runs from calm teal to alarm red as the joint nears its breaking load.
  let color = mix(vec3f(0.1, 0.52, 0.55), vec3f(0.85, 0.2, 0.13), saturate(j.peak));
  let mode = (j.flags >> JF_ANG_SHIFT) & 3u;
  switch iid % 4u {
    case 0u: { return mark(vid, a.p.xyz, pa, 1.3, vec4f(color, 0.55), LINE); }
    case 1u: { return mark(vid, b.p.xyz, pb, 1.3, vec4f(color, 0.55), LINE); }
    case 2u: {
      // Hinges and cones show their axis.
      if (mode < 2u) { return nothing(); }
      let axis = qrot(qmul(a.q, j.qA), vec3f(1.0, 0.0, 0.0)) * 0.02 * frame.forward.w;
      return mark(vid, pa - axis, pa + axis, 2.6, vec4f(0.93, 0.62, 0.16, 0.95), LINE);
    }
    default: { return mark(vid, pa, pb, 7.0, vec4f(color, 0.95), LINE); }
  }
}

/// Eight marks per manifold: a disc and a force arrow for each of up to four contacts.
@vertex fn contactMark(@builtin(vertex_index) vertex: u32, @builtin(instance_index) iid: u32) -> Mark {
  let slot = vertex / 6u;
  let c = slot / 2u;
  if (c >= manifolds[iid].count) { return nothing(); }
  let a = manifolds[iid].bodyA;
  let b = manifolds[iid].bodyB;
  let n = manifolds[iid].n;
  let lambda = manifolds[iid].c[c].lambdaN;
  let p = mix(posesPrev[a].p.xyz, posesCurr[a].p.xyz, frame.alpha) + manifolds[iid].c[c].rA;
  let active_ = lambda > 0.0;
  if ((slot & 1u) == 0u) {
    let color = select(vec4f(0.45, 0.5, 0.58, 0.6), FORCE, active_);
    return mark(vertex % 6u, p, p, select(4.0, 5.5, active_), color, LINE);
  }
  if (!active_) { return nothing(); }
  // Length grows with the square root of the force in units of the lighter body's weight: a stack's base stays on screen.
  let ma = bodies[a].x0p.w;
  let mb = bodies[b].x0p.w;
  let mass = select(min(ma, mb), max(ma, mb), min(ma, mb) <= 0.0);
  let length = frame.forward.w * 0.035 * min(sqrt(lambda / max(mass * 9.81, 1e-6)), 5.0);
  // The force on the upper partner, which is the one being carried.
  let up = select(-n, n, n.y > 0.0);
  return mark(vertex % 6u, p, p + up * length, 2.0, FORCE, ARROW);
}

struct Ball {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat) index: u32,
}

@vertex fn gizmoSphere(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> Ball {
  let s = spheres[iid];
  let corner = vec2f(select(-1.0, 1.0, vid == 1u || vid == 2u || vid == 4u), select(-1.0, 1.0, vid == 2u || vid == 4u || vid == 5u));
  let to = s.center - frame.eye.xyz;
  let dist2 = dot(to, to);
  let r2 = s.radius * s.radius;
  // From inside, or close by, the ball can cover anything: use the whole screen.
  if (dist2 < 1.3 * r2) { return Ball(vec4f(corner, 0.5, 1.0), iid); }
  if (dot(to, frame.forward.xyz) < -s.radius) { return Ball(vec4f(0.0, 0.0, -1.0, 1.0), iid); }
  // A quad facing the eye that contains the tangent cone's cross-section at the centre.
  let w = to / sqrt(dist2);
  let u = normalize(cross(w, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(w.y) > 0.9)));
  let reach = s.radius / sqrt(1.0 - r2 / dist2);
  let p = frame.views[0] * vec4f(s.center + (u * corner.x + cross(u, w) * corner.y) * reach, 1.0);
  return Ball(vec4f(p.xy, 0.5 * p.w, p.w), iid);
}

@fragment fn sphereColor(b: Ball) -> @location(0) vec4f {
  let s = spheres[b.index];
  let uv = b.clip.xy * frame.canvas.zw;
  let dir = worldAt(vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0), 1.0) - frame.eye.xyz;
  let len = length(dir);
  let ray = dir / len;
  let oc = frame.eye.xyz - s.center;
  let along = dot(oc, ray);
  let miss = length(oc - along * ray);
  let px = length(oc) / frame.right.w;
  let cover = saturate((s.radius - miss) / px + 0.5);
  if (cover <= 0.0) { discard; }
  let chord = sqrt(max(s.radius * s.radius - miss * miss, 0.0));
  let scene = textureLoad(visibility, vec2i(uv * frame.viewport.xy), 0).b * len;
  let front = -along - chord;
  let back = -along + chord;
  // Rim like a soap film, plus a bright ring where the scene cuts through the ball.
  let rim = pow(miss / s.radius, 6.0);
  let hit = frame.eye.xyz + ray * scene;
  let ring = 1.0 - smoothstep(0.0, max(0.02 * s.radius, 2.0 * px), abs(length(hit - s.center) - s.radius));
  let shell = (0.1 + 0.9 * rim) * (select(0.0, 0.6, front > 0.0 && front < scene) + select(0.0, 0.4, back > 0.0 && back < scene));
  let alpha = saturate(max(shell, ring * 0.9)) * s.alpha * cover;
  return vec4f(s.color * alpha, alpha);
}
