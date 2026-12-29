// What the pointer does to the world. Input decides whether a gesture belongs to a tool or to the camera; a tool only sees strokes:
// begin, any number of moves, end.
import * as v3 from '../math/vec.ts';
import type { GizmoLine, GizmoSphere } from '../render/types.ts';
import type { SpawnSpec, Vec3 } from '../scene/types.ts';
import type { PickHit, SimWorld } from '../sim/types.ts';
import { ACCENTS } from '../ui/palette.ts';
import type { OrbitCamera, Ray } from './camera.ts';
import { SPAWN_MATERIALS, type AppState, type ToolId } from './state.ts';

/** Seconds a button is held before throw and spawn start repeating, and between repeats. */
const REPEAT_AFTER = 0.35;
const REPEAT_EVERY = { throw: 0.16, spawn: 0.09 } as const;
const BALL_DENSITY = 3000;
/** Seconds the trace of the knife stays visible. */
const TRACE_LIFE = 0.25;

/** Of the balls one throws. */
const RED: Vec3 = [0.82, 0.33, 0.22];
const COOL: Vec3 = [0.25, 0.5, 0.75];

/** CSS pixels by which a body hangs above the finger that holds it, so that the finger does not hide it. */
const ABOVE_FINGER = 46;
/** Nobody hits a thread or the link of a chain with a fingertip. CSS pixels around it in which something to hold still counts, and rays spent on looking. */
const FINGERTIP = 14;
const AROUND = 6;

interface Stroke {
  tool: ToolId;
  x: number;
  y: number;
  /** Where a finger came down; null for a mouse, which hides nothing. */
  finger: { x: number; y: number } | null;
  ray: Ray;
  held: number;
  nextRepeat: number;
  /** The first pick of the stroke. */
  start: PickHit | null;
  /** Latest hit under the cursor, for tools that follow it. */
  hit: PickHit | null;
  picking: boolean;
  ended: boolean;
  /** Ended without taking effect. */
  cancelled: boolean;
}

export class Tools {
  /** Drawn by the renderer on top of the scene. */
  readonly lines: GizmoLine[] = [];
  readonly spheres: GizmoSphere[] = [];
  highlight = -1;

  private stroke: Stroke | null = null;
  private hover: { x: number; y: number } | null = null;
  private hoverHit: PickHit | null = null;
  private hoverBusy = false;
  private grabbed: { body: number; depth: number; target: Vec3 } | null = null;
  private linking = false;
  private picks = 0;
  /** Clicks on the drawing of a scene that is still on its way. */
  private early: { x: number; y: number }[] = [];
  private trace: { a: Vec3; b: Vec3; age: number }[] = [];

  constructor(private readonly state: AppState, private readonly camera: OrbitCamera, private readonly world: () => SimWorld | null) {}

  /** True while a body hangs on the cursor; the wheel then pushes and pulls it. */
  get holding(): boolean { return this.grabbed !== null; }

  /** True while a stroke is under way or its last effect is still being worked out. */
  get busy(): boolean { return this.stroke !== null || this.linking; }

  /** True while the answer to a pick is still on its way from the GPU. */
  get waiting(): boolean { return this.picks > 0; }

  /** The second colour of the page, also for what is drawn into the scene. */
  get accent(): Vec3 { return ACCENTS[this.state.view.value.theme]; }

