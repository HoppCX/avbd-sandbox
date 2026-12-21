import { defineConfig } from 'vite';

// Relative base: the same build works on GitHub Pages (any owner or path) and from a plain file server.
export default defineConfig({
  base: './',
  build: { target: 'es2023', chunkSizeWarningLimit: 1200 },
  server: { host: '127.0.0.1' },
});
