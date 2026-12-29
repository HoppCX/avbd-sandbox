// Worlds that visitors make: saving, opening, passing on, and the shelf of the last few. The format is in src/scene/serial.ts.
//
// A plate of one's own is an ordinary scene of the catalogue in every respect, except that its builder returns what was saved. Whatever is built on it
// is kept without being asked for: a moment after the last change, and just before time starts to run.
import { defaultOptions } from '../scene/catalog.ts';
import { LARGEST_FILE, WorldFormatError } from '../scene/serial-limits.ts';
import type { Origin, SavedWorld } from '../scene/serial.ts';
import type { CameraDesc, SceneDef } from '../scene/types.ts';
import type { SimWorld } from '../sim/types.ts';
import { formatBytes } from '../ui/format.ts';
import { snap } from './hash.ts';
import { handOver } from './recorder.ts';
import { Shelf } from './shelf.ts';
import { LONGEST_LINK, type AppState, type Notice } from './state.ts';

export const FILE_EXTENSION = '.avbd';
/** From here on it is worth a warning. */
const LONG_LINK = 4000;
/** Milliseconds after the last change until a plate of one's own is kept. */
const KEEP_AFTER = 1200;
const WORLD_KEY = 'world';
const MINE_KEY = 'mine';

type Format = typeof import('../scene/serial-all.ts');
let format: Format | null = null;
/** The first picture does not wait for the format, unless it is that of a saved world. */
export const fetchFormat = async (): Promise<Format> => (format ??= await import('../scene/serial-all.ts'));

/** What the app lets this module do. */
export interface WorldsHost {
  world(): SimWorld | null;
  /** The scene that is running, and how it was set up. */
  scene(): { def: SceneDef; options: Readonly<Record<string, number>> } | null;
  find(id: string): SceneDef | undefined;
  /** Ticks since the scene began. */
  tick(): number;
  camera(): CameraDesc;
  picture(): Promise<Blob | null>;
  load(def: SceneDef): Promise<void>;
  /** From now on the running world counts as this scene: it has just been kept as it is. */
  adopt(def: SceneDef): void;
}

interface Own {
  id: string;
  world: SavedWorld;
  /** As it came in by a link, which stands in the address until something is changed. */
  link: string | null;
  /** Its bytes, until it is on the page. */
  file: Uint8Array<ArrayBuffer> | null;
}

/** What may stand behind the # of an address besides a scene of the catalogue. */
export function worldInHash(hash: string): { kind: 'world' | 'mine'; value: string } | null {
  const [, key, value] = /^#?(world|mine)=([\w-]+)/.exec(hash) ?? [];
  return key && value ? { kind: key as 'world' | 'mine', value } : null;
}

interface Packed {
  id: string;
  world: SavedWorld;
  file: Uint8Array<ArrayBuffer>;
  url: string;
  picture: Promise<Blob | null>;
}

/** Nothing but the ground. */
const isBare = ({ scene }: SavedWorld): boolean => scene.colliders.every((c) => c.shape.type === 'plane');
const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
/** "Tower no. 3" -> "tower-no-3" */
const slug = (title: string): string => title.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'world';

/** Copies a link. On a phone it is sent instead, by whatever the visitor chooses there. Where neither is allowed it goes into the address bar. */
export async function passOn(url: URL): Promise<'sent' | 'copied' | 'address'> {
  if (window.matchMedia('(pointer: coarse)').matches && navigator.share) {
    try {
      await navigator.share({ title: document.title, url: url.href });
      return 'sent';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'sent';
    }
  }
  try {
    await navigator.clipboard.writeText(url.href);
    return 'copied';
  } catch {
    history.replaceState(null, '', url.hash);
    return 'address';
  }
}

export class Worlds {
  private readonly shelf = new Shelf();
  private readonly own = new WeakMap<SceneDef, Own>();
  private changed = false;
  private timer = 0;
  private held: Promise<Packed | null> | null = null;
  /** What is being kept at the moment. */
  private keeping: Promise<void> = Promise.resolve();

  constructor(private readonly state: AppState, private readonly host: WorldsHost) {
    void this.listShelf();
  }

  // -------------------------------------------------------------------------------------------------------------------- saving

