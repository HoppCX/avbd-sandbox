// The shelf of a visitor and the ways onto it, in a real browser with a world that only takes notes. Nothing here needs a graphics card.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SHELF_LENGTH, Shelf, type KeptWorld } from '../../src/app/shelf.ts';
import { createState, type AppState } from '../../src/app/state.ts';
import { Worlds, worldInHash } from '../../src/app/worlds.ts';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { blank } from '../../src/scene/scenes/blank.ts';
import { decodeWorld } from '../../src/scene/serial.ts';
import type { SceneDef, SceneDesc } from '../../src/scene/types.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import type { SimWorld, Snapshot } from '../../src/sim/types.ts';

const card = (id: string, made: number): KeptWorld => ({ id, title: `World ${id}`, made, bodies: 1, picture: null });
const forget = (name: string): Promise<void> => new Promise((resolve) => {
  const request = indexedDB.deleteDatabase(name);
  request.onsuccess = request.onerror = request.onblocked = () => resolve();
});

describe('the shelf', () => {
  const name = 'avbd-worlds-test';
  beforeEach(() => forget(name));

  it('keeps the latest, with their files, also for the next visit', async () => {
    const shelf = new Shelf(name);
    for (let i = 0; i < SHELF_LENGTH + 3; i++) expect(await shelf.put(card(`w${i}`, i), Uint8Array.of(i, 7))).toBe(true);
    const later = new Shelf(name), list = await later.list();
    expect(list.map((w) => w.id)).toEqual(Array.from({ length: SHELF_LENGTH }, (_, i) => `w${SHELF_LENGTH + 2 - i}`));
    expect(await later.file('w5')).toEqual(Uint8Array.of(5, 7));
    expect(await later.file('w1')).toBeNull();
    await later.put(card('w5', 99), Uint8Array.of(1));
    expect(await shelf.list()).toHaveLength(SHELF_LENGTH);
    expect((await shelf.list())[0]!.id).toBe('w5');
    await later.remove('w5');
    expect(await shelf.file('w5')).toBeNull();
    expect(await shelf.list()).toHaveLength(SHELF_LENGTH - 1);
  });

  it('stays empty where the browser keeps nothing', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('no', 'SecurityError'); });
    const shelf = new Shelf(name);
    expect(await shelf.list()).toEqual([]);
    expect(await shelf.put(card('a', 1), new Uint8Array(1))).toBe(false);
    expect(await shelf.file('a')).toBeNull();
    await shelf.remove('a');
  });
});

