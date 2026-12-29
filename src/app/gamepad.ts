// Gamepads: which one is in use, what its sticks and buttons say, and what is printed on them. Browsers report the usual ones in one arrangement
// (https://w3c.github.io/gamepad/#remapping), so there is nothing to set up.

export type PadFamily = 'xbox' | 'playstation' | 'switch' | 'other';
export interface PadNames { action: string; triggers: readonly [string, string]; shoulders: readonly [string, string]; back: string; start: string }
interface Stick { x: number; y: number }

/** Sticks with y up, as in SceneRuntime.input. */
export interface PadReading {
  family: PadFamily;
  /** Somebody has moved or pressed something since the last look. */
  touched: boolean;
  left: Stick;
  right: Stick;
  /** The right trigger minus the left one. */
  triggers: number;
  cross: Stick;
  action: boolean;
  shoulders: readonly [boolean, boolean];
  back: boolean;
  start: boolean;
}

const NAMES: Readonly<Record<PadFamily, PadNames>> = {
  xbox: { action: 'A', triggers: ['LT', 'RT'], shoulders: ['LB', 'RB'], back: 'View', start: 'Menu' },
  playstation: { action: '\u2715', triggers: ['L2', 'R2'], shoulders: ['L1', 'R1'], back: 'Create or Share', start: 'Options' },
  switch: { action: 'B', triggers: ['ZL', 'ZR'], shoulders: ['L', 'R'], back: '\u2212', start: '+' },
  other: { action: 'Lowest button', triggers: ['Left trigger', 'Right trigger'], shoulders: ['Left shoulder', 'Right shoulder'], back: 'Back', start: 'Start' },
};
export const padNames = (family: PadFamily): PadNames => NAMES[family];

/** Browsers give the name of the device, the numbers of its maker and model, or both. */
export function familyOf(id: string): PadFamily {
  if (/\b054c\b|dual ?(sense|shock)|playstation|\bps[2-5]\b/i.test(id)) return 'playstation';
  if (/\b057e\b|nintendo|switch|joy-?con|^pro controller/i.test(id)) return 'switch';
  return /\b045e\b|x-?box|xinput/i.test(id) ? 'xbox' : 'other';
}

/** Sticks rest up to this far from the middle, and some do not reach their edge. */
const DEAD = 0.12;
const FULL = 0.96;

/** Takes the dead zone out of a deflection, which then starts at 0, and makes small ones finer. The direction stays. */
export function shape(x: number, y: number): Stick {
  const length = Math.hypot(x, y), t = Math.min(1, (length - DEAD) / (FULL - DEAD));
  if (!(t > 0)) return { x: 0, y: 0 };
  const scale = t ** 1.5 / length;
  return { x: x * scale, y: y * scale };
}

/** What an axis says if the other one of its stick does something else: a thumb hardly ever pushes straight. */
export const lone = (along: number, across: number): number => Math.sign(along) * Math.max(0, Math.abs(along) - Math.abs(across) / 2);

/** Movements and presses that count as a hand, not as a stick that trembles. */
const TOUCH = 0.15;

interface Known {
  id: string;
  /** Axes and buttons when they last counted as touched. */
  noted: number[];
  /** Buttons that were down when the pad was first seen. They count once they have been let go of. */
  stale: Set<number>;
}

export class Gamepads {
  private readonly known = new Map<number, Known>();
  private current = -1;

  constructor(private readonly list: () => readonly (Gamepad | null)[] = connected) {}

  /** The pad that was touched last, or null without one. */
  poll(): PadReading | null {
    const pads = this.list().filter((pad) => pad?.connected) as Gamepad[];
    for (const index of this.known.keys()) if (!pads.some((pad) => pad.index === index)) this.known.delete(index);
    let touched = false;
    for (const pad of pads) {
      if (!this.touch(pad)) continue;
      touched = true;
      this.current = pad.index;
    }
    const pad = pads.find((p) => p.index === this.current) ?? pads[0];
    if (!pad) return null;
    this.current = pad.index;
    return { ...this.read(pad), touched };
  }

  /** Whatever is held down now has to be let go of before it counts again. */
  forget(): void { this.known.clear(); }

  private touch(pad: Gamepad): boolean {
    const now = [...pad.axes, ...pad.buttons.map((b) => b.value)];
    let known = this.known.get(pad.index);
    if (known?.id !== pad.id) {
      known = { id: pad.id, noted: now, stale: new Set(pad.buttons.flatMap((b, i) => (b.pressed ? [i] : []))) };
      this.known.set(pad.index, known);
      // Browsers hide a pad until somebody presses something on it.
      return known.stale.size > 0;
    }
    for (const i of known.stale) if (!pad.buttons[i]?.pressed) known.stale.delete(i);
    const { noted } = known;
    if (!now.some((v, i) => Math.abs(v - (noted[i] ?? 0)) > TOUCH)) return false;
    known.noted = now;
    return true;
  }

  private read(pad: Gamepad): Omit<PadReading, 'touched'> {
    const stale = this.known.get(pad.index)?.stale;
    // Of a pad in an arrangement of its own only the first stick and the first button are where one would look for them.
    const usual = pad.mapping === 'standard';
    const value = (i: number): number => (stale?.has(i) || (!usual && i > 0) ? 0 : (pad.buttons[i]?.value ?? 0));
    const down = (i: number): boolean => value(i) > 0 && pad.buttons[i]!.pressed;
    const stick = (i: number): Stick => shape(pad.axes[i] ?? 0, -(pad.axes[i + 1] ?? 0));
    const pull = (i: number): number => shape(value(i), 0).x;
    return {
      family: familyOf(pad.id), left: stick(0), right: usual ? stick(2) : { x: 0, y: 0 }, triggers: pull(7) - pull(6),
      cross: { x: Number(down(15)) - Number(down(14)), y: Number(down(12)) - Number(down(13)) },
      action: down(0), shoulders: [down(4), down(5)], back: down(8), start: down(9),
    };
  }
}

/** Pages in a frame may not be allowed to ask. */
function connected(): readonly (Gamepad | null)[] {
  try {
    return navigator.getGamepads?.() ?? [];
  } catch {
    return [];
  }
}
