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

const surface = (b: SceneBuilder, color: Vec3, roughness = 0.45): number => b.material({ color, roughness, metalness: 0.25 });
const fixture = (b: SceneBuilder): number => b.material({ color: [0.2, 0.2, 0.22], roughness: 0.6 });

// ---------------------------------------------------------------------------------------------------------------- Fig. 2

export const FIG2 = {
  /** The soft spring at the top, N/m: the two 1 kg blocks hang on it with 2 cm of stretch. */
  soft: 1000,
  ratio: 10_000,
  half: 0.25,
  gap: 0.5,
  height: 3.6,
  /** Angle from straight down at which the two blocks are released, radians. */
  angle: 0.5,
} as const;

/** A body without shape or mass, which only marks a point for a metric. */
const marker = (b: SceneBuilder, at: Vec3): number => b.compound([], { at, motion: 'static' });

/** A fixed block with two more on springs below its right end, released at an angle so that they swing. */
function springTriple(look: VariantLook): VariantScene {
  const { soft, ratio, half, gap, height, angle } = FIG2;
  const b = new SceneBuilder();
  const block = surface(b, look.color);
  const size: Vec3 = [half, half, half * 0.7];
  const top = b.box(size, { at: [0, height, 0], motion: 'static', material: fixture(b) });
  const anchor: Vec3 = [half, height - half, 0];
  const at = (s: number): Vec3 => [anchor[0] + Math.sin(angle) * s, anchor[1] - Math.cos(angle) * s, 0];
  const rot: Quat = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
  const link = 0.1;
  const middle = b.box(size, { at: at(gap + half), rot, mass: 1, material: block });
  const bottom = b.box(size, { at: at(gap + 3 * half + link), rot, mass: 1, material: block });
  b.spring(top, anchor, middle, at(gap), { stiffness: soft, damping: 4, radius: 0.022, material: surface(b, [0.85, 0.3, 0.2]) });
  b.spring(middle, at(gap + 2 * half), bottom, at(gap + 2 * half + link), {
    stiffness: soft * ratio,
    damping: 4,
    radius: 0.022,
    material: surface(b, [0.15, 0.25, 0.45]),
  });
  return { scene: b.build(), marks: { reach: [marker(b, anchor), middle] } };
}

const figure2: FigureDef = {
  id: 'lab-fig2',
  figure: 'Fig. 2',
  title: 'Two springs, one stiff, one soft',
  caption: 'Three blocks on two springs whose stiffnesses differ 10,000 times. The soft upper spring should barely stretch.',
  hint: 'VBD walks the blocks toward equilibrium one at a time, and the stiff spring between them holds each back.',
  build: springTriple,
  variants: inRow(3, [
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: BLUE },
    { label: 'VBD, 100 iterations', short: 'VBD 100', method: 'vbd', params: { iterations: 100 }, color: SKY },
    { label: 'VBD, 5 substeps', short: 'VBD 5 sub', method: 'vbd', params: { iterations: 1, substeps: 5 }, color: GREEN },
    { label: 'VBD, 30 substeps', short: 'VBD 30 sub', method: 'vbd', params: { iterations: 1, substeps: 30 }, color: OLIVE },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: RED },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.6 },
  bounds: { min: [-1.2, 0.8, -0.3], max: [1.5, 3.9, 0.3] },
  plot: { metric: { kind: 'separation', of: 'reach' }, title: 'Reach of the soft spring', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'separation', of: 'reach' }, stat: 'max', noun: 'longest reach' },
  duration: 5,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 4

export const FIG4 = { blocks: 10, soft: 2000, ratio: 10_000, height: 3 } as const;

