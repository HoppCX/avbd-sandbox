// Shaders travel without their comments and most of their spaces, which are more than half of the text.
import { readFile } from 'node:fs/promises';
import type { Plugin } from 'vite';

/** The same program in fewer bytes. Lines that begin with # are for the linker in src/gpu/shader.ts and stay lines of their own. */
export function squeeze(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    .split('\n').map((line) => line.trim()).filter(Boolean)
    .map((line) => (line.startsWith('#') ? `\n${line}\n` : `${line} `)).join('')
    // Not around minus signs: "a - -b" would become something else.
    .replace(/[ \t]+/g, ' ').replace(/ ?([{}()[\],;:]) ?/g, '$1').replace(/ (=|\+=|-=|\*=|\/=|==|!=|&&|\|\||[+*/]) /g, '$1')
    .replace(/\n{2,}/g, '\n').trim();
}

export const wgsl: Plugin = {
  name: 'wgsl',
  apply: 'build',
  enforce: 'pre',
  async load(id) {
    if (!id.endsWith('.wgsl?raw')) return null;
    return `export default ${JSON.stringify(squeeze(await readFile(id.slice(0, -'?raw'.length), 'utf8')))}`;
  },
};
