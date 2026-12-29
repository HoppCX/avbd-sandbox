// Turns index.html into a page that is complete at its first paint: the interface as it will look, its stylesheet, and a request for the graphics
// device travel in the document itself, and the browser hears of the fonts before it has read a line of CSS.
import { readFile } from 'node:fs/promises';
import { transformWithOxc, type HtmlTagDescriptor, type Plugin } from 'vite';
import { renderStills } from './still.ts';

/** The faces of the first screen. */
const FACES = ['serif-latin-700-normal', 'serif-latin-400-italic', 'serif-latin-400-normal', 'sans-latin-400-normal', 'mono-latin-400-normal'];

/**
 * The request for the device as a script. It waits for the first paint, because the graphics process of the browser does one thing after another,
 * and creating a device would come before the page. A page that opens in the background is not painted and asks when it is looked at.
 */
async function askForGpu(file: string): Promise<string> {
  const { code } = await transformWithOxc(await readFile(file, 'utf8'), file, { sourcemap: false });
  return `if (navigator.gpu) { ${code.replace(/^export (?:default )?|\/\*[\s\S]*?\*\/|^\/\/.*$/gm, '')}
self.gpuAtStart = new Promise((painted) => requestAnimationFrame(() => setTimeout(painted))).then(requestGpu); }`;
}

export function page(): Plugin {
  let root = '';
  return {
    name: 'page',
    configResolved(config) { root = config.root; },
    transformIndexHtml: {
      order: 'post',
      async handler(html, { bundle, filename }) {
        // The article is a page of text and needs none of this.
        if (!filename.endsWith('/index.html')) return html;
        const tags: HtmlTagDescriptor[] = [{ tag: 'script', injectTo: 'head', children: await askForGpu(`${root}/src/gpu/request.ts`) }];
        // During development everything comes from the server as it is.
        if (!bundle) return { html, tags };

        const files = Object.values(bundle);
        for (const face of FACES) {
          const font = files.find((f) => f.fileName.includes(face) && f.fileName.endsWith('.woff2'));
          if (!font) throw new Error(`The font ${face} is not part of the build any more.`);
          tags.push({ tag: 'link', injectTo: 'head', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `./${font.fileName}`, crossorigin: true } });
        }

        // Solver and renderer, which the main script asks for: they travel at the same time.
        const engine = files.find((f) => f.type === 'chunk' && f.name === 'engine');
        if (engine?.type !== 'chunk') throw new Error('Solver and renderer are not a file of their own any more.');
        for (const name of [engine.fileName, ...engine.imports.filter((i) => !html.includes(i))]) {
          tags.push({ tag: 'link', injectTo: 'head', attrs: { rel: 'modulepreload', href: `./${name}`, crossorigin: true } });
        }

        const sheets = /<link rel="stylesheet"[^>]*href="\.\/([^"]+)"[^>]*>/g;
        if (!sheets.test(html)) throw new Error('The page has no stylesheet to take in.');
        html = html.replace(sheets, (_, name: string) => {
          const sheet = bundle[name];
          if (sheet?.type !== 'asset') throw new Error(`${name} is missing.`);
          // The addresses in it count from its own folder. The link is never followed: it tells the loader of later scripts that the sheet is here.
          // Otherwise it would be fetched again with the renderer, fonts included, and all text would vanish until those are back.
          return `<style>${String(sheet.source).replace(/url\(\.\//g, 'url(./assets/')}</style><link rel="stylesheet" href="./${name}" disabled>`;
        });

        const stills = await renderStills(root);
        const templates = Object.entries(stills).map(([name, still]) => `<template id="still-${name}">${still}</template>`).join('');
        return { html: html.replace('<!-- stills -->', templates), tags };
      },
    },
  };
}
