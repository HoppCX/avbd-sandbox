// The application: owns the device, the running world, the renderer, the camera and the tools, and answers the interface.
import { batch, effect, signal } from '@preact/signals';
import { rememberSound, Sound, soundRemembered } from '../audio/sound.ts';
import type { Ear } from '../audio/strikes.ts';
import { acquireDevice, WebGpuUnavailableError, type GpuContext } from '../gpu/device.ts';
import type { GpuWorld } from '../gpu/world.ts';
import type { LabWorld } from '../lab/index.ts';
import { LAB_PANELS } from '../lab/plates.ts';
import * as v3 from '../math/vec.ts';
import type { Renderer } from '../render/index.ts';
import type { Fit } from '../render/color.ts';
import { REVEAL_SECONDS, extentOf } from '../render/reveal.ts';
import { findExercise } from '../exercises/list.ts';
import { defaultOptions } from '../scene/catalog.ts';
import { groundHeight } from '../scene/ground.ts';
import { isHere } from '../scene/late.ts';
import { FULL_QUALITY, type CameraState, type FrameInput, type ViewSettings } from '../render/types.ts';
import type { CameraDesc, SceneDef, SceneDesc, SceneRuntime, SolverParams, Vec3 } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import type { RenderWorld, SimWorld } from '../sim/types.ts';
import type { BenchCase } from './bench.ts';
import { DESIGN_ASPECT, OrbitCamera, type Insets } from './camera.ts';
import { CATALOG, FIRST_SCENE, findDef, isFigure, successorOf } from './catalog.ts';
import { measureInsets } from './clearance.ts';
import { MOST_BODIES, offeredRival, type Rival } from './compare.ts';
import { Chase } from './chase.ts';
import { Director } from './director.ts';
import { trim } from './framing.ts';
import { Governor, type Setting } from './governor.ts';
import { Grips } from './grips.ts';
import { changed, decodeHash, encodeHash, snap, type HashState } from './hash.ts';
import { Clock } from './clock.ts';
import { RewindHint, browserStore, hintText } from './hint.ts';
import { Input } from './input.ts';
import { legendFor } from './legend.ts';
import { Loop } from './loop.ts';
import { Marks } from './marks.ts';
import type { Progress } from './progress.ts';
import { Recorder, fileName, handOver } from './recorder.ts';
import { Sizer, sizeOption } from './sizing.ts';
import { Sketch } from './sketch.ts';
import { narrow } from '../ui/media.ts';
import { Stage, TOUR_HASH } from './tour/stage.ts';
import { Referee, permitted, rivalHash, rivalInHash } from './referee.ts';
import { DEFAULT_TOOL_OPTIONS, effectiveView, presentScene, stateActions, type AppActions, type AppState, type LabModel, type ToolOptions } from './state.ts';
import { SideBySide } from './side-by-side.ts';
import { Tools, fitted, type Deed } from './tools.ts';
import { TwinWorld } from './twin.ts';
import { Worlds, passOn, worldInHash } from './worlds.ts';

/** Opens the benchmark instead of the laboratory. */
const BENCH_HASH = '#bench';
/** How much larger the pieces are that somebody builds with, compared to those for throwing into a scene. */
const BUILDING = 2.2;
/** CSS pixels of the pictures in the index. */
const CARD = { width: 480, height: 300 };
/** Seconds between updates of the readouts. */
const READOUT_PERIOD = 0.125;
/** Seconds of missing contacts before a warning. */
const OVERFLOW_PATIENCE = 3;
/** A device lost again this soon after a restart (ms) will not be saved by another one. */
const RELAPSE = 20_000;
/** Milliseconds between attempts to get a device back. While the driver restarts there may be none. */
const RETRIES = [500, 1500, 4000];
/** Phones take the graphics card away from pages in the background, and tell them up to this long (ms) after they are back. */
const AFTER_RETURN = 5000;
/** Seconds of the past in a replay. */
const REPLAY = 10;
/** Seconds that an exercise goes back when it has failed by itself. */
const RETRY = 5;
/** Beyond two device pixels per CSS pixel the cost quadruples and nobody sees the difference. */
const MAX_PIXEL_RATIO = 2;
/** Identical frames drawn before the renderer rests: edits made while paused take a frame or two to show. */
const REPEATS = 2;
/** How much faster a scene arrives that replaces another. */
const NEXT_PACE = 1.6;
/** Seconds of the arrival that one slow frame may skip. */
const REVEAL_STEP = 0.15;
/** Milliseconds after which a computer that cannot show the arrival gets the scene as it is. */
const LONGEST_REVEAL = 3000;
/** Milliseconds that the pointer rests on a scene in the list before its scene is built. */
const HOVER = 90;
/** Milliseconds without a new wish after which a hand that goes through the scenes or moves a slider has come to rest. */
const REST = 180;
/** Milliseconds that a solver may take to compile, once the scene is there, before the wait is explained. */
const PATIENCE = 400;
/** Identical frames after which the governor's savings end and the picture is drawn at its best. */
const SHARPEN = 12;
/** Settings of the view that the governor leaves alone once the person has touched them, and those that change what a picture costs. */
const BY_HAND: Partial<Record<keyof ViewSettings, Setting>> = { renderScale: 'scale', shadows: 'shadows', ambientOcclusion: 'occlusion' };
/** Milliseconds between two looks at where the panels are. */
const MEASURE_EVERY = 200;
/** Ticks after which a scene says something about the graphics card. */
const PROVEN_TICKS = 60;
/** Makers of graphics units that share the memory of the processor and have a hard time with large screens. */
const SMALL_CARDS = /intel|qualcomm|arm|img|broadcom/i;
const COSTLY: ReadonlySet<keyof ViewSettings> = new Set(['lighting', 'antialias', 'bloom']);

/** Visitors who asked their system for less motion get no moves of the camera that they did not make. */
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/** What it takes to build a scene again. */
export interface Request {
  def: SceneDef;
  options: Record<string, number>;
  /** Changes by the person to the scene's own solver parameters. */
  overrides: Partial<SolverParams>;
  /** Who has decided on the number of bodies: nobody yet, so that it may be chosen to suit the graphics card; that choice; or a link or a person. */
  size: 'open' | 'card' | 'person';
  /** The scene is solved twice, with this change on the right side. */
  rival: Rival | null;
  /** The result of an exercise that came with a link, to be beaten. */
  beat: number | null;
}

export class App {
  readonly camera = new OrbitCamera();
  private readonly marks = new Marks(() => reducedMotion.matches);
  readonly tools: Tools;
  readonly input: Input;
  readonly actions: AppActions;
  readonly governor = new Governor();
  readonly sound = new Sound();
  private readonly shades = signal<Fit | null>(null);
  private readonly sizer = new Sizer();
  readonly sides: SideBySide;
  readonly loop: Loop;
  readonly worlds: Worlds;
  readonly clock: Clock;
  /** The guided tour, and what it needs from the application. */
  readonly stage: Stage;
  readonly referee: Referee;
  /** Uncaptured WebGPU errors since the start, for the debug handle and the automated checks. */
  readonly errors: string[] = [];
  world: SimWorld | null = null;
  /** The latest figure of the Lab. */
  private figure: LabWorld | null = null;
  /** What the present opening view was made for. `null`: somebody's own view came with the link. */
  private opened: { scene: SceneDesc; target: Vec3 } | null = null;

  /** The solver of the present world is compiled. */
  private solvable = false;
  /** Seconds since the present world was first shown, see FrameInput.reveal. */
  private reveal = Infinity;
  private revealPace = 1;
  /** To be called when the arrival is over. */
  private revealed = (): void => {};
  /** When the arrival began, and later when time could have started but for the solver. */
  private waitingSince = 0;
  /** A scene that has been built because somebody is about to open it. */
  private prepared: { key: string; scene: SceneDesc } | null = null;
  /** What is on the page before the first scene can be drawn in full. */
  private sketch: { drawing: Sketch; canvas: HTMLCanvasElement; view: string } | null = null;
  /** The same drawing while the scene takes its place. */
  private fading: App['sketch'] = null;
  /** `state.loading` tells about the solver. */
  private preparing = false;

