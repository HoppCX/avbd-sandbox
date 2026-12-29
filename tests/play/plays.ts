// Solutions of all exercises, and the tricks that must not work.
import type { Play } from './hand.ts';
import { ballPlays } from './plays/one-ball.ts';
import { blockPlays } from './plays/three-blocks.ts';

export const PLAYS: readonly Play[] = [...ballPlays, ...blockPlays];
