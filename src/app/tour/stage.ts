// Between the tour and the application: carries out what the tour wants, and tells it when the visitor lends a hand. The tour itself is only fetched
// when somebody asks for it.
import * as v3 from '../../math/vec.ts';
import type { CameraDesc, SolverParams, Vec3 } from '../../scene/types.ts';
import type { App, Request } from '../app.ts';
import type { Insets } from '../camera.ts';
import { findDef } from '../catalog.ts';
import { effort } from '../sizing.ts';
import type { Tour, TourHost } from './player.ts';

export const TOUR_HASH = '#tour';
/** Seconds that time takes to run back, whatever has happened. */
const WAY_BACK = 2.4;
/** Seconds that a single frame may count for. A page in the background gets none, and the tour waits there. */
const LONGEST_FRAME = 1;
/** On an upright window the pictures of the tour lose their sides rather than their size: width by height of what has to be seen. */
const UPRIGHT = 0.85;

/** The largest scene of the tour: bodies, solver settings, and the GPU milliseconds that one of its ticks may take. */
const LARGEST = { bodies: 10_000, settings: { substeps: 1, iterations: 4 }, most: 11 };

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const small = window.matchMedia('(max-width: 720px), (max-height: 520px)');

export class Stage implements TourHost {
  tour: Tour | null = null;
  /** Asked for, but not there yet. */
  private coming = false;
  /** What the tour itself has asked for. */
  private own: Request | null = null;
  private last = 0;

  constructor(private readonly app: App, canvas: HTMLCanvasElement) {
    const touched = (): void => this.tour?.stepAside();
    canvas.addEventListener('pointerdown', touched, { capture: true });
    canvas.addEventListener('wheel', touched, { capture: true, passive: true });
    window.addEventListener('keydown', this.onKey, { capture: true });
  }

  command(what: 'begin' | 'toggle' | 'forward' | 'back' | 'leave'): void {
    if (this.tour) this.tour[what]();
    else if (what === 'begin' && !this.coming) void this.fetch();
  }

  private async fetch(): Promise<void> {
    this.coming = true;
    const { state } = this.app;
    try {
      const [{ Tour }, { STOPS }] = await Promise.all([import('./player.ts'), import('./stops.ts')]);
      this.tour = new Tour(STOPS, this, state.tour);
      this.tour.begin();
    } catch {
      state.notice.value = { text: 'The tour could not be loaded. Is there a connection?', tone: 'warning' };
    }
    this.coming = false;
  }

  /** It leads: camera, pace and some keys are its own. */
  get leading(): boolean { return this.coming || (this.tour?.leading ?? false); }
  get active(): boolean { return this.coming || (this.tour?.active ?? false); }
  /** Simulated seconds per real second, or null if that is up to the visitor. A visit that begins with the tour waits for it. */
  get pace(): number | null { return this.coming ? (this.app.tickNow > 0 ? null : 0) : this.tour?.pace ?? null; }
  /** Where to look, or null if that is up to the scene or the visitor. */
  get lead(): CameraDesc | null { return this.tour?.view ?? null; }

  /** Once per frame. The loop shortens long frames, and slow computers have no others: reading takes its time all the same. */
  update(): void {
    const now = performance.now(), dt = Math.min(LONGEST_FRAME, (now - this.last) / 1000);
    this.last = now;
    this.tour?.update(dt);
  }

  /** The application is about to put on another scene. */
  loads(request: Request): void { if (request !== this.own && this.app.world) this.tour?.lose(); }

  /** The caption lies below the picture and not on it. */
  insets(): Partial<Insets> {
    const box = this.tour?.leading ? document.querySelector('.tour')?.getBoundingClientRect() : undefined;
    return box ? { bottom: Math.max(0, window.innerHeight - box.top) } : {};
  }

  // ------------------------------------------------------------------------------------------------------------- for the tour

  async show(scene: string, options: Readonly<Record<string, number>>): Promise<boolean> {
    const { app } = this, request = this.requestFor(scene, options);
    this.own = request;
    app.state.ui.welcome.value = false;
    app.state.ui.overlay.value = null;
    if (app.state.view.value.colorMode !== 'material') app.actions.setView('colorMode', 'material');
    // A visit that begins with the tour begins with its first scene, which is on its way already and has not moved yet.
    const first = !app.world;
    if (first) while (!app.world || !app.running) {
      if (this.own !== request || ['failed', 'unsupported'].includes(app.state.status.value.kind)) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!first || app.scene !== request.def || app.tickNow > 0) await app.load(request);
    if (this.own !== request || app.scene !== request.def) return false;
    app.camera.aspect = Math.min(app.camera.aspect, window.innerWidth < window.innerHeight ? UPRIGHT : Infinity);
    return true;
  }

  prepare(scene: string, options: Readonly<Record<string, number>>): void { this.app.getReady(this.requestFor(scene, options)); }

  private requestFor(scene: string, options: Readonly<Record<string, number>>): Request { return this.app.requestFor(findDef(scene)!, { ...options }, {}); }

  get running(): boolean { return this.app.running; }
  get tick(): number { return this.app.tickNow; }
  get tickLength(): number { return this.app.world?.params.dt ?? 1 / 60; }
  get bodies(): number { return this.app.world?.bodyCount ?? 0; }
  get opening(): CameraDesc { return this.app.world!.scene.camera; }
  get view(): CameraDesc { return this.app.camera.describe(); }
  get winding(): boolean { return this.app.clock.winding; }
  get small(): boolean { return small.matches; }
  get strained(): boolean {
    const { world } = this.app;
    if (!world?.tickMs) return false;
    return (world.tickMs / (world.scene.bodies.length * effort(world.params))) * LARGEST.bodies * effort(LARGEST.settings) > LARGEST.most;
  }

  get calm(): boolean { return calm.matches; }

  get drift(): Vec3 {
    const world = this.app.world, follow = world?.scene.follow, at = follow === undefined ? undefined : world!.watched?.get(follow);
    return at ? v3.sub(at, world!.scene.bodies[follow!]!.pos) : [0, 0, 0];
  }

  cut(view: CameraDesc): void {
    this.app.camera.frame(view);
    this.app.camera.setInsets(this.insets());
    this.app.camera.settle();
  }

  wind(tick: number): boolean { return this.app.clock.wind(tick, WAY_BACK); }
  setMethod(method: SolverParams['method']): void { this.app.actions.setParam('method', method); }
  setPlaying(on: boolean): void { this.app.state.playing.value = on; }

  setPanels(shown: boolean): void {
    const { ui } = this.app.state;
    ui.visible.value = shown;
    if (!shown) ui.toolOptionsOpen.value = false;
  }

  returnView(): void { this.app.camera.reset(); }

  ended(): void {
    this.own = null;
    this.app.remember(true);
  }

  // ------------------------------------------------------------------------------------------------------------- the visitor

  private readonly onKey = (e: KeyboardEvent): void => {
    const { tour } = this;
    if (!tour?.leading || e.ctrlKey || e.metaKey || e.altKey) return;
    const button = e.target instanceof HTMLButtonElement;
    const own: Record<string, () => void> = {
      Escape: () => tour.leave(), ArrowRight: () => tour.forward(), ArrowLeft: () => tour.back(), k: () => tour.toggle(),
      ...(!button && { ' ': () => tour.toggle() }),
    };
    const act = own[e.key];
    if (act) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) act();
    } else if (!button && (e.key.length === 1 || e.key.startsWith('Arrow'))) tour.stepAside(); // and the key does what it always does
  };
}
