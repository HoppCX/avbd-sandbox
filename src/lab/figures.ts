// The paper's comparisons as data: what each variant builds, which solver runs it and what is measured.
//
// The paper gives no dimensions or masses for these scenes, so they are chosen here; only the counts and ratios it does
// state (two springs at 10,000:1, a chain of 50 bodies at 50,000:1, ten blocks, the parameter values of Fig. 15) are
// taken over. Scenes are built by functions so that every variant gets its own colour.
import { SceneBuilder } from '../scene/builder.ts';
import { floor } from '../scene/scenes/common.ts';
import type { Quat, SolverParams, Vec3 } from '../scene/types.ts';
import { row } from './framing.ts';
import type { FigureDef, VariantDef, VariantLook, VariantScene } from './types.ts';

const RED = '#dd4a2b';
const OCHRE = '#b08012';
const BLUE = '#3a7dc2';
const SKY = '#4aa3b8';
const GREEN = '#2b926d';
const OLIVE = '#7a8c2b';
const VIOLET = '#8c60b5';

/** Variants in a row along x, `spacing` apart. */
function inRow(spacing: number, variants: readonly Omit<VariantDef, 'offset'>[]): VariantDef[] {
  const offsets = row(variants.length, spacing);
  return variants.map((v, i) => ({ ...v, offset: offsets[i]! }));
}

/** Variants one behind the other, `spacing` apart, the last in front. */
const inDepth = (spacing: number, variants: readonly Omit<VariantDef, 'offset'>[]): VariantDef[] =>
  variants.map((v, i) => ({ ...v, offset: [0, 0, (i - (variants.length - 1) / 2) * spacing] }));

const surface = (b: SceneBuilder, color: Vec3, roughness = 0.45): number => b.material({ color, roughness, metalness: 0.25 });
const fixture = (b: SceneBuilder): number => b.material({ color: [0.2, 0.2, 0.22], roughness: 0.6 });

// ---------------------------------------------------------------------------------------------------------------- Fig. 2

export const FIG2 = {
  /** The soft spring at the top, N/m: the two 1 kg blocks hang on it with 2 cm of stretch. */
  soft: 1000,
  ratio: 10_000,
  /** Of a block in the paper's drawing: twice as long as wide. */
  half: [0.25, 0.5, 0.2] as Vec3,
  /** Angle from straight down at which the two blocks are released, radians. */
  angle: 0.5,
} as const;

/**
 * A fixed block with two more below its end, released at an angle so that they swing. As in the paper's drawing, both springs have no length at rest
 * and the blocks touch, so what can be seen of a spring is its error.
 */
function springTriple(look: VariantLook): VariantScene {
  const { soft, ratio, half, angle } = FIG2;
  const b = new SceneBuilder(), block = surface(b, look.color), length = 2 * half[1];
  const at = (s: number): Vec3 => [Math.sin(angle) * s, -Math.cos(angle) * s, 0];
  const rot: Quat = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
  // One family: they may turn about the points that join them, and pass each other.
  const top = b.box([half[1], half[0], half[2]], { at: [-half[1], 0, 0], motion: 'static', material: fixture(b), family: 1 });
  const middle = b.box(half, { at: at(half[1]), rot, mass: 1, material: block, family: 1 });
  const bottom = b.box(half, { at: at(length + half[1]), rot, mass: 1, material: block, family: 1 });
  const spring = { damping: 4, rest: 0, radius: 0.03 };
  const upper = b.spring(top, at(0), middle, at(0), { ...spring, stiffness: soft, material: surface(b, [0.85, 0.3, 0.2]) });
  b.spring(middle, at(length), bottom, at(length), { ...spring, stiffness: soft * ratio, material: surface(b, [0.15, 0.25, 0.45]) });
  return { scene: b.build(), marks: { upper } };
}

