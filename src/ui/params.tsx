// What the Solver tab says about each parameter: symbol, equation number, plain explanation and the equation itself.
// Ranges and wording follow Table 2 and Sections 3 to 5 of the paper.
import type { ComponentChildren } from 'preact';
import type { SolverParams } from '../scene/types.ts';
import { linearScale, logScale, type Scale } from './scales.ts';
import { Abs, Assign, B, Cj, CjStar, Dt, Frac, Kj, KStart, Lj, N, NO, O, Pt, Row, Sub, SubSup, Sup, Tex, V, Vec, W } from './math.tsx';

export interface ParamInfo {
  id: string;
  name: string;
  symbol: ComponentChildren;
  /** Number of the equation, algorithm line or section, as printed at the right margin. */
  ref: string;
  explanation: string;
  /** The equation, for the footnote. */
  equation: ComponentChildren;
  unit?: string;
  scale: Scale;
  read(p: Readonly<SolverParams>): number;
  /** The parameter to change and its new value. */
  write(value: number, p: Readonly<SolverParams>): { [K in keyof SolverParams]: [K, SolverParams[K]] }[keyof SolverParams];
  /** Shown only for one of the methods. */
  only?: SolverParams['method'];
  /** What the paper uses in all its examples (Table 2, or not at all). Where a plate sets something else, the parameter gets a dagger. */
  paper?: number;
}

/** Parameters stored as plain numbers. */
type Numeric = { [K in keyof SolverParams]: SolverParams[K] extends number ? K : never }[keyof SolverParams];

const plain = (key: Numeric): Pick<ParamInfo, 'id' | 'read' | 'write'> => ({
  id: key,
  read: (p) => p[key],
  write: (value) => [key, value],
});