/** Ten blocks in five stiffly joined pairs, strung between two fixed blocks on soft springs. */
function springBridge(look: VariantLook): VariantScene {
  const { blocks, soft, ratio, height } = FIG4;
  const b = new SceneBuilder();
  const block = surface(b, look.color);
  const weak = surface(b, [0.85, 0.3, 0.2]);
  const stiff = surface(b, [0.15, 0.25, 0.45]);
  const half: Vec3 = [0.18, 0.1, 0.14];
  // A long gap for every soft spring, a short one inside a pair.
  const gaps = Array.from({ length: blocks + 1 }, (_, i) => (i % 2 === 0 ? 0.36 : 0.08));
  const length = gaps.reduce((sum, g) => sum + g, 0) + (blocks + 2) * 2 * half[0];
  const centres: number[] = [];
  let left = -length / 2;
  for (let i = 0; i < blocks + 2; i++) {
    centres.push(left + half[0]);
    left += 2 * half[0] + (gaps[i] ?? 0);
  }
  const fixed = fixture(b);
  const ids = centres.map((x, i) => {
    const anchored = i === 0 || i === blocks + 1;
    return b.box(half, { at: [x, height, 0], mass: 1, motion: anchored ? 'static' : 'dynamic', material: anchored ? fixed : block });
  });
  for (let i = 0; i <= blocks; i++) {
    b.spring(ids[i]!, [centres[i]! + half[0], height, 0], ids[i + 1]!, [centres[i + 1]! - half[0], height, 0], {
      stiffness: i % 2 === 0 ? soft : soft * ratio,
      damping: 4,
      radius: 0.016,
      material: i % 2 === 0 ? weak : stiff,
    });
  }
  const middle = blocks / 2;
  return { scene: b.build(), marks: { sag: [marker(b, [centres[middle]!, height, 0]), ids[middle]!] } };
}

const figure4: FigureDef = {
  id: 'lab-fig4',
  figure: 'Fig. 4',
  title: 'A bridge of stiff and soft springs',
  caption: 'Ten blocks between two fixed ones, on springs alternating 10,000:1. The reference shows how far they should sag.',
  hint: 'The reference is VBD with 1,000 iterations per step: the same forces, solved until they stop changing.',
  build: springBridge,
  variants: inRow(9, [
    { label: 'Reference, VBD 1000 iterations', short: 'Reference', method: 'vbd', params: { iterations: 1000 }, color: VIOLET },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: RED },
    { label: 'AVBD, 1 iteration', short: 'AVBD 1', method: 'avbd', params: { iterations: 1 }, color: OCHRE },
    { label: 'VBD, 100 iterations', short: 'VBD 100', method: 'vbd', params: { iterations: 100 }, color: BLUE },
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: SKY },
  ]),
  camera: { yaw: 0, pitch: 0.04, fov: 0.6 },
  bounds: { min: [-4.2, 0.6, -0.3], max: [4.2, 3.2, 0.3] },
  plot: { metric: { kind: 'separation', of: 'sag' }, title: 'Drop of the middle of the bridge', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'separation', of: 'sag' }, stat: 'max', noun: 'deepest sag' },
  duration: 5,
  end: 'loop',
};

// ------------------------------------------------------------------------------------------------- Figs. 7, 8 and 15

export const PENDULUM = {
  links: 50,
  linkLength: 0.1,
  linkMass: 0.01,
  /** 50,000 times a link. */
  ballMass: 500,
  ballRadius: 0.4,
  /** The hanging ball clears the floor by 1.6 m, a third of the chain. */
  pivot: 7.4,
} as const;

/** A chain of ball-jointed links from a fixed point to a heavy ball, at `angle` (radians) from hanging straight down. */
function pendulumScene(look: VariantLook, angle: number): VariantScene {
  const { links, linkLength, linkMass, ballMass, ballRadius, pivot } = PENDULUM;
  const b = new SceneBuilder();
  floor(b);
  const material = surface(b, look.color, 0.35);
  const along: Vec3 = [Math.sin(angle), -Math.cos(angle), 0];
  const at = (s: number): Vec3 => [along[0] * s, pivot + along[1] * s, 0];
  const points = Array.from({ length: links + 1 }, (_, i) => at(i * linkLength));
  const ball = b.sphere(ballRadius, { at: at(links * linkLength + ballRadius), mass: ballMass, material });
  const anchor = b.anchorBody();
  b.visual(anchor, { type: 'box', half: [0.22, 0.05, 0.1] }, { pos: [0, pivot + 0.06, 0], material: fixture(b) });
  b.chain(points, { radius: 0.022, linkMass, material, from: anchor, to: ball, family: 1 });
  return { scene: b.build(), marks: { ball, chain: Array.from({ length: links + 1 }, (_, i) => i) } };
}

const hanging = (look: VariantLook): VariantScene => pendulumScene(look, 0);
const swinging = (look: VariantLook): VariantScene => pendulumScene(look, Math.PI / 4);

