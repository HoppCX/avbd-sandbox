// The lines that lead a newcomer from one thing to the next.
import { describe, expect, it, vi } from 'vitest';
import { OFFERS } from '../../src/app/compare.ts';
import { CATALOG, findDef } from '../../src/app/catalog.ts';
import { createState, presentScene, type AppState } from '../../src/app/state.ts';
import { DEFAULT_PARAMS } from '../../src/sim/defaults.ts';
import { STEPS, suggest, type Step } from '../../src/ui/guide.ts';

const on = (id: string): AppState => {
  const state = createState();
  state.catalog.value = CATALOG;
  presentScene(state, findDef(id)!, {}, DEFAULT_PARAMS, DEFAULT_PARAMS);
  return state;
};
const after = (...done: Step[]): ReadonlySet<Step> => new Set(done);

describe('suggestions', () => {
  it('go from pulling to throwing to comparing to the next plate, and then stop', () => {
    const state = on('wall');
    expect(suggest(state, after())?.step).toBe('pull');
    expect(suggest(state, after('pull'))?.step).toBe('throw');
    expect(suggest(state, after('pull', 'throw'))?.step).toBe('compare');
    expect(suggest(state, after('pull', 'throw', 'compare'))?.step).toBe('leaf');
    expect(suggest(state, new Set(STEPS))).toBeNull();
  });
  it('hand over the ball, then say how to throw it', () => {
    const state = on('wall'), setTool = vi.fn();
    suggest(state, after('pull'))!.action!.run({ setTool } as never);
    expect(setTool).toHaveBeenCalledWith('throw');
    state.tool.value = 'throw';
    const line = suggest(state, after('pull'))!;
    expect(line.action).toBeUndefined();
    expect(line.text).toMatch(/^Click where/);
  });
  it('offer the comparison only where the older method shows its limits, and explain the divider while there is one', () => {
    expect(OFFERS['domino']).toBeUndefined();
    expect(suggest(on('domino'), after('pull', 'throw'))?.step).toBe('leaf');
    const state = on('wall');
    state.compare.value = { rival: { by: 'method' }, names: [{ method: 'AVBD', detail: '' }, { method: 'VBD', detail: '' }] };
    expect(suggest(state, after('pull', 'throw', 'compare'))?.step).toBe('divide');
    expect(suggest(state, after('pull', 'throw', 'compare', 'divide'))).toBeNull();
  });
  it('leave the figures of the Lab to their captions', () => {
    const state = on('lab-fig7');
    state.lab.value = { variants: [], plot: null };
    expect(suggest(state, after())).toBeNull();
  });
});
