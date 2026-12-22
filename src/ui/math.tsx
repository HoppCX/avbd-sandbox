// MathML, laid out by the browser with the MATH table of our Libertinus Math subset (src/ui/fonts).
// These helpers follow the paper's notation: vectors and matrices bold upright, scalars italic.
import type { ComponentChildren, JSX } from 'preact';

/** MathML wants the word "false"; Preact drops attributes whose value is the boolean. */
export const NO = 'false' as unknown as boolean;

type Kids = { children?: ComponentChildren };

/** An inline formula. `label` is what a screen reader says when the notation alone would be unclear. */
export const Tex = ({ children, label, block }: Kids & { label?: string; block?: boolean }): JSX.Element => (
  <math display={block ? 'block' : 'inline'} aria-label={label}>
    <mrow>{children}</mrow>
  </math>
);

/** Bold letters have their own code points; MathML Core has no other way to ask for them. */
const bold = (s: string) =>
  [...s].map((c) => {
    const code = c.charCodeAt(0);
    if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d400 + code - 65);
    if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d41a + code - 97);
    return c;
  }).join('');

/** Italic variable. */
export const V = ({ children }: Kids) => <mi>{children}</mi>;
/** Bold vector or matrix. */
export const B = ({ v }: { v: string }) => <mi>{bold(v)}</mi>;
/** Upright word or multi-letter name: clamp, max, start. */
export const W = ({ children }: Kids) => <mi mathvariant="normal">{children}</mi>;
export const N = ({ children }: Kids) => <mn>{children}</mn>;
export const O = ({ children }: Kids) => <mo>{children}</mo>;
/** A group. An operator that opens one is spaced as a prefix, which is how a leading minus gets its tight setting. */
export const Row = ({ children, isNew }: Kids & { isNew?: boolean }) => <mrow class={isNew ? 'is-new' : undefined}>{children}</mrow>;
export const Frac = ({ children }: Kids) => <mfrac>{children}</mfrac>;
export const Sub = ({ children }: Kids) => <msub>{children}</msub>;
export const Sup = ({ children }: Kids) => <msup>{children}</msup>;
export const SubSup = ({ children }: Kids) => <msubsup>{children}</msubsup>;
export const Paren = ({ children }: Kids) => (
  <mrow><mo stretchy>(</mo>{children}<mo stretchy>)</mo></mrow>
);
/** `tall`: around a fraction. */
export const Abs = ({ children, tall }: Kids & { tall?: boolean }) => (
  <mrow><mo fence stretchy={tall || NO} maxsize={tall ? '2.1em' : undefined}>|</mo>{children}<mo fence stretchy={tall || NO} maxsize={tall ? '2.1em' : undefined}>|</mo></mrow>
);
/** Parentheses at the size of the text. */
export const Pt = ({ children }: Kids) => <mrow><mo stretchy={NO}>(</mo>{children}<mo stretchy={NO}>)</mo></mrow>;
export const Assign = () => <mo>←</mo>;
/** Function application such as clamp(...) or max(...). */
export const Fn = ({ name, children }: Kids & { name: string }) => (
  <mrow><mo rspace="0" lspace="0.1em">{name}</mo><Paren>{children}</Paren></mrow>
);

// Symbols that recur.
export const Cj = () => <mrow><Sub><V>C</V><V>j</V></Sub><Pt><B v="x" /></Pt></mrow>;
export const CjStar = ({ at }: { at?: 't' }) => (
  <mrow>
    <SubSup><V>C</V><V>j</V><O>∗</O></SubSup>
    <Pt>{at ? <Sup><B v="x" /><V>t</V></Sup> : <B v="x" />}</Pt>
  </mrow>
);
export const Kj = () => <Sub><V>k</V><V>j</V></Sub>;
export const Lj = () => <Sub><V>λ</V><V>j</V></Sub>;
export const LjMin = () => <SubSup><V>λ</V><V>j</V><W>min</W></SubSup>;
export const LjMax = () => <SubSup><V>λ</V><V>j</V><W>max</W></SubSup>;
export const KStart = () => <Sub><V>k</V><W>start</W></Sub>;
export const Dt = () => <mrow><W>Δ</W><V>t</V></mrow>;
export const Vec = ({ v, i = 'i' }: { v: string; i?: string }) => <Sub><B v={v} /><V>{i}</V></Sub>;
/** dC_j / dx_i */
export const Grad = () => <Frac><mrow><O>∂</O><Sub><V>C</V><V>j</V></Sub></mrow><mrow><O>∂</O><Vec v="x" /></mrow></Frac>;
/** M_i / dt^2 */
export const MassOverDt = () => <Frac><Vec v="M" /><mrow><W>Δ</W><Sup><V>t</V><N>2</N></Sup></mrow></Frac>;
