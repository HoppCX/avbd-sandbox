// Figure 8: neighbours of different colours, so that a whole colour can be solved at once.
import type { Figure, Stage } from '../stage.ts';
import { colorsForPairs } from '../coloring.ts';
import { disc, World, type Body } from '../solver.ts';
import { drawHands, enclose, pull, restless } from './bench.ts';

const VIEW = [-1.55, 1.55, -0.06, 1.62] as const;
const COUNT = 44;
/** Sixtieths of a second that each colour is shown when the rounds are played. */
const SHOWN = 36;

export function colors(s: Stage): Figure {
  let w: World, lively: (w: World) => boolean;
  /** The round being shown, in sixtieths of a second since the first. */
  let show = Infinity;

  const build = (): void => {
    w = new World({ iterations: 8 });
    enclose(w, [VIEW[0], VIEW[1], 0, VIEW[3]]);
    // The same irregular pile every time.
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < COUNT; i++) {
      const r = 0.088 + 0.062 * random();
      const b = disc(-1.35 + (i % 9) * 0.335 + 0.05 * random(), 0.2 + 0.34 * Math.floor(i / 9), r, 30 * r * r);
      b.mu = 0.3;
      w.bodies.push(b);
    }
    lively = restless();
  };
  build();
  s.press('again', build);
  s.press('rounds', () => void (show = 0));

  const loose = (): Body[] => w.bodies.filter((b) => !b.fixed);
  /** All pairs that the solver treats as neighbours: they touch, or are about to. */
  const neighbours = (): (readonly [number, number])[] => {
    const index = new Map(w.bodies.map((b, i) => [b, i]));
    return w.contacts.map((c) => [index.get(c.a)!, index.get(c.b)!] as const);
  };
  const rounds = (): number => Math.max(...w.bodies.map((b, i) => (b.fixed ? 0 : w.colors[i]!))) + 1;

  return {
    tick() {
      // The pile holds still while its rounds are played.
      if (++show < rounds() * SHOWN) return true;
      show = Infinity;
      w.step();
      return lively(w);
    },
    finish() {
      for (let i = 0; i < 240; i++) w.step();
    },
    take(x, y, reach) {
      const drag = pull(w, x, y, reach, 40);
      return drag && { ...drag, move(mx, my) {
        show = Infinity;
        drag.move(mx, my);
      } };
    },
    spots: () => [loose()[COUNT - 1]!, loose()[4]!, loose()[20]!].map((b) => [b.q[0], b.q[1]] as const),
    draw(p) {
      p.frame(VIEW, 0, p.width, 1);
      const { inks, ctx } = p;
      p.line([[p.x(VIEW[0]), p.y(1.3)], [p.x(VIEW[0]), p.y(0)], [p.x(VIEW[1]), p.y(0)], [p.x(VIEW[1]), p.y(1.3)]], inks.ink, 1.5);
      const round = show === Infinity ? -1 : Math.floor(show / SHOWN);
      w.bodies.forEach((b, i) => {
        if (b.fixed) return;
        const c = w.colors[i]!, tint = inks.colors[c % inks.colors.length]!;
        const off = round >= 0 && c !== round;
        p.outline(b);
        p.finish(inks.page, null);
        ctx.globalAlpha = off ? 0.12 : round === c ? 0.85 : 0.42;
        p.outline(b);
        p.finish(tint, null);
        ctx.globalAlpha = off ? 0.35 : 1;
        p.outline(b);
        p.finish(null, inks.ink, round === c ? 2.2 : 1.2);
        p.text(String(c + 1), p.x(b.q[0]), p.y(b.q[1]) + 5, { align: 'center', size: 15, rim: false });
        ctx.globalAlpha = 1;
      });
      const pairs = neighbours();
      if (round < 0) {
        for (const [i, j] of pairs) {
          const a = w.bodies[i]!, b = w.bodies[j]!;
          if (a.fixed || b.fixed) continue;
          // From rim to rim across the touching point.
          const dx = b.q[0] - a.q[0], dy = b.q[1] - a.q[1], d = Math.hypot(dx, dy), ra = (a.shape as { r: number }).r;
          const mx = a.q[0] + (dx / d) * ra, my = a.q[1] + (dy / d) * ra, t = 0.03;
          p.line([[p.x(mx - (dx / d) * t), p.y(my - (dy / d) * t)], [p.x(mx + (dx / d) * t), p.y(my + (dy / d) * t)]], inks.ink, 2.5);
        }
      }
      drawHands(p, w);
      s.show('bodies', String(loose().length));
      s.show('contacts', String(pairs.length));
      s.show('rounds', round < 0 ? String(rounds()) : `${round + 1} of ${rounds()}`);
      s.show('dual', String(colorsForPairs(pairs, (i) => !w.bodies[i]!.fixed)));
    },
  };
}
