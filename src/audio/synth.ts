// The instrument: turns strikes into sound, sample by sample. Plain arithmetic without a browser, so that the tests hear exactly what the visitor hears;
// worklet.ts runs it on the audio thread.
import { voicingOf, type Noise, type Strike, type Thump, type Voicing } from './timbres.ts';

/** Sounding at once. The quietest gives way to a louder newcomer. */
export const MOST_VOICES = 48;
/** The ones above that number are on their way out. */
const POOL = 64;
const MOST_MODES = 8;
/** Below this level a voice is over (-74 dB). */
const SILENCE = 2e-4;
/** Samples over which a voice that ends or gives way fades out. */
const FADE = 192;
/** Samples between updates of what changes slowly. */
const STRIDE = 32;

/** Deterministic noise in -1..1, the same in every engine. */
class Hiss {
  private state = 0x2545f491;
  next(): number {
    let x = this.state;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.state = x;
    return x / 2147483648;
  }
}

/** Two-pole bandpass or lowpass (Simper's state variable filter), whose frequency may move while it runs. */
class Filter {
  private a = 0; private b = 0; private c = 0; private k = 1;
  private s1 = 0; private s2 = 0;
  constructor(private readonly rate: number) {}
  tune(freq: number, q: number): void {
    const g = Math.tan(Math.PI * Math.min(0.45, freq / this.rate));
    this.k = 1 / q;
    this.a = 1 / (1 + g * (g + this.k));
    this.b = g * this.a;
    this.c = g * this.b;
  }
  clear(): void { this.s1 = this.s2 = 0; }
  /** Bandpass with a gain of one at its centre. */
  band(x: number): number { return this.run(x) * this.k; }
  low(x: number): number { this.run(x); return this.v2; }
  private v2 = 0;
  private run(x: number): number {
    const v3 = x - this.s2, v1 = this.a * this.s1 + this.b * v3;
    this.v2 = this.s2 + this.b * this.s1 + this.c * v3;
    this.s1 = 2 * v1 - this.s1;
    this.s2 = 2 * this.v2 - this.s2;
    return v1;
  }
}

/** Uniform noise has a power of 1/3 spread up to half the sample rate. This brings what passes a band of `width` hertz to the level of a sine of one. */
const noiseGain = (width: number, rate: number): number => 0.5 / Math.sqrt((Math.PI * width) / (3 * rate));

class Voice {
  busy = false;
  /** Samples left of the fade that ends it, or -1. */
  private fading = -1;
  /** About how loud it is at the moment. */
  level = 0;
  private wait = 0;
  private age = 0;
  private left = 0;
  private right = 0;
  private count = 0;
  private readonly c1 = new Float64Array(MOST_MODES);
  private readonly c2 = new Float64Array(MOST_MODES);
  private readonly drive = new Float64Array(MOST_MODES);
  private readonly y1 = new Float64Array(MOST_MODES);
  private readonly y2 = new Float64Array(MOST_MODES);
  /** Level of each mode, and what is left of it after a stride. */
  private readonly loud = new Float64Array(MOST_MODES);
  private readonly fall = new Float64Array(MOST_MODES);
  private pulse = 0;
  private noise: Noise | null = null;
  private readonly filter: Filter;
  private noiseLevel = 0;
  private thump: Thump | null = null;
  private phase = 0;

  constructor(private readonly rate: number, private readonly hiss: Hiss) { this.filter = new Filter(rate); }

  /** Voices that are fading out do not count towards the limit. */
  get alive(): boolean { return this.busy && this.fading < 0; }

  start(s: Strike, v: Voicing): void {
    const { rate } = this, modes = v.modes.slice(0, MOST_MODES);
    this.busy = true;
    this.fading = -1;
    this.age = 0;
    this.wait = Math.max(0, Math.round(s.delay * rate));
    const angle = ((Math.min(1, Math.max(-1, s.pan)) + 1) * Math.PI) / 4;
    this.left = s.gain * Math.cos(angle);
    this.right = s.gain * Math.sin(angle);
    this.count = modes.length;
    this.pulse = Math.max(3, Math.round(v.contact * rate));
    // The modes together reach about one: between adding up (in step at first) and adding their powers.
    const sum = modes.reduce((t, m) => t + m.gain, 0), power = Math.sqrt(modes.reduce((t, m) => t + m.gain * m.gain, 0));
    modes.forEach((m, k) => {
      const w = (2 * Math.PI * m.freq) / rate, r = 10 ** (-3 / Math.max(1, m.t60 * rate)), gain = (2 * m.gain) / Math.max(1e-9, sum + power);
      this.c1[k] = 2 * r * Math.cos(w);
      this.c2[k] = -r * r;
      this.drive[k] = (gain * Math.sin(w)) / w;
      this.loud[k] = gain;
      this.fall[k] = r ** STRIDE;
      this.y1[k] = this.y2[k] = 0;
    });
    this.noise = v.noise;
    this.noiseLevel = 0;
    this.filter.clear();
    this.thump = v.thump;
    this.phase = 0;
    this.level = s.gain;
  }

