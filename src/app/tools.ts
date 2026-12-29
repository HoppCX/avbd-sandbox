// What the pointer does to the world. Input decides whether a gesture belongs to a tool or to the camera; a tool only sees strokes:
// begin, any number of moves, end.
//
// Only the graphics card knows where the bodies are, and an answer from there takes two or three frames. So that nothing has to wait for it, a stroke
// starts from what the hovering pointer has already found, and in between two answers a mark slides over the plane of the surface that was hit last.
import * as quat from '../math/quat.ts';
import * as v3 from '../math/vec.ts';
import type { FrameInput } from '../render/types.ts';
import { solidProperties } from '../scene/builder.ts';
import type { ColliderDesc, Quat, SpawnSpec, Vec3 } from '../scene/types.ts';
import type { Mark, PickHit, SimWorld } from '../sim/types.ts';
import { ACCENTS } from '../ui/palette.ts';
import { aim, evenly, flight } from './ballistics.ts';
import { bodyAt, extentOfSolid, placeOn, restOf, rowTowards, solidOf, type Place, type Solid } from './building.ts';
import type { OrbitCamera, Ray } from './camera.ts';
import { Gizmos } from './gizmos.ts';
import { DEFAULT_TOOL_OPTIONS, SPAWN_MATERIALS, type AppState, type ConfigurableTool, type ToolId, type ToolOptions } from './state.ts';

/** Seconds a button is held before bodies start to pour, and between two of them. */
const POUR_AFTER = 0.35;
const POUR_EVERY = 0.09;
const BALL_DENSITY = 3000;
/** Holding the button gathers strength: seconds until it starts, seconds to the most, and how many times the speed that is. */
const WIND_UP_AFTER = 0.2;
const WIND_UP = 1.3;
const STRONGEST = 3;
/** Seconds the trace of the knife stays visible. */
const TRACE_LIFE = 0.9;
/** Dashes along the path of a throw. */
const DASHES = 16;
/** CSS pixels: a pointer this close to where it rested is still over the same thing, and a cut shorter than this is a click. */
const SAME_PLACE = 3;
/** Seconds between two looks at a scene that stands still, from the same place at the same place. */
const LOOK_AGAIN = 0.5;
const SHORTEST_CUT = 6;
/** Seconds after a cut in which broken links are put down to it. The count comes from the graphics card, and late. */
const CUT_ANSWER = 1.5;
/** Radians per CSS pixel when a held body is turned. */
const TURN_RATE = 0.012;
/** Radians by which a piece is turned at a time. */
const TURN_STEP = Math.PI / 12;
/** How many times as far away as the start of a link its other end may be on something that does not move. */
const FAR_BEHIND = 3;
/** Actions that can be taken back. */
const REMEMBERED = 50;

/** Of the balls one throws. */
const RED: Vec3 = [0.82, 0.33, 0.22];
const COOL: Vec3 = [0.25, 0.5, 0.75];
const ALARM: Vec3 = [0.86, 0.22, 0.12];

/** CSS pixels by which a body hangs above the finger that holds it, so that the finger does not hide it. */
const ABOVE_FINGER = 46;
/** Nobody hits a thread or the link of a chain with a fingertip. CSS pixels around it in which something to hold still counts, and rays spent on looking. */
const FINGERTIP = 14;
const AROUND = 6;

const CURSORS: Readonly<Record<ToolId, string>> = { grab: 'default', throw: 'crosshair', spawn: 'crosshair', blast: 'crosshair', cut: 'crosshair', link: 'crosshair', remove: 'default' };

interface Point { x: number; y: number }

interface Stroke extends Point {
  tool: ToolId;
  /** Where a finger came down; null for a mouse, which hides nothing. */
  finger: Point | null;
  ray: Ray;
  /** The ray it started with. */
  from: Point & { ray: Ray };
  held: number;
  nextPour: number;
  /** The first pick of the stroke. */
  start: PickHit | null;
  /** What the spawn tool was set to when it began. Somebody quicker than the graphics card may have chosen the next piece by the time it answers. */
  spawn: ToolOptions['spawn'];
  /** Latest hit under the pointer, for tools that follow it, and the ray that found it. */
  hit: PickHit | null;
  hitRay: Ray | null;
  picking: boolean;
  ended: boolean;
  /** Ended without taking effect. */
  cancelled: boolean;
}

interface Grabbed {
  body: number;
  local: Vec3;
  /** Along the line of sight. */
  depth: number;
  target: Vec3;
  /** Orientation it is held in, once somebody has turned it. */
  turn: Quat | null;
}

/** A body on its way to another place while time stands still. */
interface Carried {
  body: number;
  collider: ColliderDesc;
  shape: Solid;
  /** The way it was turned when the hand took it. */
  lies: Quat;
}

const two = (v: number): number => Number(v.toPrecision(2));

/**
 * Tools of a size that suits a scene seen from this far away: a ball that a wall of a house notices, and that does not flatten a house of cards. What
 * somebody has set by hand (it is not in `before`, the last ones that came from here) stays.
 */
