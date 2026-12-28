// What all figures have in common: a sharp canvas, a clock that runs only while the figure can be seen and has something to do,
// dragging by mouse, finger and arrow keys, and the controls that stand below the canvas in how-it-works.html.
import { Pen, readInks, type Point } from './ink.ts';

export interface Drag {
  /** Metres. */
  move(x: number, y: number): void;
  end(): void;
  /** Goes only from side to side, so that a finger that moves up or down here still scrolls the page. */
  sideways?: true;
}

/** One figure. Lengths are in the metres of its own world, as set by `pen.frame` in `draw`. */
export interface Figure {
  draw(pen: Pen): void;
  /** Advances by a sixtieth of a second. False: there is nothing left to do until somebody touches the figure. */
  tick?(): boolean;
  /** Whatever can be dragged within `reach` of a place. Asking changes nothing; the first `move` does. */
  take?(x: number, y: number, reach: number): Drag | null;
  /** Places that the arrow keys can drag, the most rewarding first. */
  spots?(): readonly Point[];
  /** Brings the figure to its finished state at once, for readers who do not want motion. */
  finish?(): void;
}

export interface Stage {
  /** The input, group of radio buttons or button of this name calls `set` with its value, now and whenever it changes. */
  bind(name: string, set: (value: number) => void): void;
  /** A button. */
  press(name: string, act: () => void): void;
  rename(button: string, text: string): void;
  /** Text of the output of this name. */
  show(name: string, text: string): void;
  /** Something changed: draw, and run the clock again if it stood still. */
  wake(): void;
  readonly calm: boolean;
}

const STEP = 1 / 60;
/** Seconds that a figure goes on by itself after a touch while it is paused or the reader does not want motion. */
const AFTER_TOUCH = 8;
const KEY_STEP = 0.022;

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const repaint = new Set<() => void>();
/** After a change of theme, or once the fonts are in. */
export const repaintAll = (): void => repaint.forEach((f) => f());