  private gpu: GpuContext | null = null;
  private engine: typeof import('./engine.ts') | null = null;
  private renderer: Renderer | null = null;
  /** The latest picture, to be drawn again. */
  private frame: FrameInput | null = null;
  /** A picture of the scene before, which gives way to the present one. */
  private farewell: HTMLCanvasElement | null = null;
  /** The world of a scene that will be shown next. It takes a while to build and to compile, which nobody has to see. */
  private waiting: { key: string; world: Promise<{ world: GpuWorld; plate: SolverParams } | null> } | null = null;
  private readonly recorder = new Recorder();
  private readonly rewindHint = new RewindHint(browserStore());
  private request: Request | null = null;
  /** Bumped by every load; whoever finds it changed after an await has been overtaken. */
  private loads = 0;
  private restartedAt = -Infinity;
  /** What the page opens with, or was changed to since, before there is a world. */
  private opener: Request | null = null;
  /** The scene that is being loaded. */
  private wanted: Request | null = null;
  /** When the page was last seen again after having been in the background. */
  private returnedAt = -Infinity;
  private tickCount = 0;
  private readoutAge = 0;
  /** Seconds for which contacts have been dropped. */
  private overflowAge = 0;
  private seenTick = 0;
  /** Tick of the latest sample in the plots. */
  private plotted = 0;
  /** Last known position of the body the camera travels with. */
  private companion: Vec3 | null = null;
  /** Tells the camera how the vehicle moves that it stays behind. */
  private chase: Chase | null = null;
  private grips: Grips | null = null;
  /** Moves the camera through a scene that has shots. */
  private director: Director | null = null;
  /** What the latest picture showed, and how many identical ones came before it. */
  private shown = '';
  private repeats = 0;
  /** Size of the canvas in device pixels, in browsers that tell. CSS pixels times the pixel ratio can be off by one, which blurs everything. */
  private devicePixels: { width: number; height: number } | null = null;
  /** Device pixels per CSS pixel when the canvas got its size. */
  private density = 0;
  /** Tool options as they were last fitted to a scene. */
  private fittedTools: Readonly<ToolOptions> = DEFAULT_TOOL_OPTIONS;
  private labInsets: Partial<Insets> = {};
  /** Where the panels were when a figure was last fitted between them. */
  private labPanels = '';
  /** Where the panels were when last asked, and when that was. */
  private measured: Partial<Insets> = {};
  private measuredAt = -Infinity;
  private shareTimer = 0;
  private hint = 0;

