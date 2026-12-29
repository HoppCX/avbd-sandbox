// What both solvers need to know about the triangles of solid surfaces, found once per scene.
import type { SceneDesc, SolidDesc } from './types.ts';

const NONE = 0xffffffff;

export interface SolidTriangles {
  count: number;
  /** Three bodies per triangle. */
  corners: Uint32Array;
  /** Per edge k, from corner k to the next one: the triangle on its other side, or NONE. */
  twins: Uint32Array;
  /** Three springs per triangle; it is gone when one of them breaks. NONE for none. */
  tears: Uint32Array;
  /** Where the corners lie on the flat sheet: two numbers each, metres. Zero where the surface does not touch itself. */
  rest: Float32Array;
  solids: SolidDesc[];
  /** Index into solids. */
  solidOf: Uint16Array;
  /** The surface has an inside, which its normals point away from. */
  closed: Uint8Array;
}

/** All triangles of solid surfaces, one surface after the other. */
export function solidTriangles(scene: Pick<SceneDesc, 'surfaces'>): SolidTriangles {
  const surfaces = scene.surfaces.filter((s) => s.solid);
  const count = surfaces.reduce((n, s) => n + s.triangles.length / 3, 0);
  const out: SolidTriangles = {
    count, corners: new Uint32Array(3 * count), twins: new Uint32Array(3 * count).fill(NONE), tears: new Uint32Array(3 * count).fill(NONE),
    rest: new Float32Array(6 * count), solids: [], solidOf: new Uint16Array(count), closed: new Uint8Array(count),
  };
  let at = 0;
  const edges = new Map<number, number>();
  for (const s of surfaces) {
    const n = s.triangles.length / 3, { uvs, size } = s;
    out.corners.set(s.triangles, 3 * at);
    if (s.tearSprings) out.tears.set(s.tearSprings, 3 * at);
    if (uvs && size) for (let i = 0; i < 6 * n; i++) out.rest[6 * at + i] = uvs[i]! * size[i & 1]!;
    out.solidOf.fill(out.solids.length, at, at + n);
    out.closed.fill(s.doubleSided ? 0 : 1, at, at + n);
    out.solids.push(s.solid!);
    for (let t = at; t < at + n; t++) {
      for (let k = 0; k < 3; k++) {
        const a = out.corners[3 * t + k]!, b = out.corners[3 * t + (k + 1) % 3]!;
        const key = Math.min(a, b) * 0x4000000 + Math.max(a, b), other = edges.get(key);
        if (other === undefined) edges.set(key, 3 * t + k);
        else {
          out.twins[3 * t + k] = Math.floor(other / 3);
          out.twins[other] = t;
        }
      }
    }
    at += n;
    edges.clear();
  }
  return out;
}

/** What the springs of cloth know about each other: two springs for each, or NONE. */
export interface ClothLinks {
  /**
   * Of a thread: the next ones in the same line, both ways. When a whole line has more to hold than it can, it parts in one place only.
   * Of a diagonal: its guards, the threads that meet at one of its ends, one along u and one along v. It ends with the first of them. Both diagonals of a cell
   * would otherwise hang on across a tear, which runs between them, and hold up what is below by nothing that can be seen. The threads at the other end
   * guard the other diagonal, so at the tip of a tear a cell keeps one of the two.
   */
  pairs: Uint32Array;
  /** 1 for threads, 2 for diagonals, 0 for springs that belong to no cloth. */
  kind: Uint8Array;
}

