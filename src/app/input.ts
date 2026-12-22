// Pointer, wheel and keys on the canvas, sorted into camera moves, tool strokes and steering.
//
//   left button or one finger   the tool; turns the camera where the tool has nothing to work on
//   right button                turns the camera, with Shift: moves it
//   middle button               moves the camera
//   wheel, pinch                closer and further away
//   arrows; right button + W A S D Q E   fly, unless the scene steers something with these keys
//   double click, F             look at the point under the cursor
import type { OrbitCamera } from './camera.ts';
import type { AppState } from './state.ts';
import type { Tools } from './tools.ts';

type Gesture = 'tool' | 'waiting' | 'orbit' | 'pan' | 'pinch';
interface Point { x: number; y: number }

const ARROWS: Readonly<Record<string, string>> = { arrowup: 'w', arrowleft: 'a', arrowdown: 's', arrowright: 'd' };
const FLY_KEYS = ['w', 'a', 's', 'd', 'q', 'e'];

export class Input {
  /** Steering for SceneRuntime.input. */
  readonly drive = { x: 0, y: 0, action: false };

  private gesture: Gesture | null = null;
  private readonly pointers = new Map<number, Point>();
  private readonly keys = new Set<string>();
  private pad = { x: 0, y: 0, action: false };
  /** The movement a tool did not want, for the camera to take over. */
  private skipped: Point = { x: 0, y: 0 };
  private velocity: Point = { x: 0, y: 0 };
  private lastMove = 0;
  private mouse: Point | null = null;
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
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    canvas.addEventListener('dblclick', (e) => { if (state.tool.value === 'grab') focusAt(e.offsetX, e.offsetY); }, { signal });
    // Before the shortcuts, which listen on the same window: some keys mean something else while the camera flies.
    window.addEventListener('keydown', this.onKeyDown, { signal, capture: true });
    window.addEventListener('keyup', (e) => this.keys.delete(keyOf(e)), { signal, capture: true });
    window.addEventListener('blur', () => this.keys.clear(), { signal });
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
    this.drive.action = this.pad.action || (this.state.sceneKeys.value.includes(' ') && this.keys.has(' '));
    if (!steers && (x !== 0 || z !== 0 || held('e') !== held('q'))) this.camera.fly(x, held('e') - held('q'), z, dt);
  }

  destroy(): void { this.abort.abort(); }

  // ----------------------------------------------------------------------------------------------------------------- pointers

  private readonly onDown = (e: PointerEvent): void => {
    e.preventDefault();
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (this.pointers.size === 2) {
      this.tools.cancel();
      this.gesture = 'pinch';
      return;
    }
    if (this.pointers.size > 2 || this.gesture) return;
    this.velocity = { x: 0, y: 0 };
    if (e.button === 2) this.gesture = e.shiftKey ? 'pan' : 'orbit';
    else if (e.button === 1) this.gesture = 'pan';
    else if (e.button === 0) void this.beginStroke(e.offsetX, e.offsetY);
  };

  private async beginStroke(x: number, y: number): Promise<void> {
    this.gesture = 'waiting';
    this.skipped = { x: 0, y: 0 };
    const taken = await this.tools.begin(x, y);
    if (this.gesture !== 'waiting') return;
    this.gesture = taken ? 'tool' : 'orbit';
    if (!taken) this.camera.orbit(this.skipped.x, this.skipped.y);
  }

  private readonly onMove = (e: PointerEvent): void => {
    const at = { x: e.offsetX, y: e.offsetY };
    if (e.pointerType === 'mouse') {
      this.mouse = at;
      this.tools.point(this.gesture ? null : at);
    }
    const before = this.pointers.get(e.pointerId);
    if (!before) return;
    const dx = at.x - before.x, dy = at.y - before.y;
    if (this.gesture === 'pinch') {
      const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const spread = (p: Point): number => Math.max(20, Math.hypot(p.x - other.x, p.y - other.y));
        this.camera.pan(dx / 2, dy / 2);
        this.camera.dolly(spread(before) / spread(at), (at.x + other.x) / 2, (at.y + other.y) / 2);
      }
    }
    this.pointers.set(e.pointerId, at);
    switch (this.gesture) {
      case 'tool': this.tools.move(at.x, at.y); break;
      case 'waiting':
        this.skipped = { x: this.skipped.x + dx, y: this.skipped.y + dy };
        this.tools.move(at.x, at.y);
        break;
      case 'orbit': {
        this.camera.orbit(dx, dy);
        const dt = Math.max(4, e.timeStamp - this.lastMove) / 1000;
        const mix = Math.min(1, dt * 30);
        this.velocity = { x: this.velocity.x + (dx / dt - this.velocity.x) * mix, y: this.velocity.y + (dy / dt - this.velocity.y) * mix };
        break;
      }
      case 'pan': this.camera.pan(dx, dy); break;
      default: break;
    }
    this.lastMove = e.timeStamp;
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId) || this.pointers.size > 0) return;
    // A hand that rested before letting go did not flick.
    if (this.gesture === 'orbit' && e.timeStamp - this.lastMove < 60) this.camera.release(this.velocity.x, this.velocity.y);
    if (this.gesture === 'tool' || this.gesture === 'waiting') {
      if (e.type === 'pointercancel') this.tools.cancel();
      else this.tools.end();
    }
    this.gesture = null;
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // Mice report lines or large pixel steps, trackpads small ones. A pinch on a trackpad arrives as a wheel with ctrlKey.
    const pixels = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 4 : 1);
    const amount = Math.max(-300, Math.min(300, pixels));
    if (this.tools.holding) this.tools.reel(Math.exp(-amount * 0.0008));
    else this.camera.dolly(Math.exp(amount * 0.0012), e.offsetX, e.offsetY);
  };

  // --------------------------------------------------------------------------------------------------------------------- keys

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || this.state.ui.overlay.value) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    const arrow = Object.hasOwn(ARROWS, e.key.toLowerCase());
    const key = keyOf(e);
    if (this.state.sceneKeys.value.includes(key)) {
      this.keys.add(key);
      if (arrow || key === ' ') e.preventDefault();
    } else if (arrow || (this.gesture === 'orbit' && FLY_KEYS.includes(key))) {
      this.keys.add(key);
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (key === 'f' && this.mouse && !e.repeat) {
      this.focusAt(this.mouse.x, this.mouse.y);
    }
  };
}

function keyOf(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  return ARROWS[key] ?? key;
}