const figure7: FigureDef = {
  id: 'lab-fig7',
  figure: 'Fig. 7',
  title: 'A heavy pendulum, seven ways',
  caption: 'Fifty light links hold a ball 50,000 times heavier than one of them. Only hard constraints keep the chain its length.',
  hint: 'XPBD and sequential impulse start every step without the chain\'s tension and let the ball fall to the floor. The paper\'s XPBD with substeps holds better than this one.',
  // A stiffer first guess than usual (the default is 1), so that 5 iterations catch the load within a few frames.
  params: { kStart: 10 },
  build: hanging,
  variants: inRow(1.25, [
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: OCHRE },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'VBD, 5 iterations', short: 'VBD 5', method: 'vbd', params: { iterations: 5 }, color: SKY },
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'XPBD, 50 iterations', short: 'XPBD 50 it', method: 'xpbd', params: { iterations: 50 }, color: OLIVE },
    { label: 'Sequential impulse, 50 iterations', short: 'SI 50', method: 'si', params: { iterations: 50 }, color: VIOLET },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
  bounds: { min: [-0.5, 0, -0.5], max: [0.5, 7.6, 0.5] },
  plot: { metric: { kind: 'stretch', of: 'chain' }, title: 'Stretch of the chain', yLabel: 'per cent', yScale: 'log' },
  quote: { metric: { kind: 'stretch', of: 'chain' }, stat: 'max', noun: 'stretch' },
  duration: 5,
  end: 'loop',
};

const figure8: FigureDef = {
  id: 'lab-fig8',
  figure: 'Fig. 8',
  title: 'Constraint error of a swinging pendulum',
  caption: 'The same chain released at 45 degrees. The curve is the mean distance between the two sides of each joint.',
  build: swinging,
  variants: inRow(8.5, [
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
  ]),
  camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
  bounds: { min: [-4.2, 0, -0.5], max: [4.2, 7.6, 0.5] },
  plot: { metric: { kind: 'constraint', stat: 'mean' }, title: 'Mean joint error', yLabel: 'metres', yScale: 'log' },
  quote: { metric: { kind: 'constraint', stat: 'mean' }, stat: 'max', noun: 'joint error' },
  duration: 6,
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
  b.capsule(bar.radius, 0.9, { at: [0, bar.height, 0], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], motion: 'static', material: fixture(b), friction: 0.3 });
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
  return { scene: b.build(), marks: { ball: balls[0]!, chain: [links, ...Array.from({ length: links }, (_, i) => i)] } };
}

const figure9: FigureDef = {
  id: 'lab-fig9',
  figure: 'Fig. 9',
  title: 'Heavy balls on a chain',
  caption: 'Two balls, each 1,000 times as heavy as a link, hang from a chain over a bar. The chain has to carry them both.',
  build: chainOverBar,
  variants: inRow(2.8, [
    { label: 'Sequential impulse, 20 iterations', short: 'SI 20', method: 'si', params: { iterations: 20 }, color: VIOLET },
    { label: 'XPBD, 20 substeps', short: 'XPBD 20 sub', method: 'xpbd', params: { substeps: 20, iterations: 1 }, color: GREEN },
    { label: 'VBD, 20 iterations', short: 'VBD 20', method: 'vbd', params: { iterations: 20 }, color: BLUE },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
    { label: 'AVBD, 5 iterations', short: 'AVBD 5', method: 'avbd', params: { iterations: 5 }, color: OCHRE },
  ]),
  camera: { yaw: 0.7, pitch: 0.12, fov: 0.55 },
  bounds: { min: [-0.9, 0, -2], max: [0.9, 6.4, 2] },
  plot: { metric: { kind: 'stretch', of: 'chain' }, title: 'Stretch of the chain', yLabel: 'per cent', yScale: 'log' },
  quote: { metric: { kind: 'position', of: 'ball', axis: 'y' }, stat: 'now', noun: 'ball height' },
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
  caption: 'Each box is 1.7 times the size of the one below, so the smallest carries thousands of times its own weight.',
  build: growingStack,
  variants: inRow(4.6, [
    { label: 'Sequential impulse, 20 iterations', short: 'SI 20', method: 'si', params: { iterations: 20 }, color: VIOLET },
    { label: 'AVBD, 20 iterations', short: 'AVBD 20', method: 'avbd', params: { iterations: 20 }, color: RED },
  ]),
  camera: { yaw: 0.3, pitch: 0.08, fov: 0.55 },
  plot: { metric: { kind: 'position', of: 'top', axis: 'y' }, title: 'Height of the top box', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'penetration' }, stat: 'max', noun: 'deepest penetration' },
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
    b.box([0.3, 0.2, 0.3], { at: [(i - (coefficients.length - 1) / 2) * 0.85, 0.2, 4.5], vel: [0, 0, -speed], friction: mu * mu, material }),
  );
  return { scene: b.build(), marks: { blocks: ids, slickest: ids[0]! } };
}