/** Found from the triangles alone, so that saved and torn worlds have it too. Null without cloth. */
export function clothLinks(scene: Pick<SceneDesc, 'surfaces' | 'springs'>): ClothLinks | null {
  const sheets = scene.surfaces.filter((s) => s.tearSprings && s.uvs);
  if (sheets.length === 0) return null;
  const pairs = new Uint32Array(2 * scene.springs.length).fill(NONE), kind = new Uint8Array(scene.springs.length);
  const key = (a: number, b: number): number => Math.min(a, b) * 0x4000000 + Math.max(a, b);
  /** By the diagonal that its two triangles share: the threads at the ends of it, those at its lower body first, and the two other corners. */
  const cells = new Map<number, { threads: [number, number, number, number]; others: [number, number] }>();
  /** The threads at a vertex, by twice its body and 1 for those along v. */
  const ends = new Map<number, number>();
  for (const { triangles, tearSprings, uvs } of sheets) {
    for (let t = 0; t < triangles.length; t += 3) {
      const differs = (k: number, axis: number): boolean => uvs![2 * (t + k) + axis] !== uvs![2 * (t + ((k + 1) % 3)) + axis];
      const long = [0, 1, 2].find((k) => differs(k, 0) && differs(k, 1));
      if (long === undefined) continue;
      const a = t + long, b = t + ((long + 1) % 3), c = t + ((long + 2) % 3);   // the diagonal leads from a to b
      const id = key(triangles[a]!, triangles[b]!), first = triangles[a]! < triangles[b]! ? 0 : 2;
      const cell = cells.get(id) ?? { threads: [NONE, NONE, NONE, NONE], others: [NONE, NONE] };
      const side = cell.others[0] === NONE ? 0 : 1;
      cell.others[side] = triangles[c]!;
      cell.threads[first + side] = tearSprings![c]!;
      cell.threads[2 - first + side] = tearSprings![b]!;
      cells.set(id, cell);
      for (const k of [b, c]) {
        const thread = tearSprings![k]!, along = differs(k - t, 1) ? 1 : 0;
        if (thread === NONE || kind[thread] === 1) continue;
        kind[thread] = 1;
        for (const body of [scene.springs[thread]!.bodyA, scene.springs[thread]!.bodyB]) {
          const end = 2 * body + along, other = ends.get(end);
          if (other === undefined) ends.set(end, thread);
          else for (const [p, q] of [[thread, other], [other, thread]] as const) pairs[pairs[2 * p] === NONE ? 2 * p : 2 * p + 1] = q;
        }
      }
    }
  }
  const across = new Map<number, number[]>();
  for (const { threads, others } of cells.values()) if (others[1] !== NONE) across.set(key(...others), threads);
  scene.springs.forEach((s, i) => {
    if (kind[i] === 1) return;
    const id = key(s.bodyA, s.bodyB), own = cells.get(id)?.threads.slice(2) ?? across.get(id)?.slice(0, 2);
    if (!own) return;
    kind[i] = 2;
    pairs.set(own, 2 * i);
  });
  return { pairs, kind };
}

/** How many threads on either side of an overloaded one are asked whether they have still more to hold. */
export const LINE = 12;

/**
 * Share of the stiffness of the threads in the unit of stiffness of a contact with a surface. With the masses alone a ball of 14 kg at 10 m/s goes through a
 * sheet of 0.6 kg before the contacts are stiff enough to pull at its threads. With all of it light things bounce too much. docs/NUMERICS.md.
 */
export const THREAD_SHARE = 0.3;

/** Vertices within this many thicknesses of a triangle on the flat sheet are its neighbourhood, which it does not touch. */
export const NEIGHBOURHOOD = 1.5;

/**
 * Of all the triangles around a corner that are not torn, the first one answers for contacts there. Walks around the corner both ways, from edge to edge,
 * through torn ones as well. The mirror of ownsCorner in wgsl/narrow-mesh.wgsl.
 */
export function ownsCorner(m: SolidTriangles, torn: Uint8Array, t: number, k: number): boolean {
  const body = m.corners[3 * t + k]!;
  for (const way of [0, 2]) {
    let from = t, edge = (k + way) % 3;
    for (let n = 0; n < MOST_AROUND; n++) {
      const next = m.twins[3 * from + edge]!;
      if (next === NONE || next === t) break;
      if (next < t && !torn[next]) return false;
      const c = m.corners[3 * next] === body ? 0 : m.corners[3 * next + 1] === body ? 1 : 2;
      // Two edges meet at the corner: number c leaves it, and the one before arrives. Go on by the one we did not come from.
      edge = m.twins[3 * next + c] === from ? (c + 2) % 3 : c;
      from = next;
    }
  }
  return true;
}
const MOST_AROUND = 12;
