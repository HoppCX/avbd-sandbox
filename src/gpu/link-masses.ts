import type { BodyDesc, JointDesc, SpringDesc } from '../scene/types.ts';
import { carriedMass, loadPath } from '../sim/carried-mass.ts';
import { inverseMasses } from './layout.ts';
import type { LinkEditor } from './passes/link-edit.ts';

/**
 * Keeps track of which links still hold, and of the mass that hangs on every one of them (sim/carried-mass.ts), while links are made, cut,
 * torn and removed. Only the GPU knows which are torn or cut. It is asked when their number changes, so the masses follow a few frames later.
 */
export class LinkMasses {
  private readonly gone = { joints: new Set<number>(), springs: new Set<number>() };
  /** The count at the last answer, or -1 if links were made or freed since, which changes the count too. */
  private brokenCount = 0;
  private asking = false;
  /** ms. The torn threads of a large cloth take a while to weigh again, so that a tear that runs on is followed in steps, for a twentieth of the time. */
  private restUntil = 0;
  /** Counts the changes made from here, which an answer that is still on its way does not know about. */
  private edits = 0;

  constructor(
    private readonly bodies: readonly BodyDesc[], private readonly removed: ReadonlySet<number>,
    private readonly joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB'>[], private readonly springs: readonly Pick<SpringDesc, 'bodyA' | 'bodyB' | 'mode'>[],
  ) {}

  /** Joints, then springs. */
  find(): Float64Array {
    const { joints, springs } = this;
    const path = loadPath(joints, springs, { joint: (i) => this.isGone('joints', i), spring: (i) => this.isGone('springs', i) });
    return carriedMass(inverseMasses(this.bodies), path);
  }

  /** Broken, cut or attached to a removed body, as far as is known here. Torn springs of a cloth are not among them, see follow(). */
  isGone(kind: 'joints' | 'springs', index: number): boolean {
    const { bodyA, bodyB } = this[kind][index]!;
    return this.gone[kind].has(index) || this.removed.has(bodyA) || this.removed.has(bodyB);
  }

  made(kind: 'joints' | 'springs', index: number): void {
    this.gone[kind].delete(index);
    this.edited();
  }

  freed(kind: 'joints' | 'springs', index: number): void {
    this.gone[kind].add(index);
    this.edited();
  }

  /** The world has gone back to an earlier moment: which links hold there is asked for again. Those in `joints` and `springs` are free slots. */
  forget(joints: readonly number[], springs: readonly number[]): void {
    this.gone.joints.clear();
    this.gone.springs.clear();
    joints.forEach((i) => this.gone.joints.add(i));
    springs.forEach((i) => this.gone.springs.add(i));
    this.edited();
  }

  /** `brokenCount` is the number of broken links the GPU counted lately. */
  async follow(brokenCount: number, links: LinkEditor): Promise<void> {
    if (brokenCount === this.brokenCount || this.asking || performance.now() < this.restUntil) return;
    // A torn cloth of springs changes nothing: they are not links that carry a mass.
    const springCount = this.springs.some((s) => s.mode !== 'spring') ? this.springs.length : 0;
    if (this.joints.length + springCount === 0) return;
    this.asking = true;
    const { edits } = this;
    const broken = await links.readBroken(this.joints.length, springCount);
    this.asking = false;
    if (!broken || edits !== this.edits) return;   // asks again after the next count
    this.brokenCount = brokenCount;
    broken.joints.forEach((i) => this.gone.joints.add(i));
    broken.springs.forEach((i) => this.gone.springs.add(i));
    const start = performance.now();
    links.weigh(this.find());
    this.restUntil = performance.now() + 20 * (performance.now() - start);
  }

  private edited(): void {
    this.edits++;
    this.brokenCount = -1;
  }
}