const figure2: FigureDef = {
  id: 'lab-fig2',
  figure: 'Fig. 2',
  title: 'Two springs, one stiff, one soft',
  caption: 'Three blocks on two springs whose stiffnesses differ 10,000 times. The soft upper one should hardly stretch, and with five iterations of AVBD it does not. VBD needs thirty substeps to come close.',
  hint: 'VBD walks the blocks toward equilibrium one at a time, and the stiff spring between them holds each back. The numbers are the longest stretch so far.',
  build: springTriple,
  variants: inRow(2.2, [
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: BLUE },
    { label: 'VBD, 100 iterations', short: 'VBD 100', method: 'vbd', params: { iterations: 100 }, color: SKY },
    { label: 'VBD, 5 substeps', short: 'VBD 5 sub', method: 'vbd', params: { iterations: 1, substeps: 5 }, color: GREEN },
    { label: 'VBD, 30 substeps', short: 'VBD 30 sub', method: 'vbd', params: { iterations: 1, substeps: 30 }, color: OLIVE },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: RED },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.6 },
  bounds: { min: [-1, -5.4, -0.2], max: [1, 0.25, 0.2] },
  plot: { metric: { kind: 'extension', of: 'upper' }, title: 'Stretch of the soft spring', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'extension', of: 'upper' }, stat: 'max', noun: 'stretch' },
  duration: 5,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 4

export const FIG4 = {
  /** With the two fixed ones, as drawn in the paper. */
  blocks: 10,
  half: [0.5, 0.25, 0.35] as Vec3,
  soft: 1000,
  ratio: 10_000,
  /** Between the ends of a soft spring, and what of it the spring is long when nothing pulls on it: the bridge hangs under tension. */
  gap: 2.3,
  rest: 1.6,
  /** From one bridge to the next below it. */
  spacing: 3.8,
} as const;

/**
 * Blocks strung between two fixed ones. Springs of no length hold them together in pairs, stretched soft ones join the pairs. The stiff springs
 * resist in every direction, which is what a solver that moves one block at a time trips over.
 */
function springBridge(look: VariantLook): VariantScene {
  const { blocks, half, soft, ratio, gap, rest } = FIG4;
  const b = new SceneBuilder();
  const block = surface(b, look.color), fixed = fixture(b), weak = surface(b, [0.85, 0.3, 0.2]), stiff = surface(b, [0.15, 0.25, 0.45]);
  const isSoft = (i: number): boolean => i % 2 === 1;
  const centres = [half[0] - (2 * half[0] * blocks + gap * (blocks / 2 - 1)) / 2];
  for (let i = 0; i + 1 < blocks; i++) centres.push(centres[i]! + 2 * half[0] + (isSoft(i) ? gap : 0));
  const ids = centres.map((x, i) => {
    const end = i === 0 || i === blocks - 1;
    // One family: the two of a pair touch, and may turn about the point that joins them.
    return b.box(half, { at: [x, 0, 0], mass: 1, motion: end ? 'static' : 'dynamic', material: end ? fixed : block, family: 1 });
  });
  for (let i = 0; i + 1 < blocks; i++) {
    b.spring(ids[i]!, [centres[i]! + half[0], 0, 0], ids[i + 1]!, [centres[i + 1]! - half[0], 0, 0], {
      stiffness: isSoft(i) ? soft : soft * ratio, rest: isSoft(i) ? rest : 0, damping: 100, radius: 0.05, material: isSoft(i) ? weak : stiff,
    });
  }
  return { scene: b.build(), marks: { middle: ids[blocks / 2]! } };
}

/** The bridges one below the other, each with the room it needs to sag. */
const bridges = (variants: readonly (Omit<VariantDef, 'offset' | 'bounds'> & { room: number })[]): VariantDef[] =>
  variants.map(({ room, ...v }, i) => ({ ...v, offset: [0, -i * FIG4.spacing, 0], bounds: { min: [-9.7, -room, -0.35], max: [9.7, 0.25, 0.35] } }));

