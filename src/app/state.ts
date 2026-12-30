// The contract between the interface and the engine.
//
// Three kinds of state live here, and each has one writer:
//   - what the engine reports (status, scene, statistics, lab anchors): written by the app, read by the interface;
//   - what the person asked for (parameters, view, tool, transport): changed through AppActions, so that the app can validate,
//     apply and persist it, then write the accepted value back to the signal;
//   - what only the interface cares about (open panels, overlays): `state.ui`, written by the interface itself.
// Components never reach past this file into the engine.
import { batch, computed, signal, type ReadonlySignal, type Signal } from '@preact/signals';
import type { Results } from './progress.ts';
import type { ExerciseState } from '../exercises/types.ts';
import type { FieldKind, LinkKind, SimStats } from '../sim/types.ts';
import type { BenchReport } from './bench.ts';
import type { Controls, MaterialDesc, SceneDef, SolverParams, SpawnSpec } from '../scene/types.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import type { PadFamily } from './gamepad.ts';
import { controlsOf } from './levers.ts';
import type { TourState } from './tour/player.ts';
import { DEFAULT_VIEW, FULL_QUALITY, type Quality, type ViewSettings } from '../render/types.ts';
import { NO_READINGS, clampDivider, type Readings, type Rival, type SideName } from './compare.ts';

// ---------------------------------------------------------------------------------------------------------------------- status

export type AppStatus =
  | { kind: 'starting' }
  | { kind: 'running' }
  /** The browser cannot run the laboratory at all. `reason` is a full sentence for the person reading. */
  | { kind: 'unsupported'; reason: string }
  /** It ran, then stopped: device lost, or an unrecoverable error. Offers a reload. */
  | { kind: 'failed'; reason: string };

export interface LoadingInfo {
  /** "Building 4,000 bodies" */
  label: string;
  /** 0..1, or null when it cannot be known. */
  progress: number | null;
}

export interface Notice {
  text: string;
  tone: 'info' | 'warning';
  /** What to do about it, as a button. */
  action?: { label: string; run(): void };
}

/** Characters. Browsers take longer addresses, but many programs through which links are sent do not. */
export const LONGEST_LINK = 16_000;

/** A world that this browser has kept. */
export interface ShelfCard {
  id: string;
  title: string;
  /** Milliseconds since 1970. */
  made: number;
  bodies: number;
  /** Address of the picture. */
  picture: string | null;
}

// ----------------------------------------------------------------------------------------------------------------------- tools

export type ToolId = 'grab' | 'throw' | 'spawn' | 'blast' | 'cut' | 'link' | 'remove';
export type SpawnShape = 'box' | 'brick' | 'plank' | 'plate' | 'wedge' | 'pyramid' | 'sphere' | 'capsule' | 'drum' | 'coin' | 'gem' | 'rock';
export type SpawnMaterialId = 'wood' | 'stone' | 'steel' | 'rubber' | 'ice';

export interface ToolOptions {
  /** m/s and kg. */
  throw: { speed: number; mass: number };
  /** size: largest extent in metres. density: kg/m^3. */
  spawn: {
    shape: SpawnShape; size: number; density: number; material: SpawnMaterialId;
    /** It does not move, whatever happens to it. */
    fixed: boolean;
    /** Made like this piece of the scene instead of what `shape`, `material` and `density` say. */
    copy: Pattern | null;
  };
  /** Radius in metres, strength in m/s of velocity change at the centre. */
  blast: { kind: FieldKind; radius: number; strength: number };
  link: { kind: LinkKind };
}
/** What it takes to make a piece like another one. */
export interface Pattern {
  shape: SpawnSpec['shape'];
  /** Largest extent, for `size` to scale. */
  size: number;
  density: number;
  friction: number;
  look: MaterialDesc;
}
export type ConfigurableTool = keyof ToolOptions;

