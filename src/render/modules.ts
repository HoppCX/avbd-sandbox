// Registers the renderer's WGSL with the shared linker under the "render/" prefix.

import { registerWgsl, wgsl } from '../gpu/shader.ts';
import { createFrameStruct } from './frame.ts';

// Those of the traced lighting and of the particles come with them, see trace-modules.ts and particle-modules.ts.
const sources = import.meta.glob(['./wgsl/*.wgsl', '!./wgsl/trace_*.wgsl', '!./wgsl/particles*.wgsl'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, source] of Object.entries(sources)) registerWgsl(path.replace('./wgsl/', 'render/').replace('.wgsl', ''), source);
registerWgsl('render/frame', createFrameStruct().wgsl);

export const renderWgsl = (name: string): string => wgsl(`render/${name}`);
