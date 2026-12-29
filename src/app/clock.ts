// How time passes for the visitor: at the chosen speed, slowly while a key is held, backwards, or not at all. Every change of pace is a short glide.
import type { Mark, Past, SimWorld } from '../sim/types.ts';
import type { AppState } from './state.ts';

/** Share of the chosen speed while the key for slow motion is held. */
export const SLOW = 0.1;
/** Per second: how fast the pace closes in on what it should be. */
const GLIDE = 11;
/** Running backwards gains speed for as long as the key is held, from real time to this many times that, over these seconds. */
const HURRY = 3;
const HURRY_AFTER = 1.5;
const HURRY_TIME = 2.5;
/** Per second: how closely the past follows a finger on the bar. Smooths out the steps in which pointers move. */
const FOLLOW = 28;
/** Seconds that taking back an action may take. */
const UNDO_TIME = 0.45;

/** What the past is on show for. */
type Trip =
  /** The key or the button is held. */
  | { kind: 'rewind'; held: number }
  /** Somebody has hold of the bar, or let go of it while the world is paused. `to` is where the finger is, in ticks. */
  | { kind: 'drag'; to: number }
  /** On the way back to the moment before an action. */
  | { kind: 'undo'; mark: Mark; pace: number }
  /** On the way back to a tick by itself, over some seconds. */
  | { kind: 'wind'; to: number; pace: number }
  /** Shows it all again up to the present, for a film. */
  | { kind: 'replay'; done: () => void }
  | { kind: 'rest' };

export interface ClockHost {
  world(): SimWorld | null;
  /** The world has gone back to the end of a tick, of which `phase` has been shown. */
  returned(tick: number, phase: number): void;
}

export class Clock {
  /** Simulated seconds per real second at this moment, negative on the way back. */
  pace = 1;
  private trip: Trip | null = null;
  private slow = false;
  /** The world has been paused, which takes no glide in either direction: whoever pauses means this very moment. */
  private paused = false;
  /** Part of the present tick that has been shown, see Loop. */
  private phase = 1;

  constructor(private readonly state: AppState, private readonly host: ClockHost, private readonly calm: () => boolean) {}

  /** The past is on show. */
  get travelling(): boolean { return this.trip !== null; }

  /** Someone is winding time back with a key or a finger right now. */
  get winding(): boolean { return this.trip?.kind === 'rewind' || this.trip?.kind === 'undo' || this.trip?.kind === 'wind'; }

  /** The last seconds are shown once more, for a film. */
  get replaying(): boolean { return this.trip?.kind === 'replay'; }

  /** Seconds the visitor can go back, and how far back the picture is. Null in worlds without a past. */
  get reach(): { behind: number; ahead: number } | null {
    const world = this.host.world(), past = world?.past;
    if (!past || past.last < past.first) return null;
    const { dt } = world.params, at = past.at ?? past.last;
    return { behind: (at - past.first) * dt, ahead: (past.last - at) * dt };
  }

  /** Once per frame, before the ticks. `phase` is what the loop has shown of the present tick. Returns the pace for the loop: 0 while the past is on show. */
  advance(dt: number, wanted: number, phase: number): number {
    this.phase = phase;
    const past = this.host.world()?.past;
    if (!past) {
      this.trip = null;
      this.glide(dt, this.slow ? wanted * SLOW : wanted);
      return this.pace;
    }
    if (this.trip) return this.travel(this.trip, past, dt);
    this.glide(dt, this.slow ? wanted * SLOW : wanted);
    return this.pace;
  }

  /** Slow motion for as long as it is held. */
  hold(slow: boolean): void { this.slow = slow; }

  /** Stands still at once, without a glide: whoever asks for a single tick gets one. */
  halt(): void { this.pace = 0; }

  /** Runs backwards for as long as it is held. False if there is nothing to go back to. */
  rewind(held: boolean): boolean {
    if (!held) {
      if (this.trip?.kind === 'rewind') this.leave();
      return true;
    }
    if (this.trip?.kind === 'rewind') return true;
    if (!this.enter()) return false;
    this.trip = { kind: 'rewind', held: 0 };
    return true;
  }

  /** The bar is held `ahead` seconds before the latest moment, or let go of. */
  drag(ahead: number | null): void {
    const world = this.host.world(), past = world?.past;
    if (ahead === null) {
      if (this.trip?.kind !== 'drag') return;
      past?.show(this.trip.to);
      this.leave();
      return;
    }
    if (!past || (this.trip?.kind !== 'drag' && !this.enter())) return;
    this.trip = { kind: 'drag', to: past.last - ahead / world.params.dt };
  }

  /** One tick back, and pause there. */
  back(): void {
    const past = this.host.world()?.past;
    if (!past || !this.enter()) return;
    this.state.playing.value = false;
    this.trip = { kind: 'rest' };
    past.show(Math.max(past.first, Math.ceil(past.at! - 1e-3) - 1));
  }

