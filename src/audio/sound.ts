// Sound for the visitor who asks for it. Nothing is loaded and no audio device is opened before that.
import type { Vec3 } from '../scene/types.ts';
import type { Impact } from '../sim/types.ts';
import type { Ear, Listener } from './strikes.ts';
import type { ToolSound } from './timbres.ts';
import type { Message } from './worklet.ts';
import workletUrl from './worklet.ts?worker&url';

/** Of what the tools do, against the blows of the world. */
const TOOL_LEVEL: Record<ToolSound, number> = { grab: 0.05, release: 0.04, throw: 0.09, spawn: 0.08, remove: 0.08, blast: 0.55, cut: 0.05, link: 0.12 };
/** Seconds in which the sound fades before the device is let go. */
const FADE = 0.15;

export class Sound {
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private wanted = false;
  /** Once is enough, also if it failed. */
  private opened = false;
  /** What turns blows into sounds. Fetched with the synthesiser. */
  private listener: Listener | null = null;
  private placeAt: typeof import('./strikes.ts').placeAt | null = null;
  private quiet = 0;

  constructor() {
    // The device rests while nobody looks at the page.
    document.addEventListener('visibilitychange', () => this.settle());
    // Browsers only let a page be heard after the visitor has touched it. A choice remembered from the last visit waits for that.
    // For a finger that is when it is lifted, for a mouse when the button goes down.
    for (const type of ['pointerdown', 'pointerup', 'keydown'] as const) window.addEventListener(type, () => { if (this.context?.state !== 'running') this.settle(); }, true);
  }

  /** The node that plays, for the automated checks. */
  get output(): AudioWorkletNode | null { return this.node; }
  /** True if anything played now would be heard. */
  get audible(): boolean { return this.wanted && !document.hidden && this.node !== null && this.context?.state === 'running'; }

  set(on: boolean): void {
    this.wanted = on;
    this.settle();
  }

  /** What happened in the world, as SimWorld.takeImpacts gives it. `tick` is the length of a tick in seconds. */
  hear(impacts: readonly Impact[], ear: Ear, tick: number): void {
    if (!this.audible || !this.listener || impacts.length === 0) return;
    const { strikes, rumble } = this.listener.hear(impacts, ear, tick);
    if (strikes.length > 0 || rumble > 0) this.send({ strikes, rumble });
  }

  /** What a tool did, there or, without a place, in the visitor's own hand. */
  tool(sound: ToolSound, ear: Ear, at?: Vec3): void {
    if (!this.audible) return;
    const { pan, near } = at && this.placeAt ? this.placeAt(at, ear) : { pan: 0, near: 1 };
    this.send({ strikes: [{ timbre: sound, size: 1, gain: TOOL_LEVEL[sound] * near, pan, hardness: 0.8, rate: sound === 'blast' ? ear.rate : 1, delay: 0, seed: Math.random() }], rumble: 0 });
  }

  /** Another world is up. */
  clear(): void { this.listener?.clear(); }

  private send(message: Message): void { this.node?.port.postMessage(message); }

  /** Brings the device in line with what is wanted now. */
  private settle(): void {
    const on = this.wanted && !document.hidden;
    clearTimeout(this.quiet);
    if (on && !this.context) {
      // Without a gesture the context would start suspended, with a warning in the console.
      if (this.opened || navigator.userActivation?.hasBeenActive === false) return;
      this.opened = true;
      this.open().catch((reason: unknown) => { console.warn('Sound is not available:', reason); });
      return;
    }
    if (!this.context) return;
    this.send({ volume: on ? 1 : 0 });
    if (on) void this.context.resume();
    else this.quiet = window.setTimeout(() => void this.context?.suspend(), FADE * 1000);
  }

  private async open(): Promise<void> {
    const context = new AudioContext({ latencyHint: 'interactive' });
    // Resumed before the first wait: Safari only allows it in the same turn as the gesture.
    void context.resume();
    const [{ Listener, placeAt }] = await Promise.all([import('./strikes.ts'), context.audioWorklet.addModule(workletUrl)]);
    this.listener = new Listener();
    this.placeAt = placeAt;
    this.node = new AudioWorkletNode(context, 'plate-synth', { numberOfInputs: 0, outputChannelCount: [2] });
    this.node.connect(context.destination);
    this.context = context;
    this.settle();
  }
}

const KEY = 'avbd.sound';

/** What the visitor chose last time. Browsers that keep nothing stay silent. */
export function soundRemembered(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function rememberSound(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // Then it is asked for again next time.
  }
}
