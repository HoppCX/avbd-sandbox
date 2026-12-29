// How time runs for the visitor, against a world that remembers nothing but its ticks.
import { describe, expect, it, vi } from 'vitest';
import { aim, evenly, flight } from '../../src/app/ballistics.ts';
import { Clock, SLOW } from '../../src/app/clock.ts';
import { RewindHint } from '../../src/app/hint.ts';
import { createState } from '../../src/app/state.ts';
import * as v3 from '../../src/math/vec.ts';
import type { Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { Mark, Past, SimWorld } from '../../src/sim/types.ts';

class FakePast implements Past {
  first = 0;
  at: number | null = null;
  constructor(public last: number) {}
  get alpha(): number { return this.at === null ? 1 : this.at === this.last ? 1 : this.at - Math.floor(this.at); }
  show(at: number): void { this.at = Math.min(this.last, Math.max(this.first, at)); }
  resume(): number {
    if (this.at !== null) this.last = Math.min(this.last, Math.floor(this.at) + 1);
    this.at = null;
    return this.last;
  }
  mark(): Mark { return { tick: this.last }; }
  holds(): boolean { return true; }
  revert(mark: Mark): boolean {
    this.at = null;
    this.last = mark.tick;
    return true;
  }
}

const setup = (ticks = 600, calm = false) => {
  const state = createState(), past = new FakePast(ticks), returned = vi.fn();
  const world = { past, params: DEFAULT_PARAMS } as unknown as SimWorld;
  const clock = new Clock(state, { world: () => world, returned }, () => calm);
  /** Frames of 60 Hz. Returns the pace the loop was given at the end. */
  const run = (seconds: number): number => {
    let pace = 0;
    for (let i = 0; i < Math.round(seconds * 60); i++) pace = clock.advance(1 / 60, state.playing.value ? state.speed.value : 0, 0.5);
    return pace;
  };
  return { state, past, clock, returned, run };
};

describe('the pace of time', () => {
  it('glides into slow motion and back', () => {
    const { clock, run } = setup();
    expect(run(1)).toBe(1);
    clock.hold(true);
    const first = run(1 / 60);
    expect(first).toBeLessThan(1);
    expect(first).toBeGreaterThan(0.7);
    expect(run(1)).toBe(SLOW);
    clock.hold(false);
    expect(run(1 / 60)).toBeLessThan(0.4);
    expect(run(1)).toBe(1);
  });

  it('stops at once and goes on at once', () => {
    const { state, clock, run } = setup();
    run(1);
    state.playing.value = false;
    expect(run(1 / 60)).toBe(0);
    state.playing.value = true;
    expect(run(1 / 60)).toBe(1);
    expect(clock.pace).toBe(1);
  });

  it('runs backwards from the picture on the screen for as long as the key is held, and goes on from there', () => {
    const { past, clock, returned, run } = setup();
    run(0.1);
    expect(clock.rewind(true)).toBe(true);
    expect(past.at).toBe(599.5);
    let before = past.at!;
    for (let i = 0; i < 120; i++) {
      expect(run(1 / 60)).toBe(0);
      expect(past.at!).toBeLessThan(before);
      expect(before - past.at!).toBeLessThan(3.1);
      before = past.at!;
    }
    expect(clock.reach!.ahead).toBeCloseTo((600 - before) / 60);
    clock.rewind(false);
    expect(past.at).toBeNull();
    expect(returned).toHaveBeenCalledWith(Math.floor(before) + 1, expect.closeTo(before - Math.floor(before)));
    // Time turns around through a standstill.
    expect(run(1 / 60)).toBeLessThan(0.3);
    expect(run(1)).toBe(1);
  });

  it('stops at the beginning', () => {
    const { past, clock, run } = setup(30);
    clock.rewind(true);
    run(2);
    expect(past.at).toBe(0);
  });

  it('stays in the past while the world is paused, and can be taken forward again', () => {
    const { state, past, clock, returned, run } = setup();
    state.playing.value = false;
    clock.drag(4);
    run(1);
    expect(past.at).toBe(360);
    clock.drag(null);
    run(1);
    clock.drag(1);
    clock.drag(null);
    expect(past.at).toBe(540);
    expect(returned).not.toHaveBeenCalled();
    clock.back();
    expect(past.at).toBe(539);
    state.playing.value = true;
    run(1 / 60);
    expect(returned).toHaveBeenCalledTimes(1);
    expect(past.last).toBe(540);
  });

  it('takes an action back within half a second, however long ago it was', () => {
    const { past, clock, returned, run } = setup();
    expect(clock.undo({ tick: 120 })).toBe(true);
    run(0.3);
    expect(past.at).toBeLessThan(400);
    expect(past.at).toBeGreaterThan(120);
    run(0.2);
    expect(past.at).toBeNull();
    expect(returned).toHaveBeenCalledWith(120, 1);
    past.first = 50;
    expect(clock.undo({ tick: 20 })).toBe(false);
  });

  it('does not wind for those who asked for less motion', () => {
    const { clock, returned, run } = setup(600, true);
    clock.undo({ tick: 120 });
    expect(returned).toHaveBeenCalledWith(120, 1);
    clock.hold(true);
    expect(run(1 / 60)).toBe(SLOW);
  });

  it('shows the last seconds once more and then goes on in the present', () => {
    const { past, clock, returned, run } = setup();
    const done = vi.fn();
    expect(clock.replay(2, done)).toBe(true);
    expect(past.at).toBe(480);
    expect(clock.replaying).toBe(true);
    run(1);
    expect(past.at).toBeCloseTo(540);
    expect(done).not.toHaveBeenCalled();
    run(1.1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(returned).toHaveBeenCalledWith(600, 1);
    expect(clock.replaying).toBe(false);
  });
});

describe('a throw', () => {
  const params = DEFAULT_PARAMS;
  const nearest = (path: readonly Vec3[], p: Vec3): number => Math.min(...path.slice(1).map((b, i) => {
    const a = path[i]!, ab = v3.sub(b, a), t = Math.min(1, Math.max(0, v3.dot(v3.sub(p, a), ab) / v3.lengthSq(ab)));
    return v3.distance(p, v3.addScaled(a, ab, t));
  }));

  it('goes where the pointer is, not below it', () => {
    for (const target of [[0, 1, -15], [6, 0, -20], [-3, 8, -10], [0.5, 1.2, -1]] as Vec3[]) {
      const velocity = aim([0, 2, 0], target, 25, params);
      expect(v3.length(velocity)).toBeCloseTo(25);
      expect(nearest(flight([0, 2, 0], velocity, params, 200), target)).toBeLessThan(0.02);
    }
  });

  it('gets as close as it can when the target is out of reach', () => {
    const velocity = aim([0, 2, 0], [0, 0, -200], 10, params);
    expect(velocity.every(Number.isFinite)).toBe(true);
    expect(velocity[2]).toBeLessThan(0);
  });

  it('is drawn with dashes of one length', () => {
    expect(evenly([[0, 0, 0], [1, 0, 0], [4, 0, 0]], 4)).toEqual([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]]);
    expect(evenly([[1, 2, 3]], 2)).toEqual([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
  });

  it('falls like the solver lets it fall', () => {
    const h = params.dt, path = flight([0, 0, 0], [0, 0, 0], params, 60);
    expect(path).toHaveLength(61);
    expect(path[60]![1]).toBeCloseTo(-9.81 * h * h * (60 * 61) / 2);
  });
});

describe('the hint about it', () => {
  it('comes once, a while after a lot has broken, and never to those who know', () => {
    const kept = new Map<string, string>(), store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const hint = new RewindHint(store);
    const frames = (n: number, broken: number): number => Array.from({ length: n }, () => hint.due(broken, 0.1)).filter(Boolean).length;
    expect(frames(100, 20)).toBe(0);
    expect(frames(20, 500)).toBe(0);
    expect(frames(200, 500)).toBe(1);
    expect(new RewindHint(store).due(500, 10)).toBe(true);
    hint.learnt();
    expect(new RewindHint(store).due(500, 10)).toBe(false);
  });
});
