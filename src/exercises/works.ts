// Scenes and judges, by the ids of the exercises.
import type { ExerciseWork } from './types.ts';
import { dominoes } from './works/dominoes.ts';
import { glass } from './works/glass.ts';
import { oneBall } from './works/one-ball.ts';
import { rover } from './works/rover.ts';
import { slab } from './works/slab.ts';
import { rightThread } from './works/thread.ts';
import { threeBlocks } from './works/three-blocks.ts';

export const WORKS: Readonly<Record<string, ExerciseWork>> = {
  'ex-ball': oneBall,
  'ex-thread': rightThread,
  'ex-dominoes': dominoes,
  'ex-blocks': threeBlocks,
  'ex-slab': slab,
  'ex-rover': rover,
  'ex-glass': glass,
};