export interface SpawnMaterial {
  label: string;
  density: number;
  friction: number;
  look: MaterialDesc;
}

/** Densities are handbook values; friction is for the material against itself, and pairs combine by geometric mean. */
export const SPAWN_MATERIALS: Readonly<Record<SpawnMaterialId, SpawnMaterial>> = {
  wood: { label: 'Wood', density: 600, friction: 0.5, look: { color: [0.76, 0.58, 0.38], roughness: 0.7, pattern: 1 } },
  stone: { label: 'Stone', density: 2400, friction: 0.7, look: { color: [0.62, 0.61, 0.58], roughness: 0.9, pattern: 3 } },
  steel: { label: 'Steel', density: 7800, friction: 0.4, look: { color: [0.72, 0.74, 0.77], roughness: 0.3, metalness: 1 } },
  rubber: { label: 'Rubber', density: 1100, friction: 1.1, look: { color: [0.79, 0.2, 0.1], roughness: 0.85 } },
  ice: { label: 'Ice', density: 917, friction: 0.03, look: { color: [0.78, 0.9, 0.95], roughness: 0.12 } },
};

export const DEFAULT_TOOL_OPTIONS: Readonly<ToolOptions> = {
  throw: { speed: 25, mass: 20 },
  spawn: { shape: 'box', size: 0.5, density: SPAWN_MATERIALS.wood.density, material: 'wood', fixed: false, copy: null },
  blast: { kind: 'blast', radius: 4, strength: 12 },
  link: { kind: 'ball' },
};

// ------------------------------------------------------------------------------------------------------------------- transport

/** Ratio of simulated to real time. */
export const SPEEDS = [0.125, 0.25, 0.5, 1, 2] as const;
export type Speed = (typeof SPEEDS)[number];

// ------------------------------------------------------------------------------------------------------------------------ view

/** What the current colour mode means. The app fills it in, because only the renderer knows its ranges and ramps. */
export type ColorLegend =
  /** `stops` are CSS colours, evenly spaced; `ticks` sit at 0..1 along the ramp. RAMPS in src/render/color.ts has both. */
  | { kind: 'ramp'; title: string; stops: readonly string[]; ticks: readonly { at: number; label: string }[] }
  | { kind: 'swatches'; title: string; items: readonly { color: string; label: string }[] };

// --------------------------------------------------------------------------------------------------------------- lab (figures)

export interface LabVariant {
  /** "AVBD, 20 iterations". The interface adds "(a)", "(b)" in order. */
  label: string;
  /** Short form for small screens and plot keys: "AVBD 20". */
  short: string;
  /** Set in bold, as the paper does for its own method. */
  ours: boolean;
  /** CSS colour, the same one the variant is drawn with. LAB_COLORS in src/ui/palette.ts is a tested set. */
  color: string;
}

export interface LabSeries {
  /** Index into LabModel.variants. */
  variant: number;
  x: Float32Array;
  y: Float32Array;
  /** Valid samples at the start of x and y. */
  count: number;
}

export interface LabPlot {
  title: string;
  xLabel: string;
  yLabel: string;
  yScale: 'linear' | 'log';
  /** Fixed x range, so that all variants fill the same axis; null follows the data. */
  xRange: readonly [number, number] | null;
  /** Fixed y range, for figures in which one variant would dwarf the others. Default: follows the data. */
  yRange?: readonly [number, number];
  series: readonly LabSeries[];
}

export interface LabModel {
  variants: readonly LabVariant[];
  plot: LabPlot | null;
  /** Parameters in which the variants differ, or that define them. Sliders for these have no effect. */
  pinned?: readonly (keyof SolverParams)[];
  /** Tools that work in a figure. Default: all. */
  tools?: readonly ToolId[];
  /** The methods that the variants compare. Parameters that belong to another one are not shown. Default: all. */
  methods?: readonly string[];
}