  /** Gives way within a few milliseconds. */
  release(): void { if (this.fading < 0) this.fading = this.wait > 0 ? 0 : FADE; }

  render(left: Float32Array, right: Float32Array, send: Float32Array): void {
    const n = left.length;
    let i = Math.min(this.wait, n);
    this.wait -= i;
    for (; i < n; i++) {
      if (this.age % STRIDE === 0 && !this.settle()) { this.busy = false; return; }
      let x = 0;
      const { age } = this;
      if (this.count > 0) {
        // The change of the force between the two while they touch, which rises and falls like sin^2 and has an area of one. The force itself would
        // also bend the thing, which nobody hears but every limiter does.
        const push = age < this.pulse ? ((2 * Math.PI) / this.pulse ** 2) * Math.sin((2 * Math.PI * (age + 0.5)) / this.pulse) : 0;
        for (let k = 0; k < this.count; k++) {
          const y = this.drive[k]! * push + this.c1[k]! * this.y1[k]! + this.c2[k]! * this.y2[k]!;
          this.y2[k] = this.y1[k]!;
          this.y1[k] = y;
          x += y;
        }
      }
      if (this.noise) x += this.filter.band(this.hiss.next()) * this.noiseLevel * this.envelope(this.noise.attack, this.noise.decay);
      if (this.thump) {
        const { from, to, decay, level } = this.thump, t = age / this.rate;
        this.phase += (to + (from - to) * Math.exp(-t / (0.35 * decay))) / this.rate;
        x += Math.sin(2 * Math.PI * this.phase) * level * this.envelope(0.003, decay);
      }
      if (this.fading >= 0) {
        if (this.fading === 0) { this.busy = false; return; }
        x *= this.fading-- / FADE;
      }
      this.age++;
      left[i]! += x * this.left;
      right[i]! += x * this.right;
      send[i]! += x * (this.left + this.right) * 0.5;
    }
  }

  private envelope(attack: number, decay: number): number {
    const t = this.age / this.rate;
    if (t >= attack) return Math.exp((attack - t) / decay);
    const s = Math.sin((0.5 * Math.PI * t) / attack);
    return s * s;
  }

  /** Every STRIDE samples: follows the levels, moves the noise band. False when nothing is left to hear. */
  private settle(): boolean {
    let level = 0;
    for (let k = 0; k < this.count; k++) level += this.loud[k] = this.loud[k]! * (this.age > 0 ? this.fall[k]! : 1);
    // The high modes are gone long before the low ones.
    while (this.count > 0 && this.loud[this.count - 1]! * Math.max(this.left, this.right) < SILENCE / 8) this.count--;
    const t = this.age / this.rate;
    if (this.noise) {
      const { from, to, width, attack, decay } = this.noise, along = Math.min(1, t / (attack + 2 * decay));
      const centre = from * (to / from) ** along;
      this.filter.tune(centre, 1 / width);
      this.noiseLevel = this.noise.level * noiseGain(centre * width, this.rate);
      level += this.noise.level * (t < attack ? 1 : this.envelope(attack, decay));
    }
    if (this.thump) level += this.thump.level * this.envelope(0, this.thump.decay);
    this.level = level * Math.max(this.left, this.right);
    if (this.level < SILENCE) this.release();
    return this.fading !== 0;
  }
}

/** One delay of the room, with a wall at its end that swallows the high notes. */
class Line {
  private readonly data: Float32Array;
  private readonly keep: number;
  private at = 0;
  private damp = 0;
  constructor(seconds: number, t60: number, rate: number) {
    this.data = new Float32Array(Math.round(seconds * rate));
    this.keep = 10 ** ((-3 * seconds) / t60);
  }
  get out(): number { return this.data[this.at]!; }
  feed(send: number, back: number): void {
    this.damp += 0.55 * (back * this.keep - this.damp);
    if (Math.abs(this.damp) < 1e-12) this.damp = 0;
    this.data[this.at] = send + this.damp;
    this.at = this.at + 1 === this.data.length ? 0 : this.at + 1;
  }
}

