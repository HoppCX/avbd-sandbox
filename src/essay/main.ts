// The page "How it works". The text is plain HTML and can be read without this script; the script brings the figures to life.
import { apart } from './figures/apart.ts';
import { colors } from './figures/colors.ts';
import { holding } from './figures/hold.ts';
import { landscape } from './figures/landscape.ts';
import { memory } from './figures/memory.ts';
import { opening } from './figures/opening.ts';
import { relay } from './figures/relay.ts';
import { slope } from './figures/slope.ts';
import { springs } from './figures/springs.ts';
import { repaintAll, stage, type Figure, type Stage } from './stage.ts';

/** By the id of the <figure> in how-it-works.html. */
const FIGURES: Readonly<Record<string, (s: Stage) => Figure>> = {
  'fig-opening': opening,
  'fig-landscape': landscape,
  'fig-relay': relay,
  'fig-springs': (s) => springs(s, false),
  'fig-hold': holding,
  'fig-growing': (s) => springs(s, true),
  'fig-memory': memory,
  'fig-colors': colors,
  'fig-slope': slope,
  'fig-apart': apart,
};

const root = document.documentElement;
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const themeButton = document.querySelector<HTMLButtonElement>('#theme')!;

function setTheme(night: boolean): void {
  root.dataset.theme = night ? 'night' : 'day';
  themeButton.textContent = night ? 'Day' : 'Night';
  themeButton.setAttribute('aria-label', night ? 'Read by day' : 'Read by night');
  document.querySelector('meta[name="theme-color"]')!.setAttribute('content', night ? '#10172a' : '#f4f1ea');
  repaintAll();
}
setTheme(dark.matches);
dark.addEventListener('change', () => setTheme(dark.matches));
themeButton.addEventListener('click', () => setTheme(root.dataset.theme !== 'night'));

// The first figure at once, the others when the reader comes near them.
const near = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) if (isIntersecting) start(target as HTMLElement);
}, { rootMargin: '900px' });

function start(figure: HTMLElement): void {
  near.unobserve(figure);
  stage(figure, FIGURES[figure.id]!);
}

for (const figure of document.querySelectorAll<HTMLElement>('figure[id]')) near.observe(figure);
// Letters on a canvas do not change by themselves when their font arrives.
document.fonts.addEventListener('loadingdone', repaintAll);

// Before the reader is sent to the sandbox: can it run here? Asked only now, because the question may wake the graphics card.
new IntersectionObserver((entries, self) => {
  if (!entries.some((e) => e.isIntersecting)) return;
  self.disconnect();
  void (async () => {
    const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
    document.querySelector<HTMLElement>('#no-webgpu')!.hidden = !!adapter;
  })();
}, { rootMargin: '900px' }).observe(document.querySelector('#results')!);
