import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { findDef } from '../app/catalog.ts';
import { playOnPaper } from '../app/paper.ts';
import { useUi } from './context.ts';
import { Icon } from './icons.tsx';
import { calm } from './media.ts';
import { Thumbnail } from './PlateIndex.tsx';

const SHOWN = 'arch';
/** Seconds after which the centring has gone and the stones carry themselves. */
const SHOWN_TIME = 7;
const PLATES = ['chainmail', 'amphora', 'wall', 'siege', 'clothrain', 'walker', 'cards', 'table', 'avalanche'];

/** Shown instead of the laboratory when the browser cannot run it. Works without WebGPU, and says plainly what to do. */
export function Unsupported({ reason }: { reason: string }): JSX.Element {
  return (
    <main class="notice-page">
      <div class="page is-wide">
        <h1>AVBD Sandbox</h1>
        <OnPaper />
        <p class="figure-caption"><b>Fig. 0.</b> <i>A masonry arch, worked out by the processor and drawn in ink: as much as can be done without WebGPU.</i></p>
        <div class="columns">
          <div>
            <p class="lead">{reason}</p>
            <p>The sandbox moves thousands of bodies at once on your graphics card, through WebGPU, a recent web standard. A processor alone is far too slow for that.</p>
            <p>What does run in this browser: <a href="./how-it-works.html">How it works</a>, the method explained by ten small simulations in two dimensions, all of them yours to pull on.</p>
          </div>
          <div>
            <h2>Open this page in</h2>
            <ul>
              <li><b>Chrome or Edge</b> 113 or later on Windows, macOS and ChromeOS; Chrome 121 or later on Android 12 and up.</li>
              <li><b>Safari</b> 26 or later on macOS, iPhone and iPad.</li>
              <li><b>Firefox</b> 141 or later on Windows, and 147 or later on Macs with Apple silicon.</li>
              <li><b>Linux:</b> Chrome 144 or later with recent Intel graphics, and 147 or later with NVIDIA under Wayland; otherwise turn on <code>chrome://flags/#enable-unsafe-webgpu</code>.</li>
            </ul>
            <p>If your browser is on the list, check that hardware acceleration is switched on in its settings and that the graphics driver is up to date.</p>
          </div>
        </div>
        <h2>What is waiting there</h2>
        <ul class="gallery">
          {PLATES.map((id) => findDef(id)).map((def) => def && (
            <li key={def.id}>
              <Thumbnail id={def.id} label="" />
              <span class="plate-title"><i>{def.title}</i></span>
              <span class="plate-caption">{def.caption}</span>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

function OnPaper(): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { theme } = useUi().state.view.value;
  useEffect(() => {
    const def = findDef(SHOWN);
    if (def) return playOnPaper(canvas.current!, def, theme, SHOWN_TIME, calm.peek());
  }, [theme]);
  return <canvas ref={canvas} class="on-paper" role="img" aria-label="Ink drawing of a stone arch that stands when its centring sinks away" />;
}

/** Shown when a running laboratory stopped. */
export function Failed({ reason, onRestart }: { reason: string; onRestart(): void }): JSX.Element {
  return (
    <main class="notice-page">
      <div class="page">
        <h1>AVBD Sandbox</h1>
        <FallenCards />
        <p class="figure-caption"><b>Fig. 0.</b> <i>The experiment was interrupted.</i></p>
        <p class="lead" role="alert">{reason}</p>
        <p>This usually means that the graphics driver restarted or ran out of memory. Starting again normally helps; if it happens repeatedly, choose a smaller scene.</p>
        <p><button type="button" class="button" onClick={onRestart}><Icon name="reset" size={20} /> Start again</button></p>
      </div>
    </main>
  );
}

const FallenCards = (): JSX.Element => (
  <svg class="fallen" viewBox="0 0 420 130" role="img" aria-label="Line drawing of a collapsed card tower">
    <path class="ground" d="M0 118.5h420" />
    <path d="M96 118 118 60M140 118 118 60M118 60h48M166 60l-21 58M166 60l23 58" />
    <path d="m214 118 58-14M236 112.5l56 5.5M268 105l24-47M292 58l26 52M300 118l54-9M250 88l52-12M330 113l44 5" />
    <path class="faint" d="m142 59 20-46M162 13l25 34M196 40l48 20" />
  </svg>
);
