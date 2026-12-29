// The comparison as the app sees it: makes the second world, keeps the interface informed, and says how the renderer divides the picture.
import type { GpuContext } from '../gpu/device.ts';
import type { GpuWorld } from '../gpu/world.ts';
import type { Renderer } from '../render/index.ts';
import type { SplitTitles } from '../render/split-titles.ts';
import type { Split } from '../render/split.ts';
import { THEMES } from '../render/theme.ts';
import type { SceneDef } from '../scene/types.ts';
import type { SimWorld } from '../sim/types.ts';
import { PLOT_INKS } from '../ui/palette.ts';
import type { OrbitCamera } from './camera.ts';
import { NO_READINGS, clampDivider, readingLines, rivalParams, sideNames, smallerOptions, type Rival } from './compare.ts';
import type { HashState } from './hash.ts';
import type { AppState } from './state.ts';
import { TwinWorld } from './twin.ts';

/** Seconds in which the divider of a new comparison comes in from the right edge, so that one sees what it does. */
const ENTRANCE = 1.1;
/** CSS pixels that a title in a film may be wide. */
const TITLE_ROOM = 300;

export class SideBySide {
  private twin: TwinWorld | null = null;
  /** Seconds since the divider set off from the edge, while it is on its way. */
  private arriving: number | null = null;
  /** Tick of the last point on the curves of the second world. */
  private recorded = 0;

  constructor(private readonly state: AppState, private readonly camera: OrbitCamera) {}

  get on(): boolean { return this.twin !== null; }

  /** Where the divider stands, or where it is going. */
  get at(): number { return this.arriving === null ? this.state.divider.value : this.middle; }

  /** Between the panels, where the scene is: in the middle of the window one side could be empty. */
  private get middle(): number { return clampDivider(this.camera.middleShare); }

  /** Puts a second world beside this one. Alone it goes on if there is no room for another. */
  async pair(gpu: GpuContext, { GpuWorld: Worlds }: Pick<typeof import('./engine.ts'), 'GpuWorld'>, renderer: Renderer, first: GpuWorld, rival: Rival): Promise<SimWorld> {
    let second: GpuWorld | null = null;
    try {
      second = await Worlds.open(gpu, first.scene, rivalParams(first.params, rival));
      await renderer.prepareSplit();
      return new TwinWorld(gpu.device, first, second, rival, (direction) => (this.camera.across(direction) < this.state.divider.value ? 0 : 1));
    } catch (e) {
      console.error(e);
      second?.destroy();
      this.state.notice.value = { text: 'There is not enough graphics memory to solve this scene twice.', tone: 'warning' };
      return first;
    }
  }

  /** Options for a smaller version of a scene that is too large to be solved twice in the time of a frame, or null if it has none. */
  shrink(def: SceneDef, options: Readonly<Record<string, number>>, bodies: number): Record<string, number> | null {
    const smaller = smallerOptions(def, options, bodies), count = bodies.toLocaleString('en');
    this.state.notice.value = {
      text: smaller ? `${count} bodies are too many to be solved twice, so both sides have fewer.` : `${count} bodies are too many to be solved twice.`, tone: 'info',
    };
    return smaller;
  }

  /** `world` is on the screen from now on. */
  show(world: SimWorld): void {
    const { state } = this;
    this.twin = world instanceof TwinWorld ? world : null;
    state.readings.value = this.twin?.read() ?? NO_READINGS;
    this.recorded = 0;
    this.rename();
    if (!this.twin) this.arriving = null;
  }

  /** The parameters of the scene have changed, or `rival` is on its way: a slider that is being dragged must not jump back meanwhile. */
  rename(rival = this.twin?.rival): void {
    const { twin } = this;
    this.state.compare.value = twin && rival ? { rival, names: sideNames(twin.params, rival) } : null;
  }

  /** A link asks for this comparison, with the divider where it was. */
  follow(link: HashState['compare']): Rival | null {
    if (link) this.moveTo(link.at);
    return link?.rival ?? null;
  }

  /** Has the divider come in from the edge as soon as there are two worlds. For those who want less motion it is simply there. */
  enter(calm = false): void {
    if (calm) return this.moveTo(this.middle);
    this.arriving = 0;
    this.state.divider.value = clampDivider(1);
  }

  /** Null: to the middle. */
  moveTo(at: number | null): void {
    this.arriving = null;
    this.state.divider.value = at === null ? this.middle : clampDivider(at);
  }

  /** Where the picture is divided in this frame, `dt` seconds after the last one. */
  frame(dt: number): Split | null {
    const { state } = this;
    if (!this.twin) return null;
    if (this.arriving !== null) {
      this.arriving += Math.min(dt, 0.05);
      const left = Math.max(0, 1 - this.arriving / ENTRANCE);
      state.divider.value = this.middle + (clampDivider(1) - this.middle) * left ** 3;
      if (left === 0) this.arriving = null;
    }
    return { at: state.divider.value, titles: state.recording.value === null ? null : this.titles() };
  }

  /** What the page says about the two sides, for pictures without a page. */
  titles(): SplitTitles | null {
    const { state } = this, names = state.compare.value?.names;
    if (!names) return null;
    const lines = readingLines(state.readings.value), { theme } = state.view.value;
    const page = document.querySelector('.compare-titles')?.getBoundingClientRect();
    return {
      sides: [{ ...names[0], lines: lines[0] }, { ...names[1], lines: lines[1] }], ink: PLOT_INKS[theme].ink, faint: PLOT_INKS[theme].muted,
      paper: THEMES[theme].background, room: TITLE_ROOM,
      top: page?.top ?? 16, middle: page?.left ?? state.divider.value * window.innerWidth,
    };
  }

  /** Another point for the curves, whenever there is one of the first world. */
  record(): void {
    const { twin } = this;
    if (!twin || twin.second.stats.tick <= this.recorded) return;
    this.recorded = twin.second.stats.tick;
    this.state.rivalHistory.push(this.recorded * twin.params.dt, twin.second.stats);
  }

  /** A few times a second. */
  report(): void { if (this.twin) this.state.readings.value = this.twin.read(); }

  /** Ends the comparison and hands back the world that goes on. */
  part(): SimWorld | null {
    const world = this.twin?.separate() ?? null;
    if (world) {
      this.show(world);
      this.state.rivalHistory.clear();
    }
    return world;
  }
}
