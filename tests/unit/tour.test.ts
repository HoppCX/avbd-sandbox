// The guided tour: that its stops still fit the scenes they show and that its captions tell the truth about them, and how it is led.
import { signal, type Signal } from '@preact/signals';
import { beforeEach, describe, expect, it } from 'vitest';
import { readingTime, Tour, type TourHost, type TourState } from '../../src/app/tour/player.ts';
import { sceneOf, STOPS, viewOf, type Stop } from '../../src/app/tour/stops.ts';
import * as v3 from '../../src/math/vec.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import type { CameraDesc, SceneDesc, Vec3 } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';

const built = (stop: Stop, light = false): SceneDesc => {
  const def = findScene(stop.scene)!;
  return def.build({ ...defaultOptions(def), ...sceneOf(stop, light) });
};
const moving = (s: SceneDesc): number => s.bodies.filter((b) => b.motion === 'dynamic').length;
const stopAt = (id: string): Stop => STOPS.find((s) => s.scene === id)!;
const said = (id: string): string => stopAt(id).beats.map((b) => b.say ?? '').join(' ');

describe.each(STOPS.map((s) => [s.scene, s] as const))('the stop at %s', (_, stop) => {
  it('finds its scene, its figure and its options', () => {
    const def = findScene(stop.scene);
    expect(def).toBeDefined();
    expect(stop.figure).toBe(def!.figure);
    for (const [id, value] of Object.entries({ ...stop.options, ...stop.light })) {
      const option = def!.options?.find((o) => o.id === id);
      expect(option, id).toBeDefined();
      expect(value).toBeGreaterThanOrEqual(option!.min);
      expect(value).toBeLessThanOrEqual(option!.max);
    }
  });

  it('has moments in order, and captions that can be read in time', () => {
    let tick = 0;
    for (const beat of stop.beats) {
      if (beat.back !== undefined) {
        expect(beat.back).toBeLessThan(tick);
        tick = beat.back;
      }
      if (beat.until !== undefined) {
        expect(beat.until).toBeGreaterThan(tick);
        expect(beat.pace ?? 1).toBeGreaterThan(0);
        tick = beat.until;
      }
      if (beat.say) expect(beat.say.length).toBeLessThan(190);
    }
  });

  it('keeps the camera above the ground, or has a scene that leads it', () => {
    const scene = built(stop, true), views = stop.beats.flatMap((b) => [b.from, b.view]).filter((v) => v !== undefined);
    if (views.length === 0) expect(scene.shots?.length).toBeGreaterThan(0);
    for (const v of views) {
      const { target, distance, pitch } = viewOf(v, scene.camera);
      expect(target[1] + distance * Math.sin(pitch)).toBeGreaterThan(0.3);
    }
  });
});

describe('the captions', () => {
  it('count what is there', () => {
    const wall = built(stopAt('wall'));
    expect(said('wall')).toContain(`${moving(wall) - 3} bricks`);
    expect(said('cards')).toContain(`${moving(built(stopAt('cards')))} cards`);
    const chain = built(stopAt('pendulum')), masses = chain.bodies.filter((b) => b.motion === 'dynamic').map((b) => b.mass);
    expect(Math.max(...masses) / Math.min(...masses)).toBeCloseTo(50_000);
    expect(masses.length).toBe(51);
    expect(built(stopAt('walker'), true).joints.filter((j) => j.angular.type === 'hinge').length).toBe(110);
    expect(moving(built(stopAt('pile')))).toBeGreaterThan(9800);
    expect(built(stopAt('pile')).params.iterations).toBe(4);
  });

  it('let time stand still before the first ball touches the wall, and run slowly until all three have', () => {
    const wall = built(stopAt('wall')), slow = stopAt('wall').beats[1]!;
    const hits = wall.bodies.flatMap((b, i) => {
      const ball = wall.colliders.find((c) => c.body === i && c.shape.type === 'sphere');
      return ball?.shape.type === 'sphere' ? [(b.pos[2] - ball.shape.radius - 0.1) / -b.linVel[2] / DEFAULT_PARAMS.dt] : [];
    });
    expect(hits.length).toBe(3);
    expect(Math.min(...hits)).toBeGreaterThan(5);
    expect(Math.max(...hits)).toBeLessThan(slow.until!);
    expect(slow.pace).toBeLessThan(0.2);
  });

  it('take about two minutes', () => {
    let seconds = 0;
    for (const stop of STOPS) {
      let tick = 0;
      for (const beat of stop.beats) {
        if (beat.back !== undefined) { tick = beat.back; seconds += 2.4; }
        seconds += Math.max(beat.seconds ?? 0, beat.say ? readingTime(beat.say) : 0, beat.until === undefined ? 0 : (beat.until - tick) / 60 / (beat.pace ?? 1));
        tick = beat.until ?? tick;
      }
    }
    expect(seconds).toBeGreaterThan(100);
    expect(seconds).toBeLessThan(145);
  });
});