export function fitted(options: Readonly<ToolOptions>, before: Readonly<ToolOptions>, distance: number): ToolOptions {
  const radius = Math.min(1.5, Math.max(0.03, 0.0185 * distance)), haste = Math.sqrt(Math.min(60, Math.max(1.5, distance)) / 20);
  const fit: ToolOptions = {
    ...DEFAULT_TOOL_OPTIONS,
    throw: { speed: Math.round(30 * haste), mass: two(((4 * Math.PI) / 3) * radius ** 3 * BALL_DENSITY) },
    spawn: { ...DEFAULT_TOOL_OPTIONS.spawn, size: two(Math.min(2, Math.max(0.05, 0.025 * distance))) },
    blast: { ...DEFAULT_TOOL_OPTIONS.blast, radius: two(Math.min(12, Math.max(0.4, 0.2 * distance))), strength: Math.round(12 * haste) },
  };
  const keep = <T extends ConfigurableTool>(tool: T): ToolOptions[T] => (options[tool] === before[tool] ? fit[tool] : options[tool]);
  return { throw: keep('throw'), spawn: keep('spawn'), blast: keep('blast'), link: keep('link') };
}

/** What an exercise allows, see referee.ts. */
export interface ToolRules {
  has(tool: ToolId): boolean;
  /** Strokes left. */
  left(tool: ToolId): number;
  touches(body: number): boolean;
  /** Pieces may be set and moved while time stands still. */
  readonly building: boolean;
  acted(tool: ToolId, mark: Mark): void;
  /** Nothing came of a stroke. */
  undone(mark: Mark): void;
}

/** What a tool has done, for the mark and the sound that answer it. */
export interface Deed {
  kind: 'grab' | 'release' | 'throw' | 'spawn' | 'remove' | 'blast' | 'cut' | 'link';
  at: Vec3;
  /** Of the surface there. */
  normal?: Vec3;
  /** Of what it was done to, or as far as it reaches; metres. */
  radius: number;
}

export class Tools {
  /** Told of everything the tools do. */
  onDeed: ((deed: Deed) => void) | null = null;
  /** Drawn by the renderer on top of the scene. */
  readonly gizmos = new Gizmos();
  blade: NonNullable<FrameInput['blade']> | null = null;
  highlight = -1;
  /** For the pointer over the canvas. */
  cursor = 'default';

  private stroke: Stroke | null = null;
  private hover: Point | null = null;
  /** What was under the hovering pointer lately, and where the pointer was then. */
  private seen: { at: Point; hit: PickHit | null } | null = null;
  private hoverBusy = false;
  /** The latest question what is under the hovering pointer, and the seconds since. */
  private looked: { ray: Ray; age: number } | null = null;
  private grabbed: Grabbed | null = null;
  private carried: Carried | null = null;
  private picks = 0;
  /** Clicks on the drawing of a scene that is still on its way. */
  private early: { x: number; y: number }[] = [];
  private trace: { a: Vec3; b: Vec3; age: number }[] = [];
  /** A cut whose result is not known yet: the broken links before it, and the seconds left to wait. */
  private severed: { before: number; left: number } | null = null;
  /** The moments before the latest actions, oldest first. */
  private readonly marks: Mark[] = [];
  /** How the next body will lie. Decided beforehand, so that what is shown is what comes. */
  private lay = this.throwDice();
  /** How a piece has been turned by hand, from upright and along what is under it. */
  private turned: Quat = quat.identity();
  /** Pieces go where the pointer is and not in steps. */
  private free = false;

  /**
   * `act` is called before a tool changes the world: whoever acts on a moment of the past makes it the present. A stroke that finds nothing to work on
   * only turns the camera, and must leave the past, or a replay that is being filmed, as it is.
   */
  constructor(
    private readonly state: AppState, private readonly camera: OrbitCamera, private readonly world: () => SimWorld | null, private readonly act: () => void = () => {},
    /** Something has been built: a body or a link was made or taken away. */
    private readonly built: () => void = () => {},
    private readonly rules: ToolRules | null = null,
  ) {}

  get lines(): FrameInput['lines'] { return this.gizmos.lines; }
  get spheres(): FrameInput['spheres'] { return this.gizmos.spheres; }

  /** True while a body hangs on the cursor; the wheel then pushes and pulls it. */
  get holding(): boolean { return this.grabbed !== null; }
  /** The body in the hand, or -1. */
  get held(): number { return this.grabbed?.body ?? -1; }

  /** True while the answer to a pick is still on its way from the GPU. */
  get waiting(): boolean { return this.picks > 0; }

  /** The second colour of the page, also for what is drawn into the scene. */
  get accent(): Vec3 { return ACCENTS[this.state.view.value.theme]; }

  // ------------------------------------------------------------------------------------------------------------------- strokes