/** A small room: four delays that feed each other through a Hadamard matrix. Without it the strikes sound pasted on. */
class Room {
  private readonly lines: readonly [Line, Line, Line, Line];

  constructor(rate: number, t60: number) {
    const line = (seconds: number): Line => new Line(seconds, t60, rate);
    this.lines = [line(0.0213), line(0.0277), line(0.0319), line(0.0391)];
  }

  render(send: Float32Array, left: Float32Array, right: Float32Array, wet: number): void {
    const [l0, l1, l2, l3] = this.lines;
    for (let i = 0; i < send.length; i++) {
      const a = l0.out, b = l1.out, c = l2.out, d = l3.out, x = send[i]!;
      left[i]! += wet * (a + c);
      right[i]! += wet * (b + d);
      l0.feed(x, 0.5 * (a + b + c + d));
      l1.feed(x, 0.5 * (a - b + c - d));
      l2.feed(x, 0.5 * (a + b - c - d));
      l3.feed(x, 0.5 * (a - b - c + d));
    }
  }
}

/** Second-order highpass: no offset, and nothing below what a loudspeaker can follow. */
class Highpass {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private readonly b0: number; private readonly a1: number; private readonly a2: number;
  constructor(freq: number, rate: number) {
    const w = (2 * Math.PI * freq) / rate, alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha;
    this.b0 = (1 + Math.cos(w)) / 2 / a0;
    this.a1 = (-2 * Math.cos(w)) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  run(data: Float32Array): void {
    for (let i = 0; i < data.length; i++) {
      const x = data[i]!, y = this.b0 * (x - 2 * this.x1 + this.x2) - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x;
      this.y2 = this.y1; this.y1 = Math.abs(y) < 1e-15 ? 0 : y;
      data[i] = this.y1;
    }
  }
}

/** Loudest sample that ever leaves. */
export const CEILING = 0.82;
/** Mean level above which the whole is turned down, and by how much of the excess. */
const LOUD = 0.11, SQUEEZE = 0.62;

/**
 * Keeps a thousand bricks from being a thousand times as loud as one. A slow stage holds the mean level, a fast one the peaks: it knows the next
 * WINDOW samples, takes the lowest gain any of them needs and averages that over the same length, so no peak passes and no edge is heard.
 */
class Master {
  private static readonly WINDOW = 160;
  private power = 0;
  private readonly delayL = new Float32Array(Master.WINDOW);
  private readonly delayR = new Float32Array(Master.WINDOW);
  private readonly lows = new Float32Array(Master.WINDOW).fill(1);
  private sum = Master.WINDOW;
  private at = 0;
  /** Falls at once, recovers slowly. */
  private held = 1;
  private holding = 0;
  private readonly attack: number; private readonly release: number; private readonly recover: number;

  constructor(rate: number) {
    this.attack = 1 - Math.exp(-1 / (0.012 * rate));
    this.release = 1 - Math.exp(-1 / (0.3 * rate));
    this.recover = 1 - Math.exp(-1 / (0.09 * rate));
  }