const figure4: FigureDef = {
  id: 'lab-fig4',
  figure: 'Fig. 4',
  title: 'A bridge of stiff and soft springs',
  caption: 'Eight blocks strung between two fixed ones, on springs alternating 10,000:1. The bridge should hang almost level: with AVBD it does after 5 iterations, with VBD not after 100.',
  hint: 'The reference is AVBD with 300 iterations per step, which agrees with 10,000 of VBD. The numbers are the deepest sag so far.',
  build: springBridge,
  variants: bridges([
    { label: 'Reference', short: 'Reference', method: 'avbd', params: { iterations: 300 }, color: VIOLET, ours: false, room: 1 },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: RED, room: 1 },
    { label: 'AVBD, 1 iteration', short: 'AVBD 1', method: 'avbd', params: { iterations: 1 }, color: OCHRE, room: 1 },
    { label: 'VBD, 100 iterations', short: 'VBD 100', method: 'vbd', params: { iterations: 100 }, color: BLUE, room: 2.3 },
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: SKY, room: 12 },
  ]),
  camera: { yaw: 0, pitch: 0.04, fov: 0.6 },
  captions: 'beside',
  plot: { metric: { kind: 'drop', of: 'middle' }, title: 'Height of the middle block', yLabel: 'metres from the start', yScale: 'linear', yFactor: -1 },
  quote: { metric: { kind: 'drop', of: 'middle' }, stat: 'max', noun: 'sag' },
  duration: 6,
  end: 'loop',
};

// ------------------------------------------------------------------------------------------------- Figs. 7, 8 and 15

/**
 * A chain 100 m long. The size matters: each joint of XPBD gives way by (M / m) g h^2, about a third of a metre at 50,000:1 and 20 substeps, however long the
 * links are. That is 17% of these links and what the paper's drawing shows. Between links of 10 cm the gaps would be three times as long as the links (docs/FIDELITY.md).
 */
export const PENDULUM = {
  links: 50,
  linkLength: 2,
  linkMass: 4,
  linkRadius: 0.42,
  /** 50,000 times a link. */
  ballMass: 200_000,
  ballRadius: 9,
  /** As in the paper's drawing, the hanging ball clears the floor by nearly half the length of the chain. */
  pivot: 164,
  /** N/m. Twenty times more and VBD's chain would hardly stretch, two hundred times more and the swinging ball would stick in the air. */
  vbdStiffness: 2e7,
} as const;

/** A chain of ball-jointed links from a fixed point to a heavy ball, at `angle` (radians) from hanging straight down. */
function pendulumScene(look: VariantLook, angle: number, pivot: number): VariantScene {
  const { links, linkLength, linkMass, linkRadius, ballMass, ballRadius } = PENDULUM;
  const b = new SceneBuilder();
  floor(b);
  const material = surface(b, look.color, 0.35);
  const along: Vec3 = [Math.sin(angle), -Math.cos(angle), 0];
  const at = (s: number): Vec3 => [along[0] * s, pivot + along[1] * s, 0];
  const points = Array.from({ length: links + 1 }, (_, i) => at(i * linkLength));
  const ball = b.sphere(ballRadius, { at: at(links * linkLength + ballRadius), mass: ballMass, material });
  const anchor = b.anchorBody();
  b.visual(anchor, { type: 'box', half: [4.4, 1, 2] }, { pos: [0, pivot + 1.2, 0], material: fixture(b) });
  b.chain(points, { radius: linkRadius, linkMass, material, from: anchor, to: ball, family: 1 });
  return { scene: b.build(), marks: { ball, chain: Array.from({ length: links + 1 }, (_, i) => i) } };
}

const hanging = (look: VariantLook): VariantScene => pendulumScene(look, 0, PENDULUM.pivot);
/** The paper's drawing of this one has no floor. Here it lies out of reach. */
const SWING_PIVOT = 200;
const swinging = (look: VariantLook): VariantScene => pendulumScene(look, Math.PI / 4, SWING_PIVOT);

const figure7: FigureDef = {
  id: 'lab-fig7',
  figure: 'Fig. 7',
  title: 'A heavy pendulum, seven ways',
  caption: 'Fifty light links hold a ball 50,000 times heavier than one of them. Only AVBD, on the left, keeps the length of the chain. Pull a ball, and all seven are pulled.',
  hint: 'XPBD starts every substep without tension, so its chain gives way like rubber. Sequential impulse remembers the tension but builds it up too slowly. VBD\'s joints are springs, here of 20 MN/m: stiffer ones stretch less, until the ball can no longer swing.',
  params: { vbdStiffness: PENDULUM.vbdStiffness },
  build: hanging,
  variants: inRow(27, [
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: OCHRE },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: SKY },
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'XPBD, 50 iterations', short: 'XPBD 50 it', method: 'xpbd', params: { iterations: 50 }, color: OLIVE },
    { label: 'Seq. impulse, 50 iterations', short: 'SI 50', method: 'si', params: { iterations: 50 }, color: VIOLET },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
  bounds: { min: [-10, 0, -10], max: [10, 167, 10] },
  plot: { metric: { kind: 'stretch', of: 'chain' }, title: 'Stretch of the chain', yLabel: 'per cent', yScale: 'linear' },
  quote: { metric: { kind: 'stretch', of: 'chain' }, stat: 'max', noun: 'stretch' },
  duration: 9,
  end: 'loop',
};