  /** Resolves to false when there is nothing here for the tool to work on, so that the gesture can turn the camera instead. */
  async begin(x: number, y: number, finger = false): Promise<boolean> {
    const world = this.world(), tool = this.state.tool.value;
    if (this.state.lab.value?.tools?.includes(tool) === false) return false;
    if (!world) {
      if (tool === 'grab' || tool === 'cut' || tool === 'link') return false;
      this.early.push({ x, y });
      return true;
    }
    const ray = this.camera.ray(x, y);
    const stroke: Stroke = {
      tool, x, y, finger: finger ? { x, y } : null, ray, held: 0, nextRepeat: REPEAT_AFTER, start: null, hit: null, picking: false, ended: false, cancelled: false,
    };
    this.stroke = stroke;
    this.hoverHit = null;
    if (stroke.tool === 'cut') return true;
    if (stroke.tool === 'throw') {
      this.throwBall(world, ray);
      return true;
    }
    // Until the solver is there nothing can be pulled, and the camera is all there is to play with.
    if (stroke.tool === 'grab' && world.progress < 1) return this.nothing(stroke);
    const hit = await (finger && ['grab', 'link', 'remove'].includes(stroke.tool) ? this.feel(world, x, y) : this.pick(world, ray));
    if (world !== this.world() || stroke.cancelled) return false;
    stroke.start = hit;
    stroke.hit = hit;
    const usable = hit !== null && (hit.dynamic || stroke.tool === 'spawn' || stroke.tool === 'blast' || stroke.tool === 'link');
    if (!usable) return this.nothing(stroke);
    // Quicker than the graphics card could tell what was under the hand.
    if (stroke.ended && stroke.tool === 'link') void this.link(world, stroke, hit);
    if (stroke.ended && stroke.tool !== 'spawn' && stroke.tool !== 'blast' && stroke.tool !== 'remove') return true;
    switch (stroke.tool) {
      case 'grab': {
        const depth = v3.dot(v3.sub(hit.point, ray.origin), this.camera.basis().forward);
        this.grabbed = { body: hit.body, depth, target: hit.point };
        world.grab(hit.body, hit.local, hit.point);
        this.follow(world);
        break;
      }
      case 'spawn': this.spawn(world, hit); break;
      case 'blast': if (this.state.toolOptions.value.blast.kind === 'blast') this.blast(world, hit.point); break;
      case 'remove': world.remove(hit.body); break;
      default: break;
    }
    return true;
  }

  private nothing(stroke: Stroke): false {
    if (this.stroke === stroke) this.stroke = null;
    return false;
  }

  move(x: number, y: number): void {
    const world = this.world(), { stroke } = this;
    if (!stroke || !world) return;
    const before = stroke.ray;
    stroke.x = x;
    stroke.y = y;
    stroke.ray = this.camera.ray(x, y);
    if (stroke.tool === 'grab') this.follow(world);
    if (stroke.tool === 'cut') {
      const { origin } = stroke.ray;
      const reach = this.camera.focusDistance * 20 + 100;
      world.cut(origin, v3.addScaled(origin, before.direction, reach), v3.addScaled(origin, stroke.ray.direction, reach));
      const near = this.camera.focusDistance * 0.5;
      this.trace.push({ a: v3.addScaled(origin, before.direction, near), b: v3.addScaled(origin, stroke.ray.direction, near), age: 0 });
    }
  }

  end(): void {
    const world = this.world(), { stroke } = this;
    this.stroke = null;
    this.drop();
    if (!stroke) return;
    stroke.ended = true;
    if (stroke.tool === 'link' && stroke.start && world) void this.link(world, stroke, stroke.start);
  }

  /** Abandons the stroke, for example because a second finger came down. */
  cancel(): void {
    if (this.stroke) this.stroke.ended = this.stroke.cancelled = true;
    this.stroke = null;
    this.drop();
  }

  /** Forgets everything about the previous world. */
  clear(): void {
    this.cancel();
    this.hoverHit = null;
    this.highlight = -1;
    this.trace = [];
  }

  /** Pushes the held body away from the viewer (factor > 1) or pulls it closer. */
  reel(factor: number): void {
    const world = this.world();
    if (!this.grabbed || !world) return;
    this.grabbed.depth = Math.min(500, Math.max(0.3, this.grabbed.depth * factor));
    this.follow(world);
  }

  /** Where a mouse rests without a button; null when it left. */
  point(at: { x: number; y: number } | null): void {
    this.hover = at;
    if (!at) this.hoverHit = null;
  }

  /** Once per simulated tick: fields that act for as long as the button is down. */
  tick(dt: number): void {
    const world = this.world(), { stroke } = this;
    const { kind, radius, strength } = this.state.toolOptions.value.blast;
    if (!world || stroke?.tool !== 'blast' || !stroke.hit || kind === 'blast') return;
    // An acceleration, scaled so that the default clearly beats gravity.
    const center: Vec3 = kind === 'attract' ? v3.add(stroke.hit.point, [0, radius * 0.4, 0]) : stroke.hit.point;
    const { forward } = this.camera.basis();
    const direction: Vec3 = kind === 'wind' ? v3.normalize([forward[0], 0, forward[2]], [0, 0, -1]) : [0, 1, 0];
    world.field({ kind, center, radius, strength: strength * 3 * dt, direction });
  }

  /** There is another drawing, on which nobody has clicked yet. */
  forgetEarly(): void { this.early = []; }

