// The parts of the interface that quote the paper or promise something: algorithm listing, parameters, shortcuts, index.
import { describe, expect, it, vi } from 'vitest';
import type { AppActions, AppState } from '../../src/app/state.ts';
import { createState, presentScene, SPAWN_MATERIALS, stateActions } from '../../src/app/state.ts';
import { findDef } from '../../src/app/catalog.ts';
import { FIGURES } from '../../src/lab/figures.ts';
import { SCENES } from '../../src/scene/catalog.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { ALGORITHM, ALGORITHM_GROUPS } from '../../src/ui/algorithm.tsx';
import { MOCK_CATALOG } from './ui-catalog.ts';
import { PARAMS, SWITCHES } from '../../src/ui/params.tsx';
import { filterKept, filterScenes, neighbourEntry } from '../../src/ui/sections.ts';
import { loadNeighbour, matchShortcut, SHORTCUTS, type KeyPress } from '../../src/ui/shortcuts.ts';
import { TOOLS } from '../../src/ui/tools.ts';

const actionStub = (): AppActions => ({
  loadScene: vi.fn(), prepareScene: vi.fn(), setOption: vi.fn(), setParam: vi.fn(), resetParams: vi.fn(), setView: vi.fn(), setTool: vi.fn(), setToolOptions: vi.fn(),
  togglePlay: vi.fn(), step: vi.fn(), slowDown: vi.fn(), rewind: vi.fn(), scrub: vi.fn(), stepBack: vi.fn(), undo: vi.fn(), retry: vi.fn(), saveReplay: vi.fn(), reset: vi.fn(), setSpeed: vi.fn(), setSound: vi.fn(), resetCamera: vi.fn(), lookFrom: vi.fn(), orbit: vi.fn(), tour: vi.fn(), shareLink: vi.fn(), saveImage: vi.fn(),
  toggleRecording: vi.fn(), drive: vi.fn(), restart: vi.fn(), holdWorld: vi.fn(), releaseWorld: vi.fn(), saveWorld: vi.fn(), copyWorld: vi.fn(), openWorld: vi.fn(),
  openKept: vi.fn(), removeKept: vi.fn(), renameWorld: vi.fn(), turnPiece: vi.fn(), copyPiece: vi.fn(), compare: vi.fn(), moveDivider: vi.fn(),
});

