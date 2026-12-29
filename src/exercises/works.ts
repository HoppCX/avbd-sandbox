// Scenes and judges, by the ids of the exercises.
import type { ExerciseWork } from './types.ts';
import { oneBall } from './works/one-ball.ts';
import { threeBlocks } from './works/three-blocks.ts';

export const WORKS: Readonly<Record<string, ExerciseWork>> = {
  'ex-ball': oneBall,
  'ex-blocks': threeBlocks,
};
