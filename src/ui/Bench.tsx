// The page behind #bench: the scenes run in the background while their rows appear in a table.
import './styles/bench.css';
import type { JSX } from 'preact';
import { useSignal } from '@preact/signals';
import { PHASE_NAMES, benchText, totalOf, type BenchReport, type BenchRow } from '../app/bench.ts';
import { useUi } from './context.ts';
import { formatCount, formatMs } from './format.ts';

export function Bench({ report }: { report: BenchReport }): JSX.Element {
  const { state } = useUi();
  const copied = useSignal(false);
  const { rows, running, progress, doubt } = report;
  const timed = rows.some((r) => 'phases' in r && r.phases);
  const copy = () => void navigator.clipboard.writeText(benchText(report)).then(() => { copied.value = true; },
    () => void (state.notice.value = { text: 'The browser did not let the page copy. Select the table and copy it by hand.', tone: 'warning' }));
  return (
    <main class="bench slip">
      <header class="bench-head">
        <h1>Benchmark</h1>
        <p>{report.gpu}, {report.browser}, {report.canvas} pixels</p>
        <a href="./">Back to the laboratory</a>
      </header>
      <div class="bench-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col" rowSpan={2}>Scene</th><th scope="col" rowSpan={2}>Bodies</th><th scope="col" rowSpan={2}>Contacts</th>
              <th scope="colgroup" colSpan={PHASE_NAMES.length + 1}>On the GPU, by phase</th>
              <th scope="colgroup" colSpan={2}>Tick in all</th>
              <th scope="col" rowSpan={2}>Picture</th><th scope="col" rowSpan={2}>Frames per second</th>
            </tr>
            <tr>
              {PHASE_NAMES.map(([phase, name]) => <th key={phase} scope="col">{name}</th>)}<th scope="col">Sum</th>
              <th scope="col">Direct</th><th scope="col">Indirect</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => 'skipped' in r
              ? <tr key={i}><th scope="row">{r.title}</th><td class="bench-skipped" colSpan={PHASE_NAMES.length + 7}>{r.skipped}</td></tr>
              : <Row key={i} row={r} />)}
            {running && <tr class="bench-running"><th scope="row">{running}</th><td colSpan={PHASE_NAMES.length + 7}>measuring</td></tr>}
          </tbody>
        </table>
      </div>
      <div class="bench-progress" role="progressbar" aria-label="Scenes measured" aria-valuenow={Math.round(100 * progress)} style={{ '--at': progress }} />
      <footer class="bench-foot">
        <p>
          Milliseconds, for ticks of 1/60 s. <i>Direct</i> and <i>Indirect</i> are what a tick costs in all, browser and driver included, with small dispatches sent at
          their largest possible size (32 workgroups) or all sized by the GPU. Frames per second are what the machine could show if no display held it back.
          {!timed && rows.length > 0 && ' This browser does not time work on the GPU, so the phases are missing.'}
          {doubt && <b> {doubt}</b>}
        </p>
        <button type="button" class="button" disabled={rows.length === 0} onClick={copy}>{copied.value ? 'Copied' : running ? 'Copy what is there' : 'Copy as text'}</button>
      </footer>
    </main>
  );
}

function Row({ row: r }: { row: BenchRow }): JSX.Element {
  const ms = (x: number | null | undefined) => (x === null || x === undefined ? '\u2013' : formatMs(x));
  /** The better of the two is set in bold, unless they are as good as equal. */
  const better = Math.abs(r.tick - r.tickIndirect) < 0.03 * r.tick ? 0 : r.tick < r.tickIndirect ? 1 : 2;
  return (
    <tr>
      <th scope="row">{r.title}</th><td>{formatCount(r.bodies)}</td><td>{formatCount(r.contacts)}</td>
      {PHASE_NAMES.map(([phase]) => <td key={phase}>{ms(r.phases?.[phase])}</td>)}<td>{ms(r.phases && totalOf(r.phases))}</td>
      <td class={better === 1 ? 'is-better' : ''} title={`${formatMs(r.record)} ms of it to record the tick in the page`}>{ms(r.tick)}</td><td class={better === 2 ? 'is-better' : ''}>{ms(r.tickIndirect)}</td>
      <td>{ms(r.picture)}</td><td>{Math.round(r.fps)}</td>
    </tr>
  );
}
