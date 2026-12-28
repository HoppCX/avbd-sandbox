// Panels on a small screen: they stand on the dock, are dragged higher, lower or shut by their heads, and give way when pulled down from
// the top of their text. The height is all that changes; how a sheet looks is in styles/sheets.css.
import type { JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { sheeted } from './media.ts';

/** CSS pixels a finger moves before it drags instead of tapping. */
const SLOP = 6;
/** Seconds of the present motion that count when the finger lets go: a flick carries the sheet further than the hand went. */
const CARRY = 0.18;
/** Milliseconds without motion after which the hand has stopped. */
const RESTED = 70;
const GLIDE = 240;
/** Share of the window above a sheet at its highest: the title, and a sign that the scene is still there. */
const ABOVE = 0.14;

/**
 * The heights at which a sheet comes to rest, lowest first. `low` is where it opens, `tall` all of what it holds, `most` the room there is.
 * Zero is shut.
 */
export function restingHeights(low: number, tall: number, most: number): number[] {
  const high = Math.min(tall, most);
  return high > low + 24 ? [0, low, high] : [0, low];
}

/** Where a sheet let go at `height` comes to rest, moving up at `speed` pixels per second. */
export function restAt(stops: readonly number[], height: number, speed: number): number {
  // Well below where it opened, nobody wants it back.
  if (height < (speed < 0 ? 0.75 : 0.6) * stops[1]!) return speed > 300 ? stops[1]! : 0;
  const aim = height + speed * CARRY;
  return stops.reduce((best, stop) => (Math.abs(stop - aim) < Math.abs(best - aim) ? stop : best));
}

/** Gives an element the behaviour of a sheet while it is `open` on a small upright screen. What has the class `sheet-hold` is its handle. */
export function useSheet<T extends HTMLElement>(open: boolean, close: () => void): { current: T | null } {
  const ref = useRef<T>(null);
  const shut = useRef(close);
  shut.current = close;
  const active = sheeted.value && open;
  useLayoutEffect(() => {
    const sheet = ref.current;
    if (!active || !sheet) return;
    return makeSheet(sheet, () => shut.current());
  }, [active]);
  return ref;
}

/** Tells that the sheet can be dragged. A tap changes between half and full height. */
export const SheetGrip = (): JSX.Element | null => (sheeted.value ? <button type="button" class="sheet-grip sheet-hold" aria-label="Higher or lower" /> : null);

function makeSheet(sheet: HTMLElement, close: () => void): () => void {
  const abort = new AbortController(), { signal } = abort;
  /** Null while the sheet has the height the style sheet gives it. */
  let set: number | null = null;
  let glide: Animation | null = null;
  let drag: { y: number; height: number; stops: number[]; last: { y: number; time: number }; speed: number } | null = null;

  const put = (height: number): void => {
    sheet.style.height = `${height}px`;
    sheet.style.maxHeight = 'none';
  };
  const release = (): void => {
    sheet.style.height = '';
    sheet.style.maxHeight = '';
  };
  const stops = (): number[] => {
    const { height, maxHeight } = sheet.style;
    release();
    const low = sheet.offsetHeight;
    sheet.style.maxHeight = 'none';
    const tall = sheet.offsetHeight;
    Object.assign(sheet.style, { height, maxHeight });
    return restingHeights(low, tall, sheet.getBoundingClientRect().bottom - ABOVE * window.innerHeight);
  };
  const settle = (to: number, low: number): void => {
    const from = sheet.offsetHeight;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    glide?.cancel();
    glide = sheet.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: calm ? 1 : GLIDE, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)', fill: 'forwards' });
    const mine = glide;
    mine.onfinish = () => {
      if (to === 0) return close();
      set = to > low ? to : null;
      sheet.classList.toggle('is-high', set !== null);
      if (set === null) release();
      else put(set);
      mine.cancel();
      if (glide === mine) glide = null;
    };
  };
  const start = (y: number, time: number): void => {
    const height = sheet.offsetHeight;
    put(height);
    glide?.cancel();
    glide = null;
    drag = { y, height, stops: stops(), last: { y, time }, speed: 0 };
  };
  const move = (y: number, time: number): void => {
    if (!drag) return;
    const most = drag.stops.at(-1)!, wanted = drag.height + drag.y - y;
    // Beyond its full height it follows with reluctance.
    put(Math.max(0, wanted > most ? most + (wanted - most) * 0.2 : wanted));
    const dt = Math.max(1, time - drag.last.time);
    drag.speed += (((drag.last.y - y) / dt) * 1000 - drag.speed) * Math.min(1, dt / 40);
    drag.last = { y, time };
  };
  const end = (time: number): void => {
    if (!drag) return;
    const { speed, last, stops: all } = drag;
    drag = null;
    settle(restAt(all, sheet.offsetHeight, time - last.time > RESTED ? 0 : speed), all[1]!);
  };

  // By the head, with a finger, a pen or a mouse.
  let press: { id: number; y: number } | null = null;
  sheet.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.target instanceof Element && e.target.closest('.sheet-hold')) press = { id: e.pointerId, y: e.clientY };
  }, { signal });
  sheet.addEventListener('pointermove', (e) => {
    if (e.pointerId !== press?.id) return;
    if (!drag && Math.abs(e.clientY - press.y) > SLOP) {
      // From now on the buttons in the head get no click.
      sheet.setPointerCapture(e.pointerId);
      start(e.clientY, e.timeStamp);
    }
    move(e.clientY, e.timeStamp);
  }, { signal });
  const lift = (e: PointerEvent): void => {
    if (e.pointerId !== press?.id) return;
    press = null;
    end(e.timeStamp);
  };
  sheet.addEventListener('pointerup', lift, { signal });
  sheet.addEventListener('pointercancel', lift, { signal });
  sheet.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('.sheet-grip')) return;
    const all = stops(), low = all[1]!, high = all.at(-1)!;
    settle(sheet.offsetHeight < high - 1 ? high : low, low);
  }, { signal });

  // By its text, downwards from the top of it. Everything else in there is left to the browser: scrolling, and sliders to the side.
  let touch: { x: number; y: number; atTop: boolean } | null = null;
  sheet.addEventListener('touchstart', (e) => {
    const [t] = e.touches, { target } = e;
    touch = null;
    if (e.touches.length !== 1 || !t || !(target instanceof Element) || target.closest('.sheet-hold')) return;
    const scroller = target.closest('.scroll');
    touch = { x: t.clientX, y: t.clientY, atTop: !scroller || scroller.scrollTop <= 0 };
  }, { signal, passive: true });
  sheet.addEventListener('touchmove', (e) => {
    const [t] = e.touches;
    if (!touch || !t) return;
    if (!drag) {
      const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
      if (!touch.atTop || dy <= Math.abs(dx) || !e.cancelable) {
        if (Math.hypot(dx, dy) > SLOP) touch = null;
        return;
      }
      if (dy < SLOP) return e.preventDefault();
      start(t.clientY, e.timeStamp);
    }
    e.preventDefault();
    move(t.clientY, e.timeStamp);
  }, { signal, passive: false });
  const leave = (e: TouchEvent): void => {
    if (touch) end(e.timeStamp);
    touch = null;
  };
  sheet.addEventListener('touchend', leave, { signal });
  sheet.addEventListener('touchcancel', leave, { signal });

  // Another tab or a turned phone: a sheet pulled up to its full height keeps to it, whatever that is now.
  const refit = (): void => {
    if (set !== null && !drag && !glide) put(set = stops().at(-1)!);
  };
  const content = new MutationObserver(refit);
  content.observe(sheet, { childList: true });
  window.addEventListener('resize', refit, { signal });

  return () => {
    abort.abort();
    content.disconnect();
    glide?.cancel();
    release();
  };
}
