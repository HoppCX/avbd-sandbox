// Pointer, wheel, keys and gamepads, sorted into camera moves, tool strokes and steering.
//
//   left button or one finger   the tool; turns the camera where the tool has nothing to work on, with Shift: moves it
//   right button, Alt + left    turns the camera, with Shift: moves it
//   middle button               moves the camera
//   wheel, pinch                closer and further away
//   while a body is held        the wheel or a pinch moves it away and closer, the right button, Shift or two twisting fingers turn it
//   W A S D Q E, arrows         fly, unless the scene steers something with these keys. While a piece is about to be set, E and Q turn it, and
//                               fly only with the right button down
//   double click or tap, F      look at the point under the cursor; back to the opening view where there is nothing
//   Enter                       the tool, in the middle of the view, once the Tab key has brought the focus to the canvas; what it holds
//                               follows the view, Page Up and Page Down move it away and closer, Shift with the arrows turns it
//   Escape                      calls a stroke off
//
// What a scene steers comes from the letters, the arrows, the pads on the screen and a gamepad, and all of them add up. The arrows are the second
// stick of a scene that has one, and the same as W A S D in all others. Whatever part of a gamepad the scene leaves alone moves the camera:
//
//   left stick, right stick     fly, turn
//   triggers                    closer and further away
//   cross                       turns, in any scene
//   Back, Start, shoulders      the opening view, pause, slow motion and rewind
import type { Controls } from '../scene/types.ts';
import type { OrbitCamera } from './camera.ts';
import { Gamepads, lone, type PadReading } from './gamepad.ts';
import type { AppActions, AppState, Sticks } from './state.ts';
import type { Tools } from './tools.ts';

/** `handle`: two fingers on a body that is held. `touched`: a finger is down and may be the first of two. `waiting`: the tool is finding out whether there is something for it. */
type Gesture = 'touched' | 'waiting' | 'tool' | 'handle' | 'orbit' | 'pan' | 'pinch';
interface Point { x: number; y: number }

/** Milliseconds that a finger has to be alone, or CSS pixels it has to move, before it does something that cannot be taken back. */
const ALONE_FOR = 120;
const ALONE_AFTER = 8;
/** Milliseconds from the first touch of a double tap to the end of the second. */
const DOUBLE_TAP = 450;
/** CSS pixels per second that a held body is turned by the arrow keys, and how fast the page keys move it, as powers of e per second. */
const KEY_TURN = 160;
const KEY_REEL = 0.9;

const ARROWS: Readonly<Record<string, string>> = { arrowup: 'w', arrowleft: 'a', arrowdown: 's', arrowright: 'd' };
/** CSS pixels per second that a stick or the cross of a gamepad turns the camera, and how fast its triggers move it, as powers of e per second. */
const PAD_TURN = 380;
const PAD_ZOOM = 1.2;
const FLY_KEYS = ['w', 'a', 's', 'd', 'q', 'e'];

export class Input {
  /** Steering for SceneRuntime.input. */
  readonly drive: { x: number; y: number; action: boolean; right?: Point } = { x: 0, y: 0, action: false };

  private gesture: Gesture | null = null;
  private readonly pointers = new Map<number, Point>();
  /** Scale of the pinch on a trackpad so far. */
  private spread = 1;
  private readonly keys = new Set<string>();
  private pad: Sticks = { x: 0, y: 0, rx: 0, ry: 0, action: false };
  private readonly gamepads = new Gamepads();
  /** What the gamepad said a frame ago. */
  private before: PadReading | null = null;
  /** Another window has the focus, and perhaps the gamepad. */
  private away = false;
  /** The movement a tool did not want, for the camera to take over. */
  private skipped: Point = { x: 0, y: 0 };
  private velocity: Point = { x: 0, y: 0 };
  private lastMove = 0;
  private mouse: Point | null = null;
  /** The finger that has not done anything yet. */
  private touch: { at: Point; timer: number } | null = null;
  /** The last two times that a single finger came down, the latest last. */
  private taps: { at: Point; time: number }[] = [];
  /** The Enter key is down on the canvas. */
  private entered = false;
  /** Empty after a click. */
  private lastKey = '';
  private strokes = 0;
  /** From where the stroke is to the pointer, in CSS pixels. Turning a held body moves the pointer and not the hand, and a hand may change fingers. */
  private offset: Point = { x: 0, y: 0 };
  /** The right button is down: all letters fly. */
  private flying = false;
  private readonly abort = new AbortController();

