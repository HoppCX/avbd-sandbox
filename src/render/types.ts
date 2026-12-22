import type { Vec3 } from '../scene/types.ts';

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
  /** 0.5 .. 2 times CSS resolution, on top of devicePixelRatio handling by the app. */
  renderScale: number;
  exposure: number;
  overlayContacts: boolean;
  overlayBvh: boolean;
  overlayJoints: boolean;
}

export const DEFAULT_VIEW: Readonly<ViewSettings> = {
  theme: 'day', lighting: 'raster', colorMode: 'material', shadows: true, ambientOcclusion: true, bloom: true, antialias: true,
  renderScale: 1, exposure: 1, overlayContacts: false, overlayBvh: false, overlayJoints: false,
};

export interface CameraState {
  eye: Vec3;
  target: Vec3;
  up: Vec3;
  /** Vertical field of view, radians. */
  fov: number;
}

/** Things the app wants drawn on top of the scene: tool feedback, link previews, blast radius. */
export interface GizmoLine { a: Vec3; b: Vec3; color: Vec3; width: number }
export interface GizmoSphere { center: Vec3; radius: number; color: Vec3; alpha: number }

export interface FrameInput {
  camera: CameraState;
  /** 0..1 between posesPrev and posesCurr. */
  alpha: number;
  /** Seconds, for animated highlights only. */
  time: number;
  /** Nothing in the picture has changed since the previous frame. Traced lighting then finishes it sooner. */
  still?: boolean;
  view: ViewSettings;
  /** Outlined body, or -1. */
  highlight: number;
  lines: readonly GizmoLine[];
  spheres: readonly GizmoSphere[];
}
