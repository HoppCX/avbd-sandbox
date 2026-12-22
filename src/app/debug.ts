// `window.__avbd`: a small handle for the automated checks, and for the curious with a console open.
import type { App } from './app.ts';
import type { AppActions, AppState } from './state.ts';

export interface DebugHandle {
  state: AppState;
  actions: AppActions;
  app: App;
  /** WebGPU errors so far. Should stay empty. */
  errors: readonly string[];
  /** Runs this many ticks as fast as the GPU allows, whether playing or paused, then waits for it. */
  advance(ticks: number): Promise<void>;
  /** Resolves once a scene is up and nothing is loading. */
  ready(): Promise<void>;
}

declare global {
  interface Window { __avbd?: DebugHandle }
}

export function installDebugHandle(app: App): void {
  window.__avbd = {
    state: app.state, actions: app.actions, app, errors: app.errors,
    async advance(ticks) {
      // Pictures of the ticks in between would take most of the time.
      app.loop.stop();
      for (let i = 1; i <= ticks; i++) {
        app.tick();
        if (i % 4 === 0) await app.idle();
      }
      await app.idle();
      app.loop.start();
    },
    async ready() {
      while (!app.world || app.state.loading.value) await new Promise((r) => setTimeout(r, 30));
    },
  };
}