  /** Resolves to false when there is nothing here for the tool to work on, so that the gesture can turn the camera instead. */
  async begin(x: number, y: number, finger = false): Promise<boolean> {
    const world = this.world(), tool = this.state.tool.value;
    if (this.state.lab.value?.tools?.includes(tool) === false) return false;
    if (this.rules && !(this.rules.left(tool) > 0)) {
      if (this.rules.has(tool)) this.state.notice.value = { text: 'That was all there is of it. Rewind to get some back.', tone: 'info' };
      return false;
    }
    if (!world) {
      if (tool === 'grab' || tool === 'cut' || tool === 'link') return false;
      this.early.push({ x, y });
      return true;
    }
    const ray = this.camera.ray(x, y), { seen } = this;
    const stroke: Stroke = {
      tool, x, y, finger: finger ? { x, y } : null, ray, from: { x, y, ray }, held: 0, nextPour: POUR_AFTER, start: null, spawn: this.state.toolOptions.value.spawn, hit: seen?.hit ?? null, hitRay: null, picking: false, ended: false, cancelled: false,
    };
    this.stroke = stroke;
    if (tool === 'cut' || tool === 'throw') return true;
    // Until the solver is there nothing can be pulled, and the camera is all there is to play with.
    if (tool === 'grab' && world.progress < 1) return this.nothing(stroke);
    const known = seen?.hit && near(seen.at, stroke) ? seen.hit : null, building = this.still && !this.state.lab.value;
    this.seen = null;
    const hit = known ?? await (finger && ['grab', 'link', 'remove'].includes(tool) ? this.feel(world, x, y) : this.pick(world, ray));
    if (world !== this.world() || stroke.cancelled) return false;
    stroke.start = hit;
    stroke.hit = hit;
    stroke.hitRay = ray;
    if (!hit || (tool === 'grab' && !(building ? this.isPiece(world, hit) : hit.dynamic)) || (tool === 'remove' && !this.isPiece(world, hit))) return this.nothing(stroke);
    // Quicker than the graphics card could tell what was under the hand.
    if (stroke.ended && tool === 'link') void this.link(world, stroke, hit);
    if (stroke.ended && tool === 'grab' && building) {
      const piece = this.pieceAt(world, hit);
      if (piece) await this.setDownLate(world, stroke, piece);
    }
    if (stroke.ended && (tool === 'grab' || tool === 'link')) return true;
    // Nothing falls while time stands still, so pieces can be set and moved with care. That happens when the button is let go, see end().
    if (building && tool === 'spawn') {
      if (stroke.ended) this.setRow(world, stroke);
      return true;
    }
    if (building && tool === 'grab' && this.pickUp(world, hit)) return true;
    if (tool !== 'link') this.remember(world);
    switch (tool) {
      case 'grab': {
        const depth = v3.dot(v3.sub(hit.point, ray.origin), this.camera.basis().forward);
        this.grabbed = { body: hit.body, local: hit.local, depth, target: hit.point, turn: null };
        world.grab(hit.body, hit.local, hit.point);
        this.did('grab', hit.point);
        this.follow(world);
        break;
      }
      case 'spawn': this.spawn(world, hit, stroke.spawn); break;
      case 'blast': if (this.state.toolOptions.value.blast.kind === 'blast') this.blast(world, hit.point); break;
      case 'remove': this.remove(world, hit); break;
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
    Object.assign(stroke, { x, y, ray: this.camera.ray(x, y) });
    if (stroke.tool === 'grab') this.follow(world);
  }

  end(): void {
    const world = this.world(), { stroke } = this;
    this.stroke = null;
    if (world && stroke && this.carried) this.setDown(world, stroke, this.carried, this.turned);
    this.drop();
    if (!stroke) return;
    stroke.ended = true;
    if (!world) return;
    if (stroke.tool === 'link' && stroke.start) void this.link(world, stroke, stroke.start);
    if (stroke.tool === 'spawn' && stroke.start && this.still) this.setRow(world, stroke);
    if (stroke.tool === 'throw') {
      this.remember(world);
      this.throwBall(world, stroke);
    }
    if (stroke.tool === 'cut') this.cut(world, stroke);
  }

  /** Abandons the stroke, for example because a second finger came down. */
  cancel(): void {
    if (this.stroke) this.stroke.ended = this.stroke.cancelled = true;
    this.stroke = null;
    this.drop();
  }

  /** The world has gone back in time, and the hand has not: it takes hold again of what it held, if that was there already. */
  holdOn(): void {
    const world = this.world(), { grabbed } = this;
    if (!grabbed || !world) return;
    if (world.grab(grabbed.body, grabbed.local, grabbed.target) === false) this.cancel();
    else if (grabbed.turn) world.turnGrab?.(grabbed.turn);
  }

  /** Forgets everything about the previous world. */
  clear(): void {
    this.cancel();
    this.seen = null;
    this.highlight = -1;
    this.trace = [];
    this.severed = null;
    this.marks.length = 0;
  }

  /** The moment before the latest action, which is then forgotten. Undefined when there is none left. */
  takeBack(): Mark | undefined { return this.marks.pop(); }

  /** Pushes the held body away from the viewer (factor > 1) or pulls it closer. */
  reel(factor: number): void {
    const world = this.world();
    if (!this.grabbed || !world) return;
    this.grabbed.depth = Math.min(500, Math.max(0.3, this.grabbed.depth * factor));
    this.follow(world);
  }

  /** Turns the held body by CSS pixels to the side and down, and by an angle about the line of sight. It then stays as it is turned. */
  turn(dx: number, dy: number, roll = 0): void {
    const world = this.world(), { grabbed } = this;
    if (!grabbed || !world?.turnGrab || (!grabbed.turn && !world.held)) return;
    const { right, up, forward } = this.camera.basis();
    const by = v3.addScaled(v3.addScaled(v3.scale(forward, roll), up, dx * TURN_RATE), right, dy * TURN_RATE);
    grabbed.turn = quat.normalize(quat.mul(quat.fromRotationVector(by), grabbed.turn ?? world.held!.rotation));
    world.turnGrab(grabbed.turn);
  }

  /** Where a mouse rests without a button; null when it left. */
  point(at: Point | null): void {
    this.hover = at;
    if (!at) this.seen = null;
  }

  /** Once per simulated tick: fields that act for as long as the button is down. */
  tick(dt: number): void {
    const world = this.world(), { stroke } = this;
    const { kind, radius, strength } = this.state.toolOptions.value.blast;
    if (!world || stroke?.tool !== 'blast' || !stroke.hit || kind === 'blast') return;
    // An acceleration, scaled so that the default clearly beats gravity.
    const at = this.slide(stroke.hit, stroke.ray).point;
    const center: Vec3 = kind === 'attract' ? v3.add(at, [0, radius * 0.4, 0]) : at;
    const { forward } = this.camera.basis();
    const direction: Vec3 = kind === 'wind' ? v3.normalize([forward[0], 0, forward[2]], [0, 0, -1]) : [0, 1, 0];
    world.field({ kind, center, radius, strength: strength * 3 * dt, direction });
  }

  /** There is another drawing, on which nobody has clicked yet. */
  forgetEarly(): void { this.early = []; }

  /** Once per frame, in real time. Also rebuilds the gizmos, unless they are to stay out of the picture. */
  update(dt: number, visible = true): void {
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
      if (stroke.tool === 'spawn' && !this.still && stroke.hit && stroke.held >= stroke.nextPour) {
        stroke.nextPour = Math.max(stroke.held, stroke.nextPour) + POUR_EVERY;
        this.spawn(world, this.slide(stroke.hit, stroke.ray), stroke.spawn);
      }
      if (stroke.tool === 'throw' || (stroke.start && !this.grabbed)) void this.track(world, stroke);
    }
    if (world && !stroke && this.hover && this.state.tool.value !== 'cut' && !this.hoverBusy) this.wonder(world, this.hover, dt);
    if (world && this.severed) this.countSevered(world, this.severed, dt);
    this.draw(dt, visible);
  }

