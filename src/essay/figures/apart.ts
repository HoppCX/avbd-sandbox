// Figure 10: the whole method with switches.
import type { Figure, Stage } from '../stage.ts';
import { box, World, type Body } from '../solver.ts';
import { drawChain, drawHands, enclose, hang, percent, pull, restless, stretch, type Chain } from './bench.ts';

const VIEW = [-2.15, 2.15, -0.12, 3.5] as const;
const BALL = 200, LINKS = 12, LINK = 0.18;
const BOXES = 4, SMALLEST = 0.25, GROWTH = 1.7;

export function apart(s: Stage): Figure {
  const on = { multiplier: true, growth: true, warm: true, weigh: true };
  let passes = 5;
  let w: World, chain: Chain, boxes: Body[], heights: number[], lively: (w: World) => boolean;

  const setUp = (): void => {
    Object.assign(w.params, { iterations: passes, multiplier: on.multiplier, beta: on.growth ? 10 : 0, gamma: on.warm ? 0.99 : 0 });
    for (const f of chain.links) {
      if (on.weigh) f.carries = BALL;
      else delete f.carries;
    }
    // What was remembered without being asked to does not count.
    if (!on.multiplier) for (const f of [...w.links, ...w.contacts]) for (const r of f.rows) r.lambda = 0;
    lively = restless();
  };
  const build = (): void => {
    w = new World();
    enclose(w, [VIEW[0], VIEW[1], 0, VIEW[3]]);
    boxes = [];
    heights = [];
    let y = 0, side = SMALLEST;
    for (let i = 0; i < BOXES; i++) {
      boxes.push(box(-1.05, y + side / 2, side, side, 1000 * side ** 3));
      heights.push(y + side / 2);
      y += side;
      side *= GROWTH;
    }
    w.bodies.push(...boxes);
    chain = hang(w, [1.05, 3.2], LINKS, LINK, 0.2, BALL, 0.25);
    setUp();
  };
  build();
  const toggle = (name: keyof typeof on): void => s.bind(name, (x) => {
    on[name] = x === 1;
    setUp();
  });
  toggle('multiplier');
  toggle('growth');
  toggle('warm');
  toggle('weigh');
  s.bind('passes', (n) => {
    passes = n;
    s.show('passes', String(n));
    setUp();
  });
  s.press('again', build);

  return {
    tick() {
      w.step();
      return lively(w);
    },
    finish() {
      for (let i = 0; i < 120; i++) w.step();
    },
    take: (x, y, reach) => pull(w, x, y, reach, 6000),
    spots: () => [chain.beads.at(-1)!, boxes[3]!, boxes[0]!].map((b) => [b.q[0], b.q[1]] as const),
    draw(p) {
      p.frame(VIEW, 0, p.width, 0);
      p.ground(0, p.width, p.y(0));
      // From the largest to the smallest: whatever sinks into another stays visible.
      for (const b of [...boxes].reverse()) p.body(b, { hatch: b === boxes[3] ? 7 : false });
      drawChain(p, chain);
      drawHands(p, w);
      const upright = boxes.every((b) => Math.abs(b.q[0] + 1.05) < 0.3 && Math.abs(b.q[2]) < 0.3);
      s.show('stretch', percent(stretch(chain)));
      s.show('sunk', upright ? `${Math.max(0, 100 * (heights[3]! - boxes[3]!.q[1])).toFixed(0)} cm` : 'fallen');
    },
  };
}
