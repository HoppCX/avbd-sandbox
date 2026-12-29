// A line drawing of a scene, made by the processor in a few milliseconds: ink on the colour of the page, near things over far ones. It is what a
// visitor sees while the graphics card is still being prepared, and all that a browser without WebGPU can show.
import { cameraFrame, dot, sub } from '../render/math.ts';
import { THEMES } from '../render/theme.ts';
import type { CameraState, ThemeName } from '../render/types.ts';
import { hullOf, hullReach } from '../math/hull.ts';
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import { groundHeight } from '../scene/ground.ts';
import type { Quat, SceneDesc, Vec3, VisualShape } from '../scene/types.ts';

/** Beyond this many pieces a drawing would take longer than the wait it is meant for. */
const MOST = 6000;
/** CSS pixels. */
const LINE = 0.9;
/** Share of ink in the lines, in the faces of a box that look up, to the light and away from it, and in the shadow on the ground. */
const TONES = { day: { line: 0.62, up: 0, light: 0.045, dark: 0.12, ground: 0.07 }, night: { line: 0.5, up: 0.16, light: 0.09, dark: 0.03, ground: -0.04 } } as const;
const PAPER: Readonly<Record<ThemeName, readonly [Vec3, Vec3]>> = { day: [[244, 241, 234], [28, 27, 24]], night: [[16, 23, 42], [236, 231, 218]] };
/** Points on a circle. */
const RING = 16;
/** Corners of a box face in the plane of its two axes, and of a box. */
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
const CUBE: readonly Vec3[] = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z): Vec3 => [x, y, z])));

interface Piece { body: number; pos: Vec3; rot: Quat; shape: VisualShape }
/** Where a body is now. */
export type PoseOf = (body: number) => { pos: Vec3; rot: Quat };

const mix = (theme: ThemeName, ink: number): string => {
  const [page, pen] = PAPER[theme];
  return `rgb(${page.map((c, i) => Math.round(c + (pen[i]! - c) * ink)).join(' ')})`;
};

const circle = (u: Vec3, v: Vec3): Vec3[] => Array.from({ length: RING }, (_, i) => {
  const angle = (i / RING) * 2 * Math.PI;
  return v3.addScaled(v3.scale(u, Math.cos(angle)), v, Math.sin(angle));
});

/** Half sides of a box that casts about the same shadow. Balls have a disc instead. */
function boxOf(shape: VisualShape): Vec3 {
  switch (shape.type) {
    case 'box': return shape.half;
    case 'capsule': case 'cylinder': return [shape.radius * 0.85, shape.halfLength + (shape.type === 'capsule' ? shape.radius * 0.7 : 0), shape.radius * 0.85];
    case 'torus': return [shape.radius * 0.8, shape.tube, shape.radius * 0.8];
    case 'hull': return v3.scale(hullReach(shape.points), 0.8);
    case 'sphere': case 'plane': return [0, 0, 0];
  }
}

/** Convex hull of points in the plane, always the same way round. */
function hull(points: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: typeof sorted): typeof sorted => {
    const out: typeof sorted = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2]!, out[out.length - 1]!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

export class Sketch {
  private readonly pieces: Piece[];
  private readonly ground: number | null;
  private readonly at: PoseOf;

  /** Null for scenes that are too large to be drawn like this. */
  static of(scene: SceneDesc, canvas: HTMLCanvasElement): Sketch | null {
    const triangles = scene.surfaces.reduce((n, s) => n + s.triangles.length / 3, 0);
    const context = canvas.getContext('2d');
    return context && scene.visuals.length + scene.springs.length + triangles <= MOST ? new Sketch(scene, canvas, context) : null;
  }

  private constructor(private readonly scene: SceneDesc, private readonly canvas: HTMLCanvasElement, private readonly pen: CanvasRenderingContext2D) {
    this.pieces = scene.visuals.filter((v) => v.shape.type !== 'plane');
    this.ground = groundHeight(scene);
    this.at = (body) => scene.bodies[body]!;
  }