  // ------------------------------------------------------------------------------------------------------------------- actions

  private countSevered(world: SimWorld, cut: { before: number; left: number }, dt: number): void {
    const count = world.stats.brokenJoints - cut.before;
    cut.left -= dt;
    if (count <= 0 && cut.left > 0) return;
    this.severed = null;
    if (count > 0) this.state.notice.value = { text: count === 1 ? 'One link cut.' : `${count.toLocaleString('en')} links cut.`, tone: 'info' };
  }

  /** Called before every change to the world. */
  private remember(world: SimWorld): void {
    this.act();
    const { used, tool } = this.state;
    if (!used.peek().has(tool.peek())) used.value = new Set([...used.peek(), tool.peek()]);
    if (!world.past) return;
    const mark = world.past.mark();
    this.marks.push(mark);
    this.rules?.acted(this.stroke?.tool ?? this.state.tool.value, mark);
    if (this.marks.length > REMEMBERED) this.marks.shift();
  }

  private async pick(world: SimWorld, ray: Ray, except = this.carried?.body): Promise<PickHit | null> {
    this.picks++;
    try {
      const hit = await world.pick(ray.origin, ray.direction, except);
      if (!hit || hit.distance >= this.camera.horizon) return null;
      // What has to stay as it is looks to every tool like a part of the ground.
      return hit.dynamic && this.rules?.touches(hit.body) === false ? { ...hit, dynamic: false } : hit;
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

  /** A length that looks the same in every scene: about a dozen pixels. */
  private get speck(): number { return 0.014 * this.camera.focusDistance; }

  private did(kind: Deed['kind'], at: Vec3, normal?: Vec3, radius = this.speck): void { this.onDeed?.({ kind, at, normal, radius }); }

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
    if (this.grabbed) {
      this.world()?.releaseGrab();
      this.did('release', this.grabbed.target);
    }
    this.grabbed = null;
    this.carried = null;
  }

  /** Where a ball would start, how fast, and where it is meant to go: it leaves the hand below the eye and hits what is under the pointer. */
  private launch(world: SimWorld, ray: Ray, hit: PickHit | null, power: number): { from: Vec3; velocity: Vec3; target: Vec3; radius: number } {
    const { speed, mass } = this.state.toolOptions.value.throw;
    const radius = Math.cbrt((3 * mass) / (4 * Math.PI * BALL_DENSITY)), reach = 1 + 2 * radius;
    const { right, up, forward } = this.camera.basis();
    const from = v3.addScaled(v3.addScaled(v3.addScaled(ray.origin, forward, reach), right, 0.16 * reach), up, -0.26 * reach);
    if (this.camera.floor !== null) from[1] = Math.max(from[1], this.camera.floor + 1.05 * radius);
    const target = hit ? this.slide(hit, ray).point : v3.addScaled(ray.origin, ray.direction, this.camera.focusDistance);
    return { from, velocity: aim(from, target, speed * power, world.params), target, radius };
  }

  /** How much harder than usual a throw is after the button has been held for so long. */
  private power(held: number): number {
    const t = Math.min(1, Math.max(0, (held - WIND_UP_AFTER) / WIND_UP));
    return 1 + (STRONGEST - 1) * t * t * (3 - 2 * t);
  }

  private throwBall(world: SimWorld, stroke: Stroke): void {
    const { from, velocity, target, radius } = this.launch(world, stroke.ray, stroke.hit, this.power(stroke.held));
    world.spawn({ shape: { type: 'sphere', radius }, pos: from, linVel: velocity, density: BALL_DENSITY, friction: 0.5, material: { color: RED, roughness: 0.3, pattern: 5 } });
    if (stroke.hit) this.did('throw', target, this.slide(stroke.hit, stroke.ray).normal, Math.max(1.5 * radius, this.speck));
    else this.did('throw', from);
  }

  /** Time stands still, and nothing else than building goes on. */
  private get still(): boolean { return !this.state.playing.value && this.rules?.building !== false; }

  /** What one may take away or move. Fixed parts of a scene stay, unless they have been put there by a visitor. */
  private isPiece(world: SimWorld, hit: PickHit): boolean {
    const part = hit.dynamic ? null : world.part?.(hit.collider);
    return hit.dynamic || (!!part && (part.added || this.state.scene.value?.category === 'own'));
  }

  private pickUp(world: SimWorld, hit: PickHit): boolean {
    this.carried = this.pieceAt(world, hit);
    if (this.carried) this.turned = this.carried.lies;
    return this.carried !== null;
  }

  private pieceAt(world: SimWorld, hit: PickHit): Carried | null {
    const collider = world.part?.(hit.collider)?.collider;
    if (!collider || collider.shape.type === 'plane' || !world.move) return null;
    return { body: hit.body, collider, shape: collider.shape, lies: quat.normalize(quat.mul(hit.rotation ?? quat.identity(), collider.rot)) };
  }

  /** Where a piece would go, or null while it is where it was. */
  private berth(world: SimWorld, stroke: Stroke, piece: Carried, turned: Quat): Place | null {
    if (!stroke.hit || stroke.hit.body === piece.body || !this.goesOn(stroke)) return null;
    return placeOn(this.slide(stroke.hit, stroke.ray), world.part?.(stroke.hit.collider)?.collider ?? null, piece.shape, turned, this.free);
  }

  /** More than a click. */
  private goesOn({ x, y, from }: Stroke): boolean { return Math.hypot(x - from.x, y - from.y) >= SHORTEST_CUT; }

  private setDown(world: SimWorld, stroke: Stroke, piece: Carried, turned: Quat): void {
    // It has gone faster than the graphics card could tell what is behind it.
    if (stroke.hit?.body === piece.body && this.goesOn(stroke)) return void this.setDownLate(world, stroke, { ...piece, lies: turned });
    const place = this.berth(world, stroke, piece, turned);
    if (!place) return;
    const { pos, rot } = bodyAt(place, piece.collider);
    this.remember(world);
    void world.move!(piece.body, pos, rot).then(() => this.built());
  }

  /** The piece goes where the button was let go, as soon as it is known what is there. */
  private async setDownLate(world: SimWorld, stroke: Stroke, piece: Carried): Promise<void> {
    const hit = this.goesOn(stroke) ? await this.pick(world, stroke.ray, piece.body) : null;
    if (!hit || hit.body === piece.body || world !== this.world() || !this.still) return;
    this.setDown(world, { ...stroke, hit }, piece, piece.lies);
  }

  /** What the spawn tool makes with these options, wherever it goes. */
  private pieceOf(o: ToolOptions['spawn']): Omit<SpawnSpec, 'pos'> & { shape: SpawnSpec['shape'] } {
    const { friction, look } = o.copy ?? SPAWN_MATERIALS[o.material];
    return { shape: solidOf(o), density: o.density, friction, material: look, motion: o.fixed ? 'static' : 'dynamic' };
  }

  /** Where it would go on a surface. While time runs, a little off it and out of true. */
  private place(world: SimWorld, hit: PickHit, options: ToolOptions['spawn']): Place {
    const shape = solidOf(options), rest = restOf(options);
    if (this.still) return placeOn(hit, world.part?.(hit.collider)?.collider ?? null, shape, quat.mul(this.turned, rest), this.free);
    const { turn, aside } = this.lay, size = extentOfSolid(shape), upright = this.turned[3] === 1;
    const { pos, rot } = placeOn(hit, null, shape, quat.mul(upright ? [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)] : this.turned, rest), true);
    return { pos: v3.add(v3.addScaled(pos, hit.normal, 0.05 * size), [aside[0] * size, 0.25 * size, aside[1] * size]), rot };
  }

