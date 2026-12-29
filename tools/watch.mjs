// Notes in what order a page starts: runs inside it, before anything else.

/** For page.addInitScript. Leaves `window.__start`. */
export function watch() {
  const log = { events: [], compiled: [], asked: [], submits: 0, shift: 0, at: {} };
  Object.assign(window, { __start: log });
  const note = (what) => log.events.push([Math.round(performance.now()), what]);
  for (const name of ['createComputePipelineAsync', 'createRenderPipelineAsync', 'createComputePipeline', 'createRenderPipeline']) {
    const original = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (descriptor) {
      const from = Math.round(performance.now());
      log.asked.push(descriptor.label ?? '');
      const made = original.call(this, descriptor);
      const done = () => log.compiled.push([from, Math.round(performance.now()), `${name.replace(/^create|Pipeline/g, '')} ${descriptor.label ?? ''}`]);
      if (made.then) made.then(done, done); else done();
      return made;
    };
  }
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (list) { if (log.submits++ === 0) note('first submit'); return submit.call(this, list); };
  const texture = GPUCanvasContext.prototype.getCurrentTexture;
  let drawn = false;
  new PerformanceObserver((list) => { for (const e of /** @type {any[]} */ (list.getEntries())) if (!e.hadRecentInput) { log.shift += e.value; note(`layout shift of ${e.value.toFixed(3)}`); } }).observe({ type: 'layout-shift', buffered: true });
  GPUCanvasContext.prototype.getCurrentTexture = function () { if (!drawn) { drawn = true; note('first canvas frame'); } return texture.call(this); };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) note(e.duration ? `${e.name} of ${Math.round(e.duration)} ms` : e.name); }).observe({ entryTypes: ['paint', 'longtask'] });
  const request = GPU.prototype.requestAdapter;
  let asked = false;
  GPU.prototype.requestAdapter = function (options) {
    if (!asked) note('graphics card asked for');
    asked = true;
    return request.call(this, options);
  };
  let handle;
  Object.defineProperty(window, '__avbd', { get: () => handle, set: (value) => { handle = value; note('script runs'); } });
  /** What to wait for, in the order it should happen.
   *  @type {[string, (app: any) => boolean][]} */
  let steps = [
    ['interface', () => document.querySelector('#ui')?.childElementCount > 0],
    ['drawing of the scene', () => document.querySelector('.sketch') !== null],
    ['first picture of the scene', (app) => app?.world && app.reveal > 0],
    ['the scene is all there', (app) => app?.reveal === Infinity && app.world],
    ['physics running', (app) => app?.world?.tick > 0],
    ['first measured tick', (app) => app?.world?.stats.tick > 0],
  ];
  const look = () => {
    const app = handle?.app;
    const reached = steps.filter(([, is]) => is(app));
    steps = steps.filter((s) => !reached.includes(s));
    for (const [name] of reached) {
      note(name);
      // Kernels for the first tick may slip in where the picture leaves a lane free.
      const early = app?.world?.opening?.filter((k) => k.compiled).length ?? 0;
      log.at[name] = { picture: log.compiled.length - early, time: performance.now(), asked: log.asked.length, compiled: log.compiled.length, solver: app?.world?.progress ?? 0 };
    }
  };
  // What the parser and the scripts put on the page shows at once, the rest does not take long to be noticed.
  new MutationObserver(look).observe(document, { childList: true, subtree: true });
  setInterval(look, 5);
}