/** Where a variant's sub-caption goes, in CSS pixels from the top left of the canvas. */
export interface LabAnchor {
  x: number;
  y: number;
  visible: boolean;
  /** The variant's telling number, on a line of its own: "0.4 % stretch". */
  note?: string;
  /** There is room for the letter, but not for the name. */
  bare?: boolean;
}

// ------------------------------------------------------------------------------------------------------------------ statistics

export const EMPTY_STATS: Readonly<SimStats> = {
  tick: 0, bodies: 0, manifolds: 0, contacts: 0, pairs: 0, colors: 0, jacobiBodies: 0, overflow: false,
  maxPenetration: 0, maxJointError: 0, meanJointError: 0, kineticEnergy: 0, brokenJoints: 0, gpu: null,
};

export const HISTORY_SERIES = ['jointError', 'penetration', 'kineticEnergy', 'gpuMs'] as const;
export type HistorySeries = (typeof HISTORY_SERIES)[number];

/**
 * The last few hundred samples of the statistics, in a ring. The samples are plain numbers rather than signals because they
 * change every frame and only a canvas reads them; `version` says when to redraw. Missing values (no timestamp queries) are NaN.
 */
export class StatsHistory {
  readonly capacity: number;
  /** Bumped by push and clear. */
  readonly version = signal(0);
  private readonly time: Float64Array;
  private readonly data: Record<HistorySeries, Float32Array>;
  private head = 0;
  private size = 0;

  constructor(capacity = 720) {
    this.capacity = capacity;
    this.time = new Float64Array(capacity);
    const column = () => new Float32Array(capacity);
    this.data = { jointError: column(), penetration: column(), kineticEnergy: column(), gpuMs: column() };
  }

  get length(): number {
    return this.size;
  }

  /** `time` is simulated seconds since the scene was loaded. */
  push(time: number, stats: SimStats): void {
    const i = this.head;
    this.time[i] = time;
    this.data.jointError[i] = stats.maxJointError;
    this.data.penetration[i] = stats.maxPenetration;
    this.data.kineticEnergy[i] = stats.kineticEnergy;
    this.data.gpuMs[i] = stats.gpu ? Object.values(stats.gpu).reduce((sum, ms) => sum + ms, 0) : NaN;
    this.head = (i + 1) % this.capacity;
    this.size = Math.min(this.size + 1, this.capacity);
    this.version.value = this.version.peek() + 1;
  }

  /** Forgets everything after this time: the world has gone back. */
  truncate(time: number): void {
    const before = this.size;
    while (this.size > 0 && this.time[(this.head - 1 + this.capacity) % this.capacity]! > time) {
      this.head = (this.head - 1 + this.capacity) % this.capacity;
      this.size--;
    }
    if (this.size !== before) this.version.value = this.version.peek() + 1;
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
    this.version.value = this.version.peek() + 1;
  }

  /** Copies the samples, oldest first, into the caller's arrays. Returns how many were written. */
  read(series: HistorySeries, outTime: Float32Array, outValue: Float32Array): number {
    const n = Math.min(this.size, outTime.length, outValue.length);
    const start = this.head - n + this.capacity;
    for (let k = 0; k < n; k++) {
      const i = (start + k) % this.capacity;
      outTime[k] = this.time[i]!;
      outValue[k] = this.data[series][i]!;
    }
    return n;
  }
}

// ----------------------------------------------------------------------------------------------------------------------- state

export type InspectorTab = 'scene' | 'solver' | 'view' | 'algorithm';
export type Overlay = 'keep' | 'help' | 'about';