  private spawn(world: SimWorld, hit: PickHit, options: ToolOptions['spawn']): void {
    world.spawn({ ...this.pieceOf(options), ...this.place(world, hit, options) });
    this.did('spawn', hit.point, hit.normal, 0.8 * extentOfSolid(solidOf(options)));
    this.lay = this.throwDice();
    this.built();
  }

  /** The pieces that a stroke with standing time sets: one for a click, a row for more. */
  private row(world: SimWorld, stroke: Stroke): Place[] {
    const start = stroke.start!, first = this.place(world, start, stroke.spawn);
    if (Math.hypot(stroke.x - stroke.from.x, stroke.y - stroke.from.y) < SHORTEST_CUT) return [first];
    return rowTowards(first, solidOf(stroke.spawn), start, world.part?.(start.collider)?.collider ?? null, stroke.ray);
  }

  private setRow(world: SimWorld, stroke: Stroke): void {
    this.remember(world);
    for (const place of this.row(world, stroke)) world.spawn({ ...this.pieceOf(stroke.spawn), ...place });
    this.built();
    const { point, normal } = stroke.start!;
    this.did('spawn', point, normal, 0.8 * extentOfSolid(solidOf(stroke.spawn)));
  }

  /** Turns the next piece about the vertical, or tips it over onto its next side. */
  turnPiece(tip: boolean): void {
    this.turned = quat.normalize(quat.mul(tip ? quat.fromAxisAngle([0, 0, 1], Math.PI / 2) : quat.fromAxisAngle([0, 1, 0], TURN_STEP), this.turned));
  }

