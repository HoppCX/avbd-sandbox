// Figure 1: a heavy ball on a light chain, and a tower to try it on.
import type { Figure, Stage } from '../stage.ts';
import { box, World, type Body } from '../solver.ts';
import { drawChain, drawHands, enclose, hang, newtons, percent, pull, restless, stretch, type Chain } from './bench.ts';

const VIEW = [-1.85, 1.85, -0.1, 2.12] as const;
const LINKS = 14, LINK = 0.1, BEAD = 0.08, BALL = 80;

export function opening(s: Stage): Figure {
  let w: World, chain: Chain, tower: Body[], lively: (w: World) => boolean;

  function build(angle: number): void {
    w = new World({ iterations: 10 });
    enclose(w, [VIEW[0], VIEW[1], 0, VIEW[3]]);
    chain = hang(w, [-0.35, 2], LINKS, LINK, BEAD, BALL, 0.17, angle);
    for (const f of chain.links) f.carries = BALL;
    tower = [];
    // Bricks in bond: every second course begins with a half one.
    for (let course = 0; course < 7; course++) {
      const y = 0.08 + course * 0.16;
      const cut = course % 2 === 0 ? [0.3, 0.3] : [0.15, 0.3, 0.15];
      let x = 0.5;
      for (const width of cut) {
        tower.push(box(x + width / 2, y, width, 0.16, 2 * (width / 0.3)));
        x += width;
      }
    }
    w.bodies.push(...tower);
    lively = restless();
  }

  build(-1.25);
  s.press('again', () => build(-1.25));

  return {
    tick() {
      w.step();
      return lively(w);
    },
    finish() {
      build(0);
      for (let i = 0; i < 60; i++) w.step();
    },
    take: (x, y, reach) => pull(w, x, y, reach, 2500),
    spots: () => [chain.beads.at(-1)!, tower.at(-1)!, tower[2]!].map((b) => [b.q[0], b.q[1]] as const),
    draw(p) {
      p.frame(VIEW, 0, p.width, 0);
      p.ground(0, p.width, p.y(0));
      for (const b of tower) p.body(b);
      drawChain(p, chain);
      drawHands(p, w);
      s.show('force', newtons(chain.links[0]!.rows[0]!.lambda));
      s.show('stretch', percent(stretch(chain)));
    },
  };
}
