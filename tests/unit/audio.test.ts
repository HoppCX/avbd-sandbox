// The sound, rendered here with the very code that runs on the audio thread, and judged by numbers.
import { describe, expect, it } from 'vitest';
import { Listener, type Ear } from '../../src/audio/strikes.ts';
import { CEILING, MOST_VOICES, Synth } from '../../src/audio/synth.ts';
import type { Strike, Timbre } from '../../src/audio/timbres.ts';
import { createRng } from '../../src/math/rng.ts';
import type { Impact } from '../../src/sim/types.ts';

const RATE = 48_000, BLOCK = 128;
const EAR: Ear = { eye: [0, 0, 10], right: [1, 0, 0], focus: 10, rate: 1 };

function play(seconds: number, act: (synth: Synth, time: number) => void): { left: Float32Array; right: Float32Array } {
  const synth = new Synth(RATE), length = Math.ceil((seconds * RATE) / BLOCK) * BLOCK;
  const left = new Float32Array(length), right = new Float32Array(length);
  for (let i = 0; i < length; i += BLOCK) {
    act(synth, i / RATE);
    synth.render(left.subarray(i, i + BLOCK), right.subarray(i, i + BLOCK));
  }
  return { left, right };
}
const once = (act: (synth: Synth) => void) => { let done = false; return (synth: Synth, time: number): void => { if (!done && time > 0.25) { act(synth); done = true; } }; };

const strike = (timbre: Timbre, size: number, more: Partial<Strike> = {}): Strike => ({ timbre, size, gain: 0.3, pan: 0, hardness: 0.7, rate: 1, delay: 0, seed: 0.5, ...more });
const alone = (timbre: Timbre, size: number, more: Partial<Strike> = {}): Float32Array => play(3, once((s) => void s.strike(strike(timbre, size, more)))).left;

const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const rms = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
/** Seconds from the blow until all but a hundredth of the energy is out. */
function duration(x: Float32Array): number {
  const total = x.reduce((s, v) => s + v * v, 0);
  let sum = 0, first = -1;
  for (let i = 0; i < x.length; i++) {
    sum += x[i]! ** 2;
    if (first < 0 && sum > 1e-4 * total) first = i;
    if (sum > 0.99 * total) return (i - first) / RATE;
  }
  return Infinity;
}
/** Mean frequency, from how fast the signal changes: the energy of the difference against that of the signal. */
function brightness(x: Float32Array): number {
  let signal = 0, change = 0;
  for (let i = 1; i < x.length; i++) { signal += x[i]! ** 2; change += (x[i]! - x[i - 1]!) ** 2; }
  return (RATE / Math.PI) * Math.asin(Math.min(1, Math.sqrt(change / signal) / 2));
}

describe('the synthesiser', () => {
  const timbres: [Timbre, number][] = [
    ['wood', 0.06], ['wood', 0.3], ['brick', 0.23], ['stone', 0.55], ['metal', 0.05], ['metal', 0.4], ['rubber', 0.2], ['card', 0.1], ['cloth', 0.1], ['jelly', 0.3],
    ['thud', 0.3], ['snap', 0.23], ['rip', 0.05], ['twang', 0.3], ['grab', 1], ['release', 1], ['throw', 1], ['spawn', 1], ['remove', 1], ['blast', 1], ['cut', 1], ['link', 1],
  ];

  it('makes every sound at about its level, without an offset, and lets it end', () => {
    for (const [timbre, size] of timbres) {
      const x = alone(timbre, size), name = `${timbre} ${size}`;
      expect(peak(x), name).toBeGreaterThan(0.03);
      expect(peak(x), name).toBeLessThan(0.45);
      expect(Math.abs(x.reduce((s, v) => s + v, 0) / x.length), name).toBeLessThan(1e-3 * peak(x));
      expect(peak(x.subarray(x.length - 256)), name).toBeLessThan(0.01 * peak(x));
      // Nothing starts with a jump.
      const first = x.findIndex((v) => Math.abs(v) > 1e-7);
      expect(Math.abs(x[first]!), name).toBeLessThan(0.1 * peak(x));
    }
  });

  it('tells substances and sizes apart', () => {
    const long = (t: Timbre, size: number): number => duration(alone(t, size));
    expect(long('metal', 0.3)).toBeGreaterThan(3 * long('wood', 0.3));
    expect(long('brick', 0.3)).toBeLessThan(0.2);
    const bright = (t: Timbre, size: number): number => brightness(alone(t, size));
    expect(bright('card', 0.1)).toBeGreaterThan(bright('wood', 0.1));
    expect(bright('brick', 0.23)).toBeGreaterThan(2 * bright('rubber', 0.23));
    expect(bright('thud', 0.5)).toBeLessThan(400);
    for (const t of ['wood', 'stone', 'metal'] as const) expect(bright(t, 0.06), t).toBeGreaterThan(1.5 * bright(t, 0.5));
    expect(brightness(alone('wood', 0.3, { hardness: 0.1 }))).toBeLessThan(brightness(alone('wood', 0.3, { hardness: 1 })));
  });

  it('plays slow motion lower and longer', () => {
    for (const t of ['wood', 'metal', 'thud'] as const) {
      expect(brightness(alone(t, 0.3, { rate: 0.25 })), t).toBeLessThan(0.65 * brightness(alone(t, 0.3)));
      expect(duration(alone(t, 0.3, { rate: 0.25 })), t).toBeGreaterThan(1.4 * duration(alone(t, 0.3)));
    }
  });

  it('puts a sound where it happens', () => {
    const { left, right } = play(1, once((s) => void s.strike(strike('wood', 0.2, { pan: 0.8 }))));
    expect(rms(right)).toBeGreaterThan(3 * rms(left));
  });

  it('takes voices away without a click', () => {
    // Nothing but sines between 300 and 600 Hz, so whatever is found above is a fault.
    let i = 0, most = 0;
    const { left } = play(2, (s) => {
      for (let k = 0; k < 3; k++) s.strike(strike('spawn', 1, { gain: 0.02 + 0.03 * (i++ % 13) }));
      most = Math.max(most, s.sounding);
    });
    expect(most).toBe(MOST_VOICES);
    let high = 0, all = 0, a = 0, b = 0;
    for (const v of left) { const fast = v - 2 * a + b; b = a; a = v; high += fast * fast; all += v * v; }
    // The second difference of 600 Hz is a hundredth of it, that of a step all of it.
    expect(Math.sqrt(high / all)).toBeLessThan(0.02);
  });

  it('outlives a number that is none', () => {
    const { left } = play(1, once((s) => {
      for (const odd of [{ size: NaN }, { pan: NaN }, { hardness: Infinity }, { rate: NaN }, { delay: NaN }, { seed: NaN }]) s.strike(strike('metal', 0.3, odd));
      s.strike(strike('stone', 0.3));
    }));
    expect(left.every(Number.isFinite)).toBe(true);
    expect(peak(left)).toBeGreaterThan(0.01);
  });

  it('is silent when nothing happens, and when it is turned down', () => {
    expect(peak(play(0.5, () => {}).left)).toBe(0);
    const { left } = play(1, (s, t) => { if (t > 0.5) s.setVolume(0); s.strike(strike('stone', 0.3)); });
    expect(peak(left.subarray(0.7 * RATE))).toBeLessThan(0.001);
  });
});

