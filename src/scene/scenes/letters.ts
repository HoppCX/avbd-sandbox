// A word in brick letters, shot at from behind.

import { SceneBuilder } from '../builder.ts';
import type { SceneDef, SceneOption, SceneRuntime, Vec3 } from '../types.ts';
import { createRng } from '../../math/rng.ts';
import { LAST_WORD, measure, numberToWord, slice, wordToNumber } from '../glyphs.ts';
import { PIGMENT, floor, onAction, read } from './common.ts';
import { BRICK, clay, fire, lay, type Brick } from './masonry.ts';

const WORD: SceneOption = { id: 'word', label: 'Word', min: 0, max: LAST_WORD, step: 1, value: wordToNumber('AVBD'), kind: 'word' };
const STRENGTH: SceneOption = { id: 'strength', label: 'Mortar (kN)', min: 2, max: 100, step: 1, value: 45 };

const COURSES = 17;
const DEPTH = 0.36;
/** How far behind the letters the balls come out of nowhere, already in flight, and how long they take. */
const RANGE = 9;
const FLIGHT = 0.3;

export const letters: SceneDef = {
  id: 'letters',
  title: 'A word in bricks',
  category: 'showpieces',
  caption: 'Hard joints hold the bricks together until a force breaks them. Three balls come through from behind.',
  hint: 'Drag a letter to pieces, or press Space for another ball. Write a word of your own and send the link to somebody.',
  keys: [' '],
  options: [WORD, STRENGTH],
  build(options) {
    const text = numberToWord(read(options, WORD));
    const word = text.trim() === '' ? numberToWord(WORD.value) : text;
    const b = new SceneBuilder();
    const rng = createRng(17);
    floor(b);

    const tall = COURSES * BRICK.course;
    const wide = measure(word) * tall;
    const courses = Array.from({ length: COURSES }, (_, c) =>
      slice(word, (c + 0.5) / COURSES).map(([from, to]) => [from * tall - wide / 2, to * tall - wide / 2] as const));
    const bricks = lay(b, { courses, depth: DEPTH, strength: read(options, STRENGTH) * 1000, rng, tone: clay(b, [0.74, 0.31, 0.2]) });

    /** The middle of the brick nearest to a point given as shares of the width and the height. */
    const target = (across: number, up: number): Vec3 => {
      const x = (across - 0.5) * wide, course = up * COURSES;
      const off = (k: Brick): number => Math.hypot((k.from + k.to) / 2 - x, (k.course - course) * BRICK.course);
      const nearest = bricks.reduce((best, k) => (off(k) < off(best) ? k : best));
      return [(nearest.from + nearest.to) / 2, (nearest.course + 0.5) * BRICK.course, 0];
    };
    const stone = { color: [...PIGMENT.slate] as Vec3, roughness: 0.5, pattern: 5 as const };
    const shoot = (rt: SceneRuntime, across: number, up: number, radius: number, density: number): void => {
      const to = target(across, up);
      fire(rt, { radius, density, from: [to[0] * 0.8, Math.max(radius, to[1] * 0.5), -RANGE], to, seconds: FLIGHT, material: stone });
    };
    const balls = b.memory({ more: 0 });
    const another = onAction((rt) => {
      const more = ++balls.more;
      shoot(rt, (0.37 + more * 0.618) % 1, 0.25 + ((more * 0.414) % 0.5), 0.42, 3000);
    });
    b.script((rt) => {
      if (rt.tick === 40) shoot(rt, 0.6, 0.55, 0.4, 2600);
      if (rt.tick === 130) shoot(rt, 0.12, 0.3, 0.45, 2600);
      if (rt.tick === 250) shoot(rt, 0.88, 0.2, 0.75, 4000);
      another(rt);
    });

    b.params({ iterations: 12 });
    b.headroom(512);
    // The near end of a long word must not leave the picture. The eye stays below the top of the letters, so that they rise above the horizon.
    const yaw = 0.42;
    const distance = Math.max(8.5, 1.4 + (wide / 2) * (Math.cos(yaw) / 0.5 + Math.sin(yaw)));
    b.camera({ target: [0, tall * 0.42, 0], distance, yaw, pitch: 1.4 / distance });
    return b.build();
  },
};
