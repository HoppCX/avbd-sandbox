// Leads a visitor through the stops of the tour. It says which scene is on, how fast time passes, where the camera looks and what the caption says; the
// application does the rest (TourHost). It never takes anything away: whoever touches the scene has it, and the tour waits.
import type { Signal } from '@preact/signals';
import type { CameraDesc, SolverParams, Vec3 } from '../../scene/types.ts';
import { Swing } from '../director.ts';
import { sceneOf, viewOf, type Beat, type Stop } from './stops.ts';

export interface TourState {
  /** Counted from 0. */
  stop: number;
  count: number;
  /** "Fig. 13" */
  figure: string | null;
  text: string;
  /**
   * 'aside': the visitor plays with the scene and the tour waits. 'over': the last stop has been shown, and the scene stays.
   */
  mode: 'playing' | 'paused' | 'aside' | 'over';
}

export interface TourHost {
  /** Puts a scene on, at its first tick, as soon as it can run; the present one goes on until then. False if something else has come in between. */
  show(scene: string, options: Readonly<Record<string, number>>): Promise<boolean>;
  /** Gets a scene ready behind the present one. */
  prepare(scene: string, options: Readonly<Record<string, number>>): void;
  /** Its solver is compiled and all of it is there. */
  readonly running: boolean;
  readonly tick: number;
  readonly tickLength: number;
  readonly bodies: number;
  /** How far the body that the scene's camera travels with has come. */
  readonly drift: Vec3;
  /** The scene's own opening view, and the one on the screen. */
  readonly opening: CameraDesc;
  readonly view: CameraDesc;
  /** Jumps to a view, without a move. */
  cut(view: CameraDesc): void;
  /** Lets time run backwards to a tick. False if that is not possible. */
  wind(tick: number): boolean;
  readonly winding: boolean;
  setMethod(method: SolverParams['method']): void;
  setPlaying(on: boolean): void;
  /** The panels of the application, which the tour hides while it leads. */
  setPanels(shown: boolean): void;
  /** A move back to the view of the tour after the visitor had the camera. */
  returnView(): void;
  /** The tour has nothing more to say. */
  ended(): void;
  /** A phone, or a computer that asks for care. */
  readonly small: boolean;
  /** Judging by what the present scene costs, the graphics card would not keep up with the largest one. */
  readonly strained: boolean;
  /** The visitor wants less motion: cuts instead of moves. */
  readonly calm: boolean;
}

/** Seconds to read a text without haste: some to find it, some for every character. */
export const readingTime = (text: string): number => 1.2 + text.length / 17;
/** A beat that waits for a tick waits so many times as long as that should take, and so many seconds more, before the tour goes on without it. */
const PATIENCE = 4, GRACE = 8;
/** Seconds into a stop at which the next one is prepared: not while everybody looks at the change. */
const AHEAD = 2.5;
/** Seconds into a stop from which "back" means its beginning and not the stop before. */
const AGAIN = 4;
/** Share of the wanted pace below which a computer counts as slow. */
const SLOW = 0.7;
/** Per second: how closely the camera travels with a body. */
const TRAVEL = 3;

export class Tour {
  private stop = -1;
  private beat = 0;
  /** Seconds spent on the present beat, and on the present stop. */
  private age = 0;
  private stopAge = 0;
  private startTick = 0;
  /** The age at which the beat's tick came. */
  private reachedAt = Infinity;
  /** The scene of the present stop is on the screen. */
  private there = false;
  /** Another scene, or the same one started anew, has taken its place. */
  private lost = false;
  private asked = false;
  private light = false;
  private swing: Swing | null = null;
  private travel: Swing | null = null;
  private lead: CameraDesc | null = null;
  private methodDue: SolverParams['method'] | null = null;
  private method: SolverParams['method'] = 'avbd';
  /** Bumped by every change of stop; whoever finds it changed after waiting has been overtaken. */
  private turn = 0;
  private lastPace = 0;

  constructor(private readonly stops: readonly Stop[], private readonly host: TourHost, private readonly state: Signal<TourState | null>) {}

  /** It leads: the camera and the pace are its own. */
  get leading(): boolean { const mode = this.state.peek()?.mode; return mode === 'playing' || mode === 'paused'; }
  /** The scene of the present stop is on the screen, and its caption below it. */
  get arrived(): boolean { return this.there; }
  get active(): boolean { return this.state.peek() !== null; }

  /** Simulated seconds per real second, or null if that is up to the visitor. */
  get pace(): number | null {
    if (!this.leading) return null;
    return this.there ? (this.now.pace ?? 1) : this.lastPace;
  }

  /** Where to look, or null if that is up to the scene or the visitor. */
  get view(): CameraDesc | null { return this.leading && this.there ? this.lead : null; }

  private get now(): Beat { return this.stops[this.stop]!.beats[this.beat]!; }

  // ----------------------------------------------------------------------------------------------------------- what visitors do

  begin(): void {
    this.light = this.host.small;
    this.lastPace = 0;
    this.go(0);
  }

  /** Pauses, goes on, or comes back to the visitor who has been playing. */
  toggle(): void {
    const mode = this.state.peek()?.mode;
    if (mode === 'playing') {
      this.set({ mode: 'paused' });
      this.host.setPlaying(false);
    } else if (mode === 'paused' || mode === 'aside') this.resume();
    else if (mode === 'over') this.begin();
  }

  forward(): void {
    if (!this.active) return;
    if (this.stop + 1 < this.stops.length) this.go(this.stop + 1);
    else this.finish();
  }