/** An application of which only the clock is real. */
class Host implements TourHost {
  running = true;
  tick = 0;
  tickLength = 1 / 60;
  bodies = 1234;
  drift: Vec3 = [0, 0, 0];
  opening: CameraDesc = { target: [0, 1, 0], distance: 10, yaw: 0, pitch: 0.3 };
  view: CameraDesc = this.opening;
  winding = false;
  small = false;
  strained = false;
  calm = false;
  /** Ticks per second at full speed. */
  speed = 60;
  playing = true;
  panels = true;
  readonly log: string[] = [];
  show = async (scene: string, options: Readonly<Record<string, number>>): Promise<boolean> => {
    this.log.push(`show ${scene}${options.count ? ` ${options.count}` : ''}`);
    this.tick = 0;
    return true;
  };
  prepare = (scene: string): void => void this.log.push(`prepare ${scene}`);
  cut = (view: CameraDesc): void => { this.view = view; };
  wind = (tick: number): boolean => { this.tick = tick; this.log.push(`back to ${tick}`); return true; };
  setMethod = (method: string): void => void this.log.push(method);
  setPlaying = (on: boolean): void => { this.playing = on; };
  setPanels = (shown: boolean): void => { this.panels = shown; };
  returnView = (): void => void this.log.push('return');
  ended = (): void => void this.log.push('ended');
}

describe('the tour', () => {
  let host: Host, state: Signal<TourState | null>, tour: Tour, owed: number;
  beforeEach(() => {
    host = new Host();
    state = signal<TourState | null>(null);
    tour = new Tour(STOPS, host, state);
    owed = 0;
  });
  const run = async (seconds: number, until = (): boolean => false): Promise<void> => {
    for (let t = 0; t < seconds && !until(); t += 1 / 20) {
      await Promise.resolve();
      if (host.playing) owed += (host.speed / 20) * (tour.pace ?? 1);
      host.tick += Math.floor(owed);
      owed -= Math.floor(owed);
      tour.update(1 / 20);
    }
  };

  it('goes from stop to stop by itself, each prepared before its turn, and ends with the scene in the hands of the visitor', async () => {
    const heard: string[] = [];
    state.subscribe((s) => void heard.push(s?.text ?? ''));
    tour.begin();
    await run(200, () => state.value!.mode === 'over');
    expect(state.value!.mode).toBe('over');
    const order = STOPS.map((s) => s.scene);
    expect(host.log.filter((l) => l.startsWith('show')).map((l) => l.split(' ')[1])).toEqual(order);
    for (const scene of order.slice(1)) {
      expect(host.log.findIndex((l) => l === `prepare ${scene}`)).toBeLessThan(host.log.findIndex((l) => l.startsWith(`show ${scene}`)));
      expect(host.log).toContain(`prepare ${scene}`);
    }
    expect(host.log.filter((l) => l === 'vbd' || l === 'avbd')).toEqual(['vbd', 'avbd']);
    expect(host.log).toContain('show pile 10000');
    expect(heard.some((t) => t.startsWith('1,233 blocks'))).toBe(true);
    expect(host.panels && host.playing && tour.pace === null && tour.view === null).toBe(true);
  });

  it('steps aside for whoever touches the scene, and goes on where it was', async () => {
    tour.begin();
    await run(3);
    const { text } = state.value!;
    tour.stepAside();
    expect(state.value!.mode).toBe('aside');
    expect([tour.pace, tour.view, host.panels]).toEqual([null, null, true]);
    await run(30);
    expect(state.value!.text).toBe(text);
    tour.toggle();
    expect([state.value!.mode, host.panels, host.log.at(-1)]).toEqual(['playing', false, 'return']);
    expect(host.log.filter((l) => l.startsWith('show')).length).toBe(1);
  });

  it('starts the stop again when its scene is gone', async () => {
    tour.begin();
    await run(3);
    tour.lose();
    tour.toggle();
    expect(host.log.filter((l) => l === 'show wall').length).toBe(2);
  });

  it('pauses, goes back and forward, and leaves with the solver of the paper', async () => {
    tour.begin();
    await run(3);
    tour.toggle();
    expect([state.value!.mode, host.playing]).toEqual(['paused', false]);
    tour.toggle();
    tour.forward();
    await run(1);
    expect(state.value!.stop).toBe(1);
    tour.back();
    await run(1);
    expect(state.value!.stop).toBe(0);
    tour.forward();
    await run(40, () => host.log.at(-1) === 'vbd');
    tour.back(); // late in a stop this is its beginning
    await run(1);
    expect(state.value!.stop).toBe(1);
    await run(40, () => host.log.at(-1) === 'vbd');
    tour.leave();
    expect(host.log.slice(-2)).toEqual(['avbd', 'ended']);
    expect(state.value).toBeNull();
  });

  it('takes the smaller scenes on a slow computer, and does not wait for it forever', async () => {
    host.speed = 12;
    tour.begin();
    await run(1500, () => state.value!.mode === 'over');
    expect(state.value!.mode).toBe('over');
    expect(host.log).toContain('show pile 2500');
  });

  it('moves the camera without jumps, and cuts for those who want less motion', async () => {
    tour.begin();
    await run(0.1);
    let before = tour.view!, most = 0;
    const said = state.value!.text;
    for (let i = 0; i < 300; i++) {
      await run(0.05);
      if (state.value!.text !== said) break; // the next picture may begin with a cut
      most = Math.max(most, v3.distance(before.target, tour.view!.target));
      before = tour.view!;
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThan(0.2);
    host.calm = true;
    tour.begin();
    await run(0.1);
    const view = viewOf(STOPS[0]!.beats[0]!.view!, host.opening);
    expect(tour.view!.target).toEqual(view.target);
    expect(tour.view!.distance).toBeCloseTo(view.distance);
  });
});