/** Owned by the interface. The app may read it, for example to keep the subject clear of an open panel. */
export interface UiState {
  overlay: Signal<Overlay | null>;
  /** The list of all scenes. In a large window it stands beside the scene and stays while one looks around. */
  browser: Signal<boolean>;
  /** Null when the inspector is closed. */
  inspector: Signal<InspectorTab | null>;
  /** Options popover of the current tool. */
  toolOptionsOpen: Signal<boolean>;
  /** The large plot. */
  instrumentsOpen: Signal<boolean>;
  /** On a small screen the caption lies over the scene, for as long as it takes to read. */
  captionOpen: Signal<boolean>;
  /** The tools for building are out. */
  building: Signal<boolean>;
  /** The keys of the scene in full, or in one line. */
  helmOpen: Signal<boolean>;
  /** False hides every panel, for a clean picture. */
  visible: Signal<boolean>;
}

/** Two sticks, each axis -1..1, and a button. */
export type Sticks = Readonly<{ x: number; y: number; rx: number; ry: number; action: boolean }>;

export interface AppState {
  status: Signal<AppStatus>;
  loading: Signal<LoadingInfo | null>;
  /** The scene is all there and its solver is compiled: time may pass, and things can be pulled on. */
  ready: Signal<boolean>;
  /** Short messages. The interface clears them after a few seconds. */
  notice: Signal<Notice | null>;

  catalog: Signal<readonly SceneDef[]>;
  scene: Signal<SceneDef | null>;
  /** The scene that has been asked for, while another one is still on the page. */
  coming: Signal<SceneDef | null>;
  options: Signal<Readonly<Record<string, number>>>;
  /** The last few worlds of the visitor, latest first. */
  shelf: Signal<readonly ShelfCard[]>;
  /** The option whose value was chosen to suit the graphics card, not by the scene or a person. */
  sizedOption: Signal<string | null>;

  params: Signal<Readonly<SolverParams>>;
  /** What "Return to this scene's values" returns to: DEFAULT_PARAMS with this scene's overrides. Marked on every slider. */
  plateParams: Signal<Readonly<SolverParams>>;

  view: Signal<Readonly<ViewSettings>>;
  /** Whether the picture may be drawn with less effort than `view` asks for, to keep it smooth. */
  adaptive: Signal<boolean>;
  /** With how much effort it is drawn at the moment. */
  quality: Signal<Readonly<Quality>>;
  legend: Signal<ColorLegend | null>;

  tool: Signal<ToolId>;
  toolOptions: Signal<Readonly<ToolOptions>>;
  /** Tools that have taken effect since the page was opened. */
  used: Signal<ReadonlySet<ToolId>>;

  playing: Signal<boolean>;
  speed: Signal<Speed>;
  /** The visitor wants to hear the world. Remembered between visits. */
  sound: Signal<boolean>;
  /** Seconds that the world can go back from the moment on the screen, and forward again. `ahead` is 0 in the present. Null without a past. */
  past: Signal<Readonly<{ behind: number; ahead: number }> | null>;
  /** Slow motion is being held. */
  slow: Signal<boolean>;
  /** Seconds recorded so far, or null when not recording. */
  recording: Signal<number | null>;

  /** Update at about 5 to 10 Hz: the readouts are text, and nobody reads faster. */
  stats: Signal<Readonly<SimStats>>;
  /** Pictures per second, 0 while that is not known yet. */
  fps: Signal<number>;
  history: StatsHistory;
  /** The same of the world on the right side of a comparison, empty without one. */
  rivalHistory: StatsHistory;

  /** CSS pixels per metre at the camera target, for the scale bar; 0 hides it. */
  pixelsPerMetre: Signal<number>;
  /** What the tool has to say about the stroke under way, "12 kg · 85 N", and where the pointer is, in CSS pixels on the canvas. */
  tag: Signal<Readonly<{ x: number; y: number; text: string }> | null>;
  /** Where the eye is, seen from what it looks at, radians: around the vertical, and up. For the axes in the corner. */
  heading: Signal<Readonly<{ yaw: number; pitch: number }>>;
  /** The view is not the scene's opening one any more. */
  strayed: Signal<boolean>;
  /** Where the Enter key applies the tool, in CSS pixels on the canvas, while the canvas has the focus of the keyboard. */
  aim: Signal<Readonly<{ x: number; y: number }> | null>;

