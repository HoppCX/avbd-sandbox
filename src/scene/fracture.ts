// Makes bodies of the pieces of a fractured solid (src/math/voronoi.ts) and glues them together, so that it can break along its cracks.
import { placedHull } from '../math/hull.ts';
import { pieceHull, type Fracture } from '../math/voronoi.ts';
import type { Vec3 } from './types.ts';
import type { ShapeOptions, SceneBuilder } from './builder.ts';

export interface GlueOptions extends Omit<ShapeOptions, 'at' | 'mass' | 'material' | 'visible'> {
  /** What the material bears, Pa, at the middle of a crack. A crack gives way at this times its area, and under a torque of as much at `lever` times its reach. */
  strength: (at: Vec3) => number;
  lever?: number;
  /** Cracks smaller than this share of the average one are left open: they would hold nothing. */
  least?: number;
  /** Blocks from this one on are paint: they are seen, but the hull that collides leaves them out. */
  paint?: number;
  /** Tells the two sides of a waist apart, by the index of the block: a piece that has blocks on both collides as two hulls. */
  above?: (block: number) => boolean;
  /** Material of what was cut from a block, by the index of the block. */
  material: (block: number) => number;
}

export interface Glued { bodies: number[]; joints: number[] }

/**
 * Every piece collides as the convex hull of its parts, and looks like the parts themselves. Pieces that hold together ignore each other, which spares the
 * solver hundreds of contacts within a body at rest; from the step in which their weld breaks they collide.
 */
export function glue(b: SceneBuilder, { pieces, bonds }: Fracture, { strength, lever = 0.5, least = 0.2, paint = Infinity, above = () => false, material, ...options }: GlueOptions): Glued {
  const density = options.density ?? 1000;
  const bodies = pieces.map((piece) => {
    const sides = [false, true].map((side) => ({ ...piece, parts: piece.parts.filter(({ of }) => of < paint && above(of) === side) })).filter(({ parts }) => parts.length > 0);
    const id = b.compound(sides.map((side) => ({ ...placedHull(pieceHull(side)), visible: false })), { ...options, at: [0, 0, 0], mass: density * piece.volume });
    for (const { block, of } of piece.parts) {
      const part = placedSliver(block.faces.flat());
      if (part) b.visual(id, part.shape, { pos: part.pos, rot: part.rot, material: material(of) });
    }
    return id;
  });
  const enough = (least * bonds.reduce((sum, { area }) => sum + area, 0)) / bonds.length;
  const joints = bonds.filter(({ area }) => area > enough).map(({ a, b: other, area, centre, spread }) =>
    {
    const force = strength(centre) * area;
    return b.weld(bodies[a]!, bodies[other]!, centre, { breakForce: force, breakTorque: force * lever * spread });
  });
  return { bodies, joints };
}

/** Null for what is too thin to be seen. */
function placedSliver(points: Parameters<typeof placedHull>[0]): ReturnType<typeof placedHull> | null {
  try { return placedHull(points); } catch { return null; }
}