  /** The world at this very moment: what happens to it while this waits does not matter. */
  private async take(title?: string): Promise<SavedWorld | null> {
    const world = this.host.world(), scene = this.host.scene();
    if (!world || !scene) return null;
    const { def, options } = scene, own = this.own.get(def), camera = this.host.camera(), tick = this.host.tick();
    if (!world.snapshot) {
      this.say('A figure of the Lab cannot be saved. A link to it shows the same to everybody.');
      return null;
    }
    const still = !this.state.playing.peek(), pending = world.snapshot(), memory = JSON.stringify(world.scene.memory ?? []);
    let origin: Origin | null = null;
    if (own?.world.origin) origin = { ...own.world.origin, tick: own.world.origin.tick + tick, memory };
    else if (!own && world.scene.update) origin = { scene: def.id, options: { ...options }, tick, bodies: world.scene.bodies.map((_, i) => i), joints: world.scene.joints.map((_, i) => i), springs: world.scene.springs.map((_, i) => i), memory };
    const taken = await pending;
    if (!taken) return null;
    const { freeze, inSlices } = await fetchFormat();
    return inSlices(freeze(taken, { title: title ?? this.titleOf(def), camera, still, origin }));
  }

  private titleOf(def: SceneDef): string { return def.id === 'blank' ? 'Untitled world' : def.title; }

  /** The present state, ready for everything that can be done with it. */
  private async pack(): Promise<Packed | null> {
    const id = this.presentId(), taking = this.take(), picture = this.picture(), world = await taking;
    if (!world) return null;
    if (isBare(world)) throw new WorldFormatError('There is nothing on this plate yet.');
    const { encodeWorld, toLinkText } = await fetchFormat();
    const file = await encodeWorld(world), url = new URL(location.href);
    url.hash = `${WORLD_KEY}=${toLinkText(file)}`;
    return { id, world, file, url: url.href, picture };
  }

  /**
   * Holds on to the state of this moment until release(), so that somebody can decide in peace what to do with it. Resolves to the length of a link
   * to it, to 0 while there is nothing on the plate, or to null if this world cannot be saved.
   */
  async hold(): Promise<number | null> {
    const held = (this.held = this.pack());
    try {
      return (await held)?.url.length ?? null;
    } catch {
      return 0;
    }
  }

  release(): void { this.held = null; }

  async saveFile(): Promise<void> {
    await this.guarded(async () => {
      const packed = await (this.held ?? this.pack());
      if (!packed) return;
      const { id, world, file, picture } = packed, name = `${slug(world.title)}${FILE_EXTENSION}`;
      const keeping = this.put(id, world, file, picture);
      if (await handOver(new Blob([file], { type: 'application/octet-stream' }), name)) return;
      const kept = await keeping;
      this.say(`Saved as ${name}. Drop the file on this page to open it again.${kept ? ' The index has it, too.' : ''}`);
    });
  }

  async copyLink(): Promise<void> {
    await this.guarded(async () => {
      const packed = await (this.held ?? this.pack());
      if (!packed) return;
      const { id, world, file, url, picture } = packed;
      if (url.length > LONGEST_LINK) {
        this.say(`This world is too large for a link (${formatBytes(url.length)}).`, 'info', { label: 'Save it as a file', run: () => void this.saveFile() });
        return;
      }
      void this.put(id, world, file, picture);
      const way = await passOn(new URL(url));
      if (way === 'address') this.say('The link is in the address bar.');
      if (way !== 'copied') return;
      this.say(url.length > LONG_LINK
        ? `Link copied. It holds the whole world and is ${formatBytes(url.length)} long, which some programs cut off.`
        : 'Link copied. It holds this world as it is now.');
    });
  }

  // ------------------------------------------------------------------------------------------------------------------- opening

  async openFile(file: Blob): Promise<void> {
    await this.guarded(async () => {
      if (file.size > LARGEST_FILE) throw new WorldFormatError('This file is too large to be opened.');
      await this.open(await this.unpack(new Uint8Array(await file.arrayBuffer()), null));
    });
  }

