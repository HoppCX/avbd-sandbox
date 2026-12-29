// How things sound: every sound is made of up to three parts, computed when it is struck.
//
//   modes    a struck solid rings at a handful of frequencies that depend on its shape and size, each fading at its own pace
//   noise    a band of noise with a rise and a fall: crumbling brick, rustling cloth, moving air
//   thump    a sine that slides down a little: the floor giving way under a weight, a blast
//
// Nothing here is recorded. The numbers follow measured bars and blocks where there are any, and the ear of whoever reads the spectra elsewhere.
import type { Matter } from '../sim/matter.ts';

/** What the tools do has a sound too, only a small one. */
export type ToolSound = 'grab' | 'release' | 'throw' | 'spawn' | 'remove' | 'blast' | 'cut' | 'link';
export type Timbre = Exclude<Matter, 'none' | 'floor'> | 'thud' | 'snap' | 'rip' | 'twang' | ToolSound;

export interface Strike {
  timbre: Timbre;
  /** Radius of the thing, metres. */
  size: number;
  /** Peak level, 0..1. */
  gain: number;
  /** -1 left .. 1 right */
  pan: number;
  /** 0 a soft touch .. 1 a hard blow: how much of the high modes is excited. */
  hardness: number;
  /** Simulated seconds per real second. Below 1 everything is lower and longer. */
  rate: number;
  /** Seconds from now. */
  delay: number;
  /** 0..1, so that no two sound alike. */
  seed: number;
}

export interface Mode { freq: number; gain: number; /** Seconds until it has lost 60 dB. */ t60: number }
export interface Noise { from: number; to: number; /** Width of the band as a share of its frequency. */ width: number; attack: number; decay: number; level: number }
export interface Thump { from: number; to: number; decay: number; level: number }
export interface Voicing { modes: Mode[]; /** Seconds for which the two things touch. Longer is duller. */ contact: number; noise: Noise | null; thump: Thump | null }

interface Solid {
  /** Lowest frequency of a thing with a radius of one metre, and how it grows as the thing shrinks. */
  pitch: number;
  power: number;
  ratios: readonly number[];
  /** Level per octave above the lowest mode, dB. */
  tilt: number;
  /** T60 of a mode at 1 kHz, and its slope over frequency. */
  ring: number;
  slope: number;
  /** Seconds of contact of a hard blow. */
  contact: number;
  noise?: Noise;
}

const SOLIDS: Record<'wood' | 'brick' | 'stone' | 'metal' | 'rubber' | 'card' | 'jelly', Solid> = {
  // Between a free bar (1, 2.76, 5.4) and a block.
  wood: { pitch: 175, power: 0.85, ratios: [1, 1.83, 2.76, 4.07, 5.4], tilt: -5, ring: 0.13, slope: -0.9, contact: 0.0007, noise: { from: 1900, to: 1400, width: 0.9, attack: 0.0004, decay: 0.012, level: 0.22 } },
  brick: { pitch: 240, power: 0.8, ratios: [1, 1.52, 2.31, 3.07, 4.21, 5.63], tilt: -3.5, ring: 0.06, slope: -0.6, contact: 0.0005, noise: { from: 2900, to: 1700, width: 1.1, attack: 0.0006, decay: 0.035, level: 0.5 } },
  stone: { pitch: 150, power: 0.8, ratios: [1, 1.41, 1.93, 2.72, 3.61, 4.9], tilt: -5, ring: 0.085, slope: -0.7, contact: 0.0008, noise: { from: 1500, to: 800, width: 1.0, attack: 0.0006, decay: 0.03, level: 0.3 } },
  metal: { pitch: 210, power: 0.75, ratios: [1, 1.58, 1.594, 2.24, 2.92, 3.46, 4.15, 5.41], tilt: -3, ring: 0.95, slope: -0.45, contact: 0.0004, noise: { from: 5200, to: 4200, width: 0.7, attack: 0.0003, decay: 0.008, level: 0.12 } },
  rubber: { pitch: 62, power: 0.7, ratios: [1, 2.12, 3.3], tilt: -11, ring: 0.05, slope: -0.8, contact: 0.004, noise: { from: 420, to: 260, width: 1.2, attack: 0.002, decay: 0.03, level: 0.16 } },
  card: { pitch: 210, power: 0.7, ratios: [1, 2.4, 4.1], tilt: -4, ring: 0.022, slope: -0.4, contact: 0.0005, noise: { from: 3800, to: 2600, width: 1.2, attack: 0.0008, decay: 0.022, level: 0.8 } },
  jelly: { pitch: 58, power: 0.6, ratios: [1, 1.71, 2.63], tilt: -9, ring: 0.06, slope: -1, contact: 0.004, noise: { from: 700, to: 300, width: 0.9, attack: 0.006, decay: 0.05, level: 0.2 } },
};