const figure11: FigureDef = {
  id: 'lab-fig11',
  figure: 'Fig. 11',
  title: 'Friction, side by side',
  caption: 'Blocks leave a line at 5 m/s with friction from 0.15 to 0.8. Both solvers should stop each one in the same place.',
  build: slidingRow,
  variants: inRow(8, [
    { label: 'Sequential impulse, 4 iterations', short: 'SI 4', method: 'si', params: { iterations: 4 }, color: VIOLET },
    { label: 'AVBD, 4 iterations', short: 'AVBD 4', method: 'avbd', params: { iterations: 4 }, color: RED },
  ]),
  camera: { yaw: 0.6, pitch: 0.55, fov: 0.6 },
  bounds: { min: [-3.4, 0, -4.2], max: [3.4, 0.4, 4.8] },
  plot: { metric: { kind: 'travel', of: 'slickest' }, title: 'Distance of the slickest block', yLabel: 'metres', yScale: 'linear' },
  quote: { metric: { kind: 'travel', of: 'blocks' }, stat: 'now', noun: 'mean distance' },
  duration: 4,
  end: 'loop',
};

// ---------------------------------------------------------------------------------------------------------------- Fig. 15

/** Table 2 of the paper, with its 20 iterations. The other figures use this program's defaults. */
export const PAPER_PARAMS = { alpha: 0.95, beta: 10, gamma: 0.99, iterations: 20 } as const;

function sweep(key: 'alpha' | 'beta' | 'gamma' | 'iterations', symbol: string, values: readonly number[], caption: string, hint?: string): FigureDef {
  const colors = [BLUE, GREEN, OCHRE, RED];
  const params: Partial<SolverParams> = { ...PAPER_PARAMS };
  delete params[key];
  return {
    id: `lab-fig15-${key}`,
    figure: 'Fig. 15',
    title: `Parameter test: ${symbol}`,
    caption,
    hint: hint ?? 'Each curve is the height of the ball. Where the curves coincide, the parameter does not matter here.',
    params,
    build: hanging,
    variants: inRow(
      1.3,
      values.map((value, i) => ({ label: `${symbol} = ${value}`, short: `${symbol} ${value}`, method: 'avbd', params: { [key]: value }, color: colors[i]!, ours: false })),
    ),
    camera: { yaw: 0, pitch: 0.03, fov: 0.55 },
    bounds: { min: [-0.5, 0, -0.5], max: [0.5, 7.6, 0.5] },
    plot: { metric: { kind: 'position', of: 'ball', axis: 'y' }, title: 'Height of the ball', yLabel: 'metres', yScale: 'linear' },
    quote: { metric: { kind: 'position', of: 'ball', axis: 'y' }, stat: 'now', noun: 'ball height' },
    duration: 8,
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
  sweep('beta', 'beta', [1, 10, 100, 1000], 'How fast the penalty stiffness ramps up. With warm starting it hardly shows. Beta is in this program\'s normalised units.'),
  sweep(
    'alpha',
    'alpha',
    [0, 0.75, 0.95, 1],
    'How much of the old error is left alone each step. At 1 nothing is corrected.',
    // Not what the paper shows: its curve for alpha = 0 stays with the others.
    'Here alpha = 0 throws the ball far out of view: correcting all error in one step feeds energy into this long chain.',
  ),
  sweep('gamma', 'gamma', [0, 0.25, 0.75, 0.99], 'How much of the multiplier and stiffness is carried to the next step.'),
  sweep(
    'iterations',
    'iterations',
    [2, 5, 10, 20],
    'Solver iterations per step, with the paper\'s other settings.',
    'With 2 or 5 iterations the ball reaches the floor before the chain has built up its tension; with 10 or more it does not.',
  ),
];
