// Solutions of all exercises, and the tricks that must not work.
import type { Play } from './hand.ts';
import { dominoPlays } from './plays/dominoes.ts';
import { glassPlays } from './plays/glass.ts';
import { ballPlays } from './plays/one-ball.ts';
import { roverPlays } from './plays/rover.ts';
import { slabPlays } from './plays/slab.ts';
import { threadPlays } from './plays/thread.ts';
import { blockPlays } from './plays/three-blocks.ts';

export const PLAYS: readonly Play[] = [...ballPlays, ...threadPlays, ...dominoPlays, ...blockPlays, ...slabPlays, ...roverPlays, ...glassPlays];
