// Pointer, wheel and keys on the canvas, sorted into camera moves, tool strokes and steering.
//
//   left button or one finger   the tool; turns the camera where the tool has nothing to work on
//   right button                turns the camera, with Shift: moves it
//   middle button               moves the camera
//   wheel, pinch                closer and further away
//   while a body is held        the wheel or a pinch moves it away and closer, the right button, Shift or two twisting fingers turn it
//   arrows; right button + W A S D Q E   fly, unless the scene steers something with these keys
//   double click or tap, F      look at the point under the cursor
//   Enter                       the tool, in the middle of the view, once the Tab key has brought the focus to the canvas; what it holds
//                               follows the view, Page Up and Page Down move it away and closer, Shift with the arrows turns it
//   Escape                      calls a stroke off
import type { OrbitCamera } from './camera.ts';
import type { AppState } from './state.ts';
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
const FLY_KEYS = ['w', 'a', 's', 'd', 'q', 'e'];

export class Input {
  /** Steering for SceneRuntime.input. */
  readonly drive = { x: 0, y: 0, action: false };

  private gesture: Gesture | null = null;
  private readonly pointers = new Map<number, Point>();
  /** Scale of the pinch on a trackpad so far. */
  private spread = 1;
  private readonly keys = new Set<string>();
  private pad = { x: 0, y: 0, action: false };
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
  /** The right button is down, which is what the letters fly with. */
  private flying = false;
  private readonly abort = new AbortController();

  constructor(
    private readonly canvas: HTMLCanvasElement, private readonly state: AppState, private readonly camera: OrbitCamera,
    private readonly tools: Tools, private readonly focusAt: (x: number, y: number) => void,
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
    window.addEventListener('blur', () => { this.keys.clear(); this.leaveKey(); }, { signal });
    // Closing a sheet gives the focus back as well. Only who comes here with the Tab key wants to work without a mouse.
    canvas.addEventListener('focus', () => { if (this.lastKey === 'Tab') state.aim.value = { ...camera.middle }; }, { signal });
    canvas.addEventListener('blur', () => { this.leaveKey(); this.disarm(); }, { signal });
  }

  /** From the on-screen pad. */
  setPad(x: number, y: number, action: boolean): void { this.pad = { x, y, action }; }

  /** Once per frame. */
  update(dt: number): void {
    const held = (key: string): number => (this.keys.has(key) ? 1 : 0);
    const steers = this.state.sceneKeys.value.includes('w');
    const x = held('d') - held('a'), z = held('w') - held('s');
    const clamp = (v: number): number => Math.max(-1, Math.min(1, v));
    this.drive.x = clamp(this.pad.x + (steers ? x : 0));
    this.drive.y = clamp(this.pad.y + (steers ? z : 0));
    if (this.entered && this.tools.holding) this.handleByKeys(held, dt);
    this.drive.action = this.pad.action || (this.state.sceneKeys.value.includes(' ') && this.keys.has(' '));
    if (!steers && !(this.entered && this.keys.has('shift')) && (x !== 0 || z !== 0 || held('e') !== held('q'))) this.camera.fly(x, held('e') - held('q'), z, dt);
    this.followAim();
  }

  private handleByKeys(held: (key: string) => number, dt: number): void {
    const away = held('pageup') - held('pagedown');
    if (away !== 0) this.tools.reel(Math.exp(away * KEY_REEL * dt));
    const dx = held('d') - held('a'), dy = held('s') - held('w');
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
    if (e.button === 2) this.gesture = e.shiftKey ? 'pan' : 'orbit';
    else if (e.button === 1) this.gesture = 'pan';
    else if (e.button === 0 && e.pointerType === 'touch' && this.state.tool.value !== 'grab') {
      this.gesture = 'touched';
      this.touch = { at: { x: e.offsetX, y: e.offsetY }, timer: window.setTimeout(this.commitTouch, ALONE_FOR) };
    } else if (e.button === 0) void this.beginStroke(e.offsetX, e.offsetY, e.pointerType === 'touch');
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

  private async beginStroke(x: number, y: number, finger = false): Promise<void> {
    this.gesture = 'waiting';
    this.skipped = { x: 0, y: 0 };
    const stroke = ++this.strokes;
    const taken = await this.tools.begin(x, y, finger);
    if (this.gesture !== 'waiting' || stroke !== this.strokes) return;
    this.gesture = taken ? 'tool' : 'orbit';
    if (!taken) this.camera.orbit(this.skipped.x, this.skipped.y);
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
    const key = keyOf(e);
    // Tabs, buttons, sliders and lists that scroll have their own use for these.
    if ((arrow || key === ' ' || key === 'enter') && target instanceof Element && target.closest('#ui')) return;
    if (this.state.sceneKeys.value.includes(key)) {
      this.keys.add(key);
      if (arrow || key === ' ') e.preventDefault();
    } else if (arrow || (this.flying && !e.repeat && FLY_KEYS.includes(key))) {
      this.keys.add(key);
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (this.entered && ['pageup', 'pagedown', 'shift'].includes(key)) {
      this.keys.add(key);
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
    this.keys.delete(keyOf(e));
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

function keyOf(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  return ARROWS[key] ?? key;
}