  run(left: Float32Array, right: Float32Array): void {
    const { WINDOW } = Master;
    for (let i = 0; i < left.length; i++) {
      let l = left[i]!, r = right[i]!;
      const now = l * l + r * r;
      this.power += (now - this.power) * (now > this.power ? this.attack : this.release);
      const mean = Math.sqrt(this.power);
      if (mean > LOUD) { const g = (LOUD / mean) ** SQUEEZE; l *= g; r *= g; }
      const need = Math.min(1, CEILING / Math.max(1e-9, Math.abs(l), Math.abs(r)));
      if (need <= this.held) { this.held = need; this.holding = WINDOW; }
      else if (this.holding > 0) this.holding--;
      else this.held = Math.min(need, this.held + (1 - this.held) * this.recover);
      this.sum += this.held - this.lows[this.at]!;
      this.lows[this.at] = this.held;
      const gain = this.sum / WINDOW;
      left[i] = this.delayL[this.at]! * gain;
      right[i] = this.delayR[this.at]! * gain;
      this.delayL[this.at] = l;
      this.delayR[this.at] = r;
      this.at = (this.at + 1) % WINDOW;
    }
    // Adding and subtracting for hours leaves a trace.
    this.sum = this.lows.reduce((t, x) => t + x, 0);
  }
}

/** The mass of what is too small and too many to be heard one by one: gravel above, rumble below. */
class Bed {
  private target = 0; private level = 0; private sway = 0;
  private readonly low: Filter; private readonly gravel: Filter;
  private readonly rise: number; private readonly fall: number; private readonly wander: number;
  private readonly gains: [number, number];
  constructor(rate: number, private readonly hiss: Hiss) {
    this.low = new Filter(rate); this.gravel = new Filter(rate);
    this.low.tune(85, 0.9); this.gravel.tune(420, 0.8);
    this.gains = [noiseGain(110, rate), 0.3 * noiseGain(525, rate)];
    this.rise = 1 - Math.exp(-1 / (0.05 * rate));
    this.fall = Math.exp(-1 / (0.28 * rate));
    this.wander = 1 - Math.exp(-1 / (0.03 * rate));
  }
  feed(level: number): void { this.target = Math.max(this.target, Math.min(1, level)); }
  render(left: Float32Array, right: Float32Array, send: Float32Array): void {
    if (this.target < 1e-4 && this.level < 1e-4) return;
    for (let i = 0; i < left.length; i++) {
      this.target *= this.fall;
      this.level += (this.target - this.level) * this.rise;
      // Its strength wanders, as things fall in bunches.
      this.sway += (this.hiss.next() * 9 - this.sway) * this.wander;
      const x = this.level * (1 + 0.5 * Math.max(-1, Math.min(1, this.sway)))
        * (this.low.low(this.hiss.next()) * this.gains[0] + this.gravel.band(this.hiss.next()) * this.gains[1]);
      left[i]! += x * 0.7;
      right[i]! += x * 0.7;
      send[i]! += x * 0.3;
    }
  }
}

const ROOM_SHARE = 0.09;

export class Synth {
  private readonly hiss = new Hiss();
  private readonly voices: Voice[];
  private readonly room: Room;
  private readonly bed: Bed;
  private readonly highL: Highpass; private readonly highR: Highpass;
  private readonly master: Master;
  private send = new Float32Array(128);
  private volume = 0;
  private wanted = 1;
  private readonly glide: number;

  constructor(readonly sampleRate: number) {
    this.voices = Array.from({ length: POOL }, () => new Voice(sampleRate, this.hiss));
    this.room = new Room(sampleRate, 0.42);
    this.bed = new Bed(sampleRate, this.hiss);
    this.highL = new Highpass(32, sampleRate);
    this.highR = new Highpass(32, sampleRate);
    this.master = new Master(sampleRate);
    this.glide = 1 - Math.exp(-1 / (0.025 * sampleRate));
  }

  get sounding(): number { return this.voices.reduce((n, v) => n + (v.alive ? 1 : 0), 0); }

  /** 0..1, reached within a tenth of a second. */
  setVolume(volume: number): void { this.wanted = volume; }

  /** False if louder voices left no room for it. */
  strike(s: Strike): boolean {
    // One number that is none would stay in the room for ever.
    if (!(s.gain > SILENCE) || ![s.gain, s.size, s.pan, s.hardness, s.rate, s.delay, s.seed].every(Number.isFinite)) return false;
    let quietest: Voice | null = null, sounding = 0;
    for (const v of this.voices) {
      if (!v.alive) continue;
      sounding++;
      if (!quietest || v.level < quietest.level) quietest = v;
    }
    if (sounding >= MOST_VOICES) {
      if (quietest!.level >= s.gain) return false;
      quietest!.release();
    }
    const idle = this.voices.find((v) => !v.busy);
    if (!idle) return false;
    idle.start(s, voicingOf(s));
    return true;
  }

  /** What falls in masses, 0..1. Fades by itself unless it is fed. */
  rumble(level: number): void { this.bed.feed(level); }

  /** Fills both channels. */
  render(left: Float32Array, right: Float32Array): void {
    if (this.send.length !== left.length) this.send = new Float32Array(left.length);
    const { send } = this;
    left.fill(0); right.fill(0); send.fill(0);
    for (const v of this.voices) if (v.busy) v.render(left, right, send);
    this.bed.render(left, right, send);
    this.room.render(send, left, right, ROOM_SHARE);
    this.highL.run(left);
    this.highR.run(right);
    this.master.run(left, right);
    for (let i = 0; i < left.length; i++) {
      this.volume += (this.wanted - this.volume) * this.glide;
      left[i]! *= this.volume;
      right[i]! *= this.volume;
    }
  }
}