describe('worlds of a visitor', () => {
  let state: AppState, scene: { def: SceneDef; options: Record<string, number> }, desc: SceneDesc, worlds: Worlds;
  const copied: string[] = [];

  /** As much of a world as is needed to save it. */
  let running: SimWorld | null = null;
  const world = (): SimWorld => {
    if (running?.scene === desc) return running;
    const now = desc, poses = new Float32Array(now.bodies.length * 8);
    now.bodies.forEach(({ pos, rot }, i) => poses.set([...pos, 0, ...rot], i * 8));
    const snapshot = async (): Promise<Snapshot> => ({ ...now, removed: new Set(), poses, velocities: new Float32Array(now.bodies.length * 12), params: DEFAULT_PARAMS });
    return (running = { scene: now, snapshot } as unknown as SimWorld);
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    await forget('avbd-worlds');
    copied.length = 0;
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text) => void copied.push(text));
    state = createState();
    scene = { def: blank, options: {} };
    desc = blank.build({});
    worlds = new Worlds(state, {
      world, scene: () => scene, find: () => undefined, tick: () => 0, camera: () => desc.camera, picture: async () => null,
      load: async (def) => { scene = { def, options: {} }; desc = def.build({}); },
      adopt: (def) => { scene = { def, options: {} }; },
    });
  });

  const place = (n: number): void => {
    const b = new SceneBuilder();
    b.ground();
    for (let i = 0; i < n; i++) b.box([0.25, 0.25, 0.25], { at: [i, 0.25, 0] });
    desc = { ...b.build(), camera: desc.camera };
    worlds.built();
  };

  it('are kept while they are being built, as one', async () => {
    place(2);
    await worlds.keep();
    expect(scene.def).not.toBe(blank);
    expect(scene.def).toMatchObject({ category: 'own', title: 'Untitled world' });
    place(3);
    await worlds.keep();
    await worlds.rename('A row');
    await vi.waitFor(() => expect(state.shelf.value).toMatchObject([{ title: 'A row', bodies: 3 }]));
    const address = worldInHash(worlds.address(scene.def)!)!;
    expect(address.kind).toBe('mine');
    scene = { def: blank, options: {} };
    expect(await worlds.openHash(address)).toBe(true);
    expect(scene.def.title).toBe('A row');
    expect(desc.bodies.filter((b) => b.motion === 'dynamic')).toHaveLength(3);
    await worlds.remove(address.value);
    expect(state.shelf.value).toEqual([]);
  });

  it('are not saved while there is nothing to save', async () => {
    expect(await worlds.hold()).toBe(0);
    await worlds.copyLink();
    expect(state.notice.value!.text).toBe('There is nothing on this plate yet.');
    worlds.release();
    expect(copied).toEqual([]);
    worlds.built();
    await worlds.keep();
    expect(state.shelf.value).toEqual([]);
  });

  it('travel in a link', async () => {
    place(4);
    await worlds.copyLink();
    expect(copied).toHaveLength(1);
    expect(copied[0]!.length).toBeLessThan(1200);
    expect(worlds.openText('nothing of the kind')).toBe(false);
    scene = { def: blank, options: {} };
    expect(worlds.openText(`look: ${copied[0]}`)).toBe(true);
    await vi.waitFor(() => expect(scene.def).not.toBe(blank));
    expect(desc.bodies).toHaveLength(5);
    // The address goes on holding the world until something is changed.
    expect(`${location.href.split('#')[0]}${worlds.address(scene.def)}`).toBe(copied[0]);
  });

  it('are offered as a file when a link cannot hold them', async () => {
    const b = new SceneBuilder();
    for (let i = 0; i < 6000; i++) b.box([0.1 + Math.random(), 0.25, 0.25], { at: [Math.random() * 90, Math.random() * 90, Math.random() * 90] });
    desc = { ...b.build(), camera: desc.camera };
    await worlds.copyLink();
    expect(copied).toEqual([]);
    expect(state.notice.value!.text).toMatch(/too large for a link/);
    const names: string[] = [], files: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => { files.push(file as Blob); return 'blob:test'; });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    state.notice.value!.action!.run();
    await vi.waitFor(() => expect(names).toEqual(['untitled-world.avbd']));
    const again = await decodeWorld(new Uint8Array(await files[0]!.arrayBuffer()));
    expect(again.scene.bodies).toHaveLength(desc.bodies.length);
  });

  it('that are damaged leave the page as it is, and say so', async () => {
    const before = scene.def;
    for (const file of [new Blob([]), new Blob(['hello']), new Blob([Uint8Array.of(65, 86, 66, 68, 1, 1, 2, 3)]), new Blob([new Uint8Array(40e6)])]) {
      state.notice.value = null;
      await worlds.openFile(file);
      expect(state.notice.value).toMatchObject({ tone: 'warning' });
    }
    expect(await worlds.openHash({ kind: 'mine', value: 'elsewhere' })).toBe(false);
    expect(state.notice.value!.text).toMatch(/another browser/);
    expect(scene.def).toBe(before);
  });

  it('come by drop and by paste, whatever sheet is open', async () => {
    place(2);
    await worlds.copyLink();
    const target = new EventTarget() as unknown as Window;
    worlds.listen(target);
    const drop = (type: string, fill: (d: DataTransfer) => void): Event => {
      const dataTransfer = new DataTransfer();
      fill(dataTransfer);
      return type === 'paste' ? new ClipboardEvent(type, { clipboardData: dataTransfer, cancelable: true }) : new DragEvent(type, { dataTransfer, cancelable: true });
    };
    scene = { def: blank, options: {} };
    state.ui.overlay.value = 'plates';
    target.dispatchEvent(drop('paste', (d) => d.setData('text/plain', copied[0]!)));
    await vi.waitFor(() => expect(scene.def).not.toBe(blank));
    expect(state.ui.overlay.value).toBeNull();
    const file = drop('drop', (d) => d.items.add(new File(['not a world'], 'x.avbd')));
    target.dispatchEvent(drop('dragenter', (d) => d.items.add(new File([''], 'x.avbd'))));
    expect(document.documentElement.hasAttribute('data-dropping')).toBe(true);
    target.dispatchEvent(file);
    expect(file.defaultPrevented).toBe(true);
    expect(document.documentElement.hasAttribute('data-dropping')).toBe(false);
    await vi.waitFor(() => expect(state.notice.value!.tone).toBe('warning'));
  });
});
