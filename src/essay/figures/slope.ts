// Figure 9: a block on a slope. The force of the ground stays within a cone.
import type { Point } from '../ink.ts';
import type { Drag, Figure, Stage } from '../stage.ts';
import { box, place, wall, World, type Body } from '../solver.ts';
import { newtons, restless } from './bench.ts';

const VIEW = [-0.12, 4.2, -0.12, 2.35] as const;
const LENGTH = 3.9, MASS = 10, WIDE = 0.62, HIGH = 0.4, G = 9.81;
const STEEPEST = 0.78;

export function slope(s: Stage): Figure {
  let angle = 0.35, mu = 0.5;
  /** Speed along the slope before this step, and the mean gain per second over the last steps. */
  let before = 0, gain = 0;
  let w: World, ground: Body, block: Body, lively = restless();

  /** Point on the slope, `d` along it and `n` above. */
  const on = (d: number, n: number): [number, number] => [d * Math.cos(angle) - n * Math.sin(angle), d * Math.sin(angle) + n * Math.cos(angle)];
  const along = (v: readonly number[]): number => v[0]! * Math.cos(angle) + v[1]! * Math.sin(angle);
  const setBlock = (d: number): void => {
    const [x, y] = on(d, HIGH / 2);
    block = box(x, y, WIDE, HIGH, MASS, angle);
    block.mu = mu;
    w.bodies = [ground, block];
    w.contacts = [];
    before = gain = 0;
  };
  const layGround = (): void => {
    const [x, y] = on(LENGTH / 2, -0.5);
    ground.q = [x, y, angle];
    ground.start = [...ground.q];
  };
  const build = (): void => {
    w = new World({ iterations: 10 });
    ground = wall(0, 0, LENGTH + 4, 1);
    ground.mu = mu;
    layGround();
    setBlock(LENGTH * 0.68);
    lively = restless();
  };
  build();
  s.bind('mu', (x) => {
    mu = x;
    ground.mu = block.mu = mu;
    s.show('mu', x.toFixed(2));
    lively = restless();
  });
  s.press('again', () => {
    setBlock(LENGTH * 0.68);
    lively = restless();
  });

  /** Turns the slope with the block on it. */
  const tilt = (to: number): void => {
    const turn = to - angle, c = Math.cos(turn), n = Math.sin(turn), [x, y, a] = block.q, [vx, vy, va] = block.v;
    angle = to;
    layGround();
    block.q = [c * x - n * y, n * x + c * y, a + turn];
    block.v = [c * vx - n * vy, n * vx + c * vy, va];
    lively = restless();
  };

  return {
    tick() {
      w.step();
      const speed = -along(block.v);
      gain += 0.15 * (60 * (speed - before) - gain);
      before = speed;
      if (along(block.q) < WIDE / 2 - 0.05) setBlock(LENGTH * 0.85);
      return lively(w);
    },
    finish() {
      for (let i = 0; i < 30; i++) w.step();
    },
    take(x, y, reach): Drag | null {
      const [hx, hy] = on(LENGTH, 0);
      if (Math.hypot(x - hx, y - hy) > reach * 1.4) return null;
      return { move: (mx, my) => tilt(Math.min(STEEPEST, Math.max(0, Math.atan2(my, Math.max(0.01, mx))))), end: () => undefined };
    },
    spots: () => [on(LENGTH, 0)],
    draw(p) {
      p.frame(VIEW, 0, p.width, 1);
      const { inks, ctx } = p;
      const px = ([x, y]: readonly [number, number]): Point => [p.x(x), p.y(y)];
      const foot = px([0, 0]), end = px(on(LENGTH, 0));
      // The wedge under the slope.
      const wedge = (): void => {
        ctx.beginPath();
        ctx.moveTo(...foot);
        ctx.lineTo(...end);
        ctx.lineTo(end[0], foot[1]);
        ctx.closePath();
      };
      wedge();
      p.hatch(inks.faint, 7);
      wedge();
      p.finish(null, inks.ink);
      p.body(block);

      let normal = 0, across = 0, centre = 0;
      for (const c of w.contacts) {
        // Positive: up the slope, on the block.
        const up = c.a === block ? -1 : 1;
        normal += c.rows[0]!.force;
        centre += c.rows[0]!.force * along(place(block, c.a === block ? c.touch.la : c.touch.lb));
        across += c.rows[1]!.force * up * (c.touch.nx * Math.sin(angle) - c.touch.ny * Math.cos(angle));
      }
      const c = Math.cos(angle), n = Math.sin(angle), size = 1.05 / (MASS * G);
      // Where the push of the ground acts on the whole.
      const base = on(normal > 1 ? centre / normal : 0, 0), at = px(base);
      const forceAt = (up: number, out: number): Point => px([base[0] + size * (up * c - out * n), base[1] + size * (up * n + out * c)]);
      if (normal > 1) {
        // The cone: all forces whose part along the slope is at most mu times the part across it.
        const tall = MASS * G * 1.18, wide = mu * tall;
        ctx.beginPath();
        ctx.moveTo(...at);
        ctx.lineTo(...forceAt(-wide, tall));
        ctx.lineTo(...forceAt(wide, tall));
        ctx.closePath();
        ctx.globalAlpha = 0.13;
        p.finish(inks.accent, null);
        ctx.globalAlpha = 1;
        p.line([forceAt(-wide, tall), at, forceAt(wide, tall)], inks.accent, 1.2, [4, 4]);
        p.arrow(at, forceAt(across, 0), inks.soft, 1.6);
        p.arrow(at, forceAt(0, normal), inks.soft, 1.6);
        p.arrow(at, forceAt(across, normal), inks.accent, 2.6);
      }
      const mid: Point = [p.x(block.q[0]), p.y(block.q[1])];
      p.arrow(mid, [mid[0], mid[1] + size * MASS * G * p.scale * 0.8], inks.ink, 2.2);
      p.circle(...mid, 3, inks.ink);
      const arc = 0.62 * p.scale;
      if (angle > 0.04) {
        ctx.beginPath();
        ctx.arc(foot[0], foot[1], arc, -angle, 0);
        p.finish(null, inks.ink, 1);
      }
      p.text(`${Math.round((angle * 180) / Math.PI)}°`, foot[0] + arc + 8, foot[1] - 7 - angle * 8, { size: 15 });
      p.handle(...end);

      const slides = along(block.v) < -0.01;
      s.show('friction', newtons(Math.abs(across)));
      s.show('most', newtons(mu * normal));
      s.show('verdict', !slides ? 'It holds.' : gain > 0.05 ? `It slides, faster by ${gain.toFixed(1)} m/s every second. The formula of the schoolbook says ${(G * (n - mu * c)).toFixed(1)}.` : 'It slides and slows down.');
    },
  };
}