  /** Set while the page is a benchmark instead of a laboratory. */
  bench: Signal<BenchReport | null>;
  /** Set while the scene is solved twice: what the right side does differently, and what the two are called. */
  compare: Signal<Readonly<{ rival: Rival; names: readonly [SideName, SideName] }> | null>;
  /** Where the line between them stands, 0..1 from the left edge. */
  divider: Signal<number>;
  /** How large the errors of both are. */
  readings: Signal<Readings>;
  /** What the guided tour says and does. Null without one. */
  tour: Signal<TourState | null>;

  /** Set while an exercise is open. */
  exercise: Signal<ExerciseState | null>;
  /** The best results of this visitor, by the ids of the exercises. */
  results: ReadonlySignal<Results>;

  /** Set while a side-by-side figure is loaded. */
  lab: Signal<LabModel | null>;
  /** One per variant, replaced every frame. Applied directly to the DOM, so it does not re-render anything. */
  labAnchors: Signal<readonly LabAnchor[]>;
  /** Bump after appending to the series of `lab.plot`, whose arrays are filled in place. */
  labVersion: Signal<number>;

  /**
   * Keys the current scene takes for SceneRuntime.input, as KeyboardEvent.key in lower case: 'w', 'a', 's', 'd' for steering,
   * 'arrowup' and so on for its second stick, ' ' for its action. The interface leaves them alone.
   */
  sceneKeys: Signal<readonly string[]>;
  /** What they do, in words. The interface shows them beside the dock, and pads and a button for them on touch screens. */
  controls: ReadonlySignal<Controls>;
  /** What the scene hears at this moment from keys, pads and gamepad together. */
  sticks: Signal<Sticks>;
  /** What the visitor steers with: a gamepad from the moment it is touched until a key is pressed or a finger comes down. */
  device: Signal<'keys' | PadFamily>;

  ui: UiState;
}

/** Everything the interface can ask for. Implemented by the app. */
export interface AppActions {
  loadScene(id: string): void;
  /** Somebody is about to open this scene: what can be done ahead of time is done. */
  prepareScene(id: string): void;
  /** Changes a scene option and rebuilds the scene. */
  setOption(id: string, value: number): void;
  setParam<K extends keyof SolverParams>(key: K, value: SolverParams[K]): void;
  /** Back to `plateParams`. */
  resetParams(): void;
  setView<K extends keyof ViewSettings>(key: K, value: ViewSettings[K]): void;

  setTool(tool: ToolId): void;
  setToolOptions<T extends ConfigurableTool>(tool: T, patch: Partial<ToolOptions[T]>): void;

  togglePlay(): void;
  /** One tick, then pause. */
  step(): void;
  /** Rebuilds the scene with its current options and parameters. */
  reset(): void;
  setSpeed(speed: Speed): void;
  setSound(on: boolean): void;

  /** Slow motion, and running backwards, for as long as they are held. */
  slowDown(held: boolean): void;
  rewind(held: boolean): void;
  /** Shows the world as it was this many seconds before the latest moment. Null lets go: a running world goes on from there. */
  scrub(ahead: number | null): void;
  /** One tick back, then pause. */
  stepBack(): void;
  /** Takes back the last thing that a tool did. */
  undo(): void;
  /** Goes back to before what went wrong: the last stroke, or a few seconds where nothing was done by hand. */
  retry(): void;
  /** Saves a video of the last seconds, which run once more while it is taken. */
  saveReplay(): void;

  resetCamera(): void;
  /** Swings around what is in the middle until it is seen from there. A `pitch` of null stays as it is. */
  lookFrom(yaw: number | null, pitch: number | null): void;
  /** Turns the view by CSS pixels, as a drag on the scene does. */
  orbit(dx: number, dy: number): void;

