// Registers the WGSL of the traced lighting, which is only fetched when somebody turns it on.

import { registerWgsl } from '../gpu/shader.ts';
import { createTraceStruct } from './trace-frame.ts';

const sources = import.meta.glob('./wgsl/trace_*.wgsl', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
for (const [path, source] of Object.entries(sources)) registerWgsl(path.replace('./wgsl/', 'render/').replace('.wgsl', ''), source);
registerWgsl('render/trace_frame', createTraceStruct().wgsl);
