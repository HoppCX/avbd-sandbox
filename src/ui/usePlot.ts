import { effect, type ReadonlySignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';

/**
 * Keeps a canvas drawn: whenever a signal read by `draw` changes, when the canvas changes size, and once the fonts are in.
 * `draw` runs inside an animation frame, so several changes in one frame cost one redraw.
 */
export function usePlot(draw: (canvas: HTMLCanvasElement, width: number) => void, watch: readonly ReadonlySignal<unknown>[]): { current: HTMLCanvasElement | null } {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    const canvas = ref.current!;
    let frame = 0;
    const schedule = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        if (canvas.clientWidth > 0) latest.current(canvas, canvas.clientWidth);
      });
    };
    const stop = effect(() => {
      for (const s of watch) void s.value;
      schedule();
    });
    const resize = new ResizeObserver(schedule);
    resize.observe(canvas);
    void document.fonts.ready.then(schedule);
    return () => {
      stop();
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}
