import { App } from './app/app.ts';
import { installDebugHandle } from './app/debug.ts';
import { createState } from './app/state.ts';
import { mountUi } from './ui/App.tsx';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const root = document.querySelector<HTMLElement>('#ui')!;

const state = createState(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
if (window.innerWidth >= 1000) state.ui.inspector.value = 'solver';
const app = new App(canvas, state);
mountUi(root, state, app.actions);
installDebugHandle(app);
void app.start();