  constructor(private readonly canvas: HTMLCanvasElement, readonly state: AppState, progress: Progress) {
    this.sides = new SideBySide(state, this.camera);
    this.clock = new Clock(state, { world: () => this.world, returned: (tick, phase) => this.returned(tick, phase) }, () => reducedMotion.matches);
    this.referee = new Referee(state, progress);
    this.tools = new Tools(state, this.camera, () => this.world, () => this.clock.settle(), () => this.built(), this.referee);
    // Before the input: while the tour leads, some keys are its own.
    this.stage = new Stage(this, canvas);
    this.tools.onDeed = (deed) => this.answer(deed);
    this.input = new Input(canvas, state, this.camera, this.tools, (x, y) => void this.focusAt(x, y), () => this.actions);
    this.worlds = new Worlds(state, {
      world: () => this.world,
      scene: () => this.request,
      find: findDef,
      tick: () => this.tickCount,
      camera: () => this.camera.describe(),
      picture: () => this.thumbnail(),
      load: (def) => {
        this.setClock(def);
        return this.load(this.requestFor(def, {}, {}));
      },
      adopt: (def) => this.adopt(def),
    });
    this.actions = this.makeActions();
    this.loop = new Loop({
      tickLength: () => state.params.value.dt,
      rate: (dt) => this.clock.advance(dt, this.wantedPace, this.loop.phase),
      tick: () => this.tick(),
      draw: (alpha, dt) => this.draw(alpha, dt),
      idle: () => this.idle(),
      poll: () => this.gpu?.device.queue.submit([]),
      measured: () => ({ drawing: this.renderer?.latestMs ?? null, tick: this.world?.tickMs ?? null }),
    }, this.governor);
    effect(() => { this.governor.enabled = state.adaptive.value; });
    state.catalog.value = CATALOG;
    this.watchSize();
    // A figure has to fit between the panels, and the panels have their new size only after a layout.
    effect(() => {
      void [state.ui.browser.value, state.ui.inspector.value, state.ui.instrumentsOpen.value, state.ui.toolOptionsOpen.value, state.ui.visible.value, state.ui.captionOpen.value];
      requestAnimationFrame(() => { this.measuredAt = -Infinity; this.frameLab(); });
    });
    for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const) window.addEventListener(type, () => this.camera.wake(), { capture: true, passive: true });
    window.addEventListener('hashchange', () => this.followHash());
    state.sound.value = soundRemembered();
    effect(() => {
      this.sound.set(state.sound.value);
      void state.view.value.particles;
      this.watchImpacts();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.returnedAt = performance.now(); });
    this.worlds.listen(window);
    effect(() => {
      const { colorMode } = effectiveView(state);
      state.legend.value = legendFor(colorMode, state.stats.value.colors, state.stats.value.jacobiBodies, this.shades.value);
    });
  }

  /** Brings up the GPU and the first scene. Never throws; problems end up in `state.status`. */
  async start(): Promise<void> {
    if (!navigator.gpu) {
      this.giveUp(new WebGpuUnavailableError('no-api', 'This browser has no WebGPU, which the sandbox is built on.'));
      return;
    }
    const connecting = this.connect();
    connecting.catch(() => {}); // heard below
    const link = readLink(), saved = worldInHash(location.hash);
    const own = saved && await this.worlds.read(saved), def = own ?? (link.scene === null ? undefined : findDef(link.scene));
    const request = def ? this.requestFor(def, link.options, link.params, this.sides.follow(link.compare), rivalInHash(location.hash)) : this.requestFor(findDef(FIRST_SCENE)!, {}, {});
    if (!def) link.camera = null;
    const why = this.state.notice.value;
    // The first thing the interface shows is the caption of the scene to come.
    this.setClock(request.def);
    if (location.hash === TOUR_HASH) this.stage.command('begin');
    this.announce(request);
    // The processor builds the scene while the graphics card gets ready.
    await nextPaint();
    if (location.hash !== BENCH_HASH) {
      // Without it there is nothing to draw, and the load below says what is wrong.
      if (!isHere(request.def)) await request.def.late?.fetch().catch(() => {});
      this.outline(request, link.camera);
    }
    this.loop.start();
    try {
      await connecting;
    } catch (e) {
      this.giveUp(e);
      return;
    }
    if (location.hash === BENCH_HASH) return this.bench();
    this.state.status.value = { kind: 'running' };
    // Somebody may have chosen another scene in the meantime.
    await this.load(this.wanted ?? request, this.wanted ? null : link.camera);
    if (link.scene !== null && request.def.id !== link.scene) this.missing(link.scene);
    if (own) await this.worlds.arrived(own);
    // Why it is not the world that was asked for.
    else if (saved && why) this.state.notice.value = { ...why };
  }

  /** What the present world was made from, and how many ticks ago. */
  get scene(): SceneDef | null { return this.request?.def ?? null; }
  get tickNow(): number { return this.tickCount; }

  /** The scene is all there and its solver is compiled: time may pass. */
  get running(): boolean { return this.world !== null && this.solvable && this.reveal >= REVEAL_SECONDS; }

  /** Ends the arrival of the scene. For those who cannot wait for it as well. */
  finishReveal(): void {
    if (this.reveal === Infinity) return;
    this.reveal = Infinity;
    this.waitingSince = performance.now();
    this.loop.rebase();
    this.revealed();
  }

  /** Times a fixed set of scenes, as many of `cases` as there are. */
  async bench(cases?: readonly BenchCase[]): Promise<void> {
    const { state, canvas, gpu } = this;
    const { BENCH_CASES, runBench } = await import('./bench.ts');
    this.loop.stop();
    state.adaptive.value = false;
    // Listening for impacts costs time as well.
    state.sound.value = false;
    state.status.value = { kind: 'running' };
    await runBench({
      gpu: gpu!.adapterName, canvas, title: (scene) => findDef(scene)!.title,
      open: async (scene, options) => {
        const before = this.world;
        await this.load(this.requestFor(findDef(scene)!, options, {}), null, false);
        if (this.world === before) return null;
        await this.world?.ready;
        return this.world;
      },
      tick: () => this.tick(),
      draw: () => {
        this.shown = '';
        this.draw(1, 1 / 60);
      },
      idle: () => this.idle(), drawingMs: () => this.renderer?.latestMs ?? null,
    }, cases ?? BENCH_CASES, (report) => { state.bench.value = report; }, () => this.gpu !== gpu).catch((e: unknown) => {
      // A device lost half-way, for example. What has been measured until then stays on the page.
      console.error(e);
      if (state.bench.value) state.bench.value = { ...state.bench.value, running: null, progress: 1, doubt: `It stopped before the end: ${e instanceof Error ? e.message : String(e)}` };
    });
  }

  /** True when the picture is up to date and nothing in it moves. */
  get resting(): boolean { return this.still && !this.renderer?.missing && !this.tools.waiting; }

  /** Drawing the same once more would change nothing, at least until another pipeline has been compiled. */
  private get still(): boolean {
    const sharpen = this.governor.quality === FULL_QUALITY ? 0 : SHARPEN;
    return this.repeats > sharpen + Math.max(REPEATS, this.renderer?.settleFrames ?? 0);
  }

  /** Simulates exactly one tick, scene script included. */
  tick(): void {
    const { world } = this;
    if (!world) return;
    this.clock.settle();
    if (world.pending) return;
    const { dt } = world.params;
    this.tools.tick(dt);
    // Figures run their scripts next to their solvers.
    if (!this.lab) world.scene.update?.(this.runtime(world, dt));
    world.step();
    this.tickCount++;
  }

  /** Simulated seconds per real second by the controls. */
  private get wantedPace(): number { return this.state.playing.value && this.running ? this.stage.pace ?? Math.min(this.state.speed.value, this.lab?.maxSpeed ?? Infinity) : 0; }

  /** The world goes on from an earlier moment. */
  private returned(tick: number, phase: number): void {
    this.referee.returned(tick, tick >= this.tickCount);
    this.tickCount = tick;
    this.plotted = Math.min(this.plotted, tick);
    const { world, state } = this;
    if (world) for (const history of [state.history, state.rivalHistory]) history.truncate(tick * world.params.dt);
    this.loop.rebase(phase);
    this.tools.holdOn();
  }

  /** Resolves when the GPU has finished everything submitted so far. */
  idle(): Promise<unknown> { return this.gpu?.device.queue.onSubmittedWorkDone() ?? Promise.resolve(); }

  /** The present view as a PNG. Asked for too early, it is that of the first scene. */
  async capture(): Promise<Blob> {
    while (!this.world && ['starting', 'running'].includes(this.state.status.value.kind)) await new Promise((r) => setTimeout(r, 50));
    if (!this.renderer) throw new Error('There is nothing to take a picture of.');
    return this.renderer.capture(this.sides.titles());
  }

  /** A small picture of the scene for the index. */
  private async thumbnail(): Promise<Blob | null> {
    const { x, y } = this.camera.middle, { clientWidth, clientHeight } = this.canvas;
    const small = await this.renderer?.thumbnail(CARD.width, CARD.height, x / clientWidth, y / clientHeight);
    if (!small) return null;
    // The next frame has to bring back what belongs to the tools.
    this.shown = '';
    const canvas = new OffscreenCanvas(CARD.width, CARD.height);
    canvas.getContext('2d')!.drawImage(small, 0, 0);
    small.close();
    return canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
  }

  // ------------------------------------------------------------------------------------------------------------------- device

  private async connect(): Promise<void> {
    const [gpu, engine] = await Promise.all([acquireDevice(), import('./engine.ts')]);
    this.gpu = gpu;
    this.engine = engine;
    gpu.device.addEventListener('uncapturederror', (e) => {
      this.errors.push(e.error.message);
      console.error(`WebGPU: ${e.error.message}`);
    });
    void gpu.device.lost.then((info) => { if (this.gpu === gpu && info.reason !== 'destroyed') void this.recover(info.message); });
    this.renderer = engine.Renderer.open(gpu, this.canvas);
    // Every scene needs these. The solver has to queue behind them.
    void this.renderer.prepare(this.state.view.value, { springs: false, surfaces: false }).catch(() => {});
    this.renderer.onShortage = () => { this.state.notice.value = { text: 'Not enough graphics memory for this resolution. The picture has fewer pixels now.', tone: 'warning' }; };
    this.resize();
    // The first pictures should be smooth as well, before there is anything to measure.
    if (SMALL_CARDS.test(gpu.adapter.info?.vendor ?? '')) this.governor.guess((this.canvas.width * this.canvas.height) / 5e6);
  }

  /** The device is gone, with everything on it: driver reset, another tab, a laptop switching graphics cards. */
  private async recover(message: string): Promise<void> {
    console.error(`WebGPU device lost: ${message}`);
    // Phones take the graphics card from pages in the background. That is no fault of the scene, and there is no use in asking before the page is back.
    const away = document.hidden || performance.now() - this.returnedAt < AFTER_RETURN;
    const again = !away && performance.now() - this.restartedAt < RELAPSE;
    if (!away) this.restartedAt = performance.now();
    this.loop.stop();
    this.recorder.stop();
    this.tools.clear();
    this.world?.destroy();
    this.world = null;
    this.waiting = null;
    this.renderer = null;
    // The drawing is all there is again.
    if (this.fading) {
      this.fading.canvas.style.opacity = '';
      [this.sketch, this.fading] = [this.fading, null];
    }
    this.gpu?.device.destroy(); // gives the memory back at once
    this.gpu = null;
    if (again) {
      this.state.loading.value = null;
      this.state.status.value = { kind: 'failed', reason: 'The graphics device stopped responding twice in a row. The scene may be too heavy for it.' };
      return;
    }
    this.state.loading.value = { label: 'Reconnecting to the graphics device', progress: null };
    await visible();
    for (const pause of [...RETRIES, 0]) {
      try {
        await this.connect();
        break;
      } catch (e) {
        if (pause === 0) {
          this.giveUp(new Error('The graphics device was lost and did not come back.', { cause: e }));
          return;
        }
        await new Promise((r) => setTimeout(r, pause));
      }
    }
    // Lost once more meanwhile: that recovery has taken over.
    if (!this.gpu) return;
    this.loop.start();
    const request = this.wanted ?? this.request;
    if (request) await this.load(request, request === this.request ? this.camera.describe() : null, false);
    this.state.notice.value = away
      ? { text: 'The scene has been started again: the graphics card was needed elsewhere in the meantime.', tone: 'info' }
      : { text: 'The graphics device was lost. The scene has been started again.', tone: 'warning' };
  }

  private giveUp(e: unknown): void {
    this.dropSketch();
    this.state.loading.value = null;
    if (e instanceof WebGpuUnavailableError) this.state.status.value = { kind: 'unsupported', reason: e.message };
    else {
      console.error(e);
      this.state.status.value = { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
    }
  }

  // ------------------------------------------------------------------------------------------------------------------- scenes

  requestFor(def: SceneDef, options: Record<string, number>, overrides: Partial<SolverParams>, rival: Rival | null = null, beat: number | null = null): Request {
    const values = defaultOptions(def);
    for (const o of def.options ?? []) if (options[o.id] !== undefined) values[o.id] = snap(o, options[o.id]!);
    const size = sizeOption(def);
    return {
      def, options: values, overrides: permitted(def, overrides), size: size && options[size.id] === undefined ? 'open' : 'person', beat,
      rival: isFigure(def) || findExercise(def.id) ? null : rival,
    };
  }

  /** Somebody has changed what there is in the world. */
  private built(): void {
    this.shown = ''; // also while time stands still
    this.worlds.built();
  }

  private setClock(def: SceneDef): void { this.state.playing.value = !def.still; }

  /** The running world has been saved as it is, and is a scene of its own from now on. Nothing is built again. */
  private adopt(def: SceneDef): void {
    const { request, world, state } = this;
    if (!request || !world) return;
    this.request = { def, options: {}, overrides: {}, size: 'person', rival: request.rival, beat: null };
    this.referee.end();
    this.prepared = null;
    batch(() => {
      state.scene.value = def;
      state.options.value = {};
      state.plateParams.value = world.params;
    });
    this.remember(true);
  }

  private announce({ def, options, overrides }: Request): void {
    const params = { ...DEFAULT_PARAMS, ...overrides };
    presentScene(this.state, def, options, params, DEFAULT_PARAMS);
    this.state.sceneKeys.value = def.keys ?? [];
  }

  /** Builds the description of a scene ahead of time. It serves for one start: scripts keep their state in it. */
  private prepare(request: Request): void {
    const { def, options } = this.suit(request);
    const key = JSON.stringify([def.id, options]);
    if (this.prepared?.key === key || isFigure(def) || !isHere(def)) return;
    this.prepared = { key, scene: def.build(options) };
  }

  /** Draws the scene with the processor, seen as it will be seen, until the renderer takes over. */
  private outline(request: Request, camera: CameraDesc | null): void {
    this.dropSketch();
    this.tools.forgetEarly();
    if (isFigure(request.def)) return;
    this.opener = request;
    if (!isHere(request.def)) return;
    this.prepare(request);
    const { scene } = this.prepared!;
    // The sliders show the values of this scene from here on.
    const plate = { ...DEFAULT_PARAMS, ...scene.params };
    presentScene(this.state, request.def, request.options, { ...plate, ...request.overrides }, plate);
    this.camera.floor = groundHeight(scene);
    this.resize();
    this.camera.setInsets(this.insets());
    this.camera.frame(this.opening(scene, camera));
    if (camera) this.camera.jump(camera);
    // The drawing shows the place from which the camera will swing into the scene.
    if (!reducedMotion.matches) this.camera.open(1, true);
    const canvas = document.createElement('canvas');
    canvas.className = 'sketch';
    this.canvas.after(canvas);
    const drawing = Sketch.of(scene, canvas);
    if (drawing) this.sketch = { drawing, canvas, view: '' };
    else canvas.remove();
  }

  /**
   * The drawing goes as the pieces arrive, by the clock of the arrival: where the first pictures take long, an empty stage would be all there is in
   * the meantime. Called with every picture of the scene.
   */
  private fadeSketch(): void {
    this.fading ??= this.sketch;
    this.sketch = null;
    if (!this.fading) return;
    const { fading } = this, { canvas } = fading;
    if (this.reveal < REVEAL_SECONDS) {
      canvas.style.opacity = String(1 - (this.reveal / REVEAL_SECONDS) ** 2);
      return;
    }
    // Drawn is not yet shown.
    const leave = (): void => {
      if (this.fading !== fading) return;
      this.fading = null;
      canvas.style.opacity = '';
      canvas.classList.add('is-done');
      setTimeout(() => canvas.remove(), 1000);
    };
    void this.idle().then(leave, leave);
  }

  /** Takes the drawing away at once: what it shows is not coming, or not any more. */
  private dropSketch(): void {
    this.sketch?.canvas.remove();
    this.fading?.canvas.remove();
    this.sketch = this.fading = null;
  }

  /** The view that a scene opens with in this window. `camera`: the one of a link, which will follow. */
  private opening(scene: SceneDesc, camera: CameraDesc | null): CameraDesc {
    // A view that somebody shares was chosen in a wide window, more likely than not, and a scene that shows itself has its own way of doing it.
    const upright = !camera && !this.figure && !scene.shots && this.canvas.clientWidth < this.canvas.clientHeight;
    const { view, aspect } = upright ? trim(scene) : { view: scene.camera, aspect: DESIGN_ASPECT };
    this.camera.aspect = aspect;
    this.opened = camera ? null : { scene, target: view.target };
    return view;
  }

  /** A phone that is turned from its side to upright, or back, gets the picture that it would have opened with. */
  private turnWindow(): void {
    const { opened } = this;
    if (opened && !this.lab) this.camera.recentre(v3.sub(this.opening(opened.scene, null).target, opened.target));
  }

  private describe(request: Request): SceneDesc {
    this.prepare(request);
    const { scene } = this.prepared!;
    this.prepared = null;
    return scene;
  }

  /** Builds a scene and swaps it in as soon as it can be drawn; the old one keeps running until then. */
  async load(request: Request, camera: CameraDesc | null = null, arrive = true): Promise<void> {
    this.stage.loads(request);
    const { gpu, renderer, state } = this;
    // What has been built in the present scene stays, whatever comes next.
    void this.worlds.keep();
    this.wanted = request;
    if (!gpu || !renderer) {
      // start() or recover() will ask for it again.
      this.announce(request);
      this.outline(request, camera);
      return;
    }
    const ticket = ++this.loads;
    const stale = (): boolean => ticket !== this.loads || gpu !== this.gpu;
    // In a quick series, of scenes or of positions of a slider, only the last one is built.
    const series = state.loading.value !== null && !this.preparing;
    // The first scene is on the page before there is a request that has been met.
    state.coming.value = request.def === state.scene.value ? null : request.def;
    state.loading.value = { label: 'Setting up the scene', progress: null };
    if (series) await new Promise((r) => setTimeout(r, REST));
    else if (this.world) await nextPaint();
    if (stale()) return;
    let world: SimWorld;
    /** As the scene sets them. */
    let plate: Readonly<SolverParams>;
    let lab: LabWorld | null = null, model: LabModel | null = null;
    const ahead = await this.takeAhead(request);
    if (stale()) {
      ahead?.world.destroy();
      return;
    }
    try {
      if (!isHere(request.def)) await request.def.late?.fetch();
      if (stale()) return;
      if (isFigure(request.def)) {
        const { FIGURES, LabWorld } = await import('../lab/index.ts');
        const figure = FIGURES.find((f) => f.id === request.def.id)!;
        world = lab = await LabWorld.create(gpu.device, figure);
        model = { ...lab.lab.model, methods: figure.variants.map((v) => v.method) };
        await renderer.prepare(effectiveView(state), { springs: world.render.springCount > 0, surfaces: false });
        plate = world.params;
        world.setParams(request.overrides);
      } else if (ahead) ({ world, plate } = ahead);
      else {
        request = await this.fit(request);
        if (stale()) return;
        let scene = this.describe(request);
        if (request.rival && scene.bodies.length > MOST_BODIES) {
          const smaller = this.sides.shrink(request.def, request.options, scene.bodies.length);
          request = smaller ? { ...request, options: smaller } : { ...request, rival: null };
          if (smaller) scene = this.describe(request);
        }
        plate = { ...DEFAULT_PARAMS, ...scene.params };
        // Asked for first, compiled first: the picture does not wait for the solver.
        const drawable = renderer.prepare(request.rival ? { ...state.view.value, lighting: 'raster' } : state.view.value, { springs: scene.springs.length > 0, surfaces: scene.surfaces.length > 0, hulls: scene.visuals.some((v) => v.shape.type === 'hull') });
        drawable.catch(() => {}); // heard below
        const single = await this.createWorld(gpu, scene, { ...plate, ...request.overrides }, stale);
        world = request.rival ? await this.sides.pair(gpu, this.engine!, renderer, single, request.rival) : single;
        if (world === single) request = { ...request, rival: null };
        await drawable;
      }
    } catch (e) {
      if (stale()) return;
      this.wanted = null;
      console.error(e);
      state.loading.value = null;
      state.coming.value = null;
      // A slider that asked for too much goes back to what is there.
      if (this.request) state.options.value = this.request.options;
      state.notice.value = { text: e instanceof Error ? e.message : 'The scene could not be loaded.', tone: 'warning' };
      return;
    }
    if (stale()) {
      world.destroy();
      return;
    }
    const sameScene = this.request?.def === request.def && this.world !== null;
    this.request = request;
    this.wanted = null;
    this.worlds.forgetChanges();
    this.tools.clear();
    this.referee.end();
    this.fading?.canvas.remove();
    this.fading = null;
    if (this.stage.leading) this.keepPicture();
    const old = this.world;
    this.world = world;
    this.figure = lab;
    this.solvable = false;
    // The same scene again is simply there, and so is a saved one, and every scene for those who want less motion.
    const calm = sameScene || !arrive || this.farewell !== null || request.def.category === 'own' || reducedMotion.matches;
    this.revealed();
    this.reveal = calm ? Infinity : 0;
    if (!calm) void this.engine?.compileQueue(gpu.device).keepClear(new Promise<void>((resolve) => { this.revealed = resolve; }));
    this.preparing = false;
    this.revealPace = old ? NEXT_PACE : 1;
    this.waitingSince = performance.now();
    void this.awaitSolver(world);
    this.sides.show(world);
    this.renderer?.setWorld(world.render, extentOf(world.scene), rivalOf(world));
    // The same moment from the same angle, but of another world.
    this.shown = '';
    old?.destroy();
    this.sound.clear();
    this.marks.clear();
    this.watchImpacts();
    this.tickCount = 0;
    this.seenTick = 0;
    this.plotted = 0;
    this.companion = null;
    const { follow, followTurns, bodies } = world.scene;
    this.chase = followTurns && follow !== undefined ? new Chase(bodies[follow]!.rot) : null;
    this.grips = new Grips(() => this.world);
    // Whoever has asked for less motion keeps the view of the whole.
    this.director = world.scene.shots && !reducedMotion.matches ? new Director(world.scene) : null;
    this.clock.reset(this.stage.leading);
    this.loop.rebase();
    this.camera.floor = world.render.groundY;
    this.camera.setInsets(this.insets());
    // Whoever has turned the drawing around wants to see the scene from there.
    if (old) this.dropSketch(); // it showed another scene
    const framed = this.sketch !== null;
    if (!framed) {
      const view = this.opening(world.scene, camera);
      if (!sameScene) this.camera.frame(view);
      else if (!lab) this.camera.reframe(view);
      if (camera) this.camera.jump(camera);
      if (!calm && !lab) this.camera.open(old ? 0.4 : 1);
    }
    if (!sameScene) {
      const before = this.fittedTools;
      state.toolOptions.value = this.fittedTools = fitted(state.toolOptions.value, before, world.scene.camera.distance * (request.def.category === 'own' ? BUILDING : 1));
    }
    this.camera.go();
    this.referee.begin(request.def, world.scene, request.beat, sameScene);
    state.sceneKeys.value = request.def.keys ?? [];
    // Somebody may have turned a knob while the scene was being set up.
    if (!lab) world.setParams({ ...plate, ...request.overrides });
    presentScene(state, request.def, request.options, world.params, plate);
    const sized = request.size === 'card' ? sizeOption(request.def)! : null;
    state.sizedOption.value = sized?.id ?? null;
    if (sized && !sameScene) state.notice.value = { text: `${request.options[sized.id]!.toLocaleString('en')} ${sized.label.toLowerCase()}, a number chosen for this graphics card.`, tone: 'info' };
    if (model?.tools && !model.tools.includes(state.tool.value)) state.tool.value = model.tools[0] ?? 'grab';
    state.lab.value = model;
    state.labAnchors.value = [];
    // The caption is on the page by then, and takes its room.
    requestAnimationFrame(() => {
      if (sameScene || framed) return;
      if (!camera) this.frameLab();
      this.measuredAt = -Infinity;
      this.camera.setInsets(this.insets());
      this.camera.settle();
    });
    state.loading.value = null;
    this.remember();
  }

  // ------------------------------------------------------------------------------------------------------------ changes unseen

  /** Builds the world of a scene and has its solver compiled, behind the scene that is on. load() takes it from here. */
  getReady(request: Request): void {
    const { gpu, engine, renderer } = this, key = keyOf(request);
    if (!gpu || !engine || !renderer || isFigure(request.def) || this.waiting?.key === key) return;
    this.dropAhead();
    const build = async (): Promise<{ world: GpuWorld; plate: SolverParams } | null> => {
      await nextPaint();
      await request.def.late?.fetch();
      const scene = request.def.build(request.options), plate = { ...DEFAULT_PARAMS, ...scene.params };
      const drawable = renderer.prepare(this.state.view.value, { springs: scene.springs.length > 0, surfaces: scene.surfaces.length > 0 });
      drawable.catch(() => {}); // heard below
      const world = await engine.GpuWorld.open(gpu, scene, { ...plate, ...request.overrides });
      await Promise.all([drawable, world.ready]);
      this.nextIsReady = true;
      return { world, plate };
    };
    // Without the memory for two scenes at a time the next one is built when its turn comes.
    this.waiting = { key, world: build().catch(() => null) };
  }

  /** A world waits behind the present one. For the automated checks. */
  nextIsReady = false;

  private dropAhead(): void {
    this.nextIsReady = false;
    void this.waiting?.world.then((ahead) => ahead?.world.destroy());
    this.waiting = null;
  }

  private async takeAhead(request: Request): Promise<{ world: GpuWorld; plate: SolverParams } | null> {
    const { waiting } = this;
    if (waiting?.key !== keyOf(request)) {
      this.dropAhead();
      return null;
    }
    const ahead = await waiting.world;
    this.nextIsReady = false;
    if (this.waiting === waiting) this.waiting = null;
    return ahead;
  }

  /** Lays the present picture over the canvas, until the next scene has been drawn under it. */
  private keepPicture(): void {
    if (!this.renderer || !this.frame || !this.world) return;
    const { width, height } = this.canvas, copy = document.createElement('canvas');
    Object.assign(copy, { width, height, className: 'farewell' });
    // What was drawn earlier belongs to the browser. A canvas can be read in the task that has drawn to it.
    if (!this.renderer.render(this.frame)) return;
    copy.getContext('2d')?.drawImage(this.canvas, 0, 0);
    this.farewell?.remove();
    this.farewell = copy;
    this.canvas.after(copy);
  }

  /** The legend has to say what the colours in the picture mean, also while the scene is paused. */
  private followFit(fit: Fit | null): void {
    const before = this.shades.peek();
    if (fit?.mode !== before?.mode || fit?.span !== before?.span) this.shades.value = fit;
  }

  private dissolve(): void {
    const { farewell } = this;
    if (!farewell) return;
    this.farewell = null;
    farewell.classList.add('is-done');
    setTimeout(() => farewell.remove(), 1200);
  }

  /** Lets time start when the solver is compiled, and says so if that takes a while. */
  private async awaitSolver(world: SimWorld): Promise<void> {
    try {
      await world.ready;
    } catch (e) {
      // If the device is gone, recover() has the word.
      await new Promise((r) => setTimeout(r, 500));
      if (this.world === world) this.giveUp(e);
      return;
    }
    if (this.world !== world) return;
    this.solvable = true;
    if (this.preparing) this.state.loading.value = null;
    this.preparing = false;
    this.loop.rebase();
  }

  /** The request with a number of bodies that suits the graphics card, if nobody else has decided on it and enough is known. */
  private suit(request: Request): Request {
    const { def } = request, option = sizeOption(def);
    if (!this.gpu || !option || request.size !== 'open' || !this.state.adaptive.value) return request;
    this.sizer.attach(this.gpu.adapterName);
    const count = this.sizer.choose(def, option, this.renderer?.gpuMs ?? 4, request.rival ? 2 : 1);
    return count === null ? request : { ...request, options: { ...request.options, [option.id]: count }, size: 'card' };
  }

  /** The same, after a trial if nothing is known yet. */
  private async fit(request: Request): Promise<Request> {
    const { gpu, sizer, state } = this, suited = this.suit(request);
    // Only once a scene is running are the kernels there to try it with. A visitor who arrives here first gets the scene's own size.
    if (!gpu || sizer.known || suited.size !== 'open' || !state.adaptive.value || !this.solvable || this.lab || this.tickCount < PROVEN_TICKS) return suited;
    state.loading.value = { label: 'Trying how many bodies suit this graphics card', progress: null };
    await nextPaint();
    this.loop.stop();
    await sizer.measure(gpu).catch((e: unknown) => console.warn('The graphics card could not be tried:', e));
    this.loop.start();
    return this.suit(request);
  }

  private async createWorld(gpu: GpuContext, scene: SceneDesc, params: SolverParams, stale: () => boolean): Promise<GpuWorld> {
    const { GpuWorld } = this.engine!;
    try {
      return await GpuWorld.open(gpu, scene, params);
    } catch (e) {
      // Two large scenes may not fit side by side. Somebody who has been overtaken must not take away what is on show by now.
      if (!this.world || stale()) throw e;
      this.tools.clear();
      this.renderer?.setWorld(null);
      this.world.destroy();
      this.world = null;
      return GpuWorld.open(gpu, scene, params);
    }
  }

  /** The running figure of the Lab, or null while an ordinary scene is up. */
  private get lab(): LabWorld | null { return this.world === this.figure ? this.figure : null; }

  /** Shows all variants of a figure at once, clear of the panels. */
  private frameLab(): void {
    const { lab } = this;
    if (!lab) return;
    const port = { width: this.canvas.clientWidth, height: this.canvas.clientHeight }, captions = this.state.ui.visible.value;
    const { top, bottom } = captions ? measureInsets(port) : { top: 0, bottom: 0 };
    const strip = port.height - top - bottom;
    // On a small screen the caption is above and the dock or a sheet below. The figure is fitted to a window as low as what is between them.
    const small = top > 0 && strip > 0.1 * port.height;
    this.labInsets = small ? { top, bottom } : {};
    this.camera.setInsets(this.labInsets);
    if (small) {
      const view = lab.lab.frame({ width: port.width, height: strip }, [], captions);
      this.camera.frame({ ...view, distance: (view.distance * port.height) / strip }, true);
    } else {
      const panels = rectsOf(LAB_PANELS);
      this.camera.frame(lab.lab.frame(port, panels, captions), true);
    }
  }

  private runtime(world: SimWorld, dt: number): SceneRuntime {
    const { grips, tickCount } = this;
    return {
      time: this.tickCount * dt, tick: this.tickCount, input: this.input.drive, ...(this.request && { options: this.request.options }), ...(world.watched && { watched: world.watched }),
      setBodyVelocity: (body, lin, ang) => world.setBodyVelocity(body, lin, ang), setMotorSpeed: (joint, speed) => world.setMotorSpeed(joint, speed),
      setReelSpeed: (spring, speed) => world.setReelSpeed?.(spring, speed),
      grip: (hold, holder, spec) => grips?.grip(hold, holder, spec, tickCount), release: (hold) => grips?.release(hold),
      spawn: (spec) => void world.spawn(spec), field: (event) => world.field(event), setWind: (wind) => world.setWind?.(wind),
    };
  }

  /** What a tool does is seen and heard at once, whatever the world makes of it. */
  private answer(deed: Deed): void {
    const { kind, at, radius } = deed;
    this.marks.add(deed);
    this.sound.tool(kind, this.ear(), kind === 'throw' ? undefined : at);
    if (this.dusty && (kind === 'blast' || kind === 'remove')) this.renderer?.raise({ kind: kind === 'blast' ? 'blast' : 'puff', at, radius });
  }

  /** The figures of the Lab are diagrams, and nothing in a diagram raises dust. Nor between two worlds that somebody wants to compare. */
  private get dusty(): boolean { return this.lab === null && !(this.world instanceof TwinWorld) && this.state.view.peek().particles; }

  /** Impacts cost the graphics card a little, so the world only looks for them while somebody watches or listens. */
  private watchImpacts(): void {
    const { world } = this;
    if (!world?.watchImpacts) return;
    world.onTick = (enc) => { if (this.dusty) this.renderer?.tick(enc); };
    if (this.dusty) this.renderer?.prepareParticles();
    world.watchImpacts({ picture: this.dusty, report: this.state.sound.peek() });
  }

  // -------------------------------------------------------------------------------------------------------------------- frame

  private ear(): Ear {
    return { eye: this.camera.state().eye, right: this.camera.basis().right, focus: this.camera.focusDistance, rate: this.clock.pace > 0 ? this.clock.pace : this.state.speed.value };
  }

  private draw(phase: number, dt: number): boolean {
    const { state, world, renderer } = this, past = world?.past, at = past?.at ?? null;
    const alpha = past && at !== null ? past.alpha : phase;
    // The window has moved to another screen, or the page was zoomed.
    if (window.devicePixelRatio !== this.density) this.resize();
    this.input.update(dt);
    this.stage.update();
    const led = this.stage.lead;
    if (led) this.camera.lead(led);
    else if (this.director && world?.watched) this.camera.lead(this.director.update(world.watched, world.stats.tick, dt));
    this.camera.setInsets(this.insets());
    // While paused, or in a figure with captions, nothing should move by itself.
    this.camera.sways = state.playing.value && !this.stage.leading && !this.lab && !this.director && !this.chase && !reducedMotion.matches;
    this.ride(dt);
    this.camera.update(dt);
    this.tools.update(dt, !this.clock.replaying);
    this.marks.draw(this.tools.gizmos, dt, this.tools.accent);
    const drawing = this.sketch ?? this.fading;
    if (drawing) this.drawSketch(drawing);
    state.ready.value = this.running;
    if (!renderer || !world) return false;
    this.report(dt);
    const view = effectiveView(state);
    const { highlight, lines, spheres, blade, cursor } = this.tools;
    if (this.canvas.style.cursor !== cursor) this.canvas.style.cursor = cursor;
    const camera = this.camera.state(), split = this.sides.frame(dt);
    const { heading } = this.camera, shown = state.heading.peek();
    if (Math.abs(heading.yaw - shown.yaw) + Math.abs(heading.pitch - shown.pitch) > 2e-3) state.heading.value = heading;
    // Nothing moves while paused. Drawing the same picture again would only drain the battery.
    const picture = state.playing.value && this.running && !this.clock.travelling ? '' : JSON.stringify([camera, alpha, at, split, this.lab?.lab.version, highlight, lines, spheres, blade, view, this.reveal, this.tickCount, this.loads, this.canvas.width, this.canvas.height, renderer.missing]);
    this.repeats = picture !== '' && picture === this.shown ? this.repeats + 1 : 0;
    this.shown = picture;
    // A picture that stands still has all the time in the world.
    const sharp = this.repeats >= SHARPEN;
    if (sharp || state.loading.value || !this.solvable) this.governor.hold();
    if (this.still) {
      // With nothing else to do, some browsers take their time to hand over the answer to a pick. See loop.ts.
      if (this.tools.waiting) this.gpu?.device.queue.submit([]);
      return false;
    }
    if (view.lighting === 'traced' || view.overlayBvh) world?.refreshTree?.();
    this.showLab(camera);
    // Dust has no memory but its own clock.
    const moment = at ?? (this.tickCount > 0 ? (world?.render.clock?.tick ?? 0) - 1 + alpha : 0);
    this.frame = { camera, alpha, split, moment, time: performance.now() / 1000, view, quality: sharp ? FULL_QUALITY : this.governor.quality, highlight, lines, spheres, blade, still: this.repeats > 0, reveal: this.reveal };
    const drawn = renderer.render(this.frame);
    this.followFit(renderer.fit);
    if (drawn) {
      this.dissolve();
      this.advanceReveal(dt);
      this.fadeSketch();
    }
    return drawn;
  }

  /** Keeps the view behind the vehicle. */
  private ride(dt: number): void {
    const { chase, world } = this, body = world?.scene.follow;
    if (!chase || !world || body === undefined) return;
    const at = world.watched?.get(body);
    if (at) chase.hear(world.stats.tick, at, reducedMotion.matches ? undefined : world.watchedTurns?.get(body), world.params.dt);
    const { by, turn } = chase.update(dt, world.past?.at == null ? dt * Math.max(0, this.clock.pace) : 0);
    this.camera.trail(by, turn, chase.pace > 0.3, dt);
  }

  private drawSketch(sketch: NonNullable<App['sketch']>): void {
    const camera = this.camera.state(), { theme } = this.state.view.value;
    const view = JSON.stringify([camera, theme, sketch.canvas.clientWidth, sketch.canvas.clientHeight]);
    if (view !== sketch.view) sketch.drawing.draw(camera, theme);
    sketch.view = view;
  }

  /** The clock of the arrival counts what has been shown: a computer busy with compiling loses frames, not the beginning. */
  private advanceReveal(dt: number): void {
    if (this.reveal === Infinity) return;
    if (this.reveal === 0) this.waitingSince = performance.now();
    this.reveal += Math.min(REVEAL_STEP, dt * this.revealPace);
    if (this.reveal >= REVEAL_SECONDS || performance.now() - this.waitingSince > LONGEST_REVEAL) this.finishReveal();
  }

  /** The scene stands there and does not move: that needs an explanation, unless it is over in a moment. */
  private reportSolver(): void {
    const { world, state } = this;
    if (!world || this.solvable || this.reveal < Infinity || (state.loading.value && !this.preparing)) return;
    if (performance.now() - this.waitingSince < PATIENCE) return;
    this.preparing = true;
    state.loading.value = { label: 'Compiling the solver', progress: world.progress };
  }

  private showLab(camera: CameraState): void {
    const { lab, state } = this;
    if (!lab) return;
    state.labVersion.value = lab.lab.version;
    state.labAnchors.value = lab.lab.anchors(camera, { width: this.canvas.clientWidth, height: this.canvas.clientHeight });
    for (const pull of lab.pulls) this.tools.gizmos.line(pull.from, pull.to, this.tools.accent, 2);
    if (lab.failure && state.playing.value) {
      state.playing.value = false;
      state.notice.value = { text: lab.failure, tone: 'warning' };
    }
  }

  private report(dt: number): void {
    const { state, world } = this;
    if (world?.takeImpacts && state.sound.value) this.sound.hear(world.takeImpacts(), this.ear(), world.params.dt);
    const travelling = this.clock.travelling;
    if (travelling || state.past.value?.ahead) state.past.value = this.clock.reach;
    if (world && world.stats.tick !== this.seenTick) {
      // The plots keep what is ahead of a moment in the past until the world goes on from there.
      if (!travelling && world.stats.tick > this.plotted) {
        this.plotted = world.stats.tick;
        this.sides.record();
        state.history.push(this.plotted * world.params.dt, world.stats);
      }
      this.seenTick = world.stats.tick;
      if (!travelling) this.referee.look(world, this.tools.held);
      const { follow } = world.scene, followed = follow === undefined ? undefined : world.watched?.get(follow);
      if (followed && !this.chase) {
        if (this.companion) this.camera.carry(v3.sub(followed, this.companion));
        this.companion = followed;
      }
    }
    // The world enlarges full buffers by itself within a moment. If that does not help, the person should know.
    const before = this.overflowAge;
    this.overflowAge = world?.stats.overflow ? before + dt : 0;
    if (before < OVERFLOW_PATIENCE && this.overflowAge >= OVERFLOW_PATIENCE) {
      state.notice.value = { text: 'More contacts than the graphics memory can hold. Some are ignored.', tone: 'warning' };
    }
    if (world?.past && !travelling && !this.stage.active && !state.notice.value && this.rewindHint.due(world.stats.brokenJoints, dt)) {
      state.notice.value = { text: hintText(matchMedia('(pointer: coarse)').matches), tone: 'info' };
    }
    this.readoutAge += dt;
    if (this.readoutAge < READOUT_PERIOD) return;
    this.readoutAge = 0;
    this.reportSolver();
    // Statistics come from the last tick, and somebody may have built since.
    if (world) {
      state.stats.value = world.stats.bodies === world.bodyCount ? world.stats : { ...world.stats, bodies: world.bodyCount };
      if (!this.sides.on && this.tickCount > PROVEN_TICKS && state.playing.value) this.sizer.learn(world.bodyCount, world.params, world.tickMs ?? 0);
    }
    this.sides.report();
    state.fps.value = this.loop.rate;
    state.quality.value = this.governor.quality;
    state.past.value = this.clock.reach;
    state.pixelsPerMetre.value = this.camera.pixelsPerMetre();
    state.strayed.value = this.camera.strayed;
    if (state.recording.value !== null || this.recorder.seconds !== null) state.recording.value = this.recorder.seconds;
  }

  /** What the panels cover. Figures of the Lab are fitted between them by frameLab. */
  private insets(): Partial<Insets> {
    if (!this.state.ui.visible.value) return this.lab ? this.labInsets : this.stage.insets();
    const port = { width: this.canvas.clientWidth, height: this.canvas.clientHeight }, now = performance.now();
    if (!this.lab) {
      // Asking the page where its panels are makes it lay itself out. Now and then is enough, but not where a sheet can be dragged.
      if (now - this.measuredAt > (narrow.value ? 0 : MEASURE_EVERY)) {
        this.measuredAt = now;
        this.measured = measureInsets(port);
      }
      return this.measured;
    }
    // On a small screen a panel slides in and can be dragged, and the figure goes along with it.
    if (port.width <= 720 || port.height <= 520) {
      const panels = rectsOf(`${LAB_PANELS}, .tool-slip`).map(({ left, top }) => `${Math.round(left)},${Math.round(top)}`).join();
      if (panels !== this.labPanels) this.frameLab();
      this.labPanels = panels;
    }
    return this.labInsets;
  }

  private watchSize(): void {
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.devicePixelContentBoxSize?.[0];
      this.devicePixels = box ? { width: box.inlineSize, height: box.blockSize } : null;
      this.resize();
      this.turnWindow();
      this.frameLab();
    });
    try {
      observer.observe(this.canvas, { box: 'device-pixel-content-box' });
    } catch {
      observer.observe(this.canvas); // Safari
    }
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.canvas;
    this.density = window.devicePixelRatio;
    this.measuredAt = -Infinity;
    this.camera.resize(clientWidth, clientHeight);
    const ratio = Math.min(MAX_PIXEL_RATIO, this.density || 1);
    let width = clientWidth * ratio, height = clientHeight * ratio;
    // The browser's own count, unless it is of another density: beyond the limit above, or in the device emulation of developer tools.
    const exact = this.devicePixels;
    if (exact && Math.abs(exact.width - width) < 2 && Math.abs(exact.height - height) < 2) ({ width, height } = exact);
    const { width: before, height: tall } = this.canvas;
    this.renderer?.resize(width, height);
    this.governor.relearn();
    if (this.canvas.width !== before || this.canvas.height !== tall) this.recorder.resized();
  }

  private undo(): void {
    const past = this.world?.past;
    let mark = this.tools.takeBack();
    while (mark && !past?.holds(mark)) mark = this.tools.takeBack();
    if (!mark || !this.clock.undo(mark)) this.state.notice.value = { text: 'There is nothing to take back.', tone: 'info' };
    else {
      this.referee.undone(mark);
      this.built();
    }
  }

  /** Runs the last seconds once more, with the camera free to move, and films them. */
  private saveReplay(say: (text: string, tone?: 'info' | 'warning') => void): void {
    if (this.recorder.seconds !== null) return;
    const started = this.clock.replay(REPLAY, () => this.recorder.stop());
    if (!started) return say('Nothing has happened yet that could be filmed.');
    // Without a film the world stays in the present.
    if (!this.film('replay', say)) this.clock.finish();
  }

  /** Starts to record. Reports by itself what becomes of it. */
  private film(kind: string, say: (text: string, tone?: 'info' | 'warning') => void): boolean {
    const name = fileName([this.state.scene.value?.id ?? 'view', kind].filter(Boolean).join('-'), new Date());
    const started = this.recorder.start(this.canvas, (video, extension) => {
      this.state.recording.value = null;
      if (!video) return say('The recording was too short to hold a picture.', 'warning');
      void handOver(video, `${name}.${extension}`).then((asked) => { if (!asked) say('Video saved.'); });
    });
    if (started) this.state.recording.value = 0;
    else say('This browser cannot record the canvas.', 'warning');
    return started;
  }

  private async focusAt(x: number, y: number): Promise<void> {
    const ray = this.camera.ray(x, y);
    const hit = await this.world?.pick(ray.origin, ray.direction);
    const ground = hit && this.world?.scene.colliders[hit.collider]?.shape.type === 'plane';
    if (hit && !ground && hit.distance < this.camera.horizon) this.camera.focus(hit.point);
    // Nothing there to look at: the way back.
    else this.actions.resetCamera();
  }

  // ----------------------------------------------------------------------------------------------------------------- requests

  private makeActions(): AppActions {
    const { state } = this;
    const say = (text: string, tone: 'info' | 'warning' = 'info'): void => void (state.notice.value = { text, tone });
    const setParams = (patch: Partial<SolverParams>): void => {
      const { world } = this, request = this.request ?? this.wanted ?? this.opener;
      if (!request) return;
      if (Object.keys(permitted(request.def, patch)).length < Object.keys(patch).length) return say('In this exercise the solver stays as it is.');
      if (!world) {
        const params = { ...state.params.value, ...patch };
        state.params.value = params;
        request.overrides = changed(params, state.plateParams.value);
        return;
      }
      world.setParams(patch);
      state.params.value = world.params;
      this.sides.rename();
      request.overrides = changed(world.params, state.plateParams.value);
      this.worlds.built();
      this.remember();
    };
    const plain = stateActions(state);
    return {
      ...plain,
      setView: (key, value) => {
        plain.setView(key, value);
        const setting = BY_HAND[key];
        if (setting) this.governor.pin(setting);
        else if (COSTLY.has(key)) this.governor.relearn();
      },
      setToolOptions: (tool, patch) => {
        const locked = state.exercise.value?.info.options?.[tool];
        if (locked && Object.keys(patch).some((key) => key in locked)) return;
        plain.setToolOptions(tool, patch);
      },
      loadScene: (id) => {
        const def = findDef(id);
        if (!def) return;
        this.setClock(def);
        // Who compares one scene goes on comparing in the next.
        void this.load(this.requestFor(def, {}, {}, this.request?.rival ? offeredRival(def) : null));
      },
      prepareScene: (id) => {
        clearTimeout(this.hint);
        const def = findDef(id);
        if (!def || !this.world) return;
        // A pointer on its way across the index is not a choice.
        this.hint = window.setTimeout(() => {
          if (isFigure(def)) void import('../lab/index.ts').catch(() => {});
          else if (!isHere(def)) void def.late?.fetch().catch(() => {});
          else if (!state.loading.value) this.prepare(this.requestFor(def, {}, {}));
        }, HOVER);
      },
      setOption: (id, value) => {
        const request = this.request ?? this.wanted ?? this.opener;
        if (!request) return;
        // Shown at once, so that a slider being dragged does not jump back while the scene is built.
        const option = request.def.options?.find((o) => o.id === id);
        state.options.value = { ...state.options.value, [id]: option ? snap(option, value) : value };
        if (option?.live) {
          request.options = { ...state.options.value };
          this.remember();
        } else void this.load({ ...request, options: { ...state.options.value }, size: id === sizeOption(request.def)?.id ? 'person' : request.size });
      },
      setParam: (key, value) => setParams({ [key]: value }),
      resetParams: () => setParams(permitted(this.request?.def ?? state.scene.value!, state.plateParams.value)),
      setSound: (on) => {
        state.sound.value = on;
        rememberSound(on);
      },
      togglePlay: () => {
        // As it was built, before anything falls.
        if (!state.playing.value) void this.worlds.keep();
        state.playing.value = !state.playing.value;
      },
      step: () => {
        void this.worlds.keep();
        state.playing.value = false;
        const { world } = this;
        this.finishReveal();
        if (this.solvable) {
          this.clock.halt();
          this.tick();
          this.loop.rebase();
        }
        else void world?.ready.then(() => { if (this.world === world) this.tick(); }, () => {});
      },
      slowDown: (held) => {
        state.slow.value = held;
        this.clock.hold(held);
      },
      rewind: (held) => {
        if (this.clock.rewind(held)) this.rewindHint.learnt();
        else say(this.lab ? 'The figures of the Lab run forwards only. R starts one again.' : 'There is nothing to go back to yet.');
      },
      scrub: (ahead) => this.clock.drag(ahead),
      stepBack: () => this.clock.back(),
      undo: () => this.undo(),
      retry: () => {
        if (state.exercise.value?.touched) return this.undo();
        const { past } = state;
        if (!past.value) return;
        this.clock.drag(Math.min(RETRY, past.value.behind));
        this.clock.drag(null);
      },
      saveReplay: () => this.saveReplay(say),
      reset: () => {
        if (this.lab) {
          this.lab.reset();
          this.plotted = 0;
          state.history.clear();
        } else {
          const { loads } = this;
          void this.worlds.keep().then(() => {
            // Another scene may have been chosen while this one was being kept.
            if (!this.request || loads !== this.loads) return;
            if (this.request.def.still) this.setClock(this.request.def);
            void this.load(this.request);
          });
        }
      },
      tour: (what) => this.stage.command(what),
      resetCamera: () => { if (this.lab) this.frameLab(); else this.camera.reset(); },
      lookFrom: (yaw, pitch) => this.camera.lookFrom(yaw, pitch),
      orbit: (dx, dy) => this.camera.orbit(dx, dy),
      shareLink: () => {
        const url = new URL(location.href);
        url.hash = this.link(true);
        void passOn(url).then((way) => {
          if (way === 'copied') say(this.referee.result === null ? 'Link copied. It restores the scene, its settings and this view.' : 'Link copied. Whoever opens it is asked to do better.');
          else if (way === 'address') say('The link is in the address bar.');
        });
      },
      saveImage: () => {
        this.capture().then((png) => handOver(png, `${fileName(state.scene.value?.id ?? 'view', new Date())}.png`)).catch(() => say('The picture could not be saved.', 'warning'));
      },
      toggleRecording: () => {
        if (this.recorder.seconds !== null) {
          this.recorder.stop();
          this.clock.finish();
          return;
        }
        this.film('', say);
      },
      holdWorld: () => this.worlds.hold(),
      releaseWorld: () => this.worlds.release(),
      saveWorld: () => void this.worlds.saveFile(),
      copyWorld: () => void this.worlds.copyLink(),
      openWorld: () => this.worlds.chooseFile(),
      openKept: (id) => void this.worlds.openKept(id),
      removeKept: (id) => void this.worlds.remove(id),
      renameWorld: (title) => void this.worlds.rename(title),
      turnPiece: (tip) => this.tools.turnPiece(tip),
      copyPiece: () => {
        if (!this.tools.copyPiece()) return say('There is nothing under the pointer that can be copied. Only pieces of a single shape can.');
        state.tool.value = 'spawn';
      },
      compare: (rival) => {
        if (this.referee.active) return say('In this exercise the solver stays as it is.');
        const { request } = this;
        if (!request || this.lab) return;
        if (rival) {
          if (!this.sides.on) this.sides.enter(reducedMotion.matches);
          this.sides.rename(rival);
          state.playing.value = true;
          // What somebody has built in a scene of their own must not be lost by starting again. The card has to do twice as much, so what was chosen to
          // suit it is chosen again.
          const { loads } = this;
          void this.worlds.keep().then(() => {
            const { request: now } = this;
            if (now && loads === this.loads) return this.load({ ...now, rival, size: now.size === 'card' ? 'open' : now.size });
          });
          return;
        }
        const world = this.sides.part();
        if (!world) return;
        // Two worlds with another setting may be on their way.
        if (this.wanted?.def === request.def) {
          this.loads++;
          this.wanted = null;
          state.loading.value = null;
        }
        this.world = world;
        this.request = { ...request, rival: null };
        this.renderer?.setWorld(world.render, extentOf(world.scene));
        this.shown = '';
        this.watchImpacts();
        this.remember();
      },
      moveDivider: (at) => {
        this.sides.moveTo(at);
        this.remember();
      },
      drive: (x, y, action, rx, ry) => this.input.setPad(x, y, action, rx, ry),
      restart: () => location.reload(),
    };
  }

  private link(withCamera: boolean): string {
    const { request } = this;
    if (!request) return '';
    if (!withCamera && this.stage.active) return TOUR_HASH;
    const own = this.worlds.address(request.def);
    if (own) return own;
    const options = changed(request.options, defaultOptions(request.def)) as Record<string, number>;
    // Whoever follows the link has another graphics card.
    if (request.size === 'card') delete options[sizeOption(request.def)!.id];
    const beat = withCamera && this.referee.result !== null ? this.referee.result : request.beat;
    return encodeHash({
      scene: request.def.id, options, params: request.overrides,
      camera: withCamera && !this.referee.active ? this.camera.describe() : null, compare: request.rival && { rival: request.rival, at: this.sides.at },
    }) + (beat === null ? '' : rivalHash(beat));
  }

  /**
   * Keeps the address bar up to date, so that a reload brings the same scene back and the back button the one before it. Browsers limit how often
   * this may happen, and whoever goes through the scenes does not want to come back to each of them. `renamed`: it is the same world as before.
   */
  remember(renamed = false): void {
    if (this.state.bench.value) return;
    clearTimeout(this.shareTimer);
    this.shareTimer = window.setTimeout(() => {
      const { scene } = decodeHash(location.hash), now = this.link(false);
      const another = !renamed && (worldInHash(location.hash) ? location.hash !== now : scene !== null && scene !== this.request?.def.id);
      history[another ? 'pushState' : 'replaceState'](null, '', now || location.pathname);
    }, 400);
  }

  /** Someone edited the address or followed a link to this page. */
  private followHash(): void {
    if (this.state.bench.value || location.hash === BENCH_HASH) return location.reload();
    if (location.hash === TOUR_HASH) {
      if (!this.stage.active) this.stage.command('begin');
      return;
    }
    const saved = worldInHash(location.hash);
    if (saved) {
      // The address of a world that is not there would be lost with the next reload, and the scene on the page with it.
      if (location.hash !== this.link(false)) void this.worlds.openHash(saved).then((found) => { if (!found) this.remember(true); });
      return;
    }
    const link = readLink();
    const def = link.scene === null ? undefined : findDef(link.scene);
    if (link.scene !== null && !def) {
      this.missing(link.scene);
      this.remember(true);
    }
    if (def?.still) this.setClock(def);
    if (def && location.hash !== this.link(false)) void this.load(this.requestFor(def, link.options, link.params, this.sides.follow(link.compare), rivalInHash(location.hash)), link.camera);
  }

  private missing(id: string): void {
    this.state.notice.value = { text: `There is no scene called \u201c${id.slice(0, 40)}\u201d.`, tone: 'warning' };
  }
}

/** The address bar. A link to a scene that is gone leads to its successor, which has other options and stands elsewhere. */
function readLink(): HashState {
  const link = decodeHash(location.hash), next = link.scene === null ? undefined : successorOf(link.scene);
  return next === undefined ? link : { scene: next, options: {}, params: {}, camera: null, compare: null };
}

const keyOf = ({ def, options, overrides, rival }: Request): string => JSON.stringify([def.id, options, overrides, rival ?? null]);

/** Resolves when somebody can see the page. */
const visible = (): Promise<void> => new Promise((resolve) => {
  const look = (): void => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', look);
    resolve();
  };
  document.addEventListener('visibilitychange', look);
  look();
});

/** Exercises are fetched when somebody wants one. */

const rectsOf = (selector: string): DOMRect[] => [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());

/** The world on the right side of a comparison, for the renderer. */
const rivalOf = (world: SimWorld): RenderWorld | null => (world instanceof TwinWorld ? world.second.render : null);

/** Lets the browser show what has changed before a long computation. Hidden tabs do not paint, hence the timer. */
const nextPaint = (): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, 100);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(timer); resolve(); }, 0));
});