  /** Starts the scene again, twice: as it is, and beside it with this change. Null goes back to one, which goes on. */
  compare(rival: Rival | null): void;
  /** Null: where it stands when a comparison begins. */
  moveDivider(at: number | null): void;
  /** The guided tour: from the beginning; pause it or go on with it; a stop ahead; a stop back; enough. */
  tour(what: 'begin' | 'toggle' | 'forward' | 'back' | 'leave'): void;

  /** Copies a link that restores the scene, options, parameters and camera, and reports through `notice`. */
  shareLink(): void;
  saveImage(): void;
  toggleRecording(): void;

  /** Holds on to the state of this moment for saveWorld and copyWorld. Resolves to the length of a link to it, or null if it cannot be saved. */
  holdWorld(): Promise<number | null>;
  releaseWorld(): void;
  /** The state of the running world as a file, or as the end of a link. */
  saveWorld(): void;
  copyWorld(): void;
  /** Asks for a file. */
  openWorld(): void;
  openKept(id: string): void;
  removeKept(id: string): void;
  /** Only for worlds of the visitor. */
  renameWorld(title: string): void;

  /** The next piece of the spawn tool: a little further round, or tipped onto its next side. */
  turnPiece(tip: boolean): void;
  /** Makes the next piece like the one under the pointer. */
  copyPiece(): void;

  /** The pads and the button on the screen for scenes that take input, each axis -1..1: the left pad, the button, the right pad. */
  drive(x: number, y: number, action: boolean, rx?: number, ry?: number): void;
  /** Reloads the page or the device after a failure. */
  restart(): void;
}

/**
 * The view as it can be drawn. The solvers of a Lab figure run on the processor, so there are no solver colours, no tree to trace rays
 * through and no contacts to draw; the person's choices wait for the next ordinary scene.
 */
export function effectiveView(state: AppState): Readonly<ViewSettings> {
  const view = state.view.value;
  // Two worlds in one picture take turns with the buffers that rays would need from both at once.
  if (state.compare.value) return { ...view, lighting: 'raster' };
  if (!state.lab.value) return view;
  return { ...view, lighting: 'raster', overlayContacts: false, overlayBvh: false, colorMode: view.colorMode === 'solver-color' ? 'material' : view.colorMode };
}

export function createState(theme: ViewSettings['theme'] = 'night', results: ReadonlySignal<Results> = signal({})): AppState {
  const scene = signal<SceneDef | null>(null), sceneKeys = signal<readonly string[]>([]);
  return {
    status: signal<AppStatus>({ kind: 'starting' }),
    loading: signal<LoadingInfo | null>(null),
    ready: signal(false),
    notice: signal<Notice | null>(null),
    catalog: signal<readonly SceneDef[]>([]),
    scene,
    coming: signal<SceneDef | null>(null),
    options: signal<Readonly<Record<string, number>>>({}),
    shelf: signal<readonly ShelfCard[]>([]),
    sizedOption: signal<string | null>(null),
    params: signal<Readonly<SolverParams>>(DEFAULT_PARAMS),
    plateParams: signal<Readonly<SolverParams>>(DEFAULT_PARAMS),
    view: signal<Readonly<ViewSettings>>({ ...DEFAULT_VIEW, theme }),
    adaptive: signal(true),
    quality: signal<Readonly<Quality>>(FULL_QUALITY),
    legend: signal<ColorLegend | null>(null),
    tool: signal<ToolId>('grab'),
    toolOptions: signal<Readonly<ToolOptions>>(DEFAULT_TOOL_OPTIONS),
    used: signal<ReadonlySet<ToolId>>(new Set()),
    playing: signal(true),
    speed: signal<Speed>(1),
    sound: signal(false),
    past: signal<Readonly<{ behind: number; ahead: number }> | null>(null),
    slow: signal(false),
    recording: signal<number | null>(null),
    stats: signal<Readonly<SimStats>>(EMPTY_STATS),
    fps: signal(0),
    history: new StatsHistory(),
    rivalHistory: new StatsHistory(),
    pixelsPerMetre: signal(0),
    tag: signal<Readonly<{ x: number; y: number; text: string }> | null>(null),
    heading: signal<Readonly<{ yaw: number; pitch: number }>>({ yaw: 0, pitch: 0.3 }),
    strayed: signal(false),
    aim: signal<Readonly<{ x: number; y: number }> | null>(null),
    bench: signal<BenchReport | null>(null),
    compare: signal<Readonly<{ rival: Rival; names: readonly [SideName, SideName] }> | null>(null),
    divider: signal(0.5),
    readings: signal<Readings>(NO_READINGS),
    tour: signal<TourState | null>(null),
    exercise: signal<ExerciseState | null>(null),
    results,
    lab: signal<LabModel | null>(null),
    labAnchors: signal<readonly LabAnchor[]>([]),
    labVersion: signal(0),
    sceneKeys,
    controls: computed(() => controlsOf(sceneKeys.value, scene.value?.controls)),
    sticks: signal<Sticks>({ x: 0, y: 0, rx: 0, ry: 0, action: false }),
    device: signal<'keys' | PadFamily>('keys'),
    ui: {
      overlay: signal<Overlay | null>(null),
      browser: signal(false),
      inspector: signal<InspectorTab | null>(null),
      toolOptionsOpen: signal(false),
      instrumentsOpen: signal(false),
      captionOpen: signal(true),
      building: signal(false),
      helmOpen: signal(true),
      visible: signal(true),
    },
  };
}

