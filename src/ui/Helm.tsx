import type { ComponentChildren, JSX } from 'preact';
import { padNames, type PadFamily } from '../app/gamepad.ts';
import { STICKS, STICK_KEYS } from '../app/levers.ts';
import type { Controls } from '../scene/types.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { spoken } from './format.ts';

const KEY = 'avbd.helm';
/** How far a stick has to be out for its word to stand out. */
const OUT = 0.25;

export type Levers = NonNullable<Controls['left']>;

export function helmFolded(): boolean {
  try {
    return sessionStorage.getItem(KEY) === 'folded';
  } catch {
    return false;
  }
}

/** Whether there is more to say than the caption does: a scene that only knows the space bar names it there. */
export const steers = ({ left, right }: Controls): boolean => left !== undefined || right !== undefined;

/** The keys of the scene as they lie under the hand, with what each of them does, or the sticks of the gamepad that is in use. Pressed keys light up. */
export function Helm({ line = false }: { line?: boolean }): JSX.Element | null {
  const { ui, controls: { value: controls }, device: { value: device } } = useUi().state;
  if (!steers(controls)) return null;
  const folded = line || ui.inspector.value !== null || ui.instrumentsOpen.value, open = ui.helmOpen.value && !folded;
  const fold = (): void => {
    ui.helmOpen.value = !ui.helmOpen.value;
    try {
      sessionStorage.setItem(KEY, ui.helmOpen.value ? 'open' : 'folded');
    } catch {
      // Then it opens again with the next page.
    }
  };
  return (
    <section class={`helm slip${open ? ' is-open' : ''}`} aria-label="Controls">
      <ul class="visually-hidden">{spoken(controls, device).map((text) => <li key={text}>{text}</li>)}</ul>
      <div class="helm-sticks" aria-hidden="true">
        {STICKS.map((stick) => controls[stick] && <Cluster key={stick} stick={stick} levers={controls[stick]} device={device} open={open} />)}
        <Buttons controls={controls} device={device} open={open} />
      </div>
      {open && device !== 'keys' && <PadButtons family={device} />}
      {!folded && <IconButton icon={open ? 'down' : 'up'} label={open ? 'Fold to one line' : 'Show the keys'} class="corner" onClick={fold} />}
    </section>
  );
}

function Cluster({ stick, levers, device, open }: { stick: 'left' | 'right'; levers: Levers; device: 'keys' | PadFamily; open: boolean }): JSX.Element {
  const { sticks } = useUi().state, now = sticks.value, at = stick === 'left' ? { x: now.x, y: now.y } : { x: now.rx, y: now.ry };
  const keys = STICK_KEYS[stick];
  const cap = (axis: 'x' | 'y', end: 0 | 1): JSX.Element => <Cap key={axis + end} class={`is-${axis}${end}`} on={at[axis] * (2 * end - 1)}>{keyFace(keys[axis][end])}</Cap>;
  const caps = <>{levers.y && cap('y', 1)}{levers.x && cap('x', 0)}{levers.y && cap('y', 0)}{levers.x && cap('x', 1)}</>;
  const face = device === 'keys' ? <div class="helm-caps">{caps}</div> : <div class="helm-ring"><b>{stick === 'left' ? 'L' : 'R'}</b><i style={{ translate: `${at.x * 13}px ${-at.y * 13}px` }} /></div>;
  if (!open) return <div class="helm-cluster">{face}<Names levers={levers} /></div>;
  return (
    <div class="helm-cluster">
      <div class="helm-rose"><Ends levers={levers} at={at} />{face}</div>
      <Names levers={levers} />
    </div>
  );
}

/** What a stick does at its ends, for whoever sets them around it. */
export function Ends({ levers, at }: { levers: Levers; at: { x: number; y: number } }): JSX.Element {
  const word = (axis: 'x' | 'y', end: 0 | 1): JSX.Element | undefined =>
    levers[axis] && <span class={`end is-${axis}${end}${at[axis] * (2 * end - 1) > OUT ? ' is-on' : ''}`}>{levers[axis].ends[end]}</span>;
  return <>{word('y', 1)}{word('x', 0)}{word('x', 1)}{word('y', 0)}</>;
}

/** The names of the levers, each behind the way it goes. */
export const Names = ({ levers: { x, y } }: { levers: Levers }): JSX.Element => (
  <p class="lever-names">{y && <span><Way d="M4.5 1v11M1.8 3.6 4.5.9l2.7 2.7M1.8 9.4l2.7 2.7 2.7-2.7" upright />{y.label}</span>}{x && <span><Way d="M1 4.5h11M3.6 1.8.9 4.5l2.7 2.7M9.4 1.8l2.7 2.7-2.7 2.7" />{x.label}</span>}</p>
);

const Way = ({ d, upright = false }: { d: string; upright?: boolean }): JSX.Element =>
  <svg class="icon" viewBox={upright ? '0 0 9 13' : '0 0 13 9'} width={upright ? 9 : 13} height={upright ? 13 : 9} aria-hidden="true"><path d={d} stroke-width="1.1" /></svg>;

function Buttons({ controls, device, open }: { controls: Controls; device: 'keys' | PadFamily; open: boolean }): JSX.Element | null {
  const now = useUi().state.sticks.value, { action, triggers } = controls, lever = triggers && controls[triggers]?.y;
  const names = device === 'keys' ? null : padNames(device), pulled = triggers === 'right' ? now.ry : now.y;
  if (!action && !(names && lever)) return null;
  return (
    <div class="helm-buttons">
      {names && lever && open && <span><Cap on={-pulled}>{names.triggers[0]}</Cap>{lever.ends[0]}<Cap on={pulled}>{names.triggers[1]}</Cap>{lever.ends[1]}</span>}
      {action && <span><Cap class={names ? (names.action.length === 1 ? 'is-round' : '') : 'is-space'} on={Number(now.action)}>{names ? <Face name={names.action} /> : 'Space'}</Cap>{action}</span>}
    </div>
  );
}

/** What the rest of the gamepad does in every scene. */
function PadButtons({ family }: { family: PadFamily }): JSX.Element {
  const { shoulders: [slow, rewind], back, start } = padNames(family);
  return <p class="helm-rest" aria-hidden="true"><b>{start}</b> pause <b>{back}</b> return <b>{slow}</b> slow <b>{rewind}</b> rewind</p>;
}

/** A key, lit as far as it is pressed. */
const Cap = ({ on, class: extra = '', children }: { on: number; class?: string; children: ComponentChildren }): JSX.Element =>
  <kbd class={`cap ${extra}${on > 0.5 ? ' is-down' : ''}`} style={{ '--on': `${Math.round(Math.min(1, Math.max(0, on)) * 100)}%` }}>{children}</kbd>;

const ARROW = { arrowup: 0, arrowright: 90, arrowdown: 180, arrowleft: 270 };
const keyFace = (key: string): ComponentChildren => (Object.hasOwn(ARROW, key)
  ? <svg class="icon" viewBox="0 0 12 12" width="12" height="12"><path d="M6 10.4V1.8M2.8 5 6 1.8 9.2 5" stroke-width="1.3" transform={`rotate(${ARROW[key as keyof typeof ARROW]} 6 6)`} /></svg>
  : key.toUpperCase());

/** The cross of a PlayStation button is drawn, as few typefaces have one. */
const Face = ({ name }: { name: string }): JSX.Element => (name === '\u2715'
  ? <svg class="icon" viewBox="0 0 12 12" width="12" height="12"><path d="m2 2 8 8M10 2l-8 8" stroke-width="1.6" /></svg>
  : <>{name}</>);
