import { useEffect, useState } from 'preact/hooks';
import { calm } from './media.ts';

/** Milliseconds. As long as the closing animations in the style sheets. */
const LEAVING = 160;

/** Keeps what has just been closed on the page while it fades. Returns what to draw, and whether it is on its way out. */
export function useLinger<T>(value: T | null): [shown: T | null, leaving: boolean] {
  const [kept, keep] = useState(value);
  useEffect(() => {
    if (value !== null || calm.value) return keep(() => value);
    const timer = setTimeout(() => keep(null), LEAVING);
    return () => clearTimeout(timer);
  }, [value]);
  return [value ?? kept, value === null && kept !== null];
}