  /** Something pasted: a link to a world, or only the end of one. Returns false if it is neither. */
  openText(text: string): boolean {
    const found = worldInHash(/#.*/.exec(text)?.[0] ?? '');
    if (found?.kind !== 'world') return false;
    void this.openHash(found);
    return true;
  }

  async openHash({ kind, value }: { kind: 'world' | 'mine'; value: string }): Promise<boolean> {
    const def = await this.read({ kind, value });
    if (def) await this.open(def);
    return def !== null;
  }

  /** The scene behind an address. Null if there is none, and then the visitor knows why. */
  async read({ kind, value }: { kind: 'world' | 'mine'; value: string }): Promise<SceneDef | null> {
    let def: SceneDef | null = null;
    await this.guarded(async () => {
      if (kind === 'world') def = await this.unpack((await fetchFormat()).fromLinkText(value), value);
      else {
        const file = await this.shelf.file(value);
        if (!file) throw new WorldFormatError('This world is kept in another browser, or no longer. A link made with \u201cCopy a link\u201d holds the world itself.');
        def = await this.unpack(file, null, value);
      }
    });
    return def;
  }

  openKept(id: string): Promise<boolean> { return this.openHash({ kind: 'mine', value: id }); }

  private async unpack(file: Uint8Array<ArrayBuffer>, link: string | null, id = newId()): Promise<SceneDef> {
    const world = await (await fetchFormat()).decodeWorld(file);
    if (isBare(world)) throw new WorldFormatError('This world is empty.');
    return this.define(id, world, link, file);
  }

  private async open(def: SceneDef): Promise<void> {
    await this.host.load(def);
    await this.arrived(def);
  }

  /** Call when a world that was read is on the page. It goes to the shelf, if it is not from there. */
  async arrived(def: SceneDef): Promise<void> {
    const own = this.own.get(def);
    if (!own?.file || this.host.scene()?.def !== def) return;
    const { id, world, file } = own;
    own.file = null;
    if (!(await this.shelf.file(id))) await this.put(id, world, file, this.picture());
    if (world.still) this.say('Time stands still in this world. Press play to start it.');
  }

  /** A scene that builds a saved world. */
  private define(id: string, world: SavedWorld, link: string | null = null, file: Uint8Array<ArrayBuffer> | null = null): SceneDef {
    const from = world.origin ? this.host.find(world.origin.scene) : undefined, moving = world.scene.bodies.filter((b) => b.motion === 'dynamic').length;
    const links = world.scene.joints.length + world.scene.springs.length;
    const size = `${moving.toLocaleString('en')} ${moving === 1 ? 'body' : 'bodies'}${links > 0 ? ` and ${links.toLocaleString('en')} ${links === 1 ? 'link' : 'links'}` : ''}`;
    const def: SceneDef = {
      id: `${MINE_KEY}-${id}`, title: world.title || 'Untitled world', category: 'own', figure: 'Your plate', still: world.still,
      caption: from ? `Saved from \u201c${from.title}\u201d, with ${size}.` : `A world of ${size}, built on this page.`,
      hint: 'Pause to go on building. Reset brings it back as you last built it. It stays in this browser, and the index has it.',
      ...(from?.late && { late: from.late }),
      build: () => {
        const { origin, scene } = world;
        if (!origin || !from) return scene;
        const options = defaultOptions(from);
        for (const o of from.options ?? []) if (Object.hasOwn(origin.options, o.id)) options[o.id] = snap(o, origin.options[o.id]!);
        const { update, memory = [], followTurns } = from.build(options);
        // Whoever defines a world has read or written one.
        if (!update || !format) return scene;
        const { recall, resume } = format;
        recall(memory, origin.memory);
        return { ...scene, memory, ...(followTurns && { followTurns }), update: resume(update, origin, scene.params.dt ?? 1 / 60) };
      },
    };
    if (from?.keys) def.keys = from.keys;
    if (from?.controls) def.controls = from.controls;
    this.own.set(def, { id, world, link, file });
    return def;
  }

  // ------------------------------------------------------------------------------------------------------------------- keeping

  /** Where the running scene stands in the address bar, if it is one of these. */
  address(def: SceneDef): string | null {
    const own = this.own.get(def);
    if (!own) return null;
    return own.link ? `#${WORLD_KEY}=${own.link}` : `#${MINE_KEY}=${own.id}`;
  }

  /** Something has been built. */
  built(): void {
    if (this.host.scene()?.def.category !== 'own') return;
    this.changed = true;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.keep(), KEEP_AFTER);
  }

  /** Keeps what has been built since the last time, if anything. The state is taken before this returns, so the world may go on at once. */
  keep(): Promise<void> {
    clearTimeout(this.timer);
    const scene = this.host.scene();
    if (!this.changed || scene?.def.category !== 'own') return this.keeping;
    this.changed = false;
    const id = this.presentId(), world = this.host.world(), taking = this.take(), picture = this.picture(), before = this.keeping;
    this.keeping = (async () => {
      await before;
      const saved = await taking.catch(() => null);
      if (!saved || isBare(saved)) return;
      if (this.host.world() === world && this.presentId() === id) this.host.adopt(this.define(id, saved));
      await this.put(id, saved, await (await fetchFormat()).encodeWorld(saved), picture);
    })();
    return this.keeping;
  }

