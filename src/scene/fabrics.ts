// What cloth is made of, in the units of a textile laboratory. SceneBuilder.cloth({ fabric }) works out from it what a vertex weighs and what a thread or a
// cell of the grid stands for, so the same fabric drapes in the same folds on any grid.
import type { MaterialDesc, SpringMode } from './types.ts';

export interface Fabric {
  /** kg/m^2. */
  density: number;
  /** Metres. */
  thickness: number;
  /**
   * 'rod': threads that keep their length, which costs no more than springs and holds far better (docs/NUMERICS.md, "Cloth"). 'spring': threads that stretch.
   */
  threads: SpringMode;
  /** N/m: tension per metre of width over strain. With threads that keep their length it only says how hard contacts push from the start. */
  stretch: number;
  /** N/m: shear force per metre over the angle by which warp and weft turn against each other. */
  shear: number;
  /** N m, flexural rigidity. (rigidity / weight per area)^(1/3) is the length on which it bends under its own weight. */
  rigidity: number;
  /** s, the friction between threads that are turned (`shear`) or bent (`rigidity`): times the stiffness it acts against the rate. */
  damping: number;
  friction: number;
  /** N/m: tension per metre of width at which it rips. */
  tear: number;
  look: Required<Pick<MaterialDesc, 'roughness' | 'sheer'>>;
}

export const FABRICS = {
  silk: { density: 0.06, thickness: 0.0003, threads: 'rod', stretch: 4000, shear: 20, rigidity: 2e-6, damping: 0.02, friction: 0.25, tear: 500, look: { roughness: 0.35, sheer: 0.35 } },
  linen: { density: 0.19, thickness: 0.0006, threads: 'rod', stretch: 8000, shear: 50, rigidity: 2e-5, damping: 0.03, friction: 0.45, tear: 1200, look: { roughness: 0.85, sheer: 0.15 } },
  wool: { density: 0.45, thickness: 0.0025, threads: 'rod', stretch: 6000, shear: 40, rigidity: 5e-5, damping: 0.05, friction: 0.6, tear: 1500, look: { roughness: 0.95, sheer: 0 } },
  canvas: { density: 0.5, thickness: 0.001, threads: 'rod', stretch: 20_000, shear: 400, rigidity: 1e-3, damping: 0.04, friction: 0.5, tear: 6000, look: { roughness: 0.9, sheer: 0 } },
  leather: { density: 1, thickness: 0.0015, threads: 'rod', stretch: 20_000, shear: 1000, rigidity: 1.5e-2, damping: 0.08, friction: 0.6, tear: 12_000, look: { roughness: 0.5, sheer: 0 } },
  rubber: { density: 1.2, thickness: 0.001, threads: 'spring', stretch: 6000, shear: 2000, rigidity: 5e-4, damping: 0.01, friction: 0.8, tear: 20_000, look: { roughness: 0.6, sheer: 0 } },
} as const satisfies Record<string, Fabric>;

export type FabricName = keyof typeof FABRICS;