export function stage(root: HTMLElement, make: (s: Stage) => Figure): void {
  const canvas = root.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  let pen: Pen | null = null;
  let inks = readInks();
  let visible = false;
  let frame = 0;
  let last = 0;
  let owed = 0;
  let running = !reduced.matches;
  let busy = true;
  /** What is left of them. */
  let credit = 0;
  let drag: Drag | null = null;
  /** The spot that has the keyboard, and how far the arrow keys have pulled it. */
  let spot = 0;
  let keyAt: [number, number] | null = null;
  let release = 0;

  const pause = root.querySelector<HTMLButtonElement>('button[name="pause"]');
  const label = (): void => void (pause && (pause.textContent = running ? 'Pause' : 'Run'));

  const self: Stage = {
    calm: reduced.matches,
    bind(name, set) {
      const inputs = [...root.querySelectorAll<HTMLInputElement>(`input[name$="${name}"]`)];
      const read = (): void => {
        const input = inputs.find((i) => i.type !== 'radio' || i.checked)!;
        set(input.type === 'checkbox' ? Number(input.checked) : Number(input.value));
        if (input.type === 'range') input.style.setProperty('--at', String((Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min))));
      };
      for (const input of inputs) input.addEventListener('input', () => {
        read();
        self.wake();
      });
      read();
    },
    press(name, act) {
      root.querySelector(`button[name="${name}"]`)!.addEventListener('click', () => {
        act();
        // Whoever presses a button wants to see it happen.
        running = true;
        label();
        self.wake();
      });
    },
    rename(button, text) {
      root.querySelector(`button[name="${button}"]`)!.textContent = text;
    },
    show(name, text) {
      const out = root.querySelector(`output[name="${name}"]`)!;
      if (out.textContent !== text) out.textContent = text;
    },
    wake() {
      busy = true;
      credit = AFTER_TOUCH;
      request();
    },
  };

  const figure = make(self);

  pause?.addEventListener('click', () => {
    running = !running;
    credit = 0;
    label();
    if (running) self.wake();
  });
  label();
  if (reduced.matches) figure.finish?.();

  function request(): void {
    if (!visible || document.hidden) return;
    frame ||= requestAnimationFrame(paint);
  }

  function paint(now: number): void {
    frame = 0;
    if (!pen) return;
    const moves = running || credit > 0 || drag !== null;
    if (figure.tick && busy && moves) {
      // A slow machine shows slow motion rather than fewer and fewer pictures.
      owed = Math.min(owed + (last > 0 ? (now - last) / 1000 : STEP), 2.5 * STEP);
      while (owed >= STEP && busy) {
        owed -= STEP;
        if (!running && drag === null) credit -= STEP;
        busy = figure.tick() || drag !== null;
      }
      last = now;
      if (busy && (running || credit > 0 || drag !== null)) request();
      else last = 0;
    } else last = 0;
    const { ctx: c, width, height } = pen;
    c.clearRect(0, 0, width, height);
    figure.draw(pen);
    if (document.activeElement === canvas && canvas.matches(':focus-visible')) focusMark();
  }

  function focusMark(): void {
    const at = keyAt ?? figure.spots?.()[spot];
    if (!at || !pen) return;
    const x = pen.x(at[0]), y = pen.y(at[1]);
    pen.circle(x, y, 17, null, inks.accent, 2, [4, 4]);
  }

  const resize = (): void => {
    const width = canvas.clientWidth, height = canvas.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (width === 0) return;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen = new Pen(ctx, width, height, inks);
    // In the same task: a canvas that was resized is empty, and would be shown so.
    cancelAnimationFrame(frame);
    paint(0);
    request();
  };
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver((entries) => {
    visible = entries.at(-1)!.isIntersecting;
    last = 0;
    request();
  }).observe(canvas);
  document.addEventListener('visibilitychange', () => {
    last = 0;
    request();
  });
  repaint.add(() => {
    inks = readInks();
    if (pen) resize();
  });

  // ------------------------------------------------------------------ mouse and touch

  const place = (e: { clientX: number; clientY: number }): [number, number] => {
    const box = canvas.getBoundingClientRect();
    return pen!.world(e.clientX - box.left, e.clientY - box.top);
  };
  const reach = (touch: boolean): number => (touch ? 30 : 14) / pen!.scale;

  canvas.addEventListener('pointerdown', (e) => {
    if (!pen || !e.isPrimary || e.button !== 0) return;
    letGo();
    drag = figure.take?.(...place(e), reach(e.pointerType === 'touch')) ?? null;
    if (!drag) return;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('is-dragging');
    drag.move(...place(e));
    self.wake();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pen || !e.isPrimary) return;
    if (drag && canvas.hasPointerCapture(e.pointerId)) {
      drag.move(...place(e));
      self.wake();
    } else if (e.pointerType === 'mouse') {
      canvas.classList.toggle('can-drag', !!figure.take?.(...place(e), reach(false)));
    }
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(type, () => void (keyAt || letGo()));
  // A finger on something that can be dragged drags it. Anywhere else it scrolls the page.
  canvas.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    if (!pen || !t || e.touches.length > 1) return;
    const hit = drag ?? figure.take?.(...place(t), reach(true));
    if (hit && !hit.sideways) e.preventDefault();
  }, { passive: false });

  function letGo(): void {
    clearTimeout(release);
    keyAt = null;
    if (!drag) return;
    drag.end();
    drag = null;
    canvas.classList.remove('is-dragging');
    self.wake();
  }

  // ------------------------------------------------------------------------ keyboard

  canvas.addEventListener('keydown', (e) => {
    const spots = figure.spots?.() ?? [];
    if (!pen || spots.length === 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter') {
      letGo();
      spot = (spot + 1) % spots.length;
      request();
    } else {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!dir) return;
      clearTimeout(release);
      if (!keyAt) {
        keyAt = [...spots[spot % spots.length]!];
        drag = figure.take?.(...keyAt, reach(false)) ?? null;
      }
      const by = (KEY_STEP * pen.width) / pen.scale * (e.shiftKey ? 3 : 1);
      keyAt = [keyAt[0] + dir[0]! * by, keyAt[1] + dir[1]! * by];
      drag?.move(...keyAt);
      self.wake();
    }
    e.preventDefault();
  });
  canvas.addEventListener('keyup', () => {
    if (keyAt) release = window.setTimeout(letGo, 500);
  });
  canvas.addEventListener('focus', request);
  canvas.addEventListener('blur', () => {
    letGo();
    request();
  });
}
