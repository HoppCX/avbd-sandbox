// Registers the WGSL of dust and sparks, which is fetched after everything that the first picture needs.

import { registerWgsl } from '../gpu/shader.ts';

const sources = import.meta.glob('./wgsl/particles*.wgsl', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, source] of Object.entries(sources)) registerWgsl(path.replace('./wgsl/', 'render/').replace('.wgsl', ''), source);
