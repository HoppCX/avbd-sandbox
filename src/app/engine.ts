// Solver and renderer, the larger half of the application. They come in a file of their own, so that a slow connection does not hold up what can be
// shown and used without them: the interface and the drawing of the scene.
export { compileQueue } from '../gpu/compile.ts';
export { GpuWorld } from '../gpu/world.ts';
export { Renderer } from '../render/index.ts';