export const PARAMS: readonly ParamInfo[] = [
  {
    ...plain('iterations'), name: 'Iterations', ref: 'l. 7',
    symbol: <Sub><V>n</V><W>max</W></Sub>,
    explanation: 'How many times each step sweeps over all bodies and then updates the forces. More is more accurate; the cost grows in proportion.',
    equation: <Row><V>n</V><O>=</O><N>0</N><O>,</O><O>…</O><O>,</O><Sub><V>n</V><W>max</W></Sub><O>−</O><N>1</N></Row>,
    scale: logScale(1, 100, { integer: true }),
  },
  {
    ...plain('substeps'), name: 'Substeps', ref: 'l. 1',
    symbol: <Sub><V>n</V><W>sub</W></Sub>,
    explanation: 'Splits each frame into shorter steps, each with its own collision detection. Helps fast motion; costs as much as whole extra frames.',
    equation: <Row><Dt /><O>=</O><Frac><Row><N>1</N><O>/</O><N>60</N><W> s</W></Row><Sub><V>n</V><W>sub</W></Sub></Frac></Row>,
    scale: logScale(1, 30, { integer: true }),
  },
  {
    ...plain('alpha'), name: 'Regularisation', ref: '(18)', paper: 0.95,
    symbol: <V>α</V>,
    explanation: 'The share of last step\u2019s error in joints and ropes that is left alone. High values correct errors gently over many steps; at 0 they are corrected at once, which can fling things apart.',
    equation: <Row><Cj /><O>=</O><CjStar /><O>−</O><V>α</V><CjStar at="t" /></Row>,
    scale: linearScale(0, 1, 0.01),
  },
  {
    ...plain('contactAlpha'), name: 'For contacts', ref: '(18)', paper: 0.95,
    symbol: <Sub><V>α</V><V>n</V></Sub>,
    explanation: 'The same share for contacts. The paper has one \u03b1 of 0.95 for everything, but here light things under heavy ones slowly rock themselves apart at that.',
    equation: <Row><Cj /><O>=</O><CjStar /><O>−</O><Sub><V>α</V><V>n</V></Sub><CjStar at="t" /></Row>,
    scale: linearScale(0, 1, 0.01),
  },
  {
    ...plain('beta'), name: 'Stiffness ramp', ref: '(12)', paper: 10,
    symbol: <V>β</V>,
    explanation: 'How quickly a violated constraint stiffens from one iteration to the next. The paper finds little difference from 1 to 1000. Relative to mass over time step squared.',
    equation: <Row><SubSup><V>k</V><V>j</V><Pt><V>n</V><O>+</O><N>1</N></Pt></SubSup><O>=</O><SubSup><V>k</V><V>j</V><Pt><V>n</V></Pt></SubSup><O>+</O><V>β</V><Abs><Cj /></Abs></Row>,
    scale: logScale(0.1, 1000, { zero: true }),
  },
  {
    ...plain('gamma'), name: 'Warm start', ref: '(19)', paper: 0.99,
    symbol: <V>γ</V>,
    explanation: 'How much of last step\u2019s force and stiffness each constraint starts from. At 0 every step has to rediscover the forces from nothing.',
    equation: <Row><SubSup><V>λ</V><V>j</V><Pt><N>0</N></Pt></SubSup><O>=</O><V>α</V><V>γ</V><SubSup><V>λ</V><V>j</V><V>t</V></SubSup></Row>,
    scale: linearScale(0, 0.999, 0.001),
  },
  {
    ...plain('kStart'), name: 'Initial stiffness', ref: '(10)',
    symbol: <KStart />,
    explanation: 'The stiffness a new constraint begins with, relative to the mass it moves divided by the square of the time step.',
    equation: <Row><SubSup><V>k</V><V>j</V><Pt><N>0</N></Pt></SubSup><O>=</O><KStart /></Row>,
    scale: logScale(0.001, 1000),
  },
  {
    ...plain('vbdStiffness'), name: 'Penalty stiffness', ref: '(7)', unit: 'N/m', only: 'vbd',
    symbol: <Kj />,
    explanation: 'Plain VBD has no hard constraints, only stiff springs. This is how stiff: too low and things sag, too high and they stop converging.',
    equation: <Row><Sub><V>E</V><V>j</V></Sub><O>=</O><Frac><N>1</N><N>2</N></Frac><Kj /><Sub><V>C</V><V>j</V></Sub><Sup><Pt><B v="x" /></Pt><N>2</N></Sup></Row>,
    scale: logScale(1e2, 1e9),
  },
  {
    id: 'gravity', name: 'Gravity', ref: 'l. 3', unit: 'm/s\u00b2',
    symbol: <V>g</V>,
    explanation: 'Downward acceleration. 9.81 on Earth, 1.62 on the Moon, and negative values fall upwards.',
    equation: <Row><B v="y" /><O>=</O><B v="x" /><O>+</O><Dt /><B v="v" /><O>+</O><W>Δ</W><Sup><V>t</V><N>2</N></Sup><Sub><B v="a" /><W>ext</W></Sub></Row>,
    scale: linearScale(-10, 25, 0.01),
    read: (p) => -p.gravity[1] + 0,
    write: (value, p) => ['gravity', [p.gravity[0], 0 - value, p.gravity[2]]],
  },
  {
    ...plain('frictionScale'), name: 'Friction', ref: '§3.3', unit: '\u00d7',
    symbol: <V>μ</V>,
    explanation: 'Multiplies every friction coefficient in the scene. At 0 everything is on ice; card towers need all of it.',
    equation: <Row><O>‖</O><Sub><V>λ</V><Row><V>t</V><V>b</V></Row></Sub><O>‖</O><O>≤</O><V>μ</V><Sub><V>λ</V><V>n</V></Sub></Row>,
    scale: linearScale(0, 2, 0.01),
  },
  {
    ...plain('linearDamping'), name: 'Air drag', ref: 'l. 37', unit: '1/s', paper: 0,
    symbol: <Sub><V>c</V><V>v</V></Sub>,
    explanation: 'Slows all motion through space. Not part of the method; the paper has none.',
    equation: <Row><B v="v" /><Assign /><Sup><V>e</V><Row><O>−</O><Sub><V>c</V><V>v</V></Sub><Dt /></Row></Sup><B v="v" /></Row>,
    scale: logScale(0.01, 10, { zero: true }),
  },
  {
    ...plain('angularDamping'), name: 'Spin damping', ref: 'l. 37', unit: '1/s', paper: 0,
    symbol: <Sub><V>c</V><V>ω</V></Sub>,
    explanation: 'Slows all rotation. A little hides the slow drift of round things on flat ground. Not part of the method; the paper has none.',
    equation: <Row><V>ω</V><Assign /><Sup><V>e</V><Row><O>−</O><Sub><V>c</V><V>ω</V></Sub><Dt /></Row></Sup><V>ω</V></Row>,
    scale: logScale(0.01, 10, { zero: true }),
  },
];

