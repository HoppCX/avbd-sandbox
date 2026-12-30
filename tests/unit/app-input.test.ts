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

const page = (actions?: ConstructorParameters<typeof Input>[5]) => {
  const window = Object.assign(new EventTarget(), { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
  vi.stubGlobal('window', window);
  for (const name of ['Element', 'HTMLElement']) vi.stubGlobal(name, FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeInput);
  for (const name of ['HTMLTextAreaElement', 'HTMLSelectElement']) vi.stubGlobal(name, class {});
  const canvas = new FakeElement(), state = createState(), camera = new OrbitCamera(), focusAt = vi.fn();
  camera.resize(1000, 700);
  const tools = { begin: vi.fn(async () => true), move: vi.fn(), end: vi.fn(), cancel: vi.fn(), point: vi.fn(), reel: vi.fn(), turn: vi.fn(), setFree: vi.fn(), holding: false };
  const input = new Input(canvas as unknown as HTMLCanvasElement, state, camera, tools as unknown as Tools, focusAt, actions);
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

describe('a gamepad', () => {
  const CRANE = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', ' '];
  const plugIn = (id = 'Xbox Wireless Controller') => {
    const pad = { id, index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    const ports: { pads: (typeof pad | null)[] } = { pads: [pad] };
    vi.stubGlobal('navigator', { getGamepads: () => ports.pads });
    const push = (i: number, value: number): void => void (pad.buttons[i] = { pressed: value > 0, value });
    const actions = { togglePlay: vi.fn(), resetCamera: vi.fn(), slowDown: vi.fn(), rewind: vi.fn() };
    const all = page(() => actions), step = () => all.input.update(0.1);
    step();
    return { ...all, actions, pad, push, ports, step };
  };

  it('steers with both sticks, its triggers and its lowest button, on top of the keys', () => {
    const { input, state, pad, push, key, step } = plugIn();
    state.sceneKeys.value = CRANE;
    state.scene.value = { controls: { triggers: 'right' } } as never;
    pad.axes = [1, 0, 0, -1];
    push(0, 1);
    step();
    expect(input.drive).toEqual({ x: 1, y: 0, action: true, right: { x: 0, y: 1 } });
    expect(state.device.value).toBe('xbox');
    push(6, 1);
    step();
    expect(input.drive.right).toEqual({ x: 0, y: 0 });
    key('d');
    input.setPad(1, 0, false, 0, -1);
    step();
    expect(input.drive).toEqual({ x: 1, y: 0, action: true, right: { x: 0, y: -1 } });
    expect(state.device.value).toBe('keys');
  });

  it('turns the camera with what the scene leaves alone, and does not mind a crooked thumb', () => {
    const { input, state, camera, pad, push, step } = plugIn();
    state.sceneKeys.value = CRANE;
    state.scene.value = { controls: { left: {} } } as never;
    const { yaw, distance } = camera.describe();
    pad.axes = [0, 0, 0.3, -0.95];
    step();
    expect(camera.describe().yaw).toBe(yaw);
    expect(input.drive.right!.y).toBeGreaterThan(0.8);
    pad.axes = [0, 0, 1, 0];
    step();
    const turned = yaw - camera.describe().yaw;
    expect(turned).toBeGreaterThan(0);
    step();
    expect(yaw - camera.describe().yaw).toBeCloseTo(2 * turned);
    pad.axes = [0, 0, 0, 0];
    push(14, 1);
    push(7, 1);
    step();
    expect(yaw - camera.describe().yaw).toBeCloseTo(1.5 * turned);
    expect(camera.describe().distance).toBeLessThan(distance);
  });

  it('flies and turns where there is nothing to steer', () => {
    const { input, camera, pad, step } = plugIn();
    const { target, yaw } = camera.describe();
    pad.axes = [0, -1, 0, 0];
    step();
    expect(camera.describe().target).not.toEqual(target);
    expect(camera.describe().yaw).toBe(yaw);
    pad.axes = [0, 0, -1, 0];
    step();
    expect(camera.describe().yaw).toBeGreaterThan(yaw);
    expect(input.drive).toEqual({ x: 0, y: 0, action: false });
  });

  it('pauses once per press and slows down for as long as it is held', () => {
    const { actions, push, step } = plugIn();
    push(9, 1);
    push(4, 1);
    step();
    step();
    expect(actions.togglePlay).toHaveBeenCalledTimes(1);
    expect(actions.slowDown.mock.calls).toEqual([[true]]);
    push(4, 0);
    push(5, 1);
    push(8, 1);
    step();
    expect(actions.slowDown).toHaveBeenLastCalledWith(false);
    expect(actions.rewind.mock.calls).toEqual([[true]]);
    expect(actions.resetCamera).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing pressed when it is unplugged, covered by a sheet, or when the window loses the focus', () => {
    const { input, state, actions, pad, push, ports, step } = plugIn();
    state.sceneKeys.value = CRANE;
    const rest = { x: 0, y: 0, action: false, right: { x: 0, y: 0 } };
    const leave: [() => void, () => void][] = [
      [() => void (ports.pads = [null]), () => void (ports.pads = [pad])],
      [() => void (state.ui.overlay.value = 'help'), () => void (state.ui.overlay.value = null)],
      [() => void window.dispatchEvent(new Event('blur')), () => void window.dispatchEvent(new Event('focus'))],
    ];
    for (const [go, comeBack] of leave) {
      actions.rewind.mockClear();
      pad.axes = [0, -1, 0, 0];
      push(0, 1);
      push(5, 1);
      step();
      expect(input.drive).toMatchObject({ y: 1, action: true });
      go();
      step();
      expect(input.drive).toEqual(rest);
      expect(actions.rewind.mock.calls).toEqual([[true], [false]]);
      pad.axes = [0, 0, 0, 0];
      // Back with the buttons still down: they count from the next press.
      comeBack();
      step();
      expect(input.drive).toEqual(rest);
      expect(actions.rewind).toHaveBeenCalledTimes(2);
      push(0, 0);
      push(5, 0);
      step();
    }
  });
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

describe('a mouse', () => {
  const press = (canvas: EventTarget, more: object): void => {
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, offsetX: 400, offsetY: 300, ...more }));
  };
  const drag = (canvas: EventTarget): void => void canvas.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, pointerType: 'mouse', buttons: 1, offsetX: 460, offsetY: 300 }));

  it('orbits with the right button or with Alt, and moves the view with Shift, whatever lies under it', () => {
    for (const how of [{ button: 2 }, { altKey: true }, { ctrlKey: true }]) {
      for (const shiftKey of [false, true]) {
        const { canvas, camera, tools } = page(), before = camera.describe();
        press(canvas, { ...how, shiftKey });
        drag(canvas);
        expect(tools.begin).not.toHaveBeenCalled();
        const { yaw, target } = camera.describe();
        expect(yaw !== before.yaw).toBe(!shiftKey);
        expect(target[0] !== before.target[0] || target[2] !== before.target[2]).toBe(shiftKey);
      }
    }
  });

  it('orbits on empty space, and moves the view there with Shift', async () => {
    for (const shiftKey of [false, true]) {
      const { canvas, camera, tools } = page(), before = camera.describe();
      tools.begin.mockResolvedValue(false);
      press(canvas, { shiftKey });
      drag(canvas);
      await vi.advanceTimersByTimeAsync(0);
      expect(tools.begin).toHaveBeenCalledTimes(1);
      expect(camera.describe().yaw !== before.yaw).toBe(!shiftKey);
    }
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

  it('fly with the letters, up and down as well, and leave E and Q to a piece that is about to be set', () => {
    const { input, state, camera, key, canvas } = page();
    const { target } = camera.describe();
    expect(key('w')).toBe(false);
    input.update(0.1);
    expect(camera.describe().target).not.toEqual(target);
    key('w', canvas, 'keyup');
    expect(key('e')).toBe(false);
    input.update(0.1);
    key('e', canvas, 'keyup');
    const [, height] = camera.describe().target;
    expect(height).toBeGreaterThan(target[1]);
    state.tool.value = 'spawn';
    // Heard by the shortcuts, which turn the piece.
    expect(key('e')).toBe(true);
    input.update(0.1);
    expect(camera.describe().target[1]).toBe(height);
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

  it('are a second stick where the scene has one, and W A S D everywhere else', () => {
    const { input, state, key, canvas, camera } = page();
    const start = camera.describe();
    state.sceneKeys.value = ['w', 'a', 's', 'd'];
    key('ArrowUp');
    input.update(0.1);
    expect(input.drive).toEqual({ x: 0, y: 1, action: false });
    // The scene changes under the finger.
    state.sceneKeys.value = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown'];
    key('d');
    input.update(0.1);
    expect(input.drive).toEqual({ x: 1, y: 0, action: false, right: { x: 0, y: 1 } });
    expect(state.sticks.value).toEqual({ x: 1, y: 0, rx: 0, ry: 1, action: false });
    expect(camera.describe()).toEqual(start);
    // The arrows it leaves alone turn the view.
    key('ArrowUp', canvas, 'keyup');
    key('ArrowRight');
    input.update(0.1);
    expect(input.drive).toEqual({ x: 1, y: 0, action: false, right: { x: 0, y: 0 } });
    expect(camera.describe().yaw).toBeLessThan(start.yaw);
    expect(camera.describe().target).toEqual(start.target);
  });

  it('let go when the window loses the focus', () => {
    const { input, state, key } = page();
    state.sceneKeys.value = ['w', 'arrowup', ' '];
    for (const name of ['w', 'ArrowUp', ' ']) key(name);
    input.update(0.1);
    expect(input.drive).toEqual({ x: 0, y: 1, action: true, right: { x: 0, y: 1 } });
    window.dispatchEvent(new Event('blur'));
    input.update(0.1);
    expect(input.drive).toEqual({ x: 0, y: 0, action: false, right: { x: 0, y: 0 } });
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