  /** Once per frame, in real time. Also rebuilds the gizmos. */
  update(dt: number): void {
    const world = this.world();
    if (world) {
      for (const { x, y } of this.early.splice(0)) {
        void this.begin(x, y);
        this.end();
      }
    }
    const { stroke } = this;
    if (world && stroke) {
      stroke.held += dt;
      if (stroke.tool === 'grab') this.follow(world); // the camera may have moved under a still pointer
      if (stroke.held >= stroke.nextRepeat && (stroke.tool === 'throw' || stroke.tool === 'spawn')) {
        stroke.nextRepeat = Math.max(stroke.held, stroke.nextRepeat) + REPEAT_EVERY[stroke.tool];
        if (stroke.tool === 'throw') this.throwBall(world, stroke.ray);
        else if (stroke.hit) this.spawn(world, stroke.hit);
      }
      if (stroke.start && ['spawn', 'blast', 'link', 'remove'].includes(stroke.tool)) void this.track(world, stroke);
    }
    if (world && !stroke && this.hover && !this.hoverBusy) void this.look(world, this.hover);
    this.draw(dt);
  }

  // ------------------------------------------------------------------------------------------------------------------- actions

  private async pick(world: SimWorld, ray: Ray): Promise<PickHit | null> {
    this.picks++;
    try {
      return await world.pick(ray.origin, ray.direction);
    } finally {
      this.picks--;
    }
  }

  /** What a finger touches: the body in the middle, else the closest one around it, else whatever there is. */
  private async feel(world: SimWorld, x: number, y: number): Promise<PickHit | null> {
    const around = Array.from({ length: AROUND }, (_, i) => {
      const angle = (2 * Math.PI * i) / AROUND;
      return this.camera.ray(x + FINGERTIP * Math.cos(angle), y + FINGERTIP * Math.sin(angle));
    });
    const [middle, ...others] = await Promise.all([this.camera.ray(x, y), ...around].map((ray) => this.pick(world, ray)));
    if (middle?.dynamic) return middle;
    return others.reduce<PickHit | null>((best, h) => (h?.dynamic && (!best || h.distance < best.distance) ? h : best), null) ?? middle ?? null;
  }

  private follow(world: SimWorld): void {
    const { grabbed, stroke } = this;
    if (!grabbed || !stroke) return;
    const { x, y, finger } = stroke;
    // It rises as the finger moves away, so that merely touching something does not pull on it.
    const above = finger ? Math.min(ABOVE_FINGER, Math.hypot(x - finger.x, y - finger.y)) : 0;
    const { origin, direction } = this.camera.ray(x, y - above);
    grabbed.target = v3.addScaled(origin, direction, grabbed.depth / Math.max(0.05, v3.dot(direction, this.camera.basis().forward)));
    if (this.camera.floor !== null) grabbed.target[1] = Math.max(this.camera.floor, grabbed.target[1]);
    world.moveGrab(grabbed.target);
  }

  private drop(): void {
    if (this.grabbed) this.world()?.releaseGrab();
    this.grabbed = null;
  }

  private throwBall(world: SimWorld, ray: Ray): void {
    const { speed, mass } = this.state.toolOptions.value.throw;
    const radius = Math.cbrt((3 * mass) / (4 * Math.PI * BALL_DENSITY));
    world.spawn({
      shape: { type: 'sphere', radius }, pos: v3.addScaled(ray.origin, ray.direction, 1 + 2 * radius), linVel: v3.scale(ray.direction, speed),
      density: BALL_DENSITY, friction: 0.5, material: { color: RED, roughness: 0.3, pattern: 5 },
    });
  }

  private spawn(world: SimWorld, hit: PickHit): void {
    const o = this.state.toolOptions.value.spawn;
    const { friction, look } = SPAWN_MATERIALS[o.material];
    const half = o.size / 2;
    const shape: SpawnSpec['shape'] = o.shape === 'box' ? { type: 'box', half: [half, half, half] }
      : o.shape === 'sphere' ? { type: 'sphere', radius: half }
        : { type: 'capsule', radius: half * 0.45, halfLength: half * 0.55 };
    // A little off the surface and out of true, so that a poured heap does not grow into a pillar.
    const jitter = (): number => (Math.random() - 0.5) * 0.15 * o.size;
    const pos = v3.add(v3.addScaled(hit.point, hit.normal, half * 1.1), [jitter(), half * 0.5, jitter()]);
    const turn = Math.random() * Math.PI;
    world.spawn({ shape, pos, rot: [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], density: o.density, friction, material: look });
  }

