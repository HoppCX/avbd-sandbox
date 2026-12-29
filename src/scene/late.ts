// Large scenes come in files of their own, so that whoever opens another one does not wait for them.

import type { SceneDef } from './types.ts';

/** The part of a scene that is fetched once somebody asks for it. Before that `build` throws. */
export function late(load: () => Promise<{ build: SceneDef['build'] }>): Required<Pick<SceneDef, 'build' | 'late'>> {
  let build: SceneDef['build'] | null = null, coming: Promise<void> | null = null;
  return {
    build: (options) => {
      if (!build) throw new Error('This scene has not been fetched.');
      return build(options);
    },
    late: {
      here: () => build !== null,
      fetch: () => (coming ??= load().then((m) => void ({ build } = m), (e: unknown) => {
        // A line that was down may be up again.
        coming = null;
        throw e;
      })),
    },
  };
}

/** The scene can be built. */
export const isHere = (def: SceneDef): boolean => def.late?.here() ?? true;

/** Everything there is, for those who go through all scenes. */
export const fetchAll = async (defs: readonly SceneDef[]): Promise<void> => void (await Promise.all(defs.map((d) => d.late?.fetch())));
