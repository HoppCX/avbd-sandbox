import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { WORD_LENGTH, numberToWord, wordToNumber, writable } from '../scene/glyphs.ts';

/** Milliseconds without a key before what has been typed is built. */
const PAUSE = 700;

/** For options whose value stands for a word (src/scene/glyphs.ts). Shows what can be built of whatever is typed or pasted. */
export function WordField({ label, value, onChange }: { label: string; value: number; onChange(value: number): void }): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef(0);
  const commit = (text: string) => {
    clearTimeout(timer.current);
    const typed = wordToNumber(text);
    if (typed !== value && text.trim() !== '') onChange(typed);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <label class="param is-option word">
      <span class="param-name">{label}</span>
      <input
        type="text" value={draft ?? numberToWord(value)} size={WORD_LENGTH} autocomplete="off" autocapitalize="characters" spellcheck={false}
        title="Up to ten letters, digits, blanks and exclamation marks. Type <3 for a heart."
        onFocus={(e) => e.currentTarget.select()}
        onInput={(e) => {
          // A "<" at the end may still become a heart.
          const input = e.currentTarget, text = input.value, clean = writable(text) + (text.endsWith('<') ? '<' : ''), caret = input.selectionStart;
          input.value = clean;
          input.setSelectionRange(caret, caret);
          setDraft(clean);
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => commit(clean), PAUSE);
        }}
        onBlur={() => {
          if (draft !== null) commit(draft);
          setDraft(null);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value); }}
      />
    </label>
  );
}