  private blast(world: SimWorld, at: Vec3): void {
    const { radius, strength } = this.state.toolOptions.value.blast;
    // From just below the surface, so that things standing on it are thrown up rather than aside.
    world.field({ kind: 'blast', center: v3.add(at, [0, -0.15 * radius, 0]), radius, strength });
  }

  private async link(world: SimWorld, stroke: Stroke, a: PickHit): Promise<void> {
    const { kind } = this.state.toolOptions.value.link;
    const ray = stroke.ray;
    this.linking = true;
    const hit = await (stroke.finger ? this.feel(world, stroke.x, stroke.y) : this.pick(world, ray));
    this.linking = false;
    if (world !== this.world()) return;
    if (hit && hit.body === a.body && v3.distance(hit.point, a.point) < 0.02 * this.camera.focusDistance) return; // a click, not a stroke
    const end = hit ?? this.inAir(a, ray);
    if (world.link(a, end, kind) < 0) {
      const text = hit?.body === a.body ? 'A link needs two different bodies.' : !a.dynamic && !end.dynamic ? 'At least one end has to be able to move.' : 'No room for more links.';
      this.state.notice.value = { text, tone: 'info' };
    }
  }

  /** Where the ray passes the picked point, as a hit on no body: the link will be anchored in space. */
  private inAir(a: PickHit, ray: Ray): PickHit {
    const { forward } = this.camera.basis();
    const t = v3.dot(v3.sub(a.point, ray.origin), forward) / Math.max(0.05, v3.dot(ray.direction, forward));
    const point = v3.addScaled(ray.origin, ray.direction, t);
    return { body: -1, collider: -1, point, normal: [0, 1, 0], distance: t, local: point, dynamic: false };
  }

  private async track(world: SimWorld, stroke: Stroke): Promise<void> {
    if (stroke.picking) return;
    stroke.picking = true;
    const hit = await this.pick(world, stroke.ray);
    stroke.picking = false;
    if (this.stroke !== stroke || world !== this.world()) return;
    if (hit || stroke.tool === 'link' || stroke.tool === 'remove') stroke.hit = hit;
    if (stroke.tool === 'remove' && hit?.dynamic) world.remove(hit.body);
  }

  private async look(world: SimWorld, at: { x: number; y: number }): Promise<void> {
    this.hoverBusy = true;
    const hit = await this.pick(world, this.camera.ray(at.x, at.y));
    this.hoverBusy = false;
    this.hoverHit = this.hover && !this.stroke && world === this.world() ? hit : null;
  }

  // -------------------------------------------------------------------------------------------------------------------- gizmos

  private draw(dt: number): void {
    const { lines, spheres, stroke, accent } = this;
    lines.length = 0;
    spheres.length = 0;
    this.highlight = -1;
    const size = this.camera.focusDistance * 0.006;
    const tool = this.state.tool.value;
    const hit = stroke ? stroke.hit : this.hoverHit;

    if (this.grabbed) {
      this.highlight = this.grabbed.body;
      spheres.push({ center: this.grabbed.target, radius: size, color: accent, alpha: 0.9 });
    } else if (hit?.dynamic && (tool === 'grab' || tool === 'link' || tool === 'remove')) {
      this.highlight = hit.body;
    }
    if (tool === 'blast' && hit) {
      const { radius } = this.state.toolOptions.value.blast;
      spheres.push({ center: hit.point, radius, color: COOL, alpha: stroke ? 0.22 : 0.1 });
    }
    if (tool === 'spawn' && hit && !stroke) {
      const half = this.state.toolOptions.value.spawn.size / 2;
      spheres.push({ center: v3.addScaled(hit.point, hit.normal, half), radius: half, color: accent, alpha: 0.16 });
    }
    if (stroke?.tool === 'link' && stroke.start) {
      const end = stroke.hit ?? this.inAir(stroke.start, stroke.ray);
      lines.push({ a: stroke.start.point, b: end.point, color: accent, width: 3 });
      for (const center of [stroke.start.point, end.point]) spheres.push({ center, radius: size, color: accent, alpha: 0.9 });
    }
    for (const t of this.trace) {
      t.age += dt;
      lines.push({ a: t.a, b: t.b, color: accent, width: 4 * Math.max(0, 1 - t.age / TRACE_LIFE) });
    }
    this.trace = this.trace.filter((t) => t.age < TRACE_LIFE);
  }
}
