// Figure 7: what a chain remembers from step to step.
import type { Point } from '../ink.ts';
import type { Figure, Stage } from '../stage.ts';
import { disc, rod, wall, World, type Body } from '../solver.ts';
import { drawHands, newtons, percent, pull, restless } from './bench.ts';

const LINKS = 8, LINK = 0.25, BEAD = 0.2, WEIGHT = 5;
/** Deep enough for the chain that remembers nothing. */
const DEPTH = 3.1;

export function memory(s: Stage): Figure {
  let gamma = 0.99, hangsOn = 5;
  let w: World, beads: Body[], lively = restless();

  const build = (): void => {
    w = new World({ iterations: 10, gamma });
    w.collisions = false;
    const pin = wall(0, 0, 0.05, 0.05);
    beads = [];
    let last = pin;
    for (let i = 1; i <= LINKS; i++) {
      const b = disc(0, -i * LINK, 0.03, BEAD, false);
      w.links.push(rod(last, b, LINK));
      beads.push(b);
      last = b;
    }
    w.bodies.push(pin, ...beads);
    load();
  };
  const load = (): void => {
    beads.forEach((b, i) => {
      const heavy = i === hangsOn - 1, m = heavy ? WEIGHT + BEAD : BEAD;
      b.mass = [m, m, Infinity];
      b.shape = { kind: 'disc', r: heavy ? 0.13 : 0.03 };
    });
    lively = restless();
  };
  s.bind('gamma', (g) => {
    gamma = g;
    if (w) w.params.gamma = g;
    lively = restless();
  });
  build();
  s.bind('hangs', (n) => {
    hangsOn = n;
    s.show('hangs', `link ${n}`);
    load();
  });
  s.press('again', build);

  return {
    tick() {
      w.step();
      return lively(w);
    },
    finish() {
      for (let i = 0; i < 400; i++) w.step();
    },
    take: (x, y, reach) => pull(w, x, y, reach, 200),
    spots: () => [beads[hangsOn - 1]!, beads[LINKS - 1]!].map((b) => [b.q[0], b.q[1]] as const),
    draw(p) {
      // With the weight on the last links the chain gets longer still: then the picture steps back.
      const lowest = Math.min(...beads.map((b) => b.q[1]));
      p.frame([-0.8, 0.8, Math.min(-DEPTH, lowest - 0.15), 0.24], 0, p.width * 0.5, 0);
      const { inks, ctx } = p;
      const nodes = w.bodies.map((b): Point => [p.x(b.q[0]), p.y(b.q[1])]);
      const top = nodes[0]!;
      p.ground(top[0] - 36, top[0] + 36, top[1]);
      const r = 0.13 * p.scale;
      p.chain(nodes, 7);
      p.body(beads[hangsOn - 1]!, { hatch: 4 });
      drawHands(p, w);

      // To the right of every link: the force it remembers and the stiffness it has grown.
      const left = p.width * 0.42, full = p.width * 0.56;
      p.text('remembered force λ', left, p.y(0.1), { bold: true, size: 14 });
      p.text('stiffness k', left + full * 0.62, p.y(0.1), { bold: true, size: 14, color: inks.accent });
      w.links.slice(0, LINKS).forEach((f, i) => {
        const row = f.rows[0]!, y = (nodes[i]![1] + nodes[i + 1]![1]) / 2;
        const from = Math.max(nodes[i]![0], nodes[i + 1]![0]) + (i === hangsOn - 1 || i === hangsOn ? r + 6 : 12);
        if (from < left - 8) p.line([[from, y], [left - 8, y]], inks.faint, 0.75, [1, 4]);
        const a = Math.min(1.1, Math.max(0, row.lambda) / 80) * full * 0.5, b = Math.min(1.25, row.k / 2400) * full * 0.34;
        ctx.beginPath();
        ctx.rect(left, y - 4, Math.max(1, a), 8);
        p.finish(inks.ink, null);
        ctx.beginPath();
        ctx.rect(left + full * 0.62, y - 4, Math.max(1, b), 8);
        p.finish(inks.accent, null);
      });
      let sum = 0;
      for (let i = 1; i <= hangsOn; i++) sum += Math.hypot(nodes[i]![0] - nodes[i - 1]![0], nodes[i]![1] - nodes[i - 1]![1]) / p.scale;
      s.show('stretch', percent(sum / (hangsOn * LINK) - 1));
      s.show('force', newtons(Math.max(0, w.links[0]!.rows[0]!.lambda)));
    },
  };
}
