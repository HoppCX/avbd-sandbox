import type { BodyDesc, ColliderDesc, JointDesc, SceneDesc, SpringDesc, TetDesc } from '../scene/types.ts';
import type { Matter } from '../sim/matter.ts';
import { ADJ, buildStaticAdjacency, isParticle } from './layout.ts';
import { LinkMasses } from './link-masses.ts';


/** A body added at run time, as it was made. Never changed afterwards, so two moments can be compared by identity. */
export interface Spawned {
  readonly desc: BodyDesc;
  readonly solid: ColliderDesc;
  readonly matter: Matter;
  readonly material: number;
}

/** A link slot whose link is gone for good, and the tick at which it went. */
interface Freed { readonly index: number; readonly since: number }

/** All that the processor knows about a world at one moment, apart from the scene itself. */
export interface RosterState {
  readonly spawned: readonly (Spawned | undefined)[];
  readonly order: readonly number[];
  readonly free: readonly number[];
  readonly removed: ReadonlySet<number>;
  readonly live: number;
  readonly joints: readonly JointDesc[];
  readonly springs: readonly SpringDesc[];
  readonly madeJoints: ReadonlySet<number>;
  readonly madeSprings: ReadonlySet<number>;
  readonly freeJoints: readonly Freed[];
  readonly freeSprings: readonly Freed[];
  readonly torn: boolean;
}

const touches = (link: JointDesc | SpringDesc, body: number): boolean => link.bodyA === body || link.bodyB === body;

function refill<T>(target: Set<T>, from: ReadonlySet<T>): void {
  target.clear();
  from.forEach((v) => target.add(v));
}

/**
 * Who is in the world: bodies, joints and springs by slot, those of the scene first and those made at run time after them. Objects added at
 * run time have one body, one collider and one visual each. Positions are not known here, only on the GPU.
 */
export class Roster {
  /** Descriptions by slot. Only motion, mass and inertia are kept up to date; positions are those at creation. */
  readonly bodies: BodyDesc[];
  readonly removed = new Set<number>();
  /** As they were asked for. What a link made at run time found out about its bodies when it was attached is only on the GPU. */
  readonly joints: JointDesc[];
  readonly springs: SpringDesc[];
  readonly masses: LinkMasses;
  /** By spawn slot. A slot that is not there has never been handed out. */
  spawned: (Spawned | undefined)[] = [];
  /** Dynamic bodies that are not removed. */
  live: number;
  /** The body that links to thin air hang from. */
  readonly worldBody: number;
  readonly firstBody: number;
  private torn_ = false;
  /** Live spawn slots, oldest first, and those that are free again. */
  private order: number[] = [];
  private free: number[] = [];
  /** Links made at run time that still hold, by slot. */
  private readonly made = { joints: new Set<number>(), springs: new Set<number>() };
  private freed: { joints: Freed[]; springs: Freed[] } = { joints: [], springs: [] };
  private latest: RosterState | null = null;

  /** `extended` is the scene with the world body at the end; `spare` the number of spawn slots. */
  constructor(private readonly scene: SceneDesc, extended: SceneDesc, readonly firstCollider: number, private readonly spare: number, private readonly tets: readonly TetDesc[]) {
    this.bodies = [...extended.bodies];
    this.joints = [...scene.joints];
    this.springs = [...scene.springs];
    this.masses = new LinkMasses(this.bodies, this.removed, this.joints, this.springs);
    this.worldBody = scene.bodies.length;
    this.firstBody = extended.bodies.length;
    this.live = scene.bodies.reduce((n, b) => n + (b.motion === 'dynamic' ? 1 : 0), 0);
  }

  get bodyCount(): number { return this.firstBody + this.spawned.length; }
  get colliderCount(): number { return this.firstCollider + this.spawned.length; }
  get visualCount(): number { return this.scene.visuals.length + this.spawned.length; }

  /** Something has been cut or torn, so that cloths may consist of several pieces. */
  get torn(): boolean { return this.torn_; }
  tear(): void {
    if (this.torn_) return;
    this.torn_ = true;
    this.latest = null;
  }

  isDynamic(body: number): boolean { return this.bodies[body]?.motion === 'dynamic' && !this.removed.has(body); }
  /** Can be taken out: neither gone already, nor the world, nor the bearer of a plane. */
  isRemovable(body: number): boolean {
    return this.bodies[body] !== undefined && body !== this.worldBody && !this.removed.has(body)
      && !this.scene.colliders.some((c) => c.body === body && c.shape.type === 'plane');
  }

  // ------------------------------------------------------------------------------------------------------------------- bodies

  /** Slots of the spawned bodies that are there, the oldest first. */
  get oldest(): readonly number[] { return this.order; }

  /** The slot for the next spawned body, or -1 without any room. `evict`: it still holds the oldest one, which has to go first. */
  nextSlot(): { slot: number; evict: boolean } {
    const slot = this.free.at(-1) ?? (this.spawned.length < this.spare ? this.spawned.length : undefined);
    if (slot !== undefined) return { slot, evict: false };
    return { slot: this.order[0] ?? -1, evict: this.order.length > 0 };
  }

  /** Puts a body into the slot that nextSlot() named, once it is free. */
  place(slot: number, spawned: Spawned): void {
    if (this.free.at(-1) === slot) this.free.pop();
    this.spawned[slot] = spawned;
    this.order.push(slot);
    this.bodies[this.firstBody + slot] = spawned.desc;
    this.removed.delete(this.firstBody + slot);
    if (spawned.desc.motion === 'dynamic') this.live++;
    this.latest = null;
  }

