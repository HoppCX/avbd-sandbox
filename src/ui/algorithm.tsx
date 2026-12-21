// Algorithm 1 of the paper as data, in the paper's own words and spelling: 37 numbered lines, which of them AVBD adds to VBD, and which GPU phase runs them.
import type { ComponentChildren } from 'preact';
import type { GpuPhase } from '../sim/types.ts';
import { Abs, Assign, B, Cj, Dt, Fn, Grad, Kj, KStart, Lj, LjMax, LjMin, MassOverDt, N, O, Paren, Pt, Row, Sub, Sup, Tex, V, Vec, W } from './math.tsx';

export interface AlgorithmLine {
  n: number;
  depth: number;
  /** Printed in the accent colour, as the paper prints what AVBD adds to VBD in red. */
  isNew: boolean;
  /** Line does no work when the method is VBD. */
  avbdOnly: boolean;
  body: ComponentChildren;
}

const K = ({ children }: { children: string }) => <b>{children}</b>;
const EndFor = <K>end for</K>;
const EndIf = <K>end if</K>;
const i = <Tex><V>i</V></Tex>;
const j = <Tex><V>j</V></Tex>;
const c = <Tex><V>c</V></Tex>;
const IfHard = <><K>if</K> {j} is hard constraint <K>then</K></>;
const EachVertex = <><K>for</K> each vertex {i} in color {c} (in parallel) <K>do</K></>;
const ClampedForce = () => <Fn name="clamp"><Kj /><Cj /><O>+</O><Lj /><O>,</O><LjMin /><O>,</O><LjMax /></Fn>;
const Ramped = () => <Row><Kj /><O>+</O><V>β</V><Abs><Cj /></Abs></Row>;

/** [depth, body, 'new' | 'dual' | nothing]. 'dual' lines are new and also idle under VBD. */
type Entry = readonly [number, ComponentChildren, ('new' | 'dual')?];
const LISTING: readonly Entry[] = [
  [0, <>collision detection using <Tex><B v="x" /></Tex></>],
  [0, <>update colorization</>, 'new'],
  [0, <Tex><B v="y" /><Assign /><B v="x" /><O>+</O><Dt /><B v="v" /><O>+</O><W>Δ</W><Sup><V>t</V><N>2</N></Sup><Sub><B v="a" /><W>ext</W></Sub></Tex>],
  [0, <><Tex><B v="x" /><Assign /></Tex>initial guess with adaptive initialization</>],
  [0, <Tex><V>λ</V><Assign /><V>α</V><V>γ</V><V>λ</V></Tex>, 'dual'],
  [0, <Tex><B v="k" /><Assign /><Fn name="max"><KStart /><O>,</O><V>γ</V><B v="k" /></Fn></Tex>, 'dual'],
  [0, <><K>for</K> <Tex><Sub><V>n</V><W>max</W></Sub></Tex> iterations <K>do</K></>],
  [1, <><K>for</K> each color {c} <K>do</K></>],
  [2, EachVertex],
  [3, <Tex><Vec v="f" /><Assign /><Row><O>−</O><MassOverDt /></Row><Pt><Vec v="x" /><O>−</O><Vec v="y" /></Pt></Tex>],
  [3, <Tex><Vec v="H" /><Assign /><MassOverDt /></Tex>],
  [3, <><K>for</K> each force {j} affecting vertex {i} <K>do</K></>],
  [4, IfHard],
  [5, <Tex><Vec v="f" /><Assign /><Vec v="f" /><O>−</O><ClampedForce /><mspace width="0.1em" /><Grad /></Tex>, 'new'],
  [4, <K>else</K>],
  [5, <Tex><Vec v="f" /><Assign /><Vec v="f" /><O>−</O><Kj /><Cj /><Grad /></Tex>],
  [4, EndIf],
  [4, <Tex><Vec v="H" /><Assign /><Vec v="H" /><O>+</O><Kj /><Sup><Paren><Grad /></Paren><V>T</V></Sup><Grad /><O>+</O><Row isNew><msubsup><B v="G" /><mrow><V>i</V><V>j</V></mrow><mo class="prime">′</mo></msubsup></Row></Tex>],
  [3, EndFor],
  [3, <Tex><msubsup><B v="x" /><V>i</V><W>new</W></msubsup><Assign /><Vec v="x" /><O>+</O><msubsup><B v="H" /><V>i</V><mrow><O>−</O><N>1</N></mrow></msubsup><Vec v="f" /></Tex>],
  [2, EndFor],
  [2, EachVertex],
  [3, <Tex><Vec v="x" /><Assign /><msubsup><B v="x" /><V>i</V><W>new</W></msubsup></Tex>],
  [2, EndFor],
  [1, EndFor],
  [1, <><K>for</K> each force {j} (in parallel) <K>do</K></>, 'dual'],
  [2, IfHard, 'dual'],
  [3, <Tex><Lj /><Assign /><ClampedForce /></Tex>, 'dual'],
  [3, <><K>if</K> <Tex><LjMin /><O>&lt;</O><Lj /><O>&lt;</O><LjMax /></Tex> <K>then</K></>, 'dual'],
  [4, <Tex><Kj /><Assign /><Ramped /></Tex>, 'dual'],
  [3, EndIf, 'dual'],
  [2, <K>else</K>, 'dual'],
  [3, <Tex><Kj /><Assign /><Fn name="min"><msubsup><V>k</V><V>j</V><O>∗</O></msubsup><O>,</O><Ramped /></Fn></Tex>, 'dual'],
  [2, EndIf, 'dual'],
  [1, EndFor, 'dual'],
  [0, EndFor],
  [0, <Tex><B v="v" /><Assign /><Pt><B v="x" /><O>−</O><Sup><B v="x" /><V>t</V></Sup></Pt><O>/</O><Dt /></Tex>],
];

export const ALGORITHM: readonly AlgorithmLine[] = LISTING.map(([depth, body, kind], index) => ({
  n: index + 1, depth, body, isNew: kind !== undefined, avbdOnly: kind === 'dual',
}));

export interface AlgorithmGroup {
  /** First and last line, inclusive. */
  from: number;
  to: number;
  label: string;
  phases: readonly GpuPhase[];
}

/** Which lines each measured GPU phase covers. Lines 7 and 36 are the CPU's loop and belong to no phase. */
export const ALGORITHM_GROUPS: readonly AlgorithmGroup[] = [
  { from: 1, to: 1, label: 'Collision detection', phases: ['broadphase', 'narrowphase'] },
  { from: 2, to: 2, label: 'Colouring', phases: ['coloring'] },
  { from: 3, to: 6, label: 'Initialisation', phases: ['init'] },
  { from: 8, to: 25, label: 'Primal update', phases: ['primal'] },
  { from: 26, to: 35, label: 'Dual update', phases: ['dual'] },
  { from: 37, to: 37, label: 'Velocities', phases: ['finish'] },
];
