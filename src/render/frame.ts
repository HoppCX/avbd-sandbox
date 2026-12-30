// The per-frame uniform block shared by every shader in src/render.

import { hexToLinear, type Rgb } from './color.ts';
import { CASCADES, type CameraFrame, type Cascade } from './math.ts';
import { arrivalAt, remainder, type Extent } from './reveal.ts';
import type { Part } from './split.ts';
import { THEMES, voidRadiance } from './theme.ts';
import { FULL_QUALITY, type ColorMode, type FrameInput } from './types.ts';
import { UniformStruct } from './uniforms.ts';

/** Views that the culling pass serves: camera, shadow cascades, and the hovered body for the outline. */
export const VIEW_CAMERA = 0;
export const VIEW_CASCADE0 = 1;
export const VIEW_HIGHLIGHT = 1 + CASCADES;
export const VIEWS = 2 + CASCADES;

const COLOR_MODES: Record<ColorMode, number> = { material: 0, 'solver-color': 1, speed: 2, load: 3, error: 4 };

export const FF = { SHADOWS: 1, AO: 2, GROUND: 4, OUTLINE: 8, BLOOM: 16, BOUNCE: 32 } as const;

export function createFrameStruct() {
  return new UniformStruct('Frame', {
    /** Indexed by VIEW_*. */
    views: ['mat4x4f', VIEWS],
    /** Direction towards the viewer for parallel views (w = 0), eye position for perspective ones (w = 1). */
    viewers: ['vec4f', VIEWS],
    /** Camera of the picture that is still in the scene texture. */
    lastView: 'mat4x4f',
    /** Texel size, half width, depth range, far split. */
    cascades: ['vec4f', CASCADES],
    planes: ['vec4f', 5],
    eye: 'vec4f', // w = near
    /** right * tanX, up * tanY, forward: eye + (forward + ndc.x right + ndc.y up) * viewDepth is the world point. */
    right: 'vec4f', // w = pixels per metre at one metre
    up: 'vec4f',
    forward: 'vec4f', // w = focus distance
    focusPoint: 'vec4f', // w = metres from there that the grid reaches
    /** Arrival of the scene, see reveal.ts. */
    wave: 'vec4f',
    clock: 'vec4f',
    /** Internal resolution and its inverse, then the canvas'. */
    viewport: 'vec4f',
    canvas: 'vec4f',
    /** First column and end of the part of the picture that is worked on, then of the part that is shown. See split.ts. */
    region: 'vec4f',
    /** Where in the pixel the depth sample sits that the screen-space passes read (0.5 = centre). */
    depthSample: 'vec4f',
    sun: 'vec4f', // w = tan of the angular radius
    sunColor: 'vec4f',
    sky: 'vec4f',
    side: 'vec4f', // w = lamp opposite the key, in multiples of sky
    bounce: 'vec4f',
    voidLow: 'vec4f',
    voidHigh: 'vec4f',
    ground: 'vec4f', // w = height
    heart: 'vec4f', // w = strip light behind the scene, in multiples of sky
    pool: 'vec4f', // inner, outer radius; haze start, haze end
    ink: 'vec4f', // w = grid strength
    /** Where the ramp for load or error begins, and 1 / its length. See scale.ts. */
    span: 'vec4f',
    accent: 'vec4f', // w = share of the previous scene's picture that is still to be seen
    /** Samples per pixel: blocker search and filter of the shadows, directions of the occlusion; w = gloss of the ground. See Quality. */
    effort: 'vec4f',
    alpha: 'f32',
    time: 'f32',
    exposure: 'f32',
    aoRadius: 'f32',
    bloom: 'f32',
    shadowRes: 'f32',
    flags: 'u32',
    colorMode: 'u32',
    visualCount: 'u32',
    springCount: 'u32',
    /** Places for chips after the springs, see particles.ts. */
    chipCount: 'u32',
    highlight: 'u32',
    /** BVH overlay: leaf count and first level drawn. */
    bvhLeaves: 'u32',
  });
}
export type FrameStruct = ReturnType<typeof createFrameStruct>;

export interface FrameState {
  camera: CameraFrame;
  cascades: readonly Cascade[];
  size: readonly [number, number];
  canvas: readonly [number, number];
  samples: 1 | 4;
  shadowRes: number;
  visualCount: number;
  springCount: number;
  chipCount: number;
  groundY: number | null;
  bvhLeaves: number;
  /** See ColorScale.update(). */
  span?: readonly [number, number];
  /** The picture of the previous scene is there to fade out. */
  held?: boolean;
  /** Which part of the picture shows this world; all of it when absent. */
  part?: Part;
  /** How far the scene reaches, for its arrival. */
  extent: Extent;
  /** Shadows come from rays this frame, so nothing needs to be drawn into the shadow maps. */
  traced?: boolean;
  /** Camera of the previous picture, if that shows the same scene in the same light: then neighbours can light each other. */
  before?: CameraFrame | null;
}

