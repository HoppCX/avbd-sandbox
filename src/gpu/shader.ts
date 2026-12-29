// A tiny WGSL linker. `#import "name"` pulls in src/gpu/wgsl/name.wgsl (or any registered module) once.

const modules = new Map<string, string>();

const builtin = import.meta.glob('./wgsl/*.wgsl', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, src] of Object.entries(builtin)) {
  modules.set(path.replace('./wgsl/', '').replace('.wgsl', ''), src);
}

/** Lets other folders (for example src/render) share their own snippets. */
export function registerWgsl(name: string, source: string): void {
  modules.set(name, source);
}

/** Resolves imports depth-first, each module at most once, and substitutes `$NAME` tokens from `defines`. */
export function linkWgsl(source: string, defines: Record<string, string | number> = {}): string {
  const seen = new Set<string>();
  const expand = (text: string): string =>
    text.replace(/^[ \t]*#import\s+"([^"]+)"[ \t]*;?[ \t]*$/gm, (_, name: string) => {
      if (seen.has(name)) return '';
      seen.add(name);
      const body = modules.get(name);
      if (body === undefined) throw new Error(`WGSL module not found: ${name}`);
      return expand(body);
    });
  let out = expand(source);
  for (const [key, value] of Object.entries(defines)) out = out.replaceAll(`$${key}`, String(value));
  const missing = out.match(/\$[A-Z_][A-Z0-9_]*/);
  if (missing) throw new Error(`WGSL define not set: ${missing[0]}`);
  return out;
}

export function wgsl(name: string): string {
  const src = modules.get(name);
  if (src === undefined) throw new Error(`WGSL module not found: ${name}`);
  return src;
}
