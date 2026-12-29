import type { Vec3 } from '../scene/types.ts';
import type { Split } from './split.ts';

export type ColorMode = 'material' | 'solver-color' | 'speed' | 'load' | 'error';
export type Lighting = 'raster' | 'traced';
export type ThemeName = 'day' | 'night';

export interface ViewSettings {
  theme: ThemeName;
  /** 'traced' resolves sun shadows and ambient occlusion by tracing rays through the physics BVH, as the paper does. */
  lighting: Lighting;
  colorMode: ColorMode;
  shadows: boolean;
  ambientOcclusion: boolean;
  bloom: boolean;
  antialias: boolean;
  /** Dust, chips and sparks where things strike each other. */
  particles: boolean;
  /** 0.5 .. 2 times CSS resolution, on top of devicePixelRatio handling by the app. */
  renderScale: number;
  exposure: number;
  overlayContacts: boolean;
  overlayBvh: boolean;
  overlayJoints: boolean;
}

export const DEFAULT_VIEW: Readonly<ViewSettings> = {
  theme: 'day', lighting: 'raster', colorMode: 'material', shadows: true, ambientOcclusion: true, bloom: true, antialias: true, particles: true,
  renderScale: 1, exposure: 1, overlayContacts: false, overlayBvh: false, overlayJoints: false,
};

export interface CameraState {
  eye: Vec3;
  target: Vec3;
  up: Vec3;
  /** Vertical field of view, radians. */
  fov: number;
}

/**
 * How much of the picture the graphics card has time for. src/app/governor.ts turns these down in steps too small to notice when frames would
 * otherwise come late. It never touches ViewSettings, which belong to the person.
 */
export interface Quality {
  /** Sides of the internal picture as a share of what `renderScale` asks for, 0.5 .. 1. */
  scale: number;
  /** Work spent on soft shadows: 1 is a full shadow map with all its samples, 0.5 a quarter of the texels and half the samples. */
  shadows: 1 | 0.5;
  /** Work spent on ambient occlusion: 1 looks in two directions per pixel, 0.5 in one. */
  occlusion: 1 | 0.5;
  /** Share of the particles that may be drawn, 0 .. 1. */
  particles: number;
}

export const FULL_QUALITY: Readonly<Quality> = { scale: 1, shadows: 1, occlusion: 1, particles: 1 };

/** Things the app wants drawn on top of the scene: tool feedback, link previews, blast radius. */
export interface GizmoLine {
  a: Vec3;
  b: Vec3;
  color: Vec3;
  /** Pixels. A line without length is a disc. */
  width: number;
  /** 1 if absent. */
  alpha?: number | undefined;
  /** Drawn in dashes with gaps as long, of this many widths. */
  dash?: number;
  /** The end is given in the frame of this body and moves with it as it is drawn. */
  bodyA?: number | undefined;
  bodyB?: number | undefined;
}
export interface GizmoSphere { center: Vec3; radius: number; color: Vec3; alpha: number }

export interface FrameInput {
  camera: CameraState;
  /** 0..1 between posesPrev and posesCurr. */
  alpha: number;
  /** The moment on show in ticks since the world began, for what the renderer moves by itself. */
  moment?: number;
  /** Seconds, for animated highlights only. */
  time: number;
  /** Nothing in the picture has changed since the previous frame. Traced lighting then finishes it sooner. */
  still?: boolean;
  /** Seconds since this world was first shown. Until REVEAL_SECONDS (reveal.ts) its scene is arriving; Infinity when it is all there. */
  reveal: number;
  view: ViewSettings;
  /** Where the first world ends and the second begins, if the renderer has been given two. */
  split?: Split | null;
  /** Everything at its best where absent. */
  quality?: Readonly<Quality>;
  /** Outlined body, or -1. */
  highlight: number;
  lines: readonly GizmoLine[];
  spheres: readonly GizmoSphere[];
  /** Triangle of a cut that is about to be made: every joint and spring it goes through gets a mark. */
  blade?: { a: Vec3; b: Vec3; c: Vec3; color: Vec3 } | null;
}
