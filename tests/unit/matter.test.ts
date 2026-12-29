import { describe, expect, it } from 'vitest';
import { SceneBuilder } from '../../src/scene/builder.ts';
import { defaultOptions, findScene } from '../../src/scene/catalog.ts';
import { matterOf, mattersOf, type Matter } from '../../src/sim/matter.ts';

const found = (id: string): Set<Matter> => {
  const def = findScene(id)!;
  const least = Object.fromEntries((def.options ?? []).map((o) => [o.id, o.min]));
  return new Set(mattersOf(def.build({ ...defaultOptions(def), ...least })).map((m) => m.matter));
};

describe('what bodies are made of', () => {
  it('follows from the look and the density that scenes give', () => {
    const expected: Record<string, Matter[]> = {
      wall: ['brick', 'stone', 'floor'], jenga: ['wood', 'floor'], cards: ['card', 'floor'], chainmail: ['metal', 'wood', 'floor'],
      curtain: ['cloth', 'metal', 'rubber', 'floor'], jelly: ['jelly', 'wood', 'floor'], drum: ['rubber', 'floor'],
    };
    for (const [id, matters] of Object.entries(expected)) expect([...found(id)], id).toEqual(expect.arrayContaining(matters));
    expect(found('wall').has('rubber')).toBe(false);
  });
  it('knows the thrown ball and the boxes of the spawn tool', () => {
    expect(matterOf({ color: [1, 0, 0], roughness: 0.3, pattern: 5 }, 3000)).toBe('stone');
    expect(matterOf({ color: [1, 1, 1], metalness: 0.9 }, 7800)).toBe('metal');
    expect(matterOf({ color: [1, 1, 1], pattern: 1 }, 600)).toBe('wood');
  });
  it('weighs cylinders and hulls like everything else', () => {
    const b = new SceneBuilder(), plain = b.material({ color: [0.5, 0.5, 0.5] });
    for (const density of [600, 2400]) {
      b.cylinder(0.2, 0.05, { at: [0, 0, 0], density, material: plain });
      b.hull([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], { at: [0, 0, 0], density, material: plain });
    }
    expect(mattersOf(b.build()).map((m) => m.matter)).toEqual(['wood', 'wood', 'stone', 'stone']);
  });
});
