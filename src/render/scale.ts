// Fits the colours for load and constraint error to what the scene has of them: a bridge carries a thousand times its own weight, a pile a few times.
// Now and then the values of some bodies come back from the graphics card, and the ramp glides to the span between their extremes.

import { FULL_SPAN, MEASURE, type Fit, type Fitted, type Span } from './color.ts';
import type { ColorMode } from './types.ts';

/** Bodies that are asked, in a few pieces spread over the buffer. */
const SAMPLES = 4096, PIECES = 16;
const BYTES = 16; // vec4f: speed, load, colour class (negative where nothing is solved), error
/** Seconds between two looks, and per second how fast the ramp follows. */
const INTERVAL = 0.4, FOLLOW = 5;
/** Spans begin and end on multiples of this, in units of MEASURE. */
const GRID = 0.5;
const NARROWEST: Readonly<Record<Fitted, number>> = { load: 2, error: 1 };
const LIMITS: Readonly<Record<Fitted, Span>> = { load: [0, 16], error: [-7, 0] };

export const isFitted = (mode: ColorMode): mode is Fitted => mode === 'load' || mode === 'error';

/** The span for these values. The present one stays while it fits, so that the legend does not flicker. */
export function fitSpan(mode: Fitted, values: number[], present: Span | null): Span {
  if (values.length === 0) return present ?? FULL_SPAN[mode];
  const sorted = values.map(MEASURE[mode]).sort((a, b) => a - b);
  const at = (share: number): number => sorted[Math.round(share * (sorted.length - 1))]!;
  const lo = at(0.05), hi = at(0.95), [least, most] = LIMITS[mode];
  if (present && lo >= present[0] && hi <= present[1] && Math.max(present[1] - present[0] - (hi - lo), 0) <= Math.max(3 * GRID, NARROWEST[mode])) return present;
  const from = Math.max(least, Math.floor(lo / GRID) * GRID);
  const to = Math.min(most, Math.max(from + NARROWEST[mode], Math.ceil(hi / GRID) * GRID));
  return [Math.min(from, to - NARROWEST[mode]), to];
}

export class ColorScale {
  private span: Span | null = null;
  private mode: Fitted | null = null;
  private drawn: [number, number] = [0, 1];
  private readonly staging: GPUBuffer;
  private state: 'idle' | 'copied' | 'mapping' = 'idle';
  private asked = -Infinity;
  private time = 0;
  /** Bumped when an answer that is still on its way has become worthless. */
  private epoch = 0;

  constructor(device: GPUDevice) {
    this.staging = device.createBuffer({ label: 'colour scale', size: SAMPLES * BYTES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  /** For the legend: where the ramp is, or will be in a moment. Null as long as it is not known. */
  get fit(): Fit | null { return this.mode && this.span ? { mode: this.mode, span: this.span } : null; }

  /** Another world, or another mode. */
  reset(): void {
    this.mode = null;
    this.span = null;
    this.epoch++;
    this.asked = -Infinity;
  }

  /** The ramp of this frame, as a uniform: where it begins, and 1 / its length. */
  update(mode: ColorMode, time: number): [number, number] {
    if (!isFitted(mode)) { this.reset(); return [0, 1]; }
    if (mode !== this.mode) {
      this.reset();
      this.mode = mode;
      this.drawn = [...FULL_SPAN[mode]];
    }
    const t = 1 - Math.exp(-FOLLOW * Math.min(0.1, Math.max(0, time - this.time)));
    this.time = time;
    const goal = this.span ?? FULL_SPAN[mode];
    this.drawn = this.settled ? [...goal] : [this.drawn[0] + (goal[0] - this.drawn[0]) * t, this.drawn[1] + (goal[1] - this.drawn[1]) * t];
    return [this.drawn[0], 1 / (this.drawn[1] - this.drawn[0])];
  }

  /** The picture will not change any more unless the values do. */
  get settled(): boolean {
    if (!this.mode) return true;
    const { span, drawn } = this;
    return span !== null && Math.abs(span[0] - drawn[0]) + Math.abs(span[1] - drawn[1]) < 5e-3;
  }

  /** Records a look at the values if it is time for one. */
  measure(enc: GPUCommandEncoder, values: GPUBuffer): void {
    if (!this.mode || this.state !== 'idle' || this.time - this.asked < INTERVAL) return;
    if ((values.usage & GPUBufferUsage.COPY_SRC) === 0) { this.span = FULL_SPAN[this.mode]; return; }
    const bodies = Math.floor(values.size / BYTES), pieces = bodies <= SAMPLES ? 1 : PIECES;
    const each = Math.min(bodies, SAMPLES / pieces);
    enc.clearBuffer(this.staging);
    for (let i = 0; i < pieces; i++) enc.copyBufferToBuffer(values, Math.floor(((bodies - each) * i) / Math.max(1, pieces - 1)) * BYTES, this.staging, i * each * BYTES, each * BYTES);
    this.asked = this.time;
    this.state = 'copied';
  }

  /** Call after submitting the encoder given to measure(). */
  collect(): void {
    const { mode, epoch } = this;
    if (this.state !== 'copied') return;
    this.state = 'mapping';
    this.staging.mapAsync(GPUMapMode.READ).then(() => {
      const f = new Float32Array(this.staging.getMappedRange().slice(0));
      this.staging.unmap();
      this.state = 'idle';
      if (!mode || epoch !== this.epoch) return;
      const values: number[] = [];
      for (let i = 0; i < f.length; i += 4) {
        const value = f[i + (mode === 'load' ? 1 : 3)]!;
        // Loose bodies in the air have no load and no error, and are not what the ramp is for.
        if (f[i + 2]! >= 0 && value > 0 && Number.isFinite(value)) values.push(value);
      }
      this.span = fitSpan(mode, values, this.span);
    }, () => { /* The device is lost. */ });
  }

  destroy(): void { this.staging.destroy(); }
}
