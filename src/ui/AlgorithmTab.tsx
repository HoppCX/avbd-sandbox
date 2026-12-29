import type { JSX } from 'preact';
import { ALGORITHM, ALGORITHM_GROUPS, type AlgorithmGroup } from './algorithm.tsx';
import { useUi } from './context.ts';
import { formatMs, formatValue, gpuTotals } from './format.ts';
import { Dt, KStart, O, Sub, Tex, V, W } from './math.tsx';

/** Algorithm 1, typeset as in the paper, with what each group of lines costs on this GPU in the margin. */
export function AlgorithmTab(): JSX.Element {
  const { state } = useUi();
  const { gpu } = state.stats.value;
  const params = state.params.value;
  const vbd = params.method === 'vbd';
  const cost = (g: AlgorithmGroup) => g.phases.reduce((sum, p) => sum + (gpu?.[p] ?? 0), 0);
  const longest = Math.max(1e-6, ...ALGORITHM_GROUPS.map(cost));
  const totals = gpuTotals(gpu);

  return (
    <div class="scroll">
      <h3 class="algorithm-title"><span><b>Algorithm 1</b> <i>AVBD simulation for one time-step</i></span>{gpu && <span class="algorithm-unit">ms</span>}</h3>
      <div class={`algorithm${vbd ? ' is-vbd' : ''}`}>
        {ALGORITHM.map((line) => (
          <div key={line.n} class={`line${line.isNew ? ' is-new' : ''}${line.avbdOnly ? ' is-avbd-only' : ''}`} style={{ gridRow: line.n, '--depth': line.depth }}>
            <span class="line-number">{line.n}:</span>
            <span class="line-body">{line.body}</span>
          </div>
        ))}
        {ALGORITHM_GROUPS.map((g) => {
          const ms = cost(g);
          return (
            <div key={g.from} class="cost" style={{ gridRow: `${g.from} / ${g.to + 1}`, '--share': ms / longest }} title={g.label}>
              <span class="visually-hidden">{g.label}: </span>
              {gpu && <><span class="cost-ms">{formatMs(ms)}</span><span class="cost-bar" /></>}
            </div>
          );
        })}
      </div>
      <div class="algorithm-foot">
        {totals
          ? <p><b>{formatMs(totals.solver)} ms</b> to solve one frame, <b>{formatMs(totals.total)} ms</b> with collision detection.</p>
          : <p>This browser does not expose GPU timestamps, so the margin stays empty.</p>}
        <p>
          Now running with{' '}
          <Tex><Sub><V>n</V><W>max</W></Sub><O>=</O><mn>{params.iterations}</mn></Tex>, <Tex><V>α</V><O>=</O><mn>{formatValue(params.alpha)}</mn></Tex>,{' '}
          <Tex><V>β</V><O>=</O><mn>{formatValue(params.beta)}</mn></Tex>, <Tex><V>γ</V><O>=</O><mn>{formatValue(params.gamma)}</mn></Tex>,{' '}
          <Tex><KStart /><O>=</O><mn>{formatValue(params.kStart)}</mn></Tex> and <Tex><Dt /><O>=</O><mn>{formatValue((params.dt * 1000) / params.substeps)}</mn></Tex> ms.
        </p>
        <p>{vbd ? 'The lines in grey do not run: plain VBD has no dual variables.' : <>Lines in <span class="accent">vermilion</span> are what AVBD adds to VBD.</>}</p>
      </div>
    </div>
  );
}
