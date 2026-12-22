// The Lab: figures of the paper with several solvers running the same scene side by side, on the CPU, in workers.
//
// LabWorld is a SimWorld, so the renderer and the main loop treat a figure like any other scene:
//
//     const world = await LabWorld.create(gpu.device, figure);       // rejects with a readable message if a figure is malformed
//     renderer.setWorld(world.render);
//     state.lab.value = world.lab.model;                             // sub-captions and plot
//
//     // main loop: advance simulated time no faster than the solvers can follow
//     const speed = Math.min(state.speed.value, world.maxSpeed);
//     while (accumulator >= dt) { world.step(); accumulator -= dt; } // never blocks; see LabWorld.step
//     // once per frame
//     if (world.lab.version !== seen) state.labVersion.value = seen = world.lab.version;
//     state.labAnchors.value = world.lab.anchors(camera, { width, height });    // CSS pixels
//
//     // on load, on resize, on "reset camera", and when a panel opens or closes; after the interface has been laid out
//     const panels = [...document.querySelectorAll(LAB_PANELS)].map((el) => el.getBoundingClientRect());
//     orbit.set(world.lab.frame({ width, height }, panels));                    // a CameraDesc
//
// Also: world.reset() starts the figure again without rebuilding it. world.linked decides whether the mouse pulls on the same body
// in every variant, and world.pulls has the lines to draw for it. world.unsupported lists what a figure cannot do, and calling it
// anyway throws; the toolbar goes by world.lab.model.tools, so select the 'grab' tool when a figure is loaded, and set state.lab
// to null when an ordinary scene is. world.lab.summary() is the sentence of numbers for the caption. world.failure is set if a
// solver worker died. tools/lab-demo/main.ts does all of this in one small file.
// labScene(figure) is the catalogue entry of a figure.
import type { SceneDef } from '../scene/types.ts';
import { buildFigure } from './merge.ts';
import type { FigureDef } from './types.ts';

export { LabWorld } from './world.ts';
export type { LabClientOptions } from './client.ts';
export type { LabController } from './controller.ts';
export { row } from './framing.ts';
export type { FigureDef, LabMethod, LabSolver, MetricDef, VariantDef, VariantLook, VariantScene } from './types.ts';

/** The panels a figure should stay clear of. */
export const LAB_PANELS = '.masthead, .instruments, .inspector, .transport';

/** A figure as an entry of the scene catalogue. Its scene is only a picture of the start: LabWorld is what runs it. */
export function labScene(figure: FigureDef): SceneDef {
  const { id, title, caption, hint } = figure;
  return { id, title, caption, figure: figure.figure, category: 'paper', ...(hint ? { hint } : {}), build: () => buildFigure(figure).scene };
}