const blow = (more: Partial<Impact> = {}): Impact => ({
  tick: 1, kind: 'hit', point: [0, 0, 0], normal: [0, 1, 0], speed: 4, impulse: 100, energy: 200, drift: [0, 0, 0], slide: 0, reach: 0.1,
  a: { body: 1, matter: 'brick', size: 0.23, mass: 28 }, b: { body: 0, matter: 'floor', size: 0, mass: 0 }, ...more,
});

describe('the listener', () => {
  it('hears near and heavy things louder, and on their side', () => {
    const level = (i: Impact, ear = EAR): number => Math.max(...new Listener().hear([i], ear, 1 / 60).strikes.map((s) => s.gain));
    expect(level(blow({ energy: 2000 }))).toBeGreaterThan(1.3 * level(blow({ energy: 200 })));
    expect(level(blow(), { ...EAR, eye: [0, 0, 60] })).toBeLessThan(0.5 * level(blow()));
    const [s] = new Listener().hear([blow({ point: [5, 0, 0] })], EAR, 1 / 60).strikes;
    expect(s!.pan).toBeGreaterThan(0.3);
  });
  it('does not repeat a body that is still striking', () => {
    const l = new Listener();
    expect(l.hear([blow()], EAR, 1 / 60).strikes.length).toBeGreaterThan(0);
    expect(l.hear([blow({ tick: 2 })], EAR, 1 / 60).strikes).toEqual([]);
    expect(l.hear([blow({ tick: 3, energy: 5000 })], EAR, 1 / 60).strikes.length).toBeGreaterThan(0);
    expect(l.hear([blow({ tick: 40 })], EAR, 1 / 60).strikes.length).toBeGreaterThan(0);
    expect(l.hear([blow({ tick: 5 })], EAR, 1 / 60).strikes.length).toBeGreaterThan(0); // time was turned back
  });
  it('turns the fall of a thousand bricks into a deep rumble below the ceiling', () => {
    const rng = createRng(4), l = new Listener();
    let tick = -1;
    const crash = play(2.5, (s, t) => {
      const now = Math.floor(t * 60);
      if (now === tick || now < 6) return;
      tick = now;
      const list = Array.from({ length: 60 }, (_, k) => blow({
        tick: now, energy: 700 * rng.next(), speed: 1 + 6 * rng.next(), point: [6 * rng.next() - 3, 0, 0], a: { body: 1 + ((now * 61 + k * 7) % 1000), matter: 'brick', size: 0.23, mass: 28 },
      }));
      const { strikes, rumble } = l.hear(list, EAR, 1 / 60);
      strikes.forEach((x) => s.strike(x));
      s.rumble(rumble);
    });
    for (const x of [crash.left, crash.right]) {
      expect(peak(x)).toBeLessThanOrEqual(CEILING);
      expect(rms(x)).toBeGreaterThan(0.05);
      expect(rms(x)).toBeLessThan(0.2);
    }
    const late = crash.left.subarray(RATE);
    let low = 0, state = 0, all = 0;
    for (const v of late) { state += (v - state) * 0.026; low += state * state; all += v * v; } // about 200 Hz
    expect(low / all).toBeGreaterThan(0.4);
  });
});
