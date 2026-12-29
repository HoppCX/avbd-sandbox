import { effect, type ReadonlySignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';

/** Milliseconds between two drawings of a curve that only grows. Faster than that nobody sees it grow. */
const PACE = 50;

/**
 * Keeps a canvas drawn: whenever a signal read by `draw` changes, when the canvas changes size, and once the fonts are in.
 * `draw` runs inside an animation frame, so several changes in one frame cost one redraw. `data` changes with every tick and may wait a little;
 * whatever a hand changes is shown in the next frame. Nothing is drawn, and nothing is measured, while the canvas is not on the page.
 */
export function usePlot(draw: (canvas: HTMLCanvasElement, width: number) => void, data: ReadonlySignal<unknown>, watch: readonly ReadonlySignal<unknown>[]): { current: HTMLCanvasElement | null } {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    const canvas = ref.current!;
    let frame = 0, timer = 0, width = 0, drawn = -Infinity;
    const schedule = () => {
      if (width === 0) return;
      frame ||= requestAnimationFrame((now) => {
        frame = 0;
        drawn = now;
        latest.current(canvas, width);
      });
    };
    const grow = () => {
      if (timer || frame) return;
      const wait = drawn + PACE - performance.now();
      if (wait <= 0) return schedule();
      timer = window.setTimeout(() => {
        timer = 0;
        schedule();
      }, wait);
    };
    const stops = [
      effect(() => {
        void data.value;
        grow();
      }),
      effect(() => {
        for (const s of watch) void s.value;
        schedule();
      }),
    ];
    const resize = new ResizeObserver(([entry]) => {
      width = Math.round(entry!.contentRect.width);
      schedule();
    });
    resize.observe(canvas);
    void document.fonts.ready.then(schedule);
    return () => {
      for (const stop of stops) stop();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return ref;
}
