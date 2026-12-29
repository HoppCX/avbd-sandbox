import { App } from './app/app.ts';
import { browserStore } from './app/hint.ts';
import { Progress } from './app/progress.ts';
import { installDebugHandle } from './app/debug.ts';
import { createState } from './app/state.ts';
import { fetchFormat } from './app/worlds.ts';
import { mountUi } from './ui/App.tsx';
import { fetchParts } from './ui/later.tsx';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const root = document.querySelector<HTMLElement>('#ui')!;

// The head of the page has looked at the clock before the first paint.
const progress = new Progress(browserStore());
const state = createState(document.documentElement.dataset.theme === 'night' ? 'night' : 'day', progress.results);
// Less motion includes the dust. It can be switched on under View.
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) state.view.value = { ...state.view.value, particles: false };
// Beside the scene, not on top of it.
if (window.innerWidth >= 1500) state.ui.inspector.value = 'solver';
const app = new App(canvas, state, progress);
installDebugHandle(app);
// Once there is a new version the files of the old one are gone, and with them what an open page has not fetched yet. The new page shows the same
// scene, by the address. If that does not help either, the failure takes its course.
window.addEventListener('vite:preloadError', (e) => {
  if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem('avbd.renewed')) < 60_000) return;
  e.preventDefault();
  sessionStorage.setItem('avbd.renewed', String(Date.now()));
  location.reload();
});
// First what the page shows, then who shows it.
const started = app.start();
mountUi(root, state, app.actions);
// What nobody has asked for yet comes when the scene is running.
void started.then(() => app.world?.ready).then(() => fetchParts().then(fetchFormat)).catch(() => {});
