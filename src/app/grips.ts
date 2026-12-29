// The magnets and claws of machines. A script says every tick that one is switched on; here the graphics card is asked what is in front of its face,
// and once something is close enough the two are welded to each other. The answer takes a few frames, in which neither has moved much: they touch.
import type { GripSpec, Hold } from '../scene/types.ts';
import type { SimWorld } from '../sim/types.ts';

/** Ticks between two questions. */
const EVERY = 4;

export class Grips {
  private readonly asking = new Set<Hold>();

  /** `present`: the world on the page, which may turn into one of a pair and back. */
  constructor(private readonly present: () => SimWorld | null) {}

  grip(hold: Hold, holder: number, { at, direction, reach, strength }: GripSpec, tick: number): void {
    const world = this.present();
    if (!world) return;
    if (hold.joint >= 0) {
      // Torn off, or taken away.
      if (!world.isLinked?.(hold.joint)) this.forget(hold);
      return;
    }
    if (tick % EVERY !== 0 || this.asking.has(hold) || !world.isLinked) return;
    this.asking.add(hold);
    // From a little behind the face, because a body that rests against it may reach into it by a hair.
    const behind = 0.05;
    const from = at.map((x, i) => x - behind * direction[i]!) as GripSpec['at'];
    const { past } = world, last = past?.last ?? 0;
    void world.pick(from, direction, holder, holder).then((hit) => {
      // Switched off, or taken back in time, while the question was on its way.
      if (!this.asking.delete(hold) || !hit?.dynamic || hit.distance > reach + behind || world !== this.present() || (past && (past.at !== null || past.last < last))) return;
      const joint = world.link({ ...hit, body: holder, local: at }, hit, 'weld', strength);
      if (joint >= 0) Object.assign(hold, { body: hit.body, joint });
    });
  }

  release(hold: Hold): void {
    this.asking.delete(hold);
    if (hold.joint >= 0) this.present()?.unlink?.(hold.joint);
    this.forget(hold);
  }

  private forget(hold: Hold): void { Object.assign(hold, { body: -1, joint: -1 }); }
}
