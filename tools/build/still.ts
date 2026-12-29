// Renders the interface to HTML while the page is being built. Preact only knows how to fill a document, so it gets one that can do little more
// than be filled and written down.
import { createServer } from 'vite';

const VOID = new Set(['br', 'hr', 'img', 'input', 'path', 'circle', 'rect', 'line']);
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

abstract class Leaf {
  parentNode: Tag | null = null;
  get nextSibling(): Leaf | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  remove(): void { this.parentNode?.removeChild(this); }
  abstract get outerHTML(): string;
}

class Text extends Leaf {
  readonly nodeType = 3;
  data: string;
  constructor(data: string) { super(); this.data = data; }
  get outerHTML(): string { return escape(String(this.data)); }
}

class Tag extends Leaf {
  readonly nodeType = 1;
  readonly childNodes: Leaf[] = [];
  readonly attributes: { name: string; value: string }[] = [];
  readonly style: Record<string, unknown> = Object.defineProperty({}, 'setProperty', { value(this: Record<string, unknown>, key: string, value: unknown) { this[key] = value; } });
  readonly namespaceURI: string;
  readonly localName: string;
  constructor(namespace: string, name: string) { super(); this.namespaceURI = namespace; this.localName = name; }
  get firstChild(): Leaf | null { return this.childNodes[0] ?? null; }
  insertBefore(child: Leaf, before: Leaf | null): Leaf {
    child.remove();
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    return child;
  }
  removeChild(child: Leaf): void { this.childNodes.splice(this.childNodes.indexOf(child), 1); child.parentNode = null; }
  setAttribute(name: string, value: unknown): void { this.removeAttribute(name); this.attributes.push({ name, value: String(value) }); }
  removeAttribute(name: string): void { const at = this.attributes.findIndex((a) => a.name === name); if (at >= 0) this.attributes.splice(at, 1); }
  addEventListener(): void {}
  removeEventListener(): void {}
  get innerHTML(): string { return this.childNodes.map((c) => c.outerHTML).join(''); }
  get outerHTML(): string {
    const { localName: name } = this;
    const style = Object.entries(this.style).map(([key, value]) => `${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${String(value)}`).join(';');
    const attributes = [...this.attributes.filter((a) => a.name !== 'key'), ...(style ? [{ name: 'style', value: style }] : [])]
      .map((a) => (a.value === '' || a.value === 'true' && !a.name.startsWith('aria-') ? ` ${a.name}` : ` ${a.name}="${escape(a.value)}"`)).join('');
    return VOID.has(name) && this.childNodes.length === 0 ? `<${name}${attributes}${this.namespaceURI.endsWith('svg') ? '/' : ''}>` : `<${name}${attributes}>${this.innerHTML}</${name}>`;
  }
}

export interface Stills { small: string; wide: string; roomy: string }

export async function renderStills(root: string): Promise<Stills> {
  /** What media queries are answered with. */
  let small = false;
  const lists: { matches: boolean; tell(): void }[] = [];
  const matchMedia = (query: string): object => {
    const ask = (): boolean => small && query.includes('max-width: 720px');
    const list = { matches: ask(), tell: () => {}, addEventListener(_: string, listen: (e: { matches: boolean }) => void) { list.tell = () => { list.matches = ask(); listen(list); }; } };
    lists.push(list);
    return list;
  };
  const make = (namespace: string, name: string): Tag => new Tag(namespace, name);
  const globals: Record<string, unknown> = {
    matchMedia, document: { createElementNS: make, createTextNode: (data: string) => new Text(data) },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, innerWidth: 1280, innerHeight: 800,
  };
  globals.window = globals;
  const before = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  const server = await createServer({
    root, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, ssr: { noExternal: true }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const { options } = await server.ssrLoadModule('preact') as { options: Record<string, unknown> };
    options.__s = true; // no effects: there is nothing to measure and nobody to listen to
    const { renderStill } = await server.ssrLoadModule('/src/ui/still.tsx') as { renderStill(root: Tag, inspector: boolean): void };
    const still = (inspector: boolean): string => {
      const page = new Tag('http://www.w3.org/1999/xhtml', 'div');
      renderStill(page, inspector);
      return page.innerHTML;
    };
    const wide = still(false), roomy = still(true);
    small = true;
    for (const list of lists) list.tell();
    return { small: still(false), wide, roomy };
  } finally {
    await server.close();
    for (const [key, old] of before) { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); }
  }
}
