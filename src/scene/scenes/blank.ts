// Nothing but the ground: a sheet for people to build on. Time stands still at first, so that every piece stays where it was put.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef } from '../types.ts';
import { floor } from './common.ts';

export const blank: SceneDef = {
  id: 'blank',
  title: 'Blank plate',
  category: 'own',
  caption: 'An empty sheet to build on. Time stands still while you build, so every piece stays exactly where you put it. Press play to see whether it holds.',
  hint: 'Choose Spawn and set a piece: it snaps to what is under it. Drag for a whole row or a tower, link pieces with a hinge or a rope, or make one fixed in place.',
  still: true,
  build() {
    const b = new SceneBuilder();
    floor(b);
    b.camera({ target: [0, 0.9, 0], distance: 9, yaw: 0.55, pitch: 0.32 });
    return b.build();
  },
};