  /** For as long as a key is held. */
  setFree(free: boolean): void { this.free = free; }

  /** Makes the next piece like the one under the pointer. Returns false when there is none. */
  copyPiece(): boolean {
    const hit = this.seen?.hit, part = hit && this.world()?.part?.(hit.collider), shape = part?.collider.shape;
    if (!hit || !part?.alone || !shape || shape.type === 'plane') return false;
    const { collider, body, material } = part, size = extentOfSolid(shape);
    const density = body.mass > 0 ? body.mass / solidProperties(shape).volume : this.state.toolOptions.value.spawn.density;
    this.turned = quat.normalize(quat.mul(hit.rotation ?? quat.identity(), collider.rot));
    const fixed = body.motion !== 'dynamic';
    this.state.toolOptions.value = {
      ...this.state.toolOptions.value, spawn: { ...this.state.toolOptions.value.spawn, size, density, fixed, copy: { shape, size, density, friction: collider.frictionStatic, look: material } },
    };
    return true;
  }

  private remove(world: SimWorld, hit: PickHit): void {
    world.remove(hit.body);
    this.built();
    this.did('remove', hit.point, hit.normal, 2 * this.speck);
  }

  /** A little aside and out of true, so that a poured heap does not grow into a pillar. */
  private throwDice(): { turn: number; aside: [number, number] } {
    const jitter = (): number => (Math.random() - 0.5) * 0.15;
    return { turn: Math.random() * Math.PI, aside: [jitter(), jitter()] };
  }

  private blast(world: SimWorld, at: Vec3): void {
    const { radius, strength } = this.state.toolOptions.value.blast;
    // From just below the surface, so that things standing on it are thrown up rather than aside.
    world.field({ kind: 'blast', center: v3.add(at, [0, -0.15 * radius, 0]), radius, strength });
    this.did('blast', at, [0, 1, 0], radius);
  }

  /** The triangle from the eye through both ends of the stroke, or null while that is hardly more than a point. */
  private bladeOf({ x, y, ray, from }: Stroke): { a: Vec3; b: Vec3; c: Vec3 } | null {
    if (Math.hypot(x - from.x, y - from.y) < SHORTEST_CUT) return null;
    const reach = this.camera.horizon, { origin } = from.ray;
    return { a: origin, b: v3.addScaled(origin, from.ray.direction, reach), c: v3.addScaled(origin, ray.direction, reach) };
  }

  /** The stroke of the knife as it is seen: half way to the scene, in front of everything. */
  private edge({ ray, from }: Stroke): { a: Vec3; b: Vec3 } {
    const near = this.camera.focusDistance * 0.5, { origin } = from.ray;
    return { a: v3.addScaled(origin, from.ray.direction, near), b: v3.addScaled(origin, ray.direction, near) };
  }

  private cut(world: SimWorld, stroke: Stroke): void {
    const blade = this.bladeOf(stroke);
    if (!blade) return;
    this.remember(world);
    this.severed = { before: world.stats.brokenJoints, left: CUT_ANSWER };
    world.cut(blade.a, blade.b, blade.c);
    this.trace.push({ ...this.edge(stroke), age: 0 });
    const { a, b } = this.edge(stroke);
    this.did('cut', v3.lerp(a, b, 0.5));
  }

  private async link(world: SimWorld, stroke: Stroke, a: PickHit): Promise<void> {
    const { kind } = this.state.toolOptions.value.link;
    const { ray } = stroke;
    const found = stroke.finger ? await this.feel(world, stroke.x, stroke.y) : stroke.hitRay === ray ? stroke.hit : await this.pick(world, ray);
    if (world !== this.world()) return;
    const hit = this.withinReach(found, a);
    if (hit && hit.body === a.body && v3.distance(hit.point, a.point) < 0.02 * this.camera.focusDistance) return; // a click, not a stroke
    const end = hit ?? this.inAir(a, ray);
    if (this.rules && !(this.rules.touches(a.body) && this.rules.touches(end.body))) {
      this.state.notice.value = { text: 'Nothing can be tied to that in this exercise.', tone: 'info' };
      return;
    }
    this.remember(world);
    if (world.link(a, end, kind) >= 0) {
      this.built();
      this.did('link', end.point, end.normal);
    } else {
      const mark = this.marks.pop();
      if (mark) this.rules?.undone(mark);
      const text = hit?.body === a.body ? 'A link needs two different bodies.' : !a.dynamic && !end.dynamic ? 'At least one end has to be able to move.' : 'No room for more links.';
      this.state.notice.value = { text, tone: 'info' };
    }
  }

