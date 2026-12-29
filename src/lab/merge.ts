// Builds the variants of a figure and joins their scenes into one, so that a single renderer can draw them side by side.
import { groundHeight } from '../scene/ground.ts';
import type { MaterialDesc, SceneDesc, SolverParams, Vec3 } from '../scene/types.ts';
import * as v3 from '../math/vec.ts';
import { DEFAULT_PARAMS } from '../sim/defaults.ts';
import { fitCamera, NO_INSETS, sceneBounds, shift, type Box } from './framing.ts';
import type { FigureDef, VariantDef, VariantScene } from './types.ts';

/** Part of a merged array that belongs to one variant. */
export interface Range {
  start: number;
  count: number;
}

export interface BuiltVariant {
  def: VariantDef;
  /** In the variant's own coordinates and indices. */
  scene: SceneDesc;
  marks: Readonly<Record<string, readonly number[]>>;
  params: SolverParams;
  bodies: Range;
  joints: Range;
  springs: Range;
  /** What has to stay in view, in world coordinates. */
  bounds: Box;
}

export interface BuiltFigure {
  def: FigureDef;
  variants: readonly BuiltVariant[];
  /** All variants in world coordinates. */
  scene: SceneDesc;
  /** Height of the level ground, if there is one. */
  groundY: number | null;
}

/** Aspect ratio for the camera of the merged scene, until the real window is known. */
const TYPICAL_WINDOW = { width: 1600, height: 1000 };

export function rgbOf(hex: string): Vec3 {
  const digits = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!digits) throw new Error(`"${hex}" is not a colour of the form #rrggbb.`);
  return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16) / 255) as Vec3;
}

function buildVariant(figure: FigureDef, def: VariantDef): { built: VariantScene; params: SolverParams } {
  const build = def.build ?? figure.build;
  if (!build) throw new Error(`${figure.id}: neither the figure nor the variant "${def.label}" builds a scene.`);
  const built = build({ color: rgbOf(def.color) });
  const method = def.method === 'vbd' ? 'vbd' : 'avbd';
  return { built, params: { ...DEFAULT_PARAMS, ...built.scene.params, ...figure.params, ...def.params, method } };
}

const marksOf = (marks: VariantScene['marks'] = {}): Record<string, readonly number[]> =>
  Object.fromEntries(Object.entries(marks).map(([name, m]) => [name, typeof m === 'number' ? [m] : m]));

export function buildFigure(def: FigureDef): BuiltFigure {
  const scene: SceneDesc = {
    bodies: [], colliders: [], visuals: [], materials: [], joints: [], springs: [], tets: [], surfaces: [],
    camera: { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 }, params: {}, spawnHeadroom: 0,
  };
  const variants = def.variants.map((v): BuiltVariant => {
    const { built, params } = buildVariant(def, v);
    const bodies = { start: scene.bodies.length, count: built.scene.bodies.length };
    const joints = { start: scene.joints.length, count: built.scene.joints.length };
    const springs = { start: scene.springs.length, count: built.scene.springs.length };
    append(scene, built.scene, v.offset);
    return { def: v, scene: built.scene, marks: marksOf(built.marks), params, bodies, joints, springs, bounds: shift(v.bounds ?? def.bounds ?? sceneBounds(built.scene), v.offset) };
  });
  // The variants are shown at the same moment, tick by tick.
  if (variants.some((v) => v.params.dt !== variants[0]!.params.dt)) throw new Error(`${def.id}: all variants need the same dt. Give them different substeps instead.`);
  scene.camera = fitCamera(variants.map((v) => v.bounds), def.camera, TYPICAL_WINDOW, NO_INSETS);
  return { def, variants, scene, groundY: groundHeight(scene) };
}

/** Adds `from` to `to`, moved by `offset` and with every index shifted past what is already there. */
function append(to: SceneDesc, from: SceneDesc, offset: Vec3): void {
  const body = to.bodies.length, spring = to.springs.length;
  const materialAt = shareMaterials(to.materials, from.materials);
  // Families separate colliders within one scene. Zero stays zero: it means "none".
  const family = to.colliders.reduce((most, c) => Math.max(most, c.family), 0);
  for (const b of from.bodies) to.bodies.push({ ...b, pos: v3.add(b.pos, offset) });
  for (const c of from.colliders) to.colliders.push({ ...c, body: c.body + body, family: c.family > 0 ? c.family + family : 0 });
  for (const v of from.visuals) to.visuals.push({ ...v, body: v.body + body, material: materialAt(v.material) });
  for (const j of from.joints) to.joints.push({ ...j, bodyA: j.bodyA + body, bodyB: j.bodyB + body });
  for (const s of from.springs) to.springs.push({ ...s, bodyA: s.bodyA + body, bodyB: s.bodyB + body, material: materialAt(s.material) });
  for (const t of from.tets) to.tets.push({ ...t, bodies: t.bodies.map((b) => b + body) as typeof t.bodies });
  if (from.bends) {
    to.bends ??= [];
    for (const b of from.bends) {
      to.bends.push({ ...b, bodies: b.bodies.map((i) => i + body) as typeof b.bodies, springs: b.springs.map((k) => (k === 0xffffffff ? k : k + spring)) as typeof b.springs });
    }
  }
  for (const s of from.surfaces) {
    to.surfaces.push({
      ...s,
      material: materialAt(s.material),
      ...(s.solid && { solid: { ...s.solid, family: s.solid.family > 0 ? s.solid.family + family : 0 } }),
      triangles: s.triangles.map((b) => b + body),
      ...(s.tearSprings ? { tearSprings: s.tearSprings.map((k) => (k === 0xffffffff ? k : k + spring)) } : {}),
    });
  }
}

/** Variants differ in one or two materials at most; the others are stored once. Returns the new index of an old one. */
function shareMaterials(to: MaterialDesc[], from: readonly MaterialDesc[]): (index: number) => number {
  const key = (m: MaterialDesc): string => [...m.color, m.roughness, m.metalness, m.emissive, m.pattern, m.sheer].join();
  const known = new Map(to.map((m, i) => [key(m), i]));
  const map = from.map((m) => known.get(key(m)) ?? to.push(m) - 1);
  // A hidden spring may carry any material index, also in a scene without materials.
  return (index) => map[index] ?? 0;
}
