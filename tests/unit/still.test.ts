import { expect, test } from 'vitest';
import { FIRST_SCENE, findDef } from '../../src/app/catalog.ts';
import { renderStills } from '../../tools/build/still.ts';

test('the build writes the interface for small and large windows into the page', async () => {
  const stills = await renderStills(process.cwd());
  expect(Object.keys(stills)).toEqual(['small', 'wide']);
  for (const still of Object.values(stills)) {
    expect(still).toContain(findDef(FIRST_SCENE)!.title);
    expect(still).toContain('aria-label="Pause"');
    // Nothing that would need a script, or name an element twice.
    expect(still).not.toMatch(/<script|undefined|\[object|onclick/);
    const ids = [...still.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  }
}, 60_000);
