// Figure 3: how far news gets when bodies are solved one at a time.
import type { Point } from '../ink.ts';
import type { Drag, Figure, Stage } from '../stage.ts';
import { passesNeeded, Relay } from '../relay.ts';

const STIFFNESS = 400;
const VIEW = [-0.05, 1.05, -0.12, 0.42] as const;
/** The rows after these passes stay on the paper. */
const KEPT = [1, 4, 16, 64];

export function relay(s: Stage): Figure {
  let r = new Relay(16, STIFFNESS);
  let lift = 0.32;
  let exact: number[] = [];
  let passes = 0;
  /** The bead whose turn it is. */
  let turn = 1;
  let kept: { passes: number; u: number[] }[] = [];
  let running = !s.calm;
  let wait = 40;

  const visit = (): void => {
    r.visit(turn);
    if (++turn <= r.beads) return;
    turn = 1;
    passes++;
    if (KEPT.includes(passes)) kept.push({ passes, u: [...r.u] });
  };
  const pass = (): void => {
    do visit(); while (turn !== 1);
  };
  const done = (): boolean => r.error(exact) < 0.01;
  const setRunning = (on: boolean): void => {
    running = on;
    s.rename('run', on ? 'Stop' : 'Run');
  };
  const restart = (beads: number): void => {
    r = new Relay(beads, STIFFNESS);
    r.u[0] = lift;
    exact = r.exact();
    passes = 0;
    turn = 1;
    kept = [];
    wait = 0;
  };

  s.bind('beads', (n) => {
    restart(n);
    s.show('need', String(passesNeeded(n, STIFFNESS, 0.01)));
  });
  setRunning(running);
  wait = 40;
  s.press('one', () => {
    setRunning(false);
    visit();
  });
  s.press('pass', () => {
    setRunning(false);
    pass();
  });
  s.press('run', () => {
    if (!running && done()) restart(r.beads);
    setRunning(!running);
  });
  s.press('again', () => {
    setRunning(false);
    restart(r.beads);
  });

  const place = (i: number): number => i / (r.beads + 1);

  return {
    tick() {
      if (!running) return false;
      if (wait-- > 0) return true;
      // The first passes bead by bead, then ever faster.
      if (passes < 2) {
        visit();
        wait = Math.round(64 / r.beads);
      } else if (passes < 12) {
        pass();
        wait = 10;
      } else for (let i = 0; i < Math.ceil(passes / 40) && !done(); i++) pass();
      if (done()) setRunning(false);
      return running;
    },
    finish() {
      while (!done()) pass();
    },
    take(x, y, reach): Drag | null {
      if (Math.hypot(x, y - lift) > reach * 1.4) return null;
      const from = lift;
      return {
        move(_, my) {
          const to = Math.min(0.36, Math.max(-0.05, my));
          if (to === from && kept.length + turn + passes > 1) return;
          lift = to;
          restart(r.beads);
        },
        end: () => void (from !== lift && setRunning(true)),
      };
    },
    spots: () => [[0, lift]],
    draw(p) {
      p.frame(VIEW);
      const at = (u: readonly number[]): Point[] => u.map((v, i) => [p.x(place(i)), p.y(v)]);
      const { inks } = p, now = at(r.u), goal = at(exact);
      const left = p.x(0), right = p.x(1);
      p.line([[left, p.y(-0.09)], [left, p.y(0.38)]], inks.faint, 1);
      p.line([[right, p.y(-0.09)], [right, p.y(0.12)]], inks.faint, 1);

      // What is still missing, bead by bead.
      now.forEach(([x, y], i) => {
        if (i > 0 && i <= r.beads) p.line([[x, y], [x, goal[i]![1]]], inks.accent, 2);
      });
      p.line(goal, inks.soft, 1.5, [2, 5]);
      for (const k of kept) {
        p.ctx.globalAlpha = 0.45;
        p.line(at(k.u), inks.soft, 1);
        p.ctx.globalAlpha = 1;
      }
      p.line(now, inks.ink, 1.5);

      const size = Math.max(3, Math.min(8, 90 / r.beads));
      now.forEach(([x, y], i) => {
        if (i === 0) return;
        if (i > r.beads) p.circle(x, y, 4, inks.ink);
        else p.circle(x, y, size, inks.slip, inks.ink);
      });
      if (running || turn > 1) {
        const [x, y] = now[turn]!;
        p.circle(x, y, size + 5, null, inks.ink, 1);
        if (passes < 2) p.text('its turn', x, y + size + 22, { align: 'center', color: inks.soft });
      }
      p.handle(left, now[0]![1]);
      const m = Math.round(r.beads * 0.62), [gx, gy] = goal[m]!;
      if (lift > 0.12) p.text('where the beads belong', gx, gy - 12, { color: inks.soft });
      s.show('passes', String(passes));
      s.show('error', `${(100 * r.error(exact)).toFixed(0)} %`);
    },
  };
}
