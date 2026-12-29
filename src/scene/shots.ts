import type { SceneDesc } from './types.ts';

/** The bodies whose positions the camera or the judge of an exercise needs, without repeats. */
export const watchedBodies = (scene: SceneDesc): number[] => [
  ...new Set([...(scene.follow === undefined ? [] : [scene.follow]), ...(scene.shots ?? []).flatMap((s) => (s.follow === undefined ? [s.cue.body] : [s.cue.body, s.follow])), ...(scene.watch ?? [])]),
];
