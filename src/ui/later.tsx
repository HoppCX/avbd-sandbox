// Parts of the interface that nobody sees at first. Their code comes after the first scene, or when one of them is opened before that.
import { signal } from '@preact/signals';
import type { ComponentType, JSX } from 'preact';

const parts: (() => Promise<unknown>)[] = [];

/** A component that shows nothing until its code is there. */
export function later<P extends object>(load: () => Promise<ComponentType<P>>): (props: P) => JSX.Element | null {
  const found = signal<ComponentType<P> | null>(null);
  let coming: Promise<void> | null = null;
  // Without a connection it is asked for again the next time that somebody wants it.
  const fetch = (): Promise<void> => (coming ??= load().then((part) => void (found.value = part), () => void (coming = null)));
  parts.push(fetch);
  return (props) => {
    const Part = found.value;
    if (Part) return <Part {...props} />;
    void fetch();
    return null;
  };
}

/** Fetches all parts one after another, for a moment when nothing else matters. */
export async function fetchParts(): Promise<void> {
  for (const fetch of parts) await fetch();
}
