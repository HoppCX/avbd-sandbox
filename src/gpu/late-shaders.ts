// Registers the shaders in wgsl/late: contacts of cylinders and hulls, of cloth, and the wind. See kernel.ts, which fetches them.

import { registerWgsl } from './shader.ts';

const sources = import.meta.glob('./wgsl/late/*.wgsl', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, source] of Object.entries(sources)) registerWgsl(path.replace('./wgsl/late/', '').replace('.wgsl', ''), source);