/** Sounds that do not depend on a body: seconds, hertz. */
const AIRS: Record<'cloth' | 'rip' | Exclude<ToolSound, 'grab' | 'release' | 'spawn' | 'remove' | 'link'>, Omit<Voicing, 'modes' | 'contact'>> = {
  cloth: { noise: { from: 620, to: 380, width: 1.3, attack: 0.018, decay: 0.09, level: 1 }, thump: null },
  rip: { noise: { from: 2600, to: 3900, width: 0.9, attack: 0.004, decay: 0.045, level: 1 }, thump: null },
  throw: { noise: { from: 420, to: 1150, width: 0.6, attack: 0.07, decay: 0.12, level: 1 }, thump: null },
  cut: { noise: { from: 3100, to: 5200, width: 0.5, attack: 0.025, decay: 0.07, level: 1 }, thump: null },
  blast: { noise: { from: 520, to: 90, width: 1.4, attack: 0.004, decay: 0.42, level: 0.55 }, thump: { from: 92, to: 34, decay: 0.55, level: 1 } },
};

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
/** What a laptop can play, and what is still pleasant. */
const LOWEST = 45, HIGHEST = 9000;

/** A few steps of a scale-free sequence, so that one seed gives several independent numbers. */
const wander = (seed: number, k: number): number => (seed * 7.13 + k * 0.6180339887) % 1;

/** Within a third of an octave up or down. */
const spread = (seed: number): number => 2 ** (0.66 * (seed - 0.5));

const solid = (s: Solid, strike: Strike): Voicing => {
  // Every copy is a little out of shape. A thousand equal bricks must not hum on one note.
  const base = clamp(s.pitch * clamp(strike.size, 0.01, 30) ** -s.power * spread(strike.seed), LOWEST, 2600);
  const modes = s.ratios.map((ratio, k): Mode => {
    // Struck in another place each time.
    const freq = base * ratio * (1 + 0.05 * (wander(strike.seed, k) - 0.5));
    const place = k === 0 ? 1 : 0.35 + 0.65 * wander(strike.seed, k + 11);
    return { freq, gain: place * 10 ** ((s.tilt * Math.log2(ratio)) / 20), t60: s.ring * (freq / 1000) ** s.slope };
  });
  const grain = clamp(strike.size / 0.25, 0.05, 10) ** -0.3;
  return {
    modes, contact: s.contact * (1 + 4 * (1 - strike.hardness)) * clamp(strike.size / 0.25, 0.1, 6) ** 0.75,
    noise: s.noise ? { ...s.noise, from: s.noise.from * grain, to: s.noise.to * grain, level: s.noise.level * (0.15 + 0.85 * strike.hardness) ** 2 * 1.6 } : null, thump: null,
  };
};

const small = (from: number, to: number, decay: number): Voicing => ({ modes: [], contact: 0, noise: null, thump: { from, to, decay, level: 1 } });

function voicing(s: Strike): Voicing {
  switch (s.timbre) {
    case 'cloth': case 'rip': case 'throw': case 'cut': case 'blast': return { modes: [], contact: 0, ...AIRS[s.timbre] };
    case 'thud': {
      // The floor under a weight.
      const low = clamp(105 * clamp(s.size, 0.05, 5) ** -0.35 * spread(s.seed), LOWEST, 210);
      return { modes: [], contact: 0, noise: { from: low * 3, to: low * 2, width: 1.2, attack: 0.002, decay: 0.03, level: 0.25 }, thump: { from: low * 1.35, to: low, decay: 0.075, level: 1 } };
    }
    case 'snap': return {
      ...solid({ ...SOLIDS.brick, pitch: 520, ring: 0.025, contact: 0.0002 }, { ...s, hardness: 1 }),
      noise: { from: 3600, to: 1500, width: 1.3, attack: 0.001, decay: 0.016, level: 0.9 },
    };
    case 'twang': return solid({ ...SOLIDS.metal, pitch: 95, power: 0.6, ratios: [1, 2.01, 3.03, 4.07], tilt: -7, ring: 0.2, contact: 0.0012, noise: undefined }, s);
    case 'grab': return small(520, 640, 0.02);
    case 'release': return small(600, 470, 0.02);
    case 'spawn': return small(330, 560, 0.035);
    case 'remove': return small(560, 250, 0.045);
    case 'link': return solid({ ...SOLIDS.metal, pitch: 1300, power: 0, ring: 0.09, contact: 0.0002, noise: undefined }, { ...s, size: 0.25 });
    default: return solid(SOLIDS[s.timbre], s);
  }
}

/** The parts of one sound, with slow motion applied: half the speed is played about half an octave lower and half as long again. */
export function voicingOf(s: Strike): Voicing {
  const v = voicing(s), rate = clamp(s.rate, 0.05, 2), pitch = rate ** 0.55, long = rate ** -0.6;
  const f = (hz: number): number => clamp(hz * pitch, 24, HIGHEST);
  return {
    modes: v.modes.map((m) => ({ freq: f(m.freq), gain: m.freq * pitch > HIGHEST ? 0 : m.gain, t60: m.t60 * long })), contact: v.contact / pitch,
    noise: v.noise && { ...v.noise, from: f(v.noise.from), to: f(v.noise.to), attack: v.noise.attack * long, decay: v.noise.decay * long },
    thump: v.thump && { ...v.thump, from: f(v.thump.from), to: f(v.thump.to), decay: v.thump.decay * long },
  };
}