  back(): void {
    if (!this.active) return;
    this.go(this.stopAge > AGAIN && this.there ? this.stop : Math.max(0, this.stop - 1));
  }

  /** The visitor has touched something, and has it all. */
  stepAside(): void {
    if (!this.leading) return;
    this.set({ mode: 'aside' });
    this.host.setPlaying(true);
    this.host.setPanels(true);
  }

  /** The scene on the screen is not the tour's any more. */
  lose(): void {
    if (!this.active) return;
    this.lost = true;
    this.stepAside();
  }

  leave(): void {
    if (!this.active) return;
    this.turn++;
    if (this.method !== 'avbd' && !this.lost) this.host.setMethod('avbd');
    this.method = 'avbd';
    this.state.value = null;
    this.host.setPlaying(true);
    this.host.setPanels(true);
    this.host.ended();
  }

  private resume(): void {
    const aside = this.state.peek()!.mode === 'aside';
    this.host.setPanels(false);
    if (this.lost || (aside && !this.there)) {
      this.go(this.stop);
      return;
    }
    this.set({ mode: 'playing' });
    this.host.setPlaying(true);
    if (aside) this.host.returnView();
  }

  // ------------------------------------------------------------------------------------------------------------------ the story

  private go(stop: number): void {
    const turn = ++this.turn, from = this.stops[this.stop], next = this.stops[stop]!;
    if (from && this.there) this.lastPace = this.now.pace ?? 1;
    this.stop = stop;
    this.there = false;
    this.lost = false;
    this.host.setPlaying(true);
    this.host.setPanels(false);
    // The caption of a stop that is over stays until the next scene is there, unless somebody has asked for the change.
    this.set({ stop, mode: 'playing' });
    void this.host.show(next.scene, sceneOf(next, this.light)).then((shown) => {
      if (turn !== this.turn) return;
      if (shown) this.arrive();
      else this.lose();
    });
  }

  private arrive(): void {
    this.there = true;
    this.beat = -1;
    this.stopAge = 0;
    this.asked = false;
    this.method = 'avbd';
    this.travel = null;
    this.swing = null;
    this.next();
  }

  private next(): void {
    const stop = this.stops[this.stop]!;
    if (this.beat + 1 >= stop.beats.length) {
      this.forward();
      return;
    }
    this.beat++;
    this.age = 0;
    this.reachedAt = Infinity;
    const { now, host } = this;
    if (now.method && now.method !== this.method) this.methodDue = now.method;
    if (now.back !== undefined) host.wind(now.back);
    this.startTick = now.back ?? host.tick;
    if (now.say !== undefined) this.set({ text: now.say.replace('{blocks}', (host.bodies - 1).toLocaleString('en')), figure: stop.figure ?? null });
    if (now.view === undefined) this.lead = null;
    else {
      // Whoever wants less motion gets the end of the move at once.
      const from = host.calm ? now.view : now.from;
      if (from) {
        const start = viewOf(from, host.opening);
        this.swing = new Swing(start);
        this.travel = null;
        host.cut(start);
      }
      this.swing ??= new Swing(host.view);
      this.look(0);
    }
  }

  /** Once per frame, `dt` real seconds after the last one. */
  update(dt: number): void {
    if (this.state.peek()?.mode !== 'playing' || !this.there || !this.host.running) return;
    this.stopAge += dt;
    this.look(dt);
    if (this.host.winding) return;
    this.age += dt;
    if (this.methodDue) {
      this.host.setMethod(this.method = this.methodDue);
      this.methodDue = null;
    }
    if (this.stopAge > AHEAD && !this.asked) {
      this.asked = true;
      this.light ||= this.host.strained;
      const ahead = this.stops[this.stop + 1];
      if (ahead) this.host.prepare(ahead.scene, sceneOf(ahead, this.light));
    }
    if (this.over()) this.next();
  }

  private look(dt: number): void {
    const { now, host } = this;
    if (now.view === undefined || !this.swing) return;
    const still: CameraDesc = { target: host.drift, distance: 1, yaw: 0, pitch: 0 };
    this.travel ??= new Swing(still);
    const about = host.calm ? host.drift : this.travel.towards(still, dt, TRAVEL).target;
    const { target, ...rest } = this.swing.towards(viewOf(now.view, host.opening), dt, 4.7 / (now.over ?? 4));
    this.lead = { ...rest, target: [target[0] + about[0], target[1] + about[1], target[2] + about[2]] };
  }

  private over(): boolean {
    const { now, age, host } = this, pace = now.pace ?? 1;
    const least = Math.max(now.seconds ?? 0, now.say === undefined ? 0 : readingTime(now.say));
    if (now.until === undefined) return age >= least;
    const due = ((now.until - this.startTick) * host.tickLength) / pace, reached = host.tick >= now.until;
    if (reached) this.reachedAt = Math.min(this.reachedAt, age);
    if (!reached && age < Math.max(least, due * PATIENCE + GRACE)) return false;
    // Only a beat at full speed says something about the computer: slow motion runs smoothly anywhere.
    if (pace >= 1 && due > 1 && this.reachedAt > due / SLOW) this.light = true;
    return age >= least;
  }

  private finish(): void {
    this.set({ mode: 'over' });
    this.host.setPlaying(true);
    this.host.setPanels(true);
  }

  private set(patch: Partial<TourState>): void {
    this.state.value = { stop: 0, figure: null, text: '', mode: 'playing', ...this.state.peek(), count: this.stops.length, ...patch };
  }
}