  /** Another scene is on its way. */
  forgetChanges(): void {
    clearTimeout(this.timer);
    this.changed = false;
    this.nextId = newId();
  }

  /** Under which name the running world is kept. A scene of the catalogue gets a new one every time it is loaded. */
  private presentId(): string {
    const def = this.host.scene()?.def;
    return (def && this.own.get(def)?.id) ?? this.nextId;
  }
  private nextId = newId();

  async rename(title: string): Promise<void> {
    const def = this.host.scene()?.def, name = title.trim().slice(0, 80), own = def && this.own.get(def);
    if (!own || !name || name === def.title) return;
    const world = { ...own.world, title: name };
    this.host.adopt(this.define(own.id, world));
    await this.put(own.id, world, await (await fetchFormat()).encodeWorld(world), this.picture());
  }

  async remove(id: string): Promise<void> {
    await this.shelf.remove(id);
    await this.listShelf();
  }

  private async put(id: string, { title, scene }: SavedWorld, file: Uint8Array, picture: Promise<Blob | null>): Promise<boolean> {
    const bodies = scene.bodies.filter((b) => b.motion === 'dynamic').length;
    const kept = await this.shelf.put({ id, title, made: Date.now(), bodies, picture: await picture }, file);
    if (kept) await this.listShelf();
    return kept;
  }

  private picture(): Promise<Blob | null> { return this.host.picture().catch(() => null); }

  private async listShelf(): Promise<void> {
    const worlds = await this.shelf.list(), before = this.state.shelf.peek();
    this.state.shelf.value = worlds.map(({ picture, ...card }) => ({ ...card, picture: picture && URL.createObjectURL(picture) }));
    for (const { picture } of before) if (picture) URL.revokeObjectURL(picture);
  }

  // --------------------------------------------------------------------------------------------------------------------- the page

  /** Files dropped anywhere on the page, and files or links that are pasted. */
  listen(target: Window): void {
    const carries = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;
    const root = document.documentElement;
    let depth = 0;
    const show = (on: boolean): void => { depth = on ? depth : 0; root.toggleAttribute('data-dropping', on); };
    target.addEventListener('dragenter', (e) => { if (carries(e)) { depth++; show(true); } });
    target.addEventListener('dragleave', (e) => { if (carries(e) && --depth <= 0) show(false); });
    target.addEventListener('dragover', (e) => { if (carries(e)) e.preventDefault(); });
    target.addEventListener('drop', (e) => {
      if (!carries(e)) return;
      e.preventDefault();
      show(false);
      const file = e.dataTransfer?.files[0];
      if (file) this.come(() => void this.openFile(file));
    });
    target.addEventListener('paste', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const file = e.clipboardData?.files[0], text = e.clipboardData?.getData('text/plain') ?? '';
      if (file) this.come(() => void this.openFile(file));
      else if (/#world=/.test(text)) this.come(() => this.openText(text));
    });
    // The last chance to keep something: a hidden page may never come back.
    document.addEventListener('visibilitychange', () => { if (document.hidden) void this.keep(); });
  }

  /** An open sheet would hide what arrives. */
  private come(open: () => void): void {
    this.state.ui.overlay.value = null;
    open();
  }

  chooseFile(): void {
    const input = document.createElement('input');
    input.type = 'file';
    // Phones do not know the ending and would grey out everything, so they are not told.
    if (!/Android|iPhone|iPad/.test(navigator.userAgent)) input.accept = FILE_EXTENSION;
    input.onchange = () => { const file = input.files?.[0]; if (file) this.come(() => void this.openFile(file)); };
    input.click();
  }

  private say(text: string, tone: Notice['tone'] = 'info', action?: Notice['action']): void { this.state.notice.value = action ? { text, tone, action } : { text, tone }; }

  /** Runs a job and tells the person what went wrong with it. */
  private async guarded(job: () => Promise<unknown>): Promise<boolean> {
    try {
      await job();
      return true;
    } catch (e) {
      if (!(e instanceof WorldFormatError)) console.error(e);
      this.state.loading.value = null;
      this.say(e instanceof WorldFormatError ? e.message : 'That did not work. The world on the page is as it was.', 'warning');
      return false;
    }
  }
}