  /** The end of a link that was meant to be up in the air, and not on the ground far behind. */
  private withinReach(end: PickHit | null, start: PickHit): PickHit | null { return end && (end.dynamic || end.distance < FAR_BEHIND * start.distance) ? end : null; }

  /** Where the ray passes the picked point, as a hit on no body: the link will be anchored in space. */
  private inAir(a: PickHit, ray: Ray): PickHit {
    const { forward } = this.camera.basis();
    const t = v3.dot(v3.sub(a.point, ray.origin), forward) / Math.max(0.05, v3.dot(ray.direction, forward));
    const point = v3.addScaled(ray.origin, ray.direction, t);
    return { body: -1, collider: -1, point, normal: [0, 1, 0], distance: t, local: point, dynamic: false };
  }

  /** The latest hit, moved over its surface to where the pointer is now. */
  private slide(hit: PickHit, ray: Ray): PickHit {
    const steep = v3.dot(ray.direction, hit.normal), distance = v3.dot(v3.sub(hit.point, ray.origin), hit.normal) / steep;
    // Near the edge of the surface the plane runs away towards the horizon.
    if (!(steep < -0.05) || distance > 1.5 * hit.distance || distance < 0.5 * hit.distance) return hit;
    return { ...hit, point: v3.addScaled(ray.origin, ray.direction, distance) };
  }

  private async track(world: SimWorld, stroke: Stroke): Promise<void> {
    if (stroke.picking) return;
    stroke.picking = true;
    const { ray } = stroke;
    const hit = await this.pick(world, ray);
    stroke.picking = false;
    if (this.stroke !== stroke || world !== this.world()) return;
    if (hit || stroke.tool === 'link' || stroke.tool === 'remove' || stroke.tool === 'throw') {
      stroke.hit = hit;
      stroke.hitRay = ray;
    }
    if (stroke.tool === 'remove' && hit?.dynamic) this.remove(world, hit);
  }

  /** Asks what is under the pointer whenever the answer may have changed. A paused scene with a mouse resting on it leaves the graphics card alone. */
  private wonder(world: SimWorld, at: Point, dt: number): void {
    const ray = this.camera.ray(at.x, at.y), { looked } = this;
    if (looked) looked.age += dt;
    const same = looked && v3.distance(looked.ray.origin, ray.origin) === 0 && v3.distance(looked.ray.direction, ray.direction) === 0;
    if (this.still && this.seen && same && looked.age < LOOK_AGAIN) return;
    this.looked = { ray, age: 0 };
    void this.look(world, at, ray);
  }

  private async look(world: SimWorld, at: Point, ray: Ray): Promise<void> {
    this.hoverBusy = true;
    const hit = await this.pick(world, ray);
    this.hoverBusy = false;
    this.seen = this.hover && !this.stroke && world === this.world() ? { at, hit } : null;
  }

  // -------------------------------------------------------------------------------------------------------------------- gizmos

  private draw(dt: number, visible: boolean): void {
    const { gizmos, stroke, accent, state } = this, world = this.world(), tool = stroke?.tool ?? state.tool.value;
    gizmos.clear();
    this.blade = null;
    this.highlight = -1;
    let tag = '';
    const ray = stroke?.ray ?? (this.hover && this.camera.ray(this.hover.x, this.hover.y));
    const hit = stroke ? stroke.hit : this.seen?.hit ?? null;
    if (world && ray && visible) {
      if (tool === 'grab') tag = this.drawGrab(world, hit);
      if (tool === 'remove' && hit && this.isPiece(world, hit)) this.highlight = hit.body;
      if (tool === 'throw' && (stroke || hit)) tag = this.drawThrow(world, ray, hit, stroke);
      if (tool === 'spawn') tag = this.drawPiece(world, ray, hit, stroke);
      if (tool === 'blast' && hit) {
        const { radius } = state.toolOptions.value.blast, at = this.slide(hit, ray).point;
        gizmos.sphere(at, radius, COOL, stroke ? 0.3 : 0.16);
        gizmos.dot(at, COOL, 6);
      }
      if (tool === 'link') tag = this.drawLink(hit, stroke, ray);
      if (tool === 'cut' && stroke) this.drawCut(stroke);
    }
    for (const t of this.trace) {
      t.age += dt;
      const left = Math.max(0, 1 - t.age / TRACE_LIFE);
      gizmos.line(t.a, t.b, accent, 3.5 * left, { alpha: left });
    }
    this.trace = this.trace.filter((t) => t.age < TRACE_LIFE);
    this.cursor = this.grabbed || this.carried ? 'grabbing' : tool === 'grab' && hit?.dynamic && !stroke ? 'grab' : tool === 'remove' && this.highlight >= 0 ? 'pointer' : CURSORS[tool];
    this.label(tag);
  }