  /** Marks a body as removed and gives up the links that were made to it. Returns whether there were any. */
  bury(body: number, tick: number): boolean {
    if (this.bodies[body]!.motion === 'dynamic') this.live--;
    this.removed.add(body);
    this.latest = null;
    const slot = body - this.firstBody;
    if (slot >= 0) {
      this.order.splice(this.order.indexOf(slot), 1);
      this.free.push(slot);
    }
    let linked = false;
    for (const kind of ['joints', 'springs'] as const) {
      for (const index of this.made[kind]) {
        if (!touches(this[kind][index]!, body)) continue;
        this.made[kind].delete(index);
        this.freed[kind].push({ index, since: tick });
        this.masses.freed(kind, index);
        linked = true;
      }
    }
    return linked;
  }

  // -------------------------------------------------------------------------------------------------------------------- links

  /** Gives up a joint that was made at run time. False if there is no such joint, or not any more. */
  untie(index: number, tick: number): boolean {
    if (!this.made.joints.delete(index)) return false;
    this.freed.joints.push({ index, since: tick });
    this.masses.freed('joints', index);
    this.latest = null;
    return true;
  }

  /**
   * A slot for a new link, or -1. What a slot holds beyond the description is known only to the GPU, so a slot is used again only once the
   * history no longer reaches back to its last link (`since` before `oldest`), or for want of any other: then `spoils` is set.
   */
  linkSlot(kind: 'joints' | 'springs', capacity: number, oldest: number): { index: number; spoils: boolean } {
    const freed = this.freed[kind];
    const old = freed.find((f) => f.since < oldest);
    if (old) return { index: old.index, spoils: false };
    if (this[kind].length < capacity) return { index: this[kind].length, spoils: false };
    return { index: freed[0]?.index ?? -1, spoils: freed.length > 0 };
  }

  join(kind: 'joints', index: number, link: JointDesc): void;
  join(kind: 'springs', index: number, link: SpringDesc): void;
  join(kind: 'joints' | 'springs', index: number, link: JointDesc & SpringDesc): void {
    this.freed[kind] = this.freed[kind].filter((f) => f.index !== index);
    this[kind][index] = link;
    this.made[kind].add(index);
    this.masses.made(kind, index);
    this.latest = null;
  }

  /** All dynamic bodies connected to this one through joints, springs, tetrahedra and bend elements. */
  assembly(body: number): number[] { return this.connected(body, () => true); }

  /** The cloth or soft body a vertex belongs to, as far as it still hangs together without the `torn` springs. */
  softPiece(body: number, torn?: ReadonlySet<number>): number[] {
    return this.connected(body, (i, tag) => tag !== ADJ.JOINT && isParticle(this.bodies[i]!), torn);
  }

  private connected(start: number, follow: (body: number, tag: number) => boolean, torn?: ReadonlySet<number>): number[] {
    const { tets, masses } = this;
    const bends = this.scene.bends ?? [];
    const { offsets, entries } = buildStaticAdjacency(this.bodies.length, this.joints, this.springs, tets, bends);
    const parted = (spring: number): boolean => spring < this.springs.length && (masses.isGone('springs', spring) || torn?.has(spring) === true);
    const seen = new Set([start]);
    const list = [start];
    for (const i of list) {
      for (let e = offsets[i]!; e < offsets[i + 1]!; e++) {
        const tag = entries[e]! >>> ADJ.TAG_SHIFT, index = entries[e]! & ADJ.INDEX_MASK;
        const bend = tag === ADJ.BEND ? bends[index - tets.length]! : null;
        if (bend ? bend.springs.some(parted) : tag === ADJ.SPRING ? parted(index) : tag === ADJ.JOINT && masses.isGone('joints', index)) continue;
        const link = tag === ADJ.JOINT ? this.joints[index]! : tag === ADJ.SPRING ? this.springs[index]! : null;
        for (const other of link ? [link.bodyA, link.bodyB] : (bend ?? tets[index]!).bodies) {
          if (seen.has(other) || !this.isDynamic(other) || !follow(other, tag)) continue;
          seen.add(other);
          list.push(other);
        }
      }
    }
    return list;
  }

  // ------------------------------------------------------------------------------------------------------------------ history

  /** The present state, for restore(). The same object as last time if nothing has changed. */
  snapshot(): RosterState {
    const { scene, made, freed } = this;
    return (this.latest ??= {
      spawned: [...this.spawned], order: [...this.order], free: [...this.free], removed: new Set(this.removed), live: this.live,
      joints: this.joints.slice(scene.joints.length), springs: this.springs.slice(scene.springs.length),
      madeJoints: new Set(made.joints), madeSprings: new Set(made.springs), freeJoints: [...freed.joints], freeSprings: [...freed.springs], torn: this.torn_,
    });
  }

  /** The world has gone back to an earlier moment. Which links are broken there is not part of a state: LinkMasses asks the GPU again. */
  forgetBroken(): void {
    const { joints, springs } = this.freed;
    this.masses.forget(joints.map((f) => f.index), springs.map((f) => f.index));
  }

  restore(state: RosterState): void {
    if (state === this.latest) return;
    const { scene } = this;
    this.spawned = [...state.spawned];
    this.bodies.length = this.firstBody;
    for (const s of state.spawned) this.bodies.push(s!.desc);
    this.order = [...state.order];
    this.free = [...state.free];
    refill(this.removed, state.removed);
    this.live = state.live;
    this.joints.splice(scene.joints.length, Infinity, ...state.joints);
    this.springs.splice(scene.springs.length, Infinity, ...state.springs);
    refill(this.made.joints, state.madeJoints);
    refill(this.made.springs, state.madeSprings);
    this.freed = { joints: [...state.freeJoints], springs: [...state.freeSprings] };
    this.torn_ = state.torn;
    this.forgetBroken();
    this.latest = state;
  }
}