describe('Algorithm 1', () => {
  it('has the paper\u2019s 37 lines, with the same ones marked as new', () => {
    expect(ALGORITHM.map((l) => l.n)).toEqual(Array.from({ length: 37 }, (_, i) => i + 1));
    expect(ALGORITHM.filter((l) => l.isNew).map((l) => l.n)).toEqual([2, 5, 6, 14, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);
  });
  it('indents blocks one level at a time', () => {
    ALGORITHM.forEach((line, i) => i > 0 && expect(line.depth - ALGORITHM[i - 1]!.depth).toBeLessThanOrEqual(1));
  });
  it('assigns every GPU phase to exactly one group, without overlap', () => {
    const phases = ALGORITHM_GROUPS.flatMap((g) => g.phases);
    expect([...phases].sort()).toEqual(['broadphase', 'coloring', 'dual', 'finish', 'init', 'narrowphase', 'primal']);
    ALGORITHM_GROUPS.forEach((g, i) => i > 0 && expect(g.from).toBeGreaterThan(ALGORITHM_GROUPS[i - 1]!.to));
  });
});

describe('parameters', () => {
  it('read back what they write', () => {
    for (const p of PARAMS) {
      const value = p.scale.value(0.7);
      const [key, next] = p.write(value, DEFAULT_PARAMS);
      expect(p.read({ ...DEFAULT_PARAMS, [key]: next }), p.id).toBeCloseTo(value, 10);
    }
  });
  it('can show the defaults on their sliders', () => {
    for (const p of PARAMS) {
      const value = p.read(DEFAULT_PARAMS);
      expect(p.scale.clamp(value), p.id).toBe(value);
      expect(p.scale.value(p.scale.position(value)), p.id).toBeCloseTo(value, 6);
    }
  });
  it('turn a positive slider value into gravity that points down and leaves the other axes alone', () => {
    const gravity = PARAMS.find((p) => p.id === 'gravity')!;
    expect(gravity.write(3, { ...DEFAULT_PARAMS, gravity: [1, -9.81, 2] })).toEqual(['gravity', [1, -3, 2]]);
  });
  it('have an explanation of one or two sentences', () => {
    for (const p of [...PARAMS, ...SWITCHES]) expect(p.explanation).toMatch(/^[A-Z\d].{30,190}\.$/);
  });
});

describe('shortcuts', () => {
  const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...more });
  it('never share a key', () => {
    const keys = SHORTCUTS.flatMap((s) => s.match.map((key) => `${s.ctrl ? 'ctrl ' : ''}${key}`));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('ignore case, typing, browser commands, and the space bar on a focused button', () => {
    expect(matchShortcut(press('R'), 'other', [])?.what).toBe('Reset the scene');
    expect(matchShortcut(press('r'), 'text', [])).toBeNull();
    expect(matchShortcut(press('r', { ctrlKey: true }), 'other', [])).toBeNull();
    expect(matchShortcut(press(' '), 'button', [])).toBeNull();
    expect(matchShortcut(press(' '), 'other', [])?.group).toBe('Time');
  });
  it('leave keys to scenes that take them', () => {
    expect(matchShortcut(press('t'), 'other', [])?.what).toBe('Throw a ball');
    expect(matchShortcut(press('t'), 'other', ['t'])).toBeNull();
    // The letters that fly the camera or steer a scene are never shortcuts.
    for (const key of 'wasd') expect(matchShortcut(press(key), 'other', []), key).toBeNull();
    // Space can be taken too, but pausing stays possible.
    expect(matchShortcut(press(' '), 'other', [' '])).toBeNull();
    expect(matchShortcut(press('k'), 'other', [' '])?.what).toBe('Pause or continue');
  });
  it('choose a tool and say how to use it, then open its options, then close them', () => {
    const state = createState();
    const actions = { ...actionStub(), ...stateActions(state) };
    const run = () => matchShortcut(press('b'), 'other', [])!.run(state, actions, 'b');
    run();
    expect(state.tool.value).toBe('blast');
    // The options would lie over what the tool is for.
    expect(state.ui.toolOptionsOpen.value).toBe(false);
    expect(state.notice.value?.text).toMatch(/^Click to push/);
    run();
    expect(state.ui.toolOptionsOpen.value).toBe(true);
    expect(state.notice.value).toBeNull();
    run();
    expect(state.ui.toolOptionsOpen.value).toBe(false);
  });
  it('say nothing about a tool that has been used', () => {
    const state = createState(), actions = { ...actionStub(), ...stateActions(state) };
    state.used.value = new Set(['blast']);
    matchShortcut(press('3'), 'other', [])!.run(state, actions, '3');
    expect(state.tool.value).toBe('blast');
    expect(state.notice.value).toBeNull();
  });
  it('number the tools as the dock does', () => {
    const state = createState(), actions = { ...actionStub(), ...stateActions(state) };
    TOOLS.forEach(({ id, shortcut }, i) => {
      expect(shortcut).toBe(String(i + 1));
      matchShortcut(press(shortcut), 'other', [])!.run(state, actions, shortcut);
      expect(state.tool.value).toBe(id);
    });
  });
  it('turn a piece only while one is about to be set', () => {
    const state = createState(), actions = { ...actionStub(), ...stateActions(state) }, run = (key: string) => matchShortcut(press(key), 'other', [])!.run(state, actions, key);
    run('e');
    expect(actions.turnPiece).not.toHaveBeenCalled();
    state.tool.value = 'spawn';
    run('e');
    run('q');
    expect(vi.mocked(actions.turnPiece).mock.calls).toEqual([[false], [true]]);
  });
  it('step through the speeds and stop at either end', () => {
    const state = createState(), actions = { ...actionStub(), ...stateActions(state) }, run = (key: string) => matchShortcut(press(key), 'other', [])!.run(state, actions, key);
    run('-');
    expect(state.speed.value).toBe(0.5);
    for (let i = 0; i < 9; i++) run('=');
    expect(state.speed.value).toBe(2);
  });
  it('close one thing after another with Escape', () => {
    const { ui } = createState(), state = { ui } as AppState, run = () => matchShortcut(press('Escape'), 'other', [])!.run(state, actionStub(), 'Escape');
    ui.inspector.value = 'scene';
    ui.browser.value = true;
    ui.toolOptionsOpen.value = true;
    run();
    expect([ui.toolOptionsOpen.value, ui.browser.value, ui.inspector.value]).toEqual([false, true, 'scene']);
    run();
    expect([ui.browser.value, ui.inspector.value]).toEqual([false, 'scene']);
    run();
    expect(ui.inspector.value).toBeNull();
  });
  it('find nothing to open for a tool without options', () => {
    const state = createState();
    const actions = { ...actionStub(), ...stateActions(state) };
    for (let i = 0; i < 2; i++) matchShortcut(press('x'), 'other', [])!.run(state, actions, 'x');
    expect(state.tool.value).toBe('cut');
    expect(state.ui.toolOptionsOpen.value).toBe(false);
  });
  it('count from the scene that has been asked for, so that every press of an arrow moves on by one', () => {
    const state = createState();
    state.catalog.value = MOCK_CATALOG;
    state.scene.value = MOCK_CATALOG[2]!;
    const actions = { ...actionStub(), loadScene: vi.fn((id: string) => void (state.coming.value = MOCK_CATALOG.find((d) => d.id === id)!)) };
    for (let i = 0; i < 9; i++) loadNeighbour(state, actions, 1);
    expect(state.coming.value).toBe(MOCK_CATALOG[11]);
  });
  it('do not leaf from the scenes into the exercises', () => {
    const state = createState(), actions = actionStub(), exercise = { ...MOCK_CATALOG[0]!, id: 'ex-1', category: 'exercises' as const };
    state.catalog.value = [...MOCK_CATALOG, exercise, { ...exercise, id: 'ex-2' }];
    state.scene.value = MOCK_CATALOG.at(-1)!;
    loadNeighbour(state, actions, 1);
    expect(actions.loadScene).toHaveBeenLastCalledWith(MOCK_CATALOG[0]!.id);
    state.scene.value = exercise;
    loadNeighbour(state, actions, -1);
    expect(actions.loadScene).toHaveBeenLastCalledWith('ex-2');
  });
  it('walk through the scenes and wrap around', () => {
    const state = createState();
    const actions = actionStub();
    state.catalog.value = MOCK_CATALOG;
    const last = MOCK_CATALOG[MOCK_CATALOG.length - 1]!;
    state.scene.value = last;
    loadNeighbour(state, actions, 1);
    expect(actions.loadScene).toHaveBeenLastCalledWith(MOCK_CATALOG[0]!.id);
    state.scene.value = null;
    loadNeighbour(state, actions, 1);
    expect(actions.loadScene).toHaveBeenLastCalledWith(MOCK_CATALOG[0]!.id);
    loadNeighbour(state, actions, -1);
    expect(actions.loadScene).toHaveBeenLastCalledWith(last.id);
  });
});

describe('list of scenes', () => {
  const ids = (q: string) => filterScenes(MOCK_CATALOG, q).map((d) => d.id);
  it('filters by number, title, caption and category, all words required', () => {
    expect(ids('fig. 13')).toEqual(['wall']);
    expect(ids('CHAIN ball')).toEqual(['pendulum', 'chain-mail']);
    expect(ids('machines')).toEqual(['walker', 'gears']);
    expect(ids('  ')).toHaveLength(MOCK_CATALOG.length);
    expect(ids('zebra')).toEqual([]);
  });
  it('keeps side-by-side figures apart from the scenes with the same number', () => {
    const numbers = SCENES.map((d) => d.figure).filter(Boolean);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(FIGURES.every((f) => findDef(f.id)?.category === 'lab')).toBe(true);
  });
  it('finds the worlds of the visitor by their titles', () => {
    const worlds = [{ title: 'Tall tower' }, { title: 'Bridge no. 2' }];
    expect(filterKept(worlds, 'TOWER')).toEqual([worlds[0]]);
    expect(filterKept(worlds, 'your scenes')).toEqual(worlds);
    expect(filterKept(worlds, '')).toEqual(worlds);
  });
  it('moves by rows and columns', () => {
    // Two rows of three, then a new section with one entry.
    const boxes = [0, 1, 2, 3, 4, 5].map((i) => ({ left: (i % 3) * 200, top: Math.floor(i / 3) * 150 })).concat({ left: 0, top: 500 });
    expect(neighbourEntry(boxes, 1, 'ArrowDown')).toBe(4);
    expect(neighbourEntry(boxes, 5, 'ArrowDown')).toBe(6);
    expect(neighbourEntry(boxes, 6, 'ArrowUp')).toBe(3);
    expect(neighbourEntry(boxes, 1, 'ArrowUp')).toBe(1);
    expect(neighbourEntry(boxes, 6, 'ArrowRight')).toBe(6);
    expect(neighbourEntry(boxes, 0, 'ArrowLeft')).toBe(0);
  });
});

it('presents a scene in one update: caption, options and marks together, plots cleared', () => {
  const state = createState();
  state.history.push(0, state.stats.value);
  const def = MOCK_CATALOG[0]!;
  presentScene(state, def, { storeys: 5 }, { ...DEFAULT_PARAMS, iterations: 5 }, DEFAULT_PARAMS);
  expect(state.scene.value).toBe(def);
  expect(state.options.value).toEqual({ storeys: 5 });
  expect(state.params.value.iterations).toBe(5);
  expect(state.plateParams.value.iterations).toBe(DEFAULT_PARAMS.iterations);
  expect(state.history.length).toBe(0);
});

it('changes one tool option without touching the others', () => {
  const state = createState();
  stateActions(state).setToolOptions('spawn', { material: 'steel', density: SPAWN_MATERIALS.steel.density });
  expect(state.toolOptions.value.spawn).toEqual({ shape: 'box', size: 0.5, material: 'steel', density: 7800, fixed: false, copy: null });
  expect(state.toolOptions.value.throw.speed).toBe(25);
});