  /** Winds back to a mark. False when the history does not reach that far any more. */
  undo(mark: Mark): boolean {
    const world = this.host.world(), past = world?.past;
    if (!past || mark.tick < past.first) return false;
    const present = past.at ?? past.last;
    if (this.calm() || present - mark.tick < 2) {
      this.trip = null;
      const done = past.revert(mark);
      if (done) this.host.returned(mark.tick, 1);
      return done;
    }
    if (!this.enter()) return false;
    this.trip = { kind: 'undo', mark, pace: Math.max(1, ((present - mark.tick) * world.params.dt) / UNDO_TIME) };
    return true;
  }

  /** Winds back to a tick, or as far as the past goes, and lets time go on from there. False if there is nothing to go back to. */
  wind(tick: number, seconds: number): boolean {
    const world = this.host.world(), past = world?.past;
    if (!past || past.first > past.last || !this.enter()) return false;
    const to = Math.max(tick, past.first);
    if (this.calm()) {
      past.show(to);
      this.settle();
    } else this.trip = { kind: 'wind', to, pace: (past.at! - to) / seconds };
    return true;
  }

  /** Shows the last `seconds` again. `done` is called at the end, or when somebody interferes. */
  replay(seconds: number, done: () => void): boolean {
    const world = this.host.world(), past = world?.past;
    if (!past || past.last - past.first < 2) return false;
    this.trip = { kind: 'replay', done };
    past.show(Math.max(past.first, past.last - seconds / world.params.dt));
    return true;
  }

  /** Ends a replay early. The world is still in the present. */
  finish(): void {
    if (this.trip?.kind !== 'replay') return;
    const past = this.host.world()?.past;
    past?.show(past.last);
    this.settle();
  }

  /** Whatever happens next happens to the moment on show. Call before anything that changes the world. */
  settle(): void {
    const past = this.host.world()?.past, { trip } = this;
    this.trip = null;
    if (past && past.at !== null) {
      const { alpha } = past;
      this.host.returned(past.resume(), alpha);
    }
    if (trip?.kind === 'replay') trip.done();
  }

  /** Another world. `rest`: its time starts from a standstill, and not at the chosen speed. */
  reset(rest = false): void {
    const { trip } = this;
    this.trip = null;
    this.phase = 1;
    this.pace = rest ? 0 : this.state.speed.peek();
    if (trip?.kind === 'replay') trip.done();
  }

  private glide(dt: number, wanted: number): void {
    if (wanted === 0 || this.paused) this.pace = wanted;
    this.paused = wanted === 0;
    this.pace += (wanted - this.pace) * (this.calm() ? 1 : 1 - Math.exp(-GLIDE * dt));
    // Arrives rather than creeps. A tick more or less a minute is nothing one sees, but a pace of exactly one keeps step with the display.
    if (Math.abs(this.pace - wanted) < 0.004 * Math.max(wanted, SLOW)) this.pace = wanted;
  }

  /** Puts the past on show, at the very picture that is on the screen. */
  private enter(): boolean {
    const past = this.host.world()?.past;
    if (!past || past.last <= past.first) return false;
    if (this.trip?.kind === 'replay') this.trip.done();
    if (past.at === null) {
      past.show(past.last - 1 + this.phase);
      this.pace = 0;
    }
    return true;
  }

  /** Lets go: a running world goes on from here, a paused one stays, and can still be taken forward again. */
  private leave(): void {
    if (!this.state.playing.peek()) {
      this.trip = { kind: 'rest' };
      return;
    }
    this.settle();
    this.pace = Math.max(0, this.pace);
  }

  private travel(trip: Trip, past: Past, dt: number): number {
    const world = this.host.world()!, length = world.params.dt, at = past.at ?? past.last;
    switch (trip.kind) {
      case 'rewind': {
        trip.held += dt;
        const hurry = Math.min(1, Math.max(0, (trip.held - HURRY_AFTER) / HURRY_TIME));
        const speed = (1 + (HURRY - 1) * hurry * hurry * (3 - 2 * hurry)) * (this.slow ? SLOW : 1);
        this.glide(dt, -speed);
        past.show(at + (this.pace * dt) / length);
        break;
      }
      case 'drag': {
        const next = at + (trip.to - at) * (1 - Math.exp(-FOLLOW * dt));
        past.show(Math.abs(trip.to - next) < 0.02 ? trip.to : next);
        break;
      }
      case 'undo': {
        const next = at - (trip.pace * dt) / length;
        if (next > trip.mark.tick) {
          past.show(next);
          break;
        }
        this.trip = null;
        past.revert(trip.mark);
        this.host.returned(trip.mark.tick, 1);
        break;
      }
      case 'wind': {
        // Slows down towards the moment it goes back to.
        const left = at - trip.to, next = at - trip.pace * dt * Math.min(1.35, 0.12 + (2.2 * left) / Math.max(1, trip.pace));
        past.show(Math.max(trip.to, next));
        if (next <= trip.to + 0.05) this.settle();
        break;
      }
      case 'replay': {
        const next = at + (this.state.speed.peek() * (this.slow ? SLOW : 1) * dt) / length;
        past.show(next);
        if (next < past.last) break;
        this.settle();
        break;
      }
      case 'rest': if (this.state.playing.peek()) this.settle(); break;
    }
    return 0;
  }
}
