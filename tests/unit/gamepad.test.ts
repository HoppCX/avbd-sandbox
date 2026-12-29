// What gamepads say and what is printed on them, and the names of what a scene steers.
import { describe, expect, it } from 'vitest';
import { familyOf, Gamepads, lone, shape } from '../../src/app/gamepad.ts';
import { controlsOf } from '../../src/app/levers.ts';
import { spoken } from '../../src/ui/format.ts';

const makePad = (index: number, id = 'Pad', mapping = 'standard') =>
  ({ id, index, connected: true, mapping, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
const poll = (pads: Gamepads) => pads.poll();
const list = (...pads: (ReturnType<typeof makePad> | null)[]) => () => pads as unknown as Gamepad[];

describe('a stick', () => {
  it('starts from nothing at the edge of its dead zone, keeps its direction and reaches the end', () => {
    expect(shape(0.08, -0.08)).toEqual({ x: 0, y: 0 });
    expect(shape(0.13, 0).x).toBeLessThan(0.01);
    expect(shape(-0.97, 0)).toEqual({ x: -1, y: 0 });
    const { x, y } = shape(0.3, 0.4);
    expect(y / x).toBeCloseTo(4 / 3);
    let before = 0;
    for (let r = 0; r <= 1.3; r += 0.01) {
      const now = shape(r, 0).x;
      expect(now).toBeGreaterThan(before - 1e-9);
      expect(now - before).toBeLessThan(0.025);
      before = now;
    }
    expect(before).toBe(1);
  });
  it('that does two things on its own axes keeps them apart', () => {
    expect(lone(1, 0)).toBe(1);
    expect(lone(-1, 0.4)).toBeCloseTo(-0.8);
    expect(Math.abs(lone(0.3, -0.95))).toBe(0);
  });
});

it('knows whose names are on the buttons, in every browser', () => {
  expect(['Xbox 360 Controller (XInput STANDARD GAMEPAD)', 'Xbox Wireless Controller Extended Gamepad', '045e-02fd-Microsoft X-Box One S pad', 'xinput'].map(familyOf)).toEqual(Array(4).fill('xbox'));
  expect(['DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', '054c-09cc-Wireless Controller', 'DUALSHOCK 4 Wireless Controller Extended Gamepad'].map(familyOf)).toEqual(Array(3).fill('playstation'));
  expect(['Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', 'Pro Controller Extended Gamepad', 'Joy-Con L+R (STANDARD GAMEPAD)', '057e-2009-Nintendo Switch Pro Controller'].map(familyOf)).toEqual(Array(4).fill('switch'));
  expect(['Logitech Dual Action (STANDARD GAMEPAD Vendor: 046d Product: c216)', ''].map(familyOf)).toEqual(['other', 'other']);
});

describe('several pads', () => {
  it('take turns: the one touched last counts', () => {
    const a = makePad(0), b = makePad(2), pads = new Gamepads(list(a, null, b));
    a.axes[0] = 1;
    poll(pads);
    a.axes[0] = 0.9;
    expect(poll(pads)?.left.x).toBeGreaterThan(0.8);
    b.buttons[0] = { pressed: true, value: 1 };
    expect(poll(pads)).toMatchObject({ touched: true, action: true, left: { x: 0 } });
    expect(poll(pads)).toMatchObject({ touched: false, action: true });
    a.axes[0] = -1;
    expect(poll(pads)).toMatchObject({ touched: true, action: false, left: { x: -1 } });
  });
  it('leave the others when they go', () => {
    const a = makePad(0), b = makePad(1), pads = new Gamepads(list(a, b));
    poll(pads);
    b.axes[1] = -1;
    expect(poll(pads)?.left.y).toBe(1);
    b.connected = false;
    expect(poll(pads)?.left.y).toBe(0);
    a.connected = false;
    expect(poll(pads)).toBeNull();
  });
});

it('ignores a worn stick that rests a little off the middle, and one that trembles', () => {
  const pad = makePad(0), pads = new Gamepads(list(pad));
  pad.axes = [0.06, -0.07, 0, 0];
  poll(pads);
  for (let i = 0; i < 50; i++) {
    pad.axes = [0.06 + 0.02 * (i % 2), -0.07, 0, 0];
    expect(poll(pads)).toMatchObject({ touched: false, left: { x: 0, y: 0 } });
  }
});

it('trusts only the first stick and button of a pad in an unknown arrangement', () => {
  const pad = makePad(0, 'Joystick', ''), pads = new Gamepads(list(pad));
  poll(pads);
  // Such pads report their triggers as axes that rest at -1.
  pad.axes = [1, 0, -1, -1];
  for (const i of [0, 4, 7, 9]) pad.buttons[i] = { pressed: true, value: 1 };
  expect(poll(pads)).toMatchObject({ left: { x: 1 }, right: { x: 0, y: 0 }, triggers: 0, action: true, start: false, shoulders: [false, false] });
});

it('gets along without gamepads in the browser', () => expect(poll(new Gamepads())).toBeNull());

describe('names for what a scene steers', () => {
  it('come from its keys if it has none of its own', () => {
    expect(controlsOf([])).toEqual({});
    expect(controlsOf([' '])).toEqual({ action: 'Act' });
    expect(controlsOf(['w', 'a', 's', 'd'])).toMatchObject({ left: { x: { label: 'Steer' }, y: { label: 'Drive' } }, triggers: 'left' });
    expect(controlsOf(['arrowup', 'arrowdown']).right?.x).toBeUndefined();
  });
  it('are its own where it has them, for the keys it reads', () => {
    const hoist = { label: 'Hoist', ends: ['down', 'up'] } as const, slew = { label: 'Slew', ends: ['left', 'right'] } as const;
    const crane = controlsOf(['a', 'd', 'arrowup', 'arrowdown', ' '], { left: { x: slew, y: hoist }, right: { y: hoist }, action: 'Magnet', triggers: 'right' });
    expect(crane).toEqual({ left: { x: slew }, right: { y: hoist }, action: 'Magnet', triggers: 'right' });
    expect(spoken(crane, 'keys')).toEqual(['D and A: Slew, right and left', 'Up and down arrow: Hoist, up and down', 'Space: Magnet']);
    expect(spoken(crane, 'playstation')).toEqual(['Left stick right and left: Slew, right and left', 'Right stick up and down: Hoist, up and down', 'R2 and L2: Hoist, up and down', 'Cross: Magnet']);
  });
});
