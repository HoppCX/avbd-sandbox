import type { BodyDesc, JointDesc, SpringDesc } from '../scene/types.ts';
import { carriedMass, loadPath } from '../sim/carried-mass.ts';
import { inverseMasses } from './layout.ts';
import type { LinkEditor } from './passes/link-edit.ts';

/**
 * Keeps the mass that hangs on every link (sim/carried-mass.ts) up to date while links are made, cut, torn and removed. Only the GPU knows
 * which links are torn or cut. It is asked when their number changes, so the masses follow a few frames later.
 */
export class LinkMasses {
  private readonly gone = { joints: new Set<number>(), springs: new Set<number>() };
  /** The count at the last answer, or -1 if links were made or freed since, which changes the count too. */
  private brokenCount = 0;
  private asking = false;
  /** Counts the changes made from here, which an answer that is still on its way does not know about. */
  private edits = 0;

  constructor(
    private readonly bodies: readonly BodyDesc[], private readonly removed: ReadonlySet<number>,
    private readonly joints: readonly Pick<JointDesc, 'bodyA' | 'bodyB'>[], private readonly springs: readonly Pick<SpringDesc, 'bodyA' | 'bodyB' | 'mode'>[],
  ) {}

  /** Joints, then springs. */
  find(): Float64Array {
    const { gone, joints, springs, removed } = this;
    const dead = (l: Pick<JointDesc, 'bodyA' | 'bodyB'>): boolean => removed.has(l.bodyA) || removed.has(l.bodyB);
    const path = loadPath(joints, springs, { joint: (i) => gone.joints.has(i) || dead(joints[i]!), spring: (i) => gone.springs.has(i) || dead(springs[i]!) });
    return carriedMass(inverseMasses(this.bodies), path);
  }

  made(kind: 'joints' | 'springs', index: number): void {
    this.gone[kind].delete(index);
    this.edited();
  }

  freed(kind: 'joints' | 'springs', index: number): void {
    this.gone[kind].add(index);
    this.edited();
  }

  /** `brokenCount` is the number of broken links the GPU counted lately. */
  async follow(brokenCount: number, links: LinkEditor): Promise<void> {
    if (brokenCount === this.brokenCount || this.asking) return;
    // A torn cloth changes nothing: its springs are not links that carry a mass.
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
    links.weigh(this.find());
  }

  private edited(): void {
    this.edits++;
    this.brokenCount = -1;
  }
}