const figure8: FigureDef = {
  id: 'lab-fig8',
  figure: 'Fig. 8',
  title: 'Constraint error of a swinging pendulum',
  caption: 'The same pendulum let go at 45 degrees. On average its joints come apart by a millimetre with AVBD, by twenty centimetres with VBD and by two metres with XPBD.',
  hint: 'In the paper the errors of VBD and XPBD are alike. That depends on the stiffness chosen for VBD, here 20 MN/m, and on the length of the links, here two metres.',
  params: { vbdStiffness: PENDULUM.vbdStiffness },
  build: swinging,
  // One behind the other, as in the paper, which also shows how they fall out of step. Variants do not touch each other.
  variants: inDepth(20, [
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
  bounds: { min: [-105, 0, -10], max: [105, 203, 10] },
  captions: 'row',
  plot: { metric: { kind: 'constraint', stat: 'mean' }, title: 'Mean joint error', yLabel: 'millimetres', yScale: 'log', yFactor: 1000 },
  quote: { metric: { kind: 'constraint', stat: 'mean' }, stat: 'max', noun: 'joint error' },
  duration: 12,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 9

export const FIG9 = {
  links: 50,
  linkLength: 0.08,
  linkMass: 0.5,
  /** 1,000 times a link. */
  ballMass: 500,
  ballRadius: 0.32,
  bar: { height: 6, radius: 0.16 },
  chainRadius: 0.022,
  /** Angle from straight down at which each side of the chain leaves the bar, radians. */
  splay: 0.7,
} as const;

/** Two heavy balls joined by a chain that is draped over a fixed bar, its ends held out, and let go. */
function chainOverBar(look: VariantLook): VariantScene {
  const { links, linkLength, linkMass, ballMass, ballRadius, bar, chainRadius, splay } = FIG9;
  const b = new SceneBuilder();
  floor(b);
  const material = surface(b, look.color, 0.35);
  // The bar runs along x; the chain lies across it in the y-z plane.
  b.capsule(bar.radius, 0.6, { at: [0, bar.height, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], motion: 'static', material: fixture(b), friction: 0.3 });
  const wrap = bar.radius + chainRadius;
  const arc = (Math.PI - 2 * splay) * wrap;
  const side = (links * linkLength - arc) / 2;
  /** The point at arc length s: a straight end, the wrap over the bar, the other straight end. */
  const path = (s: number): Vec3 => {
    const over = Math.min(arc, Math.max(0, s - side));
    const angle = splay + over / wrap;
    const hang = s < side ? side - s : Math.max(0, s - side - arc);
    const outward = Math.sign(s - side - arc / 2);
    return [0, bar.height + wrap * Math.sin(angle) - hang * Math.cos(splay), -wrap * Math.cos(angle) + outward * hang * Math.sin(splay)];
  };
  const points = Array.from({ length: links + 1 }, (_, i) => path(i * linkLength));
  const balls = [-1, 1].map((outward) => {
    const end = points[outward < 0 ? 0 : links]!;
    const at: Vec3 = [0, end[1] - ballRadius * Math.cos(splay), end[2] + outward * ballRadius * Math.sin(splay)];
    return b.sphere(ballRadius, { at, mass: ballMass, material });
  });
  const chain = b.chain(points, { radius: chainRadius, linkMass, material, to: balls[1]!, family: 1, friction: 0.3 });
  b.ball(balls[0]!, chain[0]!, points[0]!);
  // Joint `links` is the one added last, at the first ball: listed first, the joints are in order along the chain.
  return { scene: b.build(), marks: { balls, chain: [links, ...Array.from({ length: links }, (_, i) => i)] } };
}

const figure9: FigureDef = {
  id: 'lab-fig9',
  figure: 'Fig. 9',
  title: 'Heavy balls on a chain',
  caption: 'Two balls, each 1,000 times as heavy as a link, hang from a chain over a bar. AVBD and VBD carry them. With sequential impulse and XPBD the chain is pulled through the bar within two seconds.',
  build: chainOverBar,
  variants: inRow(1.9, [
    { label: 'Seq. impulse, 20 iterations', short: 'SI 20', method: 'si', params: { iterations: 20 }, color: VIOLET },
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: OCHRE },
  ]),
  camera: { yaw: 0.7, pitch: 0.12, fov: 0.55 },
  bounds: { min: [-0.7, 0, -1.3], max: [0.7, 6.3, 1.3] },
  plot: { metric: { kind: 'position', of: 'balls', axis: 'y' }, title: 'Height of the lower ball', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'stretch', of: 'chain' }, stat: 'max', noun: 'stretch' },
  duration: 6,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 10

export const FIG10 = { boxes: 7, smallest: 0.06, growth: 1.7, density: 500 } as const;

function growingStack(look: VariantLook): VariantScene {
  const { boxes, smallest, growth, density } = FIG10;
  const b = new SceneBuilder();
  floor(b);
  const material = surface(b, look.color, 0.6);
  const ids: number[] = [];
  let y = 0;
  for (let i = 0; i < boxes; i++) {
    const half = smallest * growth ** i;
    y += half;
    ids.push(b.box([half, half, half], { at: [0, y + 0.0005 * (i + 1), 0], density, material, friction: 0.7 }));
    y += half;
  }
  return { scene: b.build(), marks: { top: ids[boxes - 1]!, bottom: ids[0]! } };
}

const figure10: FigureDef = {
  id: 'lab-fig10',
  figure: 'Fig. 10',
  title: 'A stack that grows upward',
  caption: 'Each box is 1.7 times the size of the one below, so the smallest carries thousands of times its own weight. Sequential impulse crushes it, and the stack comes down. With AVBD it stands.',
  build: growingStack,
  variants: inRow(4.6, [
    { label: 'Seq. impulse, 20 iterations', short: 'SI 20', method: 'si', params: { iterations: 20 }, color: VIOLET },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
  ]),
  camera: { yaw: 0.3, pitch: 0.08, fov: 0.55 },
  plot: { metric: { kind: 'position', of: 'top', axis: 'y' }, title: 'Height of the top box', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'penetration' }, stat: 'max', noun: 'penetration' },
  duration: 5,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 11

export const FIG11 = { speed: 5, coefficients: [0.15, 0.22, 0.3, 0.38, 0.47, 0.57, 0.68, 0.8] } as const;

/** Equal blocks launched together along -z with different friction coefficients. */
function slidingRow(look: VariantLook): VariantScene {
  const { speed, coefficients } = FIG11;
  const b = new SceneBuilder();
  // Pairs combine by geometric mean and this floor has coefficient 1, so a block's own is the square of the pair's.
  floor(b, [0.77, 0.78, 0.82], 1);
  const material = surface(b, look.color, 0.5);
  const ids = coefficients.map((mu, i) =>
    b.box([0.3, 0.2, 0.3], { at: [(i - (coefficients.length - 1) / 2) * 0.72, 0.2, 4.5], vel: [0, 0, -speed], friction: mu * mu, material }),
  );
  return { scene: b.build(), marks: { blocks: ids, slickest: ids[0]! } };
}

const figure11: FigureDef = {
  id: 'lab-fig11',
  figure: 'Fig. 11',
  title: 'Friction, side by side',
  caption: 'Blocks leave a line at 5 m/s with friction from 0.15 to 0.8. Here the methods agree: both stop each block in the same place.',
  build: slidingRow,
  variants: inRow(6.6, [
    { label: 'Seq. impulse, 4 iterations', short: 'SI 4', method: 'si', params: { iterations: 4 }, color: VIOLET },
    { label: 'AVBD, 4 iterations', short: 'AVBD 4', method: 'avbd', params: { iterations: 4 }, color: RED },
  ]),
  camera: { yaw: 0.6, pitch: 0.55, fov: 0.6 },
  bounds: { min: [-2.9, 0, -4.2], max: [2.9, 0.4, 4.8] },
  plot: { metric: { kind: 'travel', of: 'slickest' }, title: 'Distance of the slickest block', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'travel', of: 'blocks' }, stat: 'now', noun: 'mean distance' },
  duration: 4,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 15

/** Table 2 of the paper, with its 20 iterations. It does not give k_start and finds that it makes no visible difference, which holds here too. */
export const PAPER_PARAMS = { alpha: 0.95, contactAlpha: 0.95, beta: 10, gamma: 0.99, iterations: 20, kStart: 0.1 } as const;
/** N/m. The paper's beta means something only together with the masses of its chain, which it does not state. With this unit the curves have its proportions. */
const PAPER_UNIT = 5e5;

interface Sweep {
  key: 'alpha' | 'beta' | 'gamma' | 'iterations';
  symbol: string;
  values: readonly number[];
  caption: string;
  /** Metres above the start. */
  yRange: readonly [number, number];
  /** What has to stay in view, metres above the floor. */
  top?: number;
  params?: Partial<SolverParams>;
}

/** The hanging pendulum of Fig. 7 with one parameter at four values. As in the paper, the plot shows how far the ball strays from its start. */
function sweep({ key, symbol, values, caption, yRange, top = 167, params: extra }: Sweep): FigureDef {
  const colors = [BLUE, GREEN, OCHRE, RED];
  const params: Partial<SolverParams> = { ...PAPER_PARAMS, ...extra };
  delete params[key];
  return {
    id: `lab-fig15-${key}`,
    figure: 'Fig. 15',
    title: `Parameter test: ${symbol}`,
    caption,
    hint: 'These four figures count stiffness as the paper does, in one unit for the whole scene. All others give each joint a start that suits its load, which hides most of what is seen here.',
    params,
    stiffnessUnit: PAPER_UNIT,
    build: hanging,
    variants: inRow(
      28,
      values.map((value, i) => ({ label: `${symbol} = ${value}`, short: `${symbol} ${value}`, method: 'avbd', params: { [key]: value }, color: colors[i]!, ours: false })),
    ),
    camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
    bounds: { min: [-10, 0, -10], max: [10, top, 10] },
    plot: { metric: { kind: 'drop', of: 'ball' }, title: 'Height of the ball', yLabel: 'metres from the start', yScale: 'linear', yFactor: -1, yRange },
    quote: { metric: { kind: 'drop', of: 'ball' }, stat: 'max', noun: 'drop' },
    duration: 10,
    end: 'loop',
  };
}

export const FIGURES: readonly FigureDef[] = [
  figure2,
  figure4,
  figure7,
  figure8,
  figure9,
  figure10,
  figure11,
  sweep({
    key: 'beta', symbol: 'β', values: [1, 10, 100, 1000], yRange: [-10, 5],
    caption: 'How fast the penalty stiffness grows while a joint is open. With β = 1 the ball drops by eight metres before the chain, 100 m long, takes its weight. With 100 it drops by one.',
  }),
  sweep({
    key: 'alpha', symbol: 'α', values: [0, 0.75, 0.95, 1], yRange: [-60, 140], top: 195,
    // With α = 0 the errors, and with them the stiffness, grow without end. Without this bound the ball would jump to and fro from one tick to the next.
    params: { kMax: 5e6 },
    caption: 'How much of the old error each step leaves alone. At 0 all of it is corrected at once, which makes the ball leap up and down. At 1 none is, so the errors add up and the ball slowly sinks.',
  }),
  sweep({
    key: 'gamma', symbol: 'γ', values: [0, 0.25, 0.75, 0.99], yRange: [-50, 5],
    caption: 'How much tension and stiffness each step inherits from the last. At 0 it starts from nothing every time, and the ball sinks to the floor.',
  }),
  sweep({
    key: 'iterations', symbol: 'iterations', values: [2, 5, 10, 20], yRange: [-25, 15],
    caption: 'Solver iterations per step. With 2 the ball drops by more than twenty metres and bobs up and down on the chain, with 20 it gives way by less than three.',
  }),
];