export function writeFrame(out: FrameStruct, input: FrameInput, s: FrameState): void {
  const { camera: cam, cascades } = s;
  const theme = THEMES[input.view.theme], light = theme.lighting, bg = voidRadiance(theme);
  const arrival = arrivalAt(input.reveal, s.extent, cam.focus);
  // The scene sets the size of the lit place, within what the camera can make sense of.
  const stage = Math.min(cam.focus, Math.max(0.25 * cam.focus, s.extent.radius)) * (0.3 + 0.7 * arrival.light);
  const [w, h] = s.size, [cw, ch] = s.canvas;
  for (const view of [VIEW_CAMERA, VIEW_HIGHLIGHT]) {
    out.set('views', cam.viewProj, view * 16);
    out.set('viewers', [...cam.eye, 1], view * 4);
  }
  out.set('lastView', (s.before ?? cam).viewProj);
  cascades.forEach((c, i) => {
    out.set('views', c.matrix, (VIEW_CASCADE0 + i) * 16);
    out.set('viewers', [...light.sun, 0], (VIEW_CASCADE0 + i) * 4);
    out.set('cascades', [c.texel, c.extent, c.depth, c.far], i * 4);
  });
  out.set('planes', cam.planes);
  out.set('eye', [...cam.eye, cam.near]);
  out.set('right', [...cam.right.map((x) => x * cam.tanX), h / (2 * cam.tanY)]);
  out.set('up', [...cam.up.map((x) => x * cam.tanY), 0]);
  out.set('forward', [...cam.forward, cam.focus]);
  out.set('focusPoint', [...input.camera.target, arrival.grid]);
  out.set('wave', arrival.wave);
  out.set('clock', arrival.clock);
  out.set('viewport', [w, h, 1 / w, 1 / h]);
  out.set('canvas', [cw, ch, 1 / cw, 1 / ch]);
  out.set('region', s.part ? [s.part.work, s.part.own].flatMap((p) => [p.x, p.x + p.width]) : [0, w, 0, w]);
  // Sample 0 of the standard 4x pattern. Assuming the pixel centre instead tilts every reconstructed point off its surface.
  out.set('depthSample', s.samples === 4 ? [0.375, 0.125] : [0.5, 0.5]);
  out.set('sun', [...light.sun, light.sunTan]);
  out.set('sunColor', [...light.sunColor.map((c) => c * arrival.light), 0]);
  // Data colours have to be told apart in the shade too, so the diagnostic modes get a brighter, greyer fill.
  const fill = (c: Rgb, w = 0): number[] => {
    if (input.view.colorMode === 'material') return [...c, w];
    const grey = Math.max(0.25, (c[0] + c[1] + c[2]) / 3);
    return [...c.map((k) => Math.max(k, 0.3 * k + 0.7 * grey)), 0];
  };
  out.set('sky', fill(light.sky));
  out.set('side', fill(light.side, light.counter));
  out.set('bounce', fill(light.bounce));
  out.set('voidLow', [...bg.low, 0]);
  out.set('voidHigh', [...bg.high, 0]);
  out.set('ground', [...light.ground, s.groundY ?? 0]);
  out.set('heart', [...light.heart, light.strip]);
  out.set('pool', [light.pool[0] * stage, light.pool[1] * stage, cam.focus * 2, Math.max(60, cam.focus * 14)]);
  out.set('ink', [...hexToLinear(theme.ink), light.grid]);
  out.set('span', [...(s.span ?? [0, 1]), 0, 0]);
  out.set('accent', [...hexToLinear(theme.accent), s.held ? remainder(input.reveal) : 0]);
  const { shadows, occlusion } = input.quality ?? FULL_QUALITY;
  out.set('effort', [20 * shadows, 16 * shadows, 2 * occlusion, occlusion === 1 ? light.gloss : 0]);
  // The occlusion radius follows the size of what is being looked at, so a card house and a tower both read as solid.
  const aoRadius = Math.min(2.5, Math.max(0.03, cam.focus * 0.07));
  out.set('alpha', [Math.min(1, Math.max(0, input.alpha)), input.time, input.view.exposure, aoRadius, light.bloom, s.shadowRes]);
  const flags = (input.view.shadows && !s.traced ? FF.SHADOWS : 0) | (input.view.ambientOcclusion ? FF.AO : 0) | (input.view.bloom ? FF.BLOOM : 0)
    | (s.before && input.view.ambientOcclusion ? FF.BOUNCE : 0)
    | (s.groundY !== null ? FF.GROUND : 0) | (input.highlight >= 0 ? FF.OUTLINE : 0);
  out.setU('flags', [flags, COLOR_MODES[input.view.colorMode], s.visualCount, s.springCount, s.chipCount, input.highlight >>> 0, s.bvhLeaves]);
}