/** The tools that the present scene offers. Null: all of them. A figure of the Lab can only be pulled on, and an exercise says what it is solved with. */
export const usableTools = (state: AppState): readonly ToolId[] | null => {
  const exercise = state.exercise.value;
  return exercise ? (Object.keys(exercise.info.tools) as ToolId[]).filter((id) => exercise.left[id] !== 0) : state.lab.value?.tools ?? null;
};

/** Parameters whose sliders have no effect, or are not allowed to have one. */
export const pinnedParams = (state: AppState): readonly (keyof SolverParams)[] => {
  const free = state.exercise.value?.info.params, all = Object.keys(DEFAULT_PARAMS) as (keyof SolverParams)[];
  return state.exercise.value ? all.filter((key) => !free?.includes(key)) : state.lab.value?.pinned ?? [];
};

/**
 * The part of the actions that is nothing but bookkeeping on the signals, for the app to spread into its own AppActions and
 * override where the engine has to hear about it.
 */
export function stateActions(state: AppState): Pick<AppActions, 'setTool' | 'setToolOptions' | 'setView' | 'togglePlay' | 'setSpeed' | 'moveDivider'> {
  return {
    setTool: (tool) => void (state.tool.value = tool),
    setToolOptions: (tool, patch) => {
      const all = state.toolOptions.value;
      state.toolOptions.value = { ...all, [tool]: { ...all[tool], ...patch } };
    },
    setView: (key, value) => void (state.view.value = { ...state.view.value, [key]: value }),
    togglePlay: () => void (state.playing.value = !state.playing.value),
    setSpeed: (speed) => void (state.speed.value = speed),
    moveDivider: (at) => void (state.divider.value = at === null ? 0.5 : clampDivider(at)),
  };
}

/** Shows a scene in the interface: caption, options and parameter marks change together, and the plots start again. */
export function presentScene(state: AppState, def: SceneDef, options: Readonly<Record<string, number>>, params: Readonly<SolverParams>, plate: Readonly<SolverParams>): void {
  batch(() => {
    state.scene.value = def;
    state.coming.value = null;
    state.options.value = options;
    state.params.value = params;
    state.plateParams.value = plate;
    state.stats.value = EMPTY_STATS;
    state.history.clear();
    state.rivalHistory.clear();
  });
}
