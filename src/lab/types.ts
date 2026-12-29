// The Lab: figures of the paper with several solvers running the same scene next to each other.
//
// A figure is plain data plus scene builders. Everything else here is derived from it: the runtime builds each variant's
// scene, gives it to a solver chosen by `method`, measures the same quantity in all of them, and draws the result.
import type { RowInfo } from '../cpu/world.ts';
import type { Bodies } from '../cpu/bodies.ts';
import type { CameraDesc, SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';

// ------------------------------------------------------------------------------------------------------------------- figures

/** 'si' is sequential impulse. */
export type LabMethod = 'avbd' | 'vbd' | 'xpbd' | 'si';

/** What a scene builder may use to make its variant recognisable. */
export interface VariantLook {
  /** The variant's colour in the convention of MaterialDesc (sRGB, 0..1). Give it to the bodies the figure is about. */
  color: Vec3;
}

export interface VariantScene {
  /** In the variant's own coordinates; the runtime adds VariantDef.offset. A script (SceneDesc.update) may only set velocities. */
  scene: SceneDesc;
  /**
   * Names for the things that metrics refer to. A mark is a list of indices into this scene: bodies for `position`, `travel` and
   * `drop`, joints for `stretch`, a spring for `extension`. A single number stands for a list of one.
   */
  marks?: Readonly<Record<string, number | readonly number[]>>;
}

export interface VariantDef {
  /** As in the paper's sub-captions: "AVBD, 20 iterations". The interface adds "(a)", "(b)" in order. */
  label: string;
  /** For small screens, plot keys and quoted numbers: "AVBD 20". */
  short: string;
  method: LabMethod;
  /** On top of DEFAULT_PARAMS and FigureDef.params. The keys given here define the variant, so the sliders leave them alone. */
  params: Partial<Omit<SolverParams, 'method'>>;
  /** CSS colour (#rrggbb) of the bodies, the sub-caption and the curve. SERIES_COLORS in src/ui/palette.ts is a tested set. */
  color: string;
  /** Where the variant stands in the shared world. `row` in src/lab/framing.ts spaces a line of them evenly. */
  offset: Vec3;
  /** Set in bold, as the paper does for its own method. Default: method is 'avbd'. */
  ours?: boolean;
  /** Builds this variant's scene. Default: FigureDef.build. */
  build?(look: VariantLook): VariantScene;
  /** Default: FigureDef.bounds. */
  bounds?: { min: Vec3; max: Vec3 };
}

/**
 * A number followed over time, computed from the poses alone wherever possible, so that every solver is judged by the same ruler.
 * Lengths are in metres. `of` names an entry of VariantScene.marks.
 */
export type MetricDef =
  /** Distance between the anchors of joints, and length error of ropes and rods, over all of them. */
  | { kind: 'constraint'; stat: 'max' | 'mean' | 'sum' }
  /** Length that a chain of joints has gained, in percent of its rest length. The mark lists the joints from one end to the other. */
  | { kind: 'stretch'; of: string }
  /** Deepest contact penetration in the latest step. */
  | { kind: 'penetration' }
  /** Coordinate of a body in the variant's own frame. With several bodies: the smallest. */
  | { kind: 'position'; of: string; axis: 'x' | 'y' | 'z' }
  /** How far a body is below where it started. Negative when it is above. */
  | { kind: 'drop'; of: string }
  /** Horizontal distance from where the body started. With several bodies: the mean. */
  | { kind: 'travel'; of: string }
  /** How much longer a spring is than at rest. */
  | { kind: 'extension'; of: string };

export interface FigurePlot {
  metric: MetricDef;
  title: string;
  yLabel: string;
  yScale: 'linear' | 'log';
  /** From the metric to the unit of the plot: 1000 for millimetres, -1000 for a drop that is to point down. Default: 1. */
  yFactor?: number;
  /** Fixed y axis, in the unit of the plot. For figures in which one variant blows up and would press the other curves flat. Default: follows the data. */
  yRange?: readonly [number, number];
}

/** The number quoted per variant, under its sub-caption ("212 % stretch") and in a sentence ("Stretch: AVBD 20 at 0.4 %, VBD 5 at 212 %"). */
export interface FigureQuote {
  metric: MetricDef;
  /** Largest value so far, or the present one. */
  stat: 'max' | 'now';
  /** What the numbers are: "stretch". */
  noun: string;
}

export interface FigureDef {
  /** Unique among the figures and the ordinary scenes. */
  id: string;
  /** "Fig. 7" */
  figure: string;
  title: string;
  /** One or two plain sentences on what to look at. */
  caption: string;
  hint?: string;
  variants: readonly VariantDef[];
  /**
   * Shared by the variants. One default is not the paper's: contactAlpha is 0.99, while Table 2 has one alpha of 0.95 for everything. A
   * figure that claims the paper's settings gives them here, and its caption states the values it really uses.
   */
  params?: Partial<Omit<SolverParams, 'method'>>;
  /** CpuWorldOptions.stiffnessUnit, N/m, for the block descent variants: kStart and beta count in it, as in the paper. Default: a unit per row. */
  stiffnessUnit?: number;
  /** Scene of every variant that does not bring its own. */
  build?(look: VariantLook): VariantScene;
  /** Direction and field of view are used as they are; target and distance are fitted to the variants and the free part of the window. */
  camera: Pick<CameraDesc, 'yaw' | 'pitch' | 'fov'>;
  /**
   * The box, in a variant's own coordinates, that the camera keeps in view: give it when the motion leaves the initial scene.
   * Default: everything but the ground, where it starts.
   */
  bounds?: { min: Vec3; max: Vec3 };
  /**
   * Where the sub-captions go. 'under' each variant; 'beside', at the left of variants on top of each other; or in a 'row' under the whole
   * figure, for variants that share one place. Default: 'under'.
   */
  captions?: 'under' | 'beside' | 'row';
  plot: FigurePlot | null;
  quote?: FigureQuote;
  /** Seconds of simulated time. Also the length of the plot's time axis. */
  duration: number;
  /**
   * What happens then. 'loop' starts again after a short pause, 'hold' stops, 'continue' keeps going while the plot scrolls.
   * Once the person has pulled on something, a figure continues until it is reset.
   */
  end: 'loop' | 'hold' | 'continue';
}

// ------------------------------------------------------------------------------------------------------------------- solvers

/**
 * What the Lab needs from a CPU solver. CpuWorld fits as it is. The runtime reads poses and velocities from `bodies`, and may
 * change velocities there between steps, which is how the mouse acts on every solver in the same way.
 */
export interface LabSolver {
  readonly bodies: Bodies;
  /** One tick of params.dt. */
  step(): void;
  setParams(patch: Partial<SolverParams>): void;
  isJointBroken(joint: number): boolean;
  isSpringBroken(spring: number): boolean;
  /** Deepest contact penetration of the latest step, metres. */
  maxPenetration(): number;
  /**
   * Visits every constraint row of the latest step: error (metres or radians) and `lambda`, the force in N or N m. Impulse and
   * position-based solvers divide by h or h^2 to get there, and set k to 0.
   */
  visitRows(visit: (row: Readonly<RowInfo>) => void): void;
}

/** Receives complete parameters. The scene is used again after a reset, so the solver must not change it. */
export type SolverFactory = (scene: SceneDesc, params: SolverParams, method: LabMethod, stiffnessUnit?: number) => LabSolver;
