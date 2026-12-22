// Registers the renderer's WGSL with the shared linker under the "render/" prefix.

import { registerWgsl, wgsl } from '../gpu/shader.ts';
import { createFrameStruct } from './frame.ts';
import { createTraceStruct } from './trace-frame.ts';

const sources = import.meta.glob('./wgsl/*.wgsl', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, source] of Object.entries(sources)) registerWgsl(path.replace('./wgsl/', 'render/').replace('.wgsl', ''), source);
registerWgsl('render/frame', createFrameStruct().wgsl);
registerWgsl('render/trace_frame', createTraceStruct().wgsl);

export const renderWgsl = (name: string): string => wgsl(`render/${name}`);
