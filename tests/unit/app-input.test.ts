// Fingers and keys on the canvas, with just enough of a page to receive them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbitCamera } from '../../src/app/camera.ts';
import { Input } from '../../src/app/input.ts';
import { createState } from '../../src/app/state.ts';
import type { Tools } from '../../src/app/tools.ts';

class FakeElement extends EventTarget {
  constructor(private readonly inUi = false) { super(); }
  closest(): FakeElement | null { return this.inUi ? this : null; }
  focus(): void { this.dispatchEvent(new Event('focus')); }
  setPointerCapture(): void {}
}
class FakeInput extends FakeElement { type = 'range'; }

const page = () => {
  const window = Object.assign(new EventTarget(), { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
  vi.stubGlobal('window', window);
  for (const name of ['Element', 'HTMLElement']) vi.stubGlobal(name, FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeInput);
  for (const name of ['HTMLTextAreaElement', 'HTMLSelectElement']) vi.stubGlobal(name, class {});
  const canvas = new FakeElement(), state = createState(), camera = new OrbitCamera(), focusAt = vi.fn();
  camera.resize(1000, 700);
  const tools = { begin: vi.fn(async () => true), move: vi.fn(), end: vi.fn(), cancel: vi.fn(), point: vi.fn(), reel: vi.fn(), turn: vi.fn(), setFree: vi.fn(), holding: false };
  const input = new Input(canvas as unknown as HTMLCanvasElement, state, camera, tools as unknown as Tools, focusAt);
  const finger = (type: 'down' | 'move' | 'up', pointerId: number, offsetX: number, offsetY: number): void => {
    canvas.dispatchEvent(Object.assign(new Event(`pointer${type}`), { pointerId, pointerType: 'touch', button: 0, offsetX, offsetY }));
  };
  /** Returns whether the page's own handlers still hear about the key. */
  const key = (name: string, target: FakeElement = canvas, type = 'keydown'): boolean => {
    const event = Object.assign(new Event(type, { cancelable: true }), { key: name });
    Object.defineProperty(event, 'target', { value: target });
    const heard = vi.fn();
    window.addEventListener(type, heard, { once: true });
    window.dispatchEvent(event);
    window.removeEventListener(type, heard);
    return heard.mock.calls.length > 0;
  };
  return { state, camera, tools, input, focusAt, finger, key, canvas };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a pinch on the trackpad in Safari', () => {
  const pinch = (canvas: FakeElement, type: 'start' | 'change' | 'end', scale: number): boolean => {
    const event = Object.assign(new Event(`gesture${type}`, { cancelable: true }), { scale, clientX: 500, clientY: 350 });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('moves the camera and does not enlarge the page', () => {
    const { canvas, camera } = page();
    const zoom = vi.spyOn(camera, 'dolly');
    expect(pinch(canvas, 'start', 1)).toBe(true);
    pinch(canvas, 'change', 1.25);
    pinch(canvas, 'change', 2);
    pinch(canvas, 'end', 2);
    expect(zoom.mock.calls.reduce((all, [factor]) => all * factor, 1)).toBeCloseTo(0.5);
  });

  it('reels in what the tool holds', () => {
    const { canvas, tools } = page();
    tools.holding = true;
    pinch(canvas, 'start', 1);
    pinch(canvas, 'change', 2);
    expect(tools.reel).toHaveBeenLastCalledWith(2);
  });

  it('is left to the pointers when there are fingers on the glass', () => {
    const { canvas, camera, finger } = page();
    const zoom = vi.spyOn(camera, 'dolly');
    finger('down', 1, 400, 300);
    expect(pinch(canvas, 'start', 1)).toBe(true);
    pinch(canvas, 'change', 2);
    expect(zoom).not.toHaveBeenCalled();
  });
});

describe('fingers', () => {
  it('zoom without firing the tool', () => {
    const { state, tools, finger, camera } = page();
    state.tool.value = 'throw';
    const before = camera.describe().distance;
    finger('down', 1, 400, 300);
    vi.advanceTimersByTime(60);
    finger('down', 2, 400, 380);
    finger('move', 2, 400, 460);
    finger('up', 1, 400, 300);
    finger('up', 2, 400, 460);
    vi.runAllTimers();
    expect(tools.begin).not.toHaveBeenCalled();
    expect(camera.describe().distance).toBeLessThan(before);
  });

  it('go on turning the view with the one that is left', () => {
    const { finger, camera } = page();
    finger('down', 1, 400, 300);
    finger('down', 2, 400, 380);
    finger('move', 2, 400, 400);
    finger('up', 1, 400, 300);
    const { yaw, distance } = camera.describe();
    finger('move', 2, 460, 400);
    expect(camera.describe().yaw).not.toBe(yaw);
    expect(camera.describe().distance).toBe(distance);
  });

  it('use the tool with a tap, a stroke, or by resting', () => {
    for (const how of ['tap', 'stroke', 'rest'] as const) {
      const { state, tools, finger } = page();
      state.tool.value = 'spawn';
      finger('down', 1, 400, 300);
      if (how === 'stroke') finger('move', 1, 420, 300);
      if (how === 'rest') vi.advanceTimersByTime(200);
      if (how !== 'tap') expect(tools.begin, how).toHaveBeenCalledTimes(1);
      finger('up', 1, 400, 300);
      expect(tools.begin, how).toHaveBeenCalledTimes(1);
      expect(tools.begin, how).toHaveBeenCalledWith(400, 300, true);
      expect(tools.end, how).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(tools.begin, how).toHaveBeenCalledTimes(1);
    }
  });

  it('take hold of a body at once, and look closer with a double tap', () => {
    const { tools, finger, focusAt } = page();
    finger('down', 1, 400, 300);
    expect(tools.begin).toHaveBeenCalledTimes(1);
    finger('up', 1, 400, 300);
    expect(focusAt).not.toHaveBeenCalled();
    finger('down', 1, 405, 300);
    finger('up', 1, 405, 300);
    expect(focusAt).toHaveBeenCalledTimes(1);
    finger('down', 1, 405, 300);
    finger('up', 1, 405, 300);
    expect(focusAt).toHaveBeenCalledTimes(1);
  });
});

describe('a held body', () => {
  const mouse = (canvas: EventTarget, type: string, offsetX: number, offsetY: number, buttons: number): void => {
    canvas.dispatchEvent(Object.assign(new Event(`pointer${type}`), { pointerId: 1, pointerType: 'mouse', button: 0, buttons, offsetX, offsetY }));
  };

  it('is turned by the other button without being moved', async () => {
    const { tools, canvas } = page();
    mouse(canvas, 'down', 400, 300, 1);
    await vi.advanceTimersByTimeAsync(0);
    tools.holding = true;
    mouse(canvas, 'move', 420, 300, 1);
    expect(tools.move).toHaveBeenLastCalledWith(420, 300);
    mouse(canvas, 'move', 450, 310, 3);
    expect(tools.turn).toHaveBeenLastCalledWith(30, 10);
    expect(tools.move).toHaveBeenCalledTimes(1);
    mouse(canvas, 'move', 451, 310, 1);
    expect(tools.move).toHaveBeenLastCalledWith(421, 300);
  });

  it('is turned and moved away by a second finger, and stays in the hand when either lets go', async () => {
    const { tools, finger, camera } = page();
    finger('down', 1, 400, 300);
    await vi.advanceTimersByTimeAsync(0);
    tools.holding = true;
    const before = camera.describe();
    finger('down', 2, 500, 300);
    expect(tools.cancel).not.toHaveBeenCalled();
    finger('move', 2, 400, 400);
    expect(tools.turn.mock.lastCall![2]).toBeCloseTo(Math.PI / 2);
    finger('move', 2, 400, 500);
    expect(tools.reel.mock.lastCall![0]).toBeCloseTo(0.5);
    expect(camera.describe()).toEqual(before);
    finger('up', 1, 400, 300);
    expect(tools.end).not.toHaveBeenCalled();
    finger('move', 2, 410, 500);
    expect(tools.move).toHaveBeenLastCalledWith(410, 300);
    finger('up', 2, 410, 500);
    expect(tools.end).toHaveBeenCalledTimes(1);
  });
});

describe('keys', () => {
  it('call a stroke off', async () => {
    const { tools, finger, key } = page();
    finger('down', 1, 400, 300);
    await vi.advanceTimersByTimeAsync(0);
    expect(key('Escape')).toBe(false);
    expect(tools.cancel).toHaveBeenCalledTimes(1);
    finger('up', 1, 400, 300);
    expect(tools.end).not.toHaveBeenCalled();
    expect(key('Escape')).toBe(true);
  });


  it('fly the camera, but not while a control has the focus', () => {
    const { input, camera, key } = page();
    const start = camera.describe().target;
    expect(key('ArrowRight', new FakeElement(true))).toBe(true);
    expect(key('ArrowRight', new FakeInput(true))).toBe(true);
    input.update(0.1);
    expect(camera.describe().target).toEqual(start);
    expect(key('ArrowRight')).toBe(false);
    input.update(0.1);
    expect(camera.describe().target).not.toEqual(start);
  });

  it('steer a scene even when a slider was touched last, and leave the space bar to buttons', () => {
    const { input, state, key } = page();
    state.sceneKeys.value = ['w', 'a', 's', 'd', ' '];
    key('w', new FakeInput(true));
    key(' ', new FakeElement(true));
    input.update(0.1);
    expect(input.drive).toEqual({ x: 0, y: 1, action: false });
    key(' ');
    input.update(0.1);
    expect(input.drive.action).toBe(true);
  });

  it('use the tool in the middle of the view once the Tab key has brought the focus', () => {
    const { canvas, input, state, tools, camera, key } = page();
    key('Enter');
    canvas.focus();
    expect(state.aim.value).toBeNull();
    key('Tab', new FakeElement(true));
    canvas.focus();
    expect(state.aim.value).toEqual({ x: 500, y: 350 });
    key('Enter');
    expect(tools.begin).toHaveBeenCalledWith(500, 350, false);
    camera.setInsets({ right: 200 });
    camera.settle();
    input.update(0.1);
    expect(tools.move).toHaveBeenLastCalledWith(400, 350);
    key('Enter', canvas, 'keyup');
    expect(tools.end).toHaveBeenCalledTimes(1);
    canvas.dispatchEvent(new Event('blur'));
    expect(state.aim.value).toBeNull();
  });
});