  draw(camera: CameraState, theme: ThemeName, at: PoseOf = this.at): void {
    const { pen, canvas, scene } = this;
    const width = canvas.clientWidth, height = canvas.clientHeight, density = Math.min(2, window.devicePixelRatio || 1);
    if (!(width > 0 && height > 0)) return;
    const w = Math.round(width * density), h = Math.round(height * density);
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    pen.setTransform(density, 0, 0, density, 0, 0);
    pen.clearRect(0, 0, width, height);
    pen.lineJoin = 'round';

    const { viewProj: m, near, eye, forward, tanY } = cameraFrame(camera, width / height);
    const tone = TONES[theme], { sun } = THEMES[theme].lighting;
    const line = mix(theme, tone.line), paper = mix(theme, tone.up), sides = [mix(theme, tone.light), mix(theme, tone.dark)] as const;
    /** CSS pixels per metre at a distance of one metre. */
    const zoom = height / (2 * tanY);
    const depth = (p: Vec3): number => dot(sub(p, eye), forward);
    const project = (p: Vec3): [number, number] => {
      const clip = (r: number): number => m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!;
      const d = Math.max(near, clip(3));
      return [(clip(0) / d + 1) * 0.5 * width, (1 - clip(1) / d) * 0.5 * height];
    };
    const outline = (points: readonly Vec3[], closed = true): void => {
      pen.beginPath();
      points.forEach((p, i) => { const [x, y] = project(p); if (i === 0) pen.moveTo(x, y); else pen.lineTo(x, y); });
      if (closed) pen.closePath();
    };
    const face = (points: readonly Vec3[], fill: string): void => {
      outline(points);
      pen.fillStyle = fill;
      pen.fill();
      pen.strokeStyle = line;
      pen.lineWidth = LINE;
      pen.stroke();
    };
    /** A round bar: a broad stroke of ink with a narrower one of paper on it. */
    const bar = (points: readonly Vec3[], radius: number, d: number, closed: boolean, cap: CanvasLineCap): void => {
      const broad = Math.max(LINE, (2 * radius * zoom) / d);
      outline(points, closed);
      pen.lineCap = cap;
      pen.strokeStyle = line;
      pen.lineWidth = broad;
      pen.stroke();
      if (broad < 3 * LINE) return;
      pen.strokeStyle = sides[0];
      pen.lineWidth = broad - 2 * LINE;
      pen.stroke();
    };

    if (this.ground !== null) {
      const { ground } = this;
      const across = v3.normalize([sun[2], 0, -sun[0]]), disc = circle(across, v3.cross(sun, across));
      pen.beginPath();
      for (const { body, pos, rot, shape } of this.pieces) {
        const b = at(body), q = quat.mul(b.rot, rot), centre = v3.add(b.pos, quat.rotate(b.rot, pos)), half = boxOf(shape);
        const corners = shape.type === 'sphere' ? disc.map((c) => v3.scale(c, shape.radius)) : CUBE.map((c) => quat.rotate(q, v3.mul(c, half)));
        const outside = hull(corners.map((c) => {
          const p = v3.add(centre, c), fall = Math.max(0, p[1] - ground) / sun[1];
          return [p[0] - sun[0] * fall, p[2] - sun[2] * fall] as const;
        }));
        if (outside.some(([x, z]) => depth([x, ground, z]) < near)) continue;
        outside.forEach(([x, z], i) => { const p = project([x, ground, z]); if (i === 0) pen.moveTo(...p); else pen.lineTo(...p); });
        pen.closePath();
      }
      // As one shape, so that shadows on top of each other are not darker.
      pen.fillStyle = mix(theme, tone.ground);
      pen.fill();
    }

    const jobs: { d: number; draw: () => void }[] = [];
    const add = (centre: Vec3, draw: (d: number) => void): void => {
      const d = depth(centre);
      if (d > near) jobs.push({ d, draw: () => draw(d) });
    };
    for (const { body, pos, rot, shape } of this.pieces) {
      const b = at(body), q = quat.mul(b.rot, rot), centre = v3.add(b.pos, quat.rotate(b.rot, pos));
      const axis = (k: number, length: number): Vec3 => quat.rotate(q, [k === 0 ? length : 0, k === 1 ? length : 0, k === 2 ? length : 0]);
      switch (shape.type) {
        case 'box': add(centre, () => {
          const arms = shape.half.map((s, k) => axis(k, s)) as [Vec3, Vec3, Vec3];
          for (let k = 0; k < 3; k++) {
            const side = dot(sub(centre, eye), arms[k]!) > 0 ? -1 : 1;
            const middle = v3.addScaled(centre, arms[k]!, side), normal = v3.scale(arms[k]!, side / shape.half[k]!);
            if (dot(sub(middle, eye), normal) >= 0) continue;
            const u = arms[(k + 1) % 3]!, v = arms[(k + 2) % 3]!;
            face(CORNERS.map(([a, c]) => v3.addScaled(v3.addScaled(middle, u, a), v, c)), normal[1] > 0.6 ? paper : sides[normal[0] * sun[0] + normal[2] * sun[2] > 0 ? 0 : 1]);
          }
        }); break;
        case 'sphere': add(centre, (d) => {
          const [x, y] = project(centre);
          pen.beginPath();
          const radius = (shape.radius * zoom) / d;
          pen.arc(x, y, radius, 0, 2 * Math.PI);
          pen.fillStyle = sides[0];
          pen.fill();
          pen.strokeStyle = line;
          pen.lineWidth = LINE;
          pen.stroke();
          // A few strokes along the edge that lies in the shade make a ball of the circle.
          for (let k = 1; k <= 4 && radius > 14; k++) {
            pen.beginPath();
            pen.arc(x, y, radius * (1 - 0.055 * k), 0.1 + 0.11 * k, 1.5 - 0.11 * k);
            pen.lineWidth = LINE * (1 - 0.15 * k);
            pen.stroke();
          }
        }); break;
        case 'hull': add(centre, () => {
          const { vertices, faces } = hullOf(shape.points), corners = vertices.map((p) => v3.add(centre, quat.rotate(q, p)));
          for (const { normal: own, loop } of faces) {
            const normal = quat.rotate(q, own);
            if (dot(sub(corners[loop[0]!]!, eye), normal) >= 0) continue;
            face(loop.map((i) => corners[i]!), normal[1] > 0.6 ? paper : sides[normal[0] * sun[0] + normal[2] * sun[2] > 0 ? 0 : 1]);
          }
        }); break;
        case 'capsule': case 'cylinder': add(centre, (d) => {
          const arm = axis(1, shape.halfLength);
          bar([v3.sub(centre, arm), v3.add(centre, arm)], shape.radius, d, false, shape.type === 'capsule' ? 'round' : 'butt');
        }); break;
        case 'torus': add(centre, (d) => {
          bar(circle(axis(0, shape.radius), axis(2, shape.radius)).map((p) => v3.add(centre, p)), shape.tube, d, true, 'butt');
        }); break;
        case 'plane': break;
      }
    }
    for (const s of scene.springs) {
      if (!(s.radius > 0)) continue;
      const a = at(s.bodyA), b = at(s.bodyB);
      const from = v3.add(a.pos, quat.rotate(a.rot, s.anchorA)), to = v3.add(b.pos, quat.rotate(b.rot, s.anchorB));
      add(v3.lerp(from, to, 0.5), (d) => bar([from, to], s.radius, d, false, 'round'));
    }
    for (const { triangles } of scene.surfaces) {
      for (let t = 0; t < triangles.length; t += 3) {
        const corners = [0, 1, 2].map((k) => at(triangles[t + k]!).pos) as [Vec3, Vec3, Vec3];
        add(v3.scale(v3.add(v3.add(corners[0], corners[1]), corners[2]), 1 / 3), () => face(corners, sides[0]));
      }
    }
    jobs.sort((a, b) => b.d - a.d);
    for (const job of jobs) job.draw();
  }
}
