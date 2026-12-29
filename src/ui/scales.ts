// Slider scales: maps between a slider's travel (0..1) and a parameter's value.

export interface Scale {
  min: number;
  max: number;
  /** Where along the slider the value sits, 0..1. Values outside the range are clamped. */
  position(value: number): number;
  /** The value at a position, rounded to something a person would write down. */
  value(position: number): number;
  /** One keyboard step up or down from a value. Always moves, unless at the end. */
  nudge(value: number, direction: 1 | -1): number;
  /** Brings a typed value into range without rounding it to the slider's steps. */
  clamp(value: number): number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Decimal rounding that does not leave 0.30000000000000004 behind. */
export function roundTo(value: number, step: number): number {
  const digits = Math.max(0, Math.ceil(-Math.log10(step) + 1e-9) + 1);
  return Number((Math.round(value / step) * step).toFixed(Math.min(digits, 12)));
}

export function linearScale(min: number, max: number, step: number): Scale {
  return {
    min, max,
    position: (v) => clamp((v - min) / (max - min), 0, 1),
    // Steps count from min, so that a range starting at 0.5 with step 1 offers 0.5, 1.5, ...
    value: (t) => clamp(roundTo(min + roundTo((max - min) * clamp(t, 0, 1), step), step / 10), min, max),
    nudge: (v, d) => clamp(roundTo(v + d * step, step / 10), min, max),
    clamp: (v) => clamp(v, min, max),
  };
}

/** Two significant figures: fine enough to explore, coarse enough to read. */
const significant = (v: number) => Number(v.toPrecision(2));

export interface LogOptions {
  /** Reserve the left end of the slider for exactly zero. */
  zero?: boolean;
  integer?: boolean;
}

/** Logarithmic from min to max, both positive. */
export function logScale(min: number, max: number, { zero = false, integer = false }: LogOptions = {}): Scale {
  const start = zero ? 0.04 : 0;
  const span = Math.log(max / min);
  const position = (v: number) => (zero && v < min ? 0 : start + (1 - start) * clamp(Math.log(v / min) / span, 0, 1));
  const value = (t: number) => {
    if (zero && t < start) return 0;
    const v = min * Math.exp(span * clamp((t - start) / (1 - start), 0, 1));
    return clamp(integer ? (v < 100 ? Math.round(v) : Math.round(significant(v))) : significant(v), min, max);
  };
  return {
    min: zero ? 0 : min, max, position, value,
    nudge: (v, d) => {
      if (zero && v < min) return d > 0 ? min : 0;
      if (zero && d < 0 && v <= min) return 0;
      // Small steps can round back to where they started, so take larger ones until the value changes.
      for (let k = 1; k <= 64; k++) {
        const next = value(position(v) + (d * k) / 64);
        if (d > 0 ? next > v : next < v && !(zero && next === 0 && v > min * 1.5)) return next;
      }
      return d > 0 ? max : min;
    },
    clamp: (v) => clamp(v, zero ? 0 : min, max),
  };
}
