import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { page } from './tools/build/page.ts';
import { wgsl } from './tools/build/wgsl.ts';

/** The licences of what the build bundles require that their text travels with it. */
const notices: Plugin = {
  name: 'notices',
  apply: 'build',
  generateBundle() {
    for (const [fileName, from] of [['LICENSE.txt', 'LICENSE'], ['THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.md']] as const) {
      this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(from, import.meta.url), 'utf8') });
    }
  },
};

// Relative base: the same build works on GitHub Pages (any owner or path) and from a plain file server.
export default defineConfig({
  base: './',
  build: {
    target: 'es2023',
    chunkSizeWarningLimit: 1200,
    // Two pages: the sandbox, and the article, which shares no script with it and needs no WebGPU.
    // The polyfill would be the one file they share, one more request for each; every browser that can run them has modulepreload.
    modulePreload: { polyfill: false },
    rolldownOptions: { input: ['index.html', 'how-it-works.html'] },
  },
  server: { host: '127.0.0.1' },
  plugins: [wgsl, page(), notices],
});