  private drawPiece(world: SimWorld, ray: Ray, hit: PickHit | null, stroke: Stroke | null): string {
    const { gizmos, accent } = this, options = stroke?.spawn ?? this.state.toolOptions.value.spawn, shape = solidOf(options);
    if (!stroke) {
      if (!hit) return '';
      const { pos, rot } = this.place(world, this.slide(hit, ray), options);
      gizmos.outline(shape, pos, rot, accent, 1.6, 0.85);
      return '';
    }
    if (!stroke.start || !this.still) return '';
    const row = this.row(world, stroke);
    for (const { pos, rot } of row) gizmos.outline(shape, pos, rot, accent, 1.6, 0.85);
    return row.length > 1 ? String(row.length) : '';
  }

  /** The elastic between the held point and the hand: thinner and redder the harder it pulls. Returns what it says next to the pointer. */
  private drawGrab(world: SimWorld, hit: PickHit | null): string {
    const { gizmos, grabbed, carried, accent } = this;
    if (carried && this.stroke) {
      this.highlight = carried.body;
      const place = this.berth(world, this.stroke, carried, this.turned);
      if (place) gizmos.outline(carried.shape, place.pos, place.rot, accent, 1.8, 0.95);
      return '';
    }
    if (!grabbed) {
      if (hit?.dynamic && !this.stroke) this.highlight = hit.body;
      return '';
    }
    this.highlight = grabbed.body;
    const held = world.held ?? null, strain = held?.strain ?? 0;
    const color = v3.lerp(accent, ALARM, Math.min(1, strain * strain * 1.2));
    // The Lab draws its own lines, one in every variant.
    if (!this.state.lab.value) gizmos.line(grabbed.local, grabbed.target, color, 4.2 - 2.4 * strain, { bodyA: grabbed.body });
    gizmos.dot(grabbed.local, color, 8, grabbed.body);
    gizmos.dot(grabbed.target, color, 11);
    return held ? `${quantity(held.mass, 'kg')} \u00b7 ${quantity(held.force, 'N')}` : '';
  }

  private drawThrow(world: SimWorld, ray: Ray, hit: PickHit | null, stroke: Stroke | null): string {
    const { gizmos } = this, power = stroke ? this.power(stroke.held) : 1;
    const { from, velocity, target, radius } = this.launch(world, ray, hit, power);
    const whole = v3.distance(from, target), speed = v3.length(velocity);
    const path = flight(from, velocity, world.params, Math.min(400, Math.ceil((3 * whole) / speed / world.params.dt) + 2), (p) => v3.distance(from, p) >= whole);
    const strong = stroke !== null;
    // It fades in, because it begins right in front of the eye.
    const dots = evenly(path, 2 * DASHES);
    for (let i = 1; i < dots.length; i += 2) gizmos.line(dots[i - 1]!, dots[i]!, RED, strong ? 3 : 2, { alpha: (strong ? 0.95 : 0.7) * Math.min(1, i / DASHES) });
    if (hit) gizmos.ring(target, this.slide(hit, ray).normal, Math.max(radius, 0.008 * this.camera.focusDistance), RED, strong ? 2.4 : 1.6, { alpha: strong ? 0.95 : 0.7 });
    return strong ? `${speed.toFixed(0)} m/s` : '';
  }

  private drawLink(hit: PickHit | null, stroke: Stroke | null, ray: Ray): string {
    const { gizmos, accent } = this, start = stroke?.start ?? null;
    if (!start) {
      if (!hit) return '';
      if (hit.dynamic) this.highlight = hit.body;
      gizmos.dot(hit.local, accent, 9, hit.body, 0.9);
      return '';
    }
    // On a body the end holds on to it and the line is drawn through. In the air it is dashed.
    const reached = this.withinReach(hit, start), caught = reached !== null && reached.body !== start.body, end = reached ?? this.inAir(start, ray);
    const at = caught ? this.slide(reached, ray).point : end.point;
    if (caught && reached.dynamic) this.highlight = reached.body;
    gizmos.line(start.local, at, accent, 3, { bodyA: start.body, dash: caught ? 0 : 3 });
    gizmos.dot(start.local, accent, 10, start.body);
    gizmos.dot(at, accent, caught ? 12 : 8);
    return `${v3.distance(start.point, at).toFixed(2)} m`;
  }

  private drawCut(stroke: Stroke): void {
    const { a, b } = this.edge(stroke), { accent } = this;
    this.gizmos.line(a, b, accent, 2.4);
    for (const end of [a, b]) this.gizmos.dot(end, accent, 6);
    const blade = this.bladeOf(stroke);
    this.blade = blade && { ...blade, color: accent };
  }

  /** A few words next to the pointer. */
  private label(text: string): void {
    const at = this.stroke, { tag } = this.state, before = tag.peek();
    if (!text || !at) {
      if (before) tag.value = null;
    } else if (before?.text !== text || before.x !== at.x || before.y !== at.y) tag.value = { x: at.x, y: at.y, text };
  }
}

const near = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= SAME_PLACE;

/** Two significant digits, and thousands as k: the hand is not a scale. */
export function quantity(value: number, unit: string): string {
  const [v, u] = unit === 'kg' && value >= 1000 ? [value / 1000, 't'] : unit === 'N' && value >= 1000 ? [value / 1000, 'kN'] : unit === 'kg' && value < 1 ? [value * 1000, 'g'] : [value, unit];
  return `${v >= 100 ? (Number(v.toPrecision(2))).toLocaleString('en') : v >= 10 ? v.toFixed(0) : v.toFixed(1)}\u2009${u}`;
}
