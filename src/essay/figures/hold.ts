// Figure 5: how the multiplier takes the load over from the spring.
import type { Point } from '../ink.ts';
import type { Drag, Figure, Stage } from '../stage.ts';
import { hold, type Mode, type Pass } from '../hold.ts';
import { newtons } from './bench.ts';

const PASSES = 10;
const MODES: readonly Mode[] = ['spring', 'memory', 'growing'];

export function holding(s: Stage): Figure {
  let weight = 100, stiffness = 1, mode: Mode = 'memory';
  let passes: Pass[] = [];
  /** The pass that the picture on the left shows. */
  let at = 0;
  let time = 0;
  let playing = !s.calm;

  const solve = (): void => {
    passes = hold(weight, stiffness, mode, PASSES, 1);
  };
  const reset = (): void => {
    solve();
    s.show('weight', newtons(weight));
  };
  s.bind('weight', (x) => {
    weight = x;
    reset();
  });
  s.bind('stiffness', (x) => {
    stiffness = 2 ** x;
    s.show('stiffness', stiffness >= 1 ? `${stiffness.toFixed(stiffness < 10 ? 1 : 0)} ×` : `${stiffness.toFixed(2)} ×`);
    reset();
  });
  s.bind('mode', (x) => {
    mode = MODES[x]!;
    reset();
    if (!s.calm) [at, time, playing] = [0, 0, true];
  });
  s.press('again', () => {
    [at, time, playing] = [0, 0, true];
  });

  const VIEW = [0, 10, 0, 5.4] as const;
  const FLOOR = 0.75, LEFT = 3.4, STEP = 0.62, TOP = 4.4;
  const barX = (n: number): number => LEFT + (n + 0.5) * STEP;
  const height = (force: number): number => FLOOR + (force / 200) * (TOP - FLOOR);

  return {
    tick() {
      if (!playing) return false;
      time++;
      at = Math.min(PASSES - 1, Math.floor(time / 34));
      playing = at < PASSES - 1;
      return playing;
    },
    finish: () => void (at = PASSES - 1),
    take(x, y): Drag | null {
      if (x < LEFT || x > LEFT + PASSES * STEP || y < 0 || y > height(weight) + 0.5) return null;
      return {
        sideways: true,
        move(mx) {
          playing = false;
          at = Math.min(PASSES - 1, Math.max(0, Math.floor((mx - LEFT) / STEP)));
        },
        end: () => undefined,
      };
    },
    spots: () => [[barX(at), FLOOR + 0.3]],
    draw(p) {
      p.frame(VIEW);
      const { inks, ctx } = p, now = passes[at]!;
      // The rope with the weight. What it gives is drawn a few hundred times too large: a step is short.
      const x = p.x(1.35), top = p.y(4.75), rest = 2.35, free = weight / (weight / 9.81 / (1 / 60) ** 2);
      const sag = (now.C / free) * 1.25, half = (0.3 + 0.0022 * weight) * p.scale, y = p.y(rest - sag);
      p.ground(p.x(0.5), p.x(2.2), top);
      p.line([[x, top], [x, y]], inks.ink, 2.4);
      p.line([[p.x(0.35), p.y(rest)], [p.x(2.35), p.y(rest)]], inks.faint, 1, [2, 4]);
      ctx.beginPath();
      ctx.rect(x - half, y, 2 * half, 2 * half);
      p.finish(inks.slip, null);
      p.hatch(inks.soft, 5);
      ctx.beginPath();
      ctx.rect(x - half, y, 2 * half, 2 * half);
      p.finish(null, inks.ink);
      const mark = x + half + 9;
      if (sag * p.scale > 3) p.line([[mark, p.y(rest)], [mark, y]], inks.accent, 2);
      p.text(`${(1000 * now.C).toFixed(2)} mm`, mark + (sag * p.scale > 24 ? 6 : 0), sag * p.scale > 24 ? (p.y(rest) + y) / 2 + 5 : p.y(rest) - 9, { color: inks.accent });

      // One bar per pass: what is remembered, and on top of it what the spring adds.
      p.line([[p.x(LEFT - 0.1), p.y(FLOOR)], [p.x(LEFT + PASSES * STEP + 0.1), p.y(FLOOR)]], inks.ink, 1);
      const width = STEP * 0.62 * p.scale;
      passes.forEach((pass, n) => {
        const cx = p.x(barX(n)), base = p.y(FLOOR), a = p.y(height(pass.lambda)), b = p.y(height(pass.lambda + pass.k * pass.C));
        ctx.globalAlpha = n <= at ? 1 : 0.16;
        ctx.beginPath();
        ctx.rect(cx - width / 2, a, width, base - a);
        p.finish(inks.ink, null);
        ctx.beginPath();
        ctx.rect(cx - width / 2, b, width, a - b);
        p.finish(inks.accent, null);
        ctx.globalAlpha = 1;
        p.text(String(n + 1), cx, base + 19, { align: 'center', size: 14, color: n === at ? inks.ink : inks.soft, bold: n === at });
        if (n === at) p.line([[cx - width / 2, base + 25], [cx + width / 2, base + 25]], inks.accent, 2);
      });
      const goal: Point[] = [[p.x(LEFT - 0.1), p.y(height(weight))], [p.x(LEFT + PASSES * STEP + 0.1), p.y(height(weight))]];
      p.line(goal, inks.ink, 1.5, [6, 5]);
      p.text('needed to hold the weight', goal[1]![0], goal[1]![1] - 9, { align: 'right', size: 14 });
      p.text('pass', p.x(LEFT - 0.2), p.y(FLOOR) + 19, { align: 'right', size: 14, color: inks.soft });
      s.show('remembered', newtons(now.lambda));
      s.show('added', newtons(now.k * now.C));
    },
  };
}