export interface SwitchInfo {
  key: 'stiffnessRescaling' | 'postStabilize';
  name: string;
  ref: string;
  explanation: string;
  equation: ComponentChildren;
}

export const SWITCHES: readonly SwitchInfo[] = [
  {
    key: 'stiffnessRescaling', name: 'Rescale clamped stiffness', ref: '(14)',
    explanation: 'When a force sits at its limit, as in sliding friction, the Hessian uses the smaller stiffness that would give exactly that force. Written here for the upper limit.',
    equation: <Row><SubSup><mover accent><V>k</V><mo stretchy={NO}>~</mo></mover><V>j</V><Pt><V>n</V></Pt></SubSup><O>=</O><Abs tall><Frac><Row><SubSup><V>λ</V><V>j</V><W>max</W></SubSup><O>−</O><SubSup><V>λ</V><V>j</V><Pt><V>n</V></Pt></SubSup></Row><Cj /></Frac></Abs></Row>,
  },
  {
    key: 'postStabilize', name: 'Post-stabilise', ref: '§5.6',
    explanation: 'Solves with α = 1, takes the velocity, then corrects positions in one extra pass with α = 0. Adds no energy, for one more iteration.',
    equation: <Row><V>α</V><O>=</O><N>1</N><O>,</O><Row><B v="v" /><Assign /><Frac><Row><B v="x" /><O>−</O><Sup><B v="x" /><V>t</V></Sup></Row><Dt /></Frac></Row><O>,</O><V>α</V><O>=</O><N>0</N></Row>,
  },
];

/** For the footnote under the method switch. */
export const METHOD_NOTES: Readonly<Record<SolverParams['method'], { explanation: string; equation: ComponentChildren }>> = {
  avbd: {
    explanation: 'Augmented Vertex Block Descent. Every hard constraint learns the force it needs, so its stiffness can stay moderate while the error goes to zero.',
    equation: <Row><Sub><V>E</V><V>j</V></Sub><O>=</O><Frac><N>1</N><N>2</N></Frac><Kj /><Sub><V>C</V><V>j</V></Sub><Sup><Pt><B v="x" /></Pt><N>2</N></Sup><O>+</O><Row isNew><Lj /><Cj /></Row></Row>,
  },
  vbd: {
    explanation: 'Vertex Block Descent, the method this one extends. Constraints are springs of fixed stiffness, which stretch under load.',
    equation: <Row><Sub><V>E</V><V>j</V></Sub><O>=</O><Frac><N>1</N><N>2</N></Frac><Kj /><Sub><V>C</V><V>j</V></Sub><Sup><Pt><B v="x" /></Pt><N>2</N></Sup></Row>,
  },
};

/** Inline formula for a symbol. */
export const ParamSymbol = ({ info }: { info: Pick<ParamInfo, 'symbol'> }) => <Tex>{info.symbol}</Tex>;

/** A body's position update, the core of the method; used by the About sheet. */
export const BlockSolve = () => (
  <Tex block label="x i becomes x i plus H i inverse times f i">
    <Vec v="x" /><Assign /><Vec v="x" /><O>+</O><SubSup><B v="H" /><V>i</V><Row><O>−</O><N>1</N></Row></SubSup><Vec v="f" />
  </Tex>
);
