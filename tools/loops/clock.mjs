// A clock for a whole page that only goes when it is told to, so that a slow computer can film what a fast one would show.

/**
 * For page.addInitScript. Takes over requestAnimationFrame, performance.now, setTimeout, setInterval and Date, and leaves `window.__clock`.
 * Animations by CSS and by element.animate follow as well, provided that the browser's own clock for them stands still (see stopAnimations).
 *
 * Not covered: workers, sound, videos, smooth scrolling and the time stamps of input events.
 */
export function holdTime() {
  /** Timers up to this many milliseconds go on in real time. Between two frames nobody can tell, and with them pages wait for the slow machine. */
  const UNSEEN = 16;
  /** Midday in the winter of 2026. The same for every film. */
  const EPOCH = Date.UTC(2026, 0, 15, 12);
  /** Milliseconds. Three times a third falls short of the whole by less than this. */
  const DUST = 1e-3;
  const real = { frame: window.requestAnimationFrame.bind(window), later: window.setTimeout.bind(window), forget: window.clearTimeout.bind(window) };
  let now = 0;
  /** The browser's own handles stay small. */
  let handles = 1e9;
  let frames = new Map();
  const timers = new Map();

  const plan = (every) => (run, delay = 0, ...args) => {
    const wait = Math.max(0, Number(delay) || 0);
    if (!every && wait <= UNSEEN) return real.later(run, wait, ...args);
    timers.set(++handles, { at: now + Math.max(1, wait), every: every ? Math.max(1, wait) : 0, call: () => run(...args) });
    return handles;
  };
  const cancel = (handle) => { if (!timers.delete(handle)) real.forget(handle); };
  const call = (run, ...args) => { try { run(...args); } catch (e) { reportError(e); } };

  Object.assign(window, {
    setTimeout: plan(false), setInterval: plan(true), clearTimeout: cancel, clearInterval: cancel,
    requestAnimationFrame: (run) => { frames.set(++handles, run); return handles; },
    cancelAnimationFrame: (handle) => void frames.delete(handle),
  });
  Performance.prototype.now = () => now;
  const RealDate = Date;
  RealDate.now = () => EPOCH + Math.floor(now + DUST);
  window.Date = new Proxy(RealDate, {
    construct: (target, args, self) => Reflect.construct(target, args.length > 0 ? args : [RealDate.now()], self),
    apply: () => new RealDate(RealDate.now()).toString(),
  });

  // Without a graphics card, pictures of the page have holes where a WebGPU canvas should be. An ordinary canvas on top of it, with the same
  // picture, does show. A WebGPU canvas can be read only in the task that has drawn it, and of all the ways to read it only toBlob works there.
  const drawn = new Set(), copies = new WeakMap();
  if ('GPUCanvasContext' in window) {
    const texture = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.getCurrentTexture = function () { drawn.add(this.canvas); return texture.call(this); };
  }
  const copy = async (canvas) => {
    if (!(canvas instanceof HTMLCanvasElement) || !canvas.isConnected) return;
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
    if (!blob) return;
    const picture = await createImageBitmap(blob);
    if (!copies.has(canvas)) copies.set(canvas, document.createElement('canvas'));
    const over = copies.get(canvas), { left, top, width, height } = canvas.getBoundingClientRect();
    if (over.previousSibling !== canvas) canvas.after(over);
    over.style.cssText = `position: fixed; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px; z-index: ${getComputedStyle(canvas).zIndex}; pointer-events: none`;
    over.width = picture.width; // empties it as well
    over.height = picture.height;
    over.getContext('2d').drawImage(picture, 0, 0);
    picture.close();
  };

  const turn = async (ms) => {
    const end = now + ms;
    // Those of the last beat are on show at their beginning. What begins in this one is not due before the next.
    for (const a of document.getAnimations()) if (a.playState === 'running') a.currentTime = Number(a.currentTime ?? 0) + ms * a.playbackRate;
    for (;;) {
      let next = null;
      for (const [handle, timer] of timers) if (timer.at <= end + DUST && (!next || timer.at < next[1].at)) next = [handle, timer];
      if (!next) break;
      const [handle, timer] = next;
      now = Math.max(now, timer.at);
      if (timer.every) timer.at += timer.every; else timers.delete(handle);
      call(timer.call);
      await Promise.resolve(); // what has waited for it
    }
    now = end;
    // Those asked for meanwhile have their turn in the next beat.
    const due = frames;
    frames = new Map();
    drawn.clear();
    for (const [handle, run] of due) if (due.has(handle)) call(run, now);
    await Promise.all([...drawn].map(copy));
  };

  Object.assign(window, {
    __clock: {
      get now() { return now; },
      /** Lets `ms` milliseconds pass and has the page draw one frame. Resolves when the browser has shown it. */
      beat: async (ms) => {
        await new Promise((resolve) => { real.frame(() => void turn(ms).then(resolve)); });
        for (let i = 0; i < 2; i++) await new Promise(real.frame);
      },
      /** Real time. */
      pause: (ms) => new Promise((resolve) => { real.later(resolve, ms); }),
    },
  });
}

/** Stops the browser's clock for animations; those of holdTime() move them instead. Call it before the page is opened. @param {import('playwright').CDPSession} cdp */
export async function stopAnimations(cdp) {
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
}
