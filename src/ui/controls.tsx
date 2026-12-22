// The few form controls the interface is built from. Native inputs underneath, so keyboards and screen readers work as usual.
import type { ComponentChildren, JSX } from 'preact';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './icons.tsx';
import type { Scale } from './scales.ts';
import { formatValue } from './format.ts';

const TRAVEL = 1000;

export interface SliderProps {
  label: string;
  value: number;
  scale: Scale;
  onChange(value: number): void;
  /** A tick on the track, for the plate's own value. */
  mark?: number;
  format?: (value: number) => string;
  /** id of the text that explains the control. */
  describedBy?: string;
}

/** A hairline track with a tick at the reference value. The input works in slider travel; the scale does the mapping. */
export function Slider({ label, value, scale, onChange, mark, format = formatValue, describedBy }: SliderProps): JSX.Element {
  const position = scale.position(value);
  const onKeyDown = (e: KeyboardEvent) => {
    const up = e.key === 'ArrowRight' || e.key === 'ArrowUp';
    const down = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
    if (!up && !down) return;
    e.preventDefault();
    onChange(scale.nudge(value, up ? 1 : -1));
  };
  return (
    <div class="slider" style={{ '--at': position, '--mark': mark === undefined ? undefined : scale.position(mark) }}>
      <input
        type="range" min={0} max={TRAVEL} step={1} value={Math.round(position * TRAVEL)}
        aria-label={label} aria-valuetext={format(value)} aria-describedby={describedBy}
        onInput={(e) => onChange(scale.value(Number(e.currentTarget.value) / TRAVEL))}
        onKeyDown={onKeyDown}
      />
      <div class="slider-track" />
      {mark !== undefined && <><div class="slider-change" /><div class="slider-mark" /></>}
      <div class="slider-thumb" />
    </div>
  );
}

/** A readout that can be typed into. */
export function NumberField({ label, value, scale, onChange, format = formatValue, unit }: Omit<SliderProps, 'mark'> & { unit?: string }): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null) {
      const typed = Number(draft.trim().replace(',', '.').replace('\u2212', '-'));
      if (draft.trim() !== '' && Number.isFinite(typed)) onChange(scale.clamp(typed));
    }
    setDraft(null);
  };
  return (
    <span class="number">
      <input
        type="text" inputMode="decimal" aria-label={label} value={draft ?? format(value)}
        onFocus={(e) => {
          const input = e.currentTarget;
          setDraft(String(value));
          // Selecting moves the focus, so only if the person has not already tabbed on; two fields would fight over it.
          requestAnimationFrame(() => { if (document.activeElement === input) input.select(); });
        }}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            e.stopPropagation();
            setDraft(null);
            const input = e.currentTarget;
            // Blur after the draft is gone, so that the blur handler has nothing to commit.
            requestAnimationFrame(() => input.blur());
          }
        }}
      />
      {unit && <span class="unit">{unit}</span>}
    </span>
  );
}

export function Check({ label, checked, onChange, disabled, children }: { label: string; checked: boolean; onChange(value: boolean): void; disabled?: boolean; children?: ComponentChildren }): JSX.Element {
  return (
    <label class={`check${disabled ? ' is-disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span class="check-box" aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12"><path d="m2.2 6.4 2.7 2.8 5-6.4" /></svg></span>
      <span class="check-label">{label}</span>
      {children}
    </label>
  );
}

/** The short line of colour that ties a name to its curve. */
export const Swatch = ({ color }: { color: string }): JSX.Element => <span class="key-line" style={{ background: color }} />;

export interface Choice<T extends string | number> {
  value: T;
  label: ComponentChildren;
  disabled?: boolean;
  /** Needed when the label is not text. */
  name?: string;
  icon?: IconName;
}

/** One of a few, all visible. Radio buttons, set side by side like the columns of a table. */
export function Choices<T extends string | number>({ label, value, choices, onChange, look = 'row' }: {
  label: string; value: T; choices: readonly Choice<T>[]; onChange(value: T): void; look?: 'row' | 'tiles';
}): JSX.Element {
  const group = useId();
  return (
    <div class={`choices choices-${look}`} role="radiogroup" aria-label={label}>
      {choices.map((c) => (
        <label key={c.value} class={`choice${c.value === value ? ' is-on' : ''}${c.disabled ? ' is-disabled' : ''}`}>
          <input type="radio" name={group} checked={c.value === value} disabled={c.disabled} aria-label={c.name} onChange={() => onChange(c.value)} />
          {c.icon && <Icon name={c.icon} />}
          <span>{c.label}</span>
        </label>
      ))}
    </div>
  );
}

export interface IconButtonProps {
  icon: IconName;
  label: string;
  /** Shown in the tooltip. */
  shortcut?: string;
  onClick(): void;
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  /** Which side the tooltip opens on. */
  tip?: 'above' | 'below';
  class?: string;
  children?: ComponentChildren;
}

export function IconButton({ icon, label, shortcut, onClick, pressed, expanded, disabled, tip = 'above', class: extra = '', children }: IconButtonProps): JSX.Element {
  return (
    <button
      type="button" class={`icon-button tip-${tip} ${extra}`} aria-label={label} aria-pressed={pressed} aria-expanded={expanded}
      aria-keyshortcuts={shortcut} disabled={disabled} onClick={onClick}
    >
      <Icon name={icon} />
      {children}
      <span class="tip" aria-hidden="true">{label}{shortcut && <kbd>{shortcut}</kbd>}</span>
    </button>
  );
}

/** A dialog over the whole page: keeps focus inside, closes on Escape, gives focus back afterwards. */
export function Modal({ label, onClose, class: extra = '', children }: { label: string; onClose(): void; class?: string; children: ComponentChildren }): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  // Before the next paint, so that keys pressed right after opening already land inside.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    dialog.showModal();
    // Without a field to type in, focus the sheet itself, so that arrow keys scroll it and no button lights up.
    if (!dialog.querySelector('[autofocus]')) dialog.focus();
    return () => {
      dialog.close();
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref} tabIndex={-1} class={`modal ${extra}`} aria-label={label}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      // The dialog element itself is only hit outside its content.
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {children}
    </dialog>
  );
}