  constructor(
    private readonly canvas: HTMLCanvasElement, private readonly state: AppState, private readonly camera: OrbitCamera,
    private readonly tools: Tools, private readonly focusAt: (x: number, y: number) => void,
    private readonly actions: () => Pick<AppActions, 'togglePlay' | 'resetCamera' | 'slowDown' | 'rewind'> | undefined = () => undefined,
  ) {
    const { signal } = this.abort;
    canvas.addEventListener('pointerdown', this.onDown, { signal });
    canvas.addEventListener('pointermove', this.onMove, { signal });
    canvas.addEventListener('pointerup', this.onUp, { signal });
    canvas.addEventListener('pointercancel', this.onUp, { signal });
    canvas.addEventListener('pointerleave', () => { this.mouse = null; tools.point(null); }, { signal });
    canvas.addEventListener('wheel', this.onWheel, { signal, passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) canvas.addEventListener(type, this.onTrackpad, { signal, passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    canvas.addEventListener('dblclick', (e) => { if (state.tool.value === 'grab' && this.taps.length === 0) focusAt(e.offsetX, e.offsetY); }, { signal });
    // Before the shortcuts, which listen on the same window: some keys mean something else while the camera flies.
    window.addEventListener('keydown', this.onKeyDown, { signal, capture: true });
    window.addEventListener('keyup', this.onKeyUp, { signal, capture: true });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.leaveKey();
      this.away = true;
      this.press(null);
    }, { signal });
    window.addEventListener('focus', () => { this.away = false; }, { signal });
    // Closing a sheet gives the focus back as well. Only who comes here with the Tab key wants to work without a mouse.
    canvas.addEventListener('focus', () => { if (this.lastKey === 'Tab') state.aim.value = { ...camera.middle }; }, { signal });
    canvas.addEventListener('blur', () => { this.leaveKey(); this.disarm(); }, { signal });
  }

  /** From the pads on the screen. */
  setPad(x: number, y: number, action: boolean, rx = 0, ry = 0): void { this.pad = { x, y, rx, ry, action }; }

  /** Once per frame. */
  update(dt: number): void {
    const { state, drive } = this, controls = state.controls.value, { left, right } = controls;
    const down = new Set([...this.keys].map((key) => this.meaning(key)));
    const held = (key: string): number => (down.has(key) ? 1 : 0);
    const x = held('d') - held('a'), z = held('w') - held('s'), arrows = { x: held('arrowright') - held('arrowleft'), y: held('arrowup') - held('arrowdown') };
    const gamepad = this.readGamepad(), pad = steering(gamepad, controls);
    drive.x = clamp(this.pad.x + pad.x + (left?.x ? x : 0));
    drive.y = clamp(this.pad.y + pad.y + (left?.y ? z : 0));
    const rx = clamp(this.pad.rx + pad.rx + (right?.x ? arrows.x : 0)), ry = clamp(this.pad.ry + pad.ry + (right?.y ? arrows.y : 0));
    if (right) drive.right = { x: rx, y: ry };
    else delete drive.right;
    drive.action = this.pad.action || pad.action || (controls.action !== undefined && this.keys.has(' '));
    this.showSticks({ x: drive.x, y: drive.y, rx, ry, action: drive.action });

    const turning = this.entered && this.keys.has('shift');
    if (this.entered && this.tools.holding) this.handleByKeys(held, dt);
    const fly = left ? { x: 0, z: 0 } : { x, z }, up = held('e') - held('q');
    if (!turning && (fly.x !== 0 || fly.z !== 0 || up !== 0)) this.camera.fly(fly.x, up, fly.z, dt);
    if (right && !turning) this.turn(right.x ? 0 : arrows.x, right.y ? 0 : arrows.y, dt);
    if (gamepad) this.lookAround(gamepad, dt);
    this.followAim();
  }

  /** The arrows stand for the letters unless the scene has a use of its own for them. */
  private meaning(key: string): string { return this.state.controls.value.right ? key : (ARROWS[key] ?? key); }

  private showSticks(now: Sticks): void {
    const { sticks } = this.state, was = sticks.peek();
    if ((Object.keys(now) as (keyof Sticks)[]).some((k) => now[k] !== was[k])) sticks.value = now;
  }

  // ------------------------------------------------------------------------------------------------------------------ gamepad

  private readGamepad(): PadReading | null {
    const { state } = this;
    const absent = this.away || state.ui.overlay.value !== null;
    if (absent) this.gamepads.forget();
    const now = absent ? null : this.gamepads.poll();
    if (now?.touched) state.device.value = now.family;
    else if (!now && !absent) state.device.value = 'keys';
    this.press(now);
    return now;
  }

  /** The buttons that do something once, or for as long as they are held. */
  private press(now: PadReading | null): void {
    const { before } = this, actions = this.actions();
    this.before = now;
    if (!actions) return;
    if (now?.start && !before?.start) actions.togglePlay();
    if (now?.back && !before?.back) actions.resetCamera();
    const [slow, rewind] = now?.shoulders ?? [false, false], [wasSlow, wasRewind] = before?.shoulders ?? [false, false];
    if (slow !== wasSlow) actions.slowDown(slow);
    if (rewind !== wasRewind) actions.rewind(rewind);
  }

  /** What the scene has no use for moves the camera. */
  private lookAround(pad: PadReading, dt: number): void {
    const { left, right, triggers } = this.state.controls.value;
    if (!left && !right && (pad.left.x !== 0 || pad.left.y !== 0)) this.camera.fly(pad.left.x, 0, pad.left.y, dt);
    if (!right) this.turn(pad.right.x, pad.right.y, dt);
    else this.turn(right.x ? 0 : lone(pad.right.x, pad.right.y), right.y ? 0 : lone(pad.right.y, pad.right.x), dt);
    this.turn(pad.cross.x / 2, pad.cross.y / 2, dt);
    const { x, y } = this.camera.middle;
    if (!triggers && pad.triggers !== 0) this.camera.dolly(Math.exp(-pad.triggers * PAD_ZOOM * dt), x, y);
  }

  /** Looks to the right and up. */
  private turn(x: number, y: number, dt: number): void {
    if (x !== 0 || y !== 0) this.camera.orbit(x * PAD_TURN * dt, -0.6 * y * PAD_TURN * dt);
  }

  private handleByKeys(held: (key: string) => number, dt: number): void {
    const away = held('pageup') - held('pagedown');
    if (away !== 0) this.tools.reel(Math.exp(away * KEY_REEL * dt));
    const dx = held('d') + held('arrowright') - held('a') - held('arrowleft'), dy = held('s') + held('arrowdown') - held('w') - held('arrowup');
    if (this.keys.has('shift') && (dx !== 0 || dy !== 0)) this.tools.turn(dx * KEY_TURN * dt, dy * KEY_TURN * dt);
  }

  /** Keeps the cross in the middle of the view, and the stroke of the Enter key on the cross while the camera flies. */
  private followAim(): void {
    const { aim } = this.state, at = this.camera.middle;
    if (!aim.value) return;
    if (Math.hypot(aim.value.x - at.x, aim.value.y - at.y) > 0.5) aim.value = { ...at };
    if (this.entered) this.tools.move(at.x, at.y);
    else this.tools.point(at);
  }

  private disarm(): void {
    if (!this.state.aim.value) return;
    this.state.aim.value = null;
    this.tools.point(null);
  }

  destroy(): void { this.abort.abort(); }

  // ----------------------------------------------------------------------------------------------------------------- pointers

  private readonly onDown = (e: PointerEvent): void => {
    e.preventDefault();
    this.leaveKey();
    this.lastKey = '';
    if (e.pointerType === 'touch') this.state.device.value = 'keys';
    this.canvas.focus({ preventScroll: true });
    this.disarm();
    this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    this.canvas.setPointerCapture(e.pointerId);
    // Browsers disagree on whether two taps make a double click where pages may not be zoomed.
    if (e.pointerType !== 'touch' || this.pointers.size > 1) this.taps = [];
    else this.taps = [...this.taps.slice(-1), { at: { x: e.offsetX, y: e.offsetY }, time: e.timeStamp }];
    if (this.pointers.size === 2 && this.tools.holding) {
      this.gesture = 'handle';
      return;
    }
    if (this.pointers.size === 2) {
      this.forgetTouch();
      this.tools.cancel();
      this.gesture = 'pinch';
      return;
    }
    if (this.pointers.size > 2 || this.gesture) return;
    this.velocity = { x: 0, y: 0 };
    this.flying = e.button === 2;
    if (e.button === 2 || (e.button === 0 && (e.altKey || e.ctrlKey))) this.gesture = e.shiftKey ? 'pan' : 'orbit';
    else if (e.button === 1) this.gesture = 'pan';
    else if (e.button === 0 && e.pointerType === 'touch' && this.state.tool.value !== 'grab') {
      this.gesture = 'touched';
      this.touch = { at: { x: e.offsetX, y: e.offsetY }, timer: window.setTimeout(this.commitTouch, ALONE_FOR) };
    } else if (e.button === 0) void this.beginStroke(e.offsetX, e.offsetY, e.pointerType === 'touch', e.shiftKey);
  };

  /** No second finger came: the stroke begins where the first one went down. */
  private readonly commitTouch = (): void => {
    const { touch } = this, now = [...this.pointers.values()][0];
    this.forgetTouch();
    if (!touch || this.gesture !== 'touched') return;
    void this.beginStroke(touch.at.x, touch.at.y, true);
    if (!now) return;
    this.skipped = { x: now.x - touch.at.x, y: now.y - touch.at.y };
    this.tools.move(now.x, now.y);
  };

  private forgetTouch(): void {
    if (this.touch) clearTimeout(this.touch.timer);
    this.touch = null;
  }

  /** `pan`: moves the camera instead of turning it where the tool has nothing to work on. */
  private async beginStroke(x: number, y: number, finger = false, pan = false): Promise<void> {
    this.gesture = 'waiting';
    this.skipped = { x: 0, y: 0 };
    const stroke = ++this.strokes;
    const taken = await this.tools.begin(x, y, finger);
    if (this.gesture !== 'waiting' || stroke !== this.strokes) return;
    if (taken) this.gesture = 'tool';
    else this.camera[(this.gesture = pan ? 'pan' : 'orbit')](this.skipped.x, this.skipped.y);
  }

  private readonly onMove = (e: PointerEvent): void => {
    this.tools.setFree(e.shiftKey);
    const at = { x: e.offsetX, y: e.offsetY };
    if (e.pointerType === 'mouse') {
      this.mouse = at;
      this.tools.point(this.gesture ? null : at);
    }
    const before = this.pointers.get(e.pointerId);
    if (!before) return;
    const dx = at.x - before.x, dy = at.y - before.y;
    const other = this.gesture === 'pinch' || this.gesture === 'handle' ? [...this.pointers].find(([id]) => id !== e.pointerId)?.[1] : undefined;
    if (other) {
      const spread = (p: Point): number => Math.max(20, Math.hypot(p.x - other.x, p.y - other.y));
      if (this.gesture === 'pinch') {
        this.camera.pan(dx / 2, dy / 2);
        this.camera.dolly(spread(before) / spread(at), (at.x + other.x) / 2, (at.y + other.y) / 2);
      } else {
        const angle = Math.atan2(at.y - other.y, at.x - other.x) - Math.atan2(before.y - other.y, before.x - other.x);
        this.tools.reel(spread(before) / spread(at));
        this.tools.turn(0, 0, Math.atan2(Math.sin(angle), Math.cos(angle)));
      }
    }
    this.pointers.set(e.pointerId, at);
    switch (this.gesture) {
      case 'touched': if (this.touch && Math.hypot(at.x - this.touch.at.x, at.y - this.touch.at.y) > ALONE_AFTER) this.commitTouch(); break;
      case 'tool':
        // The other button of a mouse says nothing but this when the first one is down.
        if (this.tools.holding && ((e.buttons & 2) !== 0 || e.shiftKey)) this.turnHeld(dx, dy);
        else this.stroke(at);
        break;
      case 'handle': if (e.pointerId === [...this.pointers.keys()][0]) this.stroke(at); break;
      case 'waiting':
        this.skipped = { x: this.skipped.x + dx, y: this.skipped.y + dy };
        this.tools.move(at.x, at.y);
        break;
      case 'orbit': case 'pan': {
        this.camera[this.gesture](dx, dy);
        const dt = Math.max(4, e.timeStamp - this.lastMove) / 1000;
        const mix = Math.min(1, dt * 30);
        this.velocity = { x: this.velocity.x + (dx / dt - this.velocity.x) * mix, y: this.velocity.y + (dy / dt - this.velocity.y) * mix };
        break;
      }
      default: break;
    }
    this.lastMove = e.timeStamp;
  };

  private stroke(at: Point): void { this.tools.move(at.x - this.offset.x, at.y - this.offset.y); }

  private turnHeld(dx: number, dy: number): void {
    this.tools.turn(dx, dy);
    this.offset = { x: this.offset.x + dx, y: this.offset.y + dy };
  }

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.pointers.has(e.pointerId)) return;
    // A tap is over before anything has happened.
    if (this.gesture === 'touched' && e.type === 'pointerup') this.commitTouch();
    const [first] = this.pointers.values();
    this.pointers.delete(e.pointerId);
    // One of two fingers is left, and turns the view on.
    if (this.pointers.size === 1 && this.gesture === 'pinch') {
      this.gesture = 'orbit';
      this.velocity = { x: 0, y: 0 };
    }
    if (this.pointers.size > 0) {
      // One finger of two has let go. The other one still holds the body, and the hand stays where it is.
      const [left] = this.pointers.values();
      if (this.gesture === 'handle' && first && left) {
        this.gesture = 'tool';
        this.offset = { x: this.offset.x + left.x - first.x, y: this.offset.y + left.y - first.y };
      }
      return;
    }
    this.forgetTouch();
    const [tap, again] = this.taps, near = (p: Point): boolean => Math.hypot(e.offsetX - p.x, e.offsetY - p.y) < 3 * ALONE_AFTER;
    if (tap && again && e.timeStamp - tap.time < DOUBLE_TAP && near(tap.at) && near(again.at) && this.state.tool.value === 'grab') {
      this.taps = [{ at: again.at, time: -Infinity }];
      this.focusAt(e.offsetX, e.offsetY);
    }
    // A hand that rested before letting go did not flick.
    if ((this.gesture === 'orbit' || this.gesture === 'pan') && e.timeStamp - this.lastMove < 60) this.camera.release(this.velocity.x, this.velocity.y, this.gesture);
    if (this.gesture === 'tool' || this.gesture === 'waiting') {
      if (e.type === 'pointercancel') this.tools.cancel();
      else this.tools.end();
    }
    this.gesture = null;
    this.flying = false;
    this.offset = { x: 0, y: 0 };
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // Mice report lines or large pixel steps, trackpads small ones. A pinch on a trackpad arrives as a wheel with ctrlKey.
    const pixels = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 4 : 1);
    const amount = Math.max(-300, Math.min(300, pixels));
    if (this.tools.holding) this.tools.reel(Math.exp(-amount * 0.0008));
    else this.camera.dolly(Math.exp(amount * 0.0012), e.offsetX, e.offsetY);
  };

  /** Safari has events of its own for a pinch on the trackpad, and enlarges the page if nobody takes them. Fingers on the glass are pointers too. */
  private readonly onTrackpad = (e: Event): void => {
    e.preventDefault();
    const { scale, clientX, clientY } = e as MouseEvent & { scale: number };
    const by = e.type === 'gesturestart' ? 1 : scale / this.spread;
    this.spread = scale;
    if (this.pointers.size > 0 || !(by > 0)) return;
    if (this.tools.holding) this.tools.reel(by);
    else this.camera.dolly(1 / by, clientX, clientY);
  };

  // --------------------------------------------------------------------------------------------------------------------- keys

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    this.lastKey = e.key;
    if (e.ctrlKey || e.metaKey || e.altKey || this.state.ui.overlay.value) return;
    const target = e.target;
    if (target instanceof HTMLElement && isTyping(target)) return;
    const arrow = Object.hasOwn(ARROWS, e.key.toLowerCase());
    const raw = e.key.toLowerCase(), key = this.meaning(raw);
    this.state.device.value = 'keys';
    // Tabs, buttons, sliders and lists that scroll have their own use for these.
    if ((arrow || key === ' ' || key === 'enter') && target instanceof Element && target.closest('#ui')) return;
    if (this.state.sceneKeys.value.includes(key)) {
      this.keys.add(raw);
      if (arrow || key === ' ') e.preventDefault();
    } else if (arrow || (FLY_KEYS.includes(key) && (this.flying || !(this.state.tool.value === 'spawn' && 'eq'.includes(key))))) {
      this.keys.add(raw);
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (this.entered && ['pageup', 'pagedown', 'shift'].includes(key)) {
      this.keys.add(raw);
      if (key !== 'shift') e.preventDefault();
    } else if (key === 'escape' && this.gesture && ['tool', 'waiting', 'handle'].includes(this.gesture)) {
      this.tools.cancel();
      this.gesture = null;
      this.entered = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (key === 'enter' && this.state.aim.value && !this.gesture && !e.repeat) {
      this.entered = true;
      this.tools.point(null);
      void this.beginStroke(this.state.aim.value.x, this.state.aim.value.y);
    } else if (key === 'f' && (this.mouse ?? this.state.aim.value) && !e.repeat) {
      const at = this.mouse ?? this.state.aim.value!;
      this.focusAt(at.x, at.y);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key.toLowerCase());
    if (e.key === 'Enter') this.leaveKey();
  };

  /** Lets go of what the Enter key is holding. */
  private leaveKey(): void {
    if (!this.entered) return;
    this.entered = false;
    this.gesture = null;
    this.tools.end();
  }
}

/** Every key belongs to the control. Sliders and boxes to tick leave the letters to the scene. */
const isTyping = (el: HTMLElement): boolean =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && !['range', 'checkbox', 'radio'].includes(el.type));

const clamp = (v: number): number => Math.max(-1, Math.min(1, v));

/** What a gamepad says to the scene. */
function steering(pad: PadReading | null, { left, right, action, triggers }: Controls): Sticks {
  if (!pad) return { x: 0, y: 0, rx: 0, ry: 0, action: false };
  const pull = (stick: 'left' | 'right'): number => (triggers === stick ? pad.triggers : 0);
  return {
    x: left?.x ? pad.left.x : 0, y: left?.y ? pad.left.y + pull('left') : 0,
    rx: right?.x ? (right.y ? pad.right.x : lone(pad.right.x, pad.right.y)) : 0,
    ry: right?.y ? (right.x ? pad.right.y : lone(pad.right.y, pad.right.x)) + pull('right') : 0,
    action: action !== undefined && pad.action,
  };
}
