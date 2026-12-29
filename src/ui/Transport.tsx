import type { ComponentChildren, JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { SPAWN_MATERIALS, type ConfigurableTool, SPEEDS, type SpawnMaterialId, type Speed, type ToolId, type ToolOptions, usableTools } from '../app/state.ts';
import { useUi } from './context.ts';
import { Check, Choices, IconButton, NumberField, Slider, type Choice } from './controls.tsx';
import type { IconName } from './icons.tsx';
import { coarsePointer, narrow } from './media.ts';
import { SheetGrip, useSheet } from './sheet.tsx';
import { RewindButton, TimeBar } from './TimeBar.tsx';
import { linearScale, logScale, type Scale } from './scales.ts';

interface ToolInfo {
  id: ToolId;
  name: string;
  shortcut: string;
  /** What to do with it. Also the instruction in the options slip. */
  use: string;
  /** The same for while time stands still, if that makes a difference. */
  still?: string;
}

export const TOOLS: readonly ToolInfo[] = [
  { id: 'grab', name: 'Grab', shortcut: 'G', use: 'Drag a body. The pull is a soft spring, so heavy things follow slowly. The wheel brings it closer, the right button turns it.', still: 'Drag a body to where it should be, with all that hangs on it. It snaps to what is there. Hold Shift to place it freely.' },
  { id: 'throw', name: 'Throw', shortcut: 'T', use: 'Click to throw a ball at what is under the pointer. Hold to throw it harder.' },
  { id: 'spawn', name: 'Spawn', shortcut: 'S', use: 'Click a surface to set a body on it. Hold to pour.', still: 'Click to set a piece, drag for a row or a tower. Pieces snap to each other. Hold Shift to place them freely, press D to copy one.' },
  { id: 'blast', name: 'Blast', shortcut: 'B', use: 'Click to push, pull or stir everything inside the radius.' },
  { id: 'cut', name: 'Cut', shortcut: 'X', use: 'Draw a line across cloth, ropes, springs and joints. Everything marked comes apart when you let go.' },
  { id: 'link', name: 'Link', shortcut: 'L', use: 'Drag from one body to another, or to empty space to pin it there. A hinge turns about the face you begin on.' },
  { id: 'remove', name: 'Remove', shortcut: 'Del', use: 'Click a body to take it out of the scene.' },
];

/** Fingers have no Shift key. */
const instruction = ({ use, still = use }: ToolInfo, playing: boolean): string => {
  const text = playing ? use : still;
  return coarsePointer.value ? text.replace(/^Click/, 'Tap').replace(/ Hold Shift [^.]*\./, '') : text;
};

/** 1/8 as a proper case fraction: the fonts have no single glyph for it. */
export function SpeedLabel({ speed }: { speed: Speed }): JSX.Element {
  if (speed >= 1) return <>{speed}<span class="times">×</span></>;
  return <><span class="fraction"><sup>1</sup>⁄<sub>{1 / speed}</sub></span><span class="times">×</span></>;
}

export function Transport(): JSX.Element {
  const { state, actions } = useUi();
  const { ui } = state;
  const playing = state.playing.value;
  const usable = usableTools(state);
  const tool = state.tool.value;
  const open = ui.toolOptionsOpen.value;
  const dock = useRef<HTMLDivElement>(null);

  const choose = (id: ToolId) => {
    // On a small screen the options would cover what the tool is for. The first tap says how to use it, the second one opens them.
    if (narrow.value && id !== tool) {
      ui.toolOptionsOpen.value = false;
      state.notice.value = { text: instruction(TOOLS.find((t) => t.id === id)!, playing), tone: 'info' };
    } else {
      ui.toolOptionsOpen.value = id === tool ? !open : true;
      // The options begin with the same words.
      if (narrow.value) state.notice.value = null;
    }
    actions.setTool(id);
  };

  return (
    <div class="transport slip" ref={dock}>
      <TimeBar />
      <div class="transport-time" role="group" aria-label="Time">
        <RewindButton />
        <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} shortcut={state.sceneKeys.value.includes(' ') ? 'K' : 'Space'} class="is-primary" onClick={() => actions.togglePlay()} />
        <IconButton icon="step" label="Single step" shortcut="." onClick={() => actions.step()} />
        <IconButton icon="reset" label="Reset" shortcut="R" onClick={() => actions.reset()} />
        <SpeedControl />
        {!narrow.value && <SoundButton />}
      </div>
      {narrow.value && <PanelButtons />}
      <div class="transport-tools" role="group" aria-label="Tools">
        {TOOLS.map((t) => (
          <IconButton
            key={t.id} icon={t.id === 'blast' ? state.toolOptions.value.blast.kind : t.id} label={t.name} shortcut={t.shortcut}
            class={usable !== null && !usable.includes(t.id) ? 'is-away' : ''} pressed={t.id === tool} expanded={t.id === tool && open} disabled={usable !== null && !usable.includes(t.id)} onClick={() => choose(t.id)}
          >
            <span class="tool-name">{t.name}</span>
          </IconButton>
        ))}
      </div>
      {open && <ToolSlip key={tool} info={TOOLS.find((t) => t.id === tool)!} dock={dock} />}
    </div>
  );
}

/** Off until it is asked for. On a small screen the dock has no room for it, and it stands above. */
export function SoundButton({ tip }: { tip?: 'below' }): JSX.Element {
  const { state, actions } = useUi();
  const on = state.sound.value;
  return <IconButton icon={on ? 'sound' : 'silence'} label={on ? 'Sound off' : 'Sound on'} shortcut="U" pressed={on} {...(tip && { tip })} onClick={() => actions.setSound(!on)} />;
}

/** Small screens: the ways to everything that is not on the page, where the thumb is. */
function PanelButtons(): JSX.Element {
  const { ui } = useUi().state;
  return (
    <nav class="transport-panels" aria-label="Panels">
      <IconButton icon="plates" label="Index of plates" onClick={() => void (ui.overlay.value = 'plates')}><span class="tool-name">Index</span></IconButton>
      <IconButton icon="plot" label="Measurements" expanded={ui.instrumentsOpen.value} onClick={() => void (ui.instrumentsOpen.value = !ui.instrumentsOpen.value)}><span class="tool-name">Plots</span></IconButton>
      <IconButton icon="tune" label="Inspector" expanded={ui.inspector.value !== null} onClick={() => void (ui.inspector.value = ui.inspector.value ? null : 'solver')}><span class="tool-name">Solver</span></IconButton>
    </nav>
  );
}

/** A native select: five rarely changed values, and it works everywhere. The label over it shows the fraction. */
function SpeedControl(): JSX.Element {
  const { state, actions } = useUi();
  const speed = state.speed.value, slow = state.slow.value;
  return (
    <label class={`speed icon-button tip-above${slow ? ' is-slow' : ''}`}>
      {slow ? <span>slow</span> : <SpeedLabel speed={speed} />}
      <select
        aria-label="Speed" value={String(speed)}
        onChange={(e) => {
          const chosen = SPEEDS.find((s) => String(s) === e.currentTarget.value);
          if (chosen) actions.setSpeed(chosen);
        }}
      >
        {SPEEDS.map((s) => <option key={s} value={String(s)}>{s < 1 ? `1/${1 / s} speed` : s === 1 ? 'Real time' : 'Double speed'}</option>)}
      </select>
      <span class="tip" aria-hidden="true">Speed</span>
    </label>
  );
}

function ToolSlip({ info, dock }: { info: ToolInfo; dock: { current: HTMLDivElement | null } }): JSX.Element {
  const { ui, playing, exercise } = useUi().state, inspecting = ui.inspector.value !== null;
  const ref = useSheet<HTMLDivElement>(true, () => void (ui.toolOptionsOpen.value = false));
  // At the right edge, because what one works on is in the middle. Where a panel is open there, above the tool's own button.
  useLayoutEffect(() => {
    const place = (): void => {
      const button = dock.current?.querySelector<HTMLElement>('.transport-tools [aria-pressed="true"]'), slip = ref.current;
      if (!button || !slip || !dock.current) return;
      const box = dock.current.getBoundingClientRect(), target = button.getBoundingClientRect(), width = slip.offsetWidth;
      const centred = target.left + target.width / 2 - box.left - width / 2, margin = window.innerHeight - box.bottom;
      slip.style.left = `${inspecting ? Math.max(-1, Math.min(centred, box.width - width - 1)) : window.innerWidth - margin - width - box.left}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [inspecting]);
  return (
    <div class="tool-slip slip" ref={ref} role="group" aria-label={`${info.name} options`}>
      <SheetGrip />
      <h3 class="sheet-hold">{info.name}</h3>
      <p>{instruction(info, playing.value)}</p>
      {!exercise.value?.info.options?.[info.id as ConfigurableTool] && <ToolForm tool={info.id} />}
    </div>
  );
}

function Field({ label, value, scale, unit, onChange }: { label: string; value: number; scale: Scale; unit: string; onChange(value: number): void }): JSX.Element {
  return (
    <div class="field">
      <span class="field-name">{label}</span>
      <Slider label={label} value={value} scale={scale} onChange={onChange} />
      <NumberField label={label} value={value} scale={scale} onChange={onChange} unit={unit} />
    </div>
  );
}

const SPEED_SCALE = linearScale(1, 100, 1);
const MASS_SCALE = logScale(0.1, 50_000);
const SIZE_SCALE = logScale(0.05, 5);
const DENSITY_SCALE = logScale(10, 20_000);
const RADIUS_SCALE = logScale(0.2, 50);
const STRENGTH_SCALE = logScale(0.5, 100);

/** What walls are built of, and below it what rolls or lies about. */
const shapes: readonly Choice<ToolOptions['spawn']['shape']>[] = [
  { value: 'box', label: 'Cube', icon: 'box' }, { value: 'brick', label: 'Brick', icon: 'brick' }, { value: 'plank', label: 'Plank', icon: 'plank' },
  { value: 'plate', label: 'Plate', icon: 'plate' }, { value: 'wedge', label: 'Wedge', icon: 'wedge' }, { value: 'pyramid', label: 'Pyramid', icon: 'pyramid' },
  { value: 'sphere', label: 'Sphere', icon: 'sphere' }, { value: 'capsule', label: 'Capsule', icon: 'capsule' }, { value: 'drum', label: 'Drum', icon: 'drum' },
  { value: 'coin', label: 'Coin', icon: 'coin' }, { value: 'gem', label: 'Gem', icon: 'gem' }, { value: 'rock', label: 'Rock', icon: 'rock' },
];
const fields: readonly Choice<ToolOptions['blast']['kind']>[] = [
  { value: 'blast', label: 'Blast', icon: 'blast' }, { value: 'attract', label: 'Attract', icon: 'attract' },
  { value: 'vortex', label: 'Vortex', icon: 'vortex' }, { value: 'wind', label: 'Wind', icon: 'wind' },
];
const links: readonly Choice<ToolOptions['link']['kind']>[] = ([['ball', 'Ball'], ['hinge', 'Hinge'], ['weld', 'Weld'], ['rope', 'Rope'], ['spring', 'Spring']] as const)
  .map(([value, label]) => ({ value, label, icon: value satisfies IconName }));
const materials = (Object.keys(SPAWN_MATERIALS) as SpawnMaterialId[]).map((value) => ({ value, label: SPAWN_MATERIALS[value].label }));

function ToolForm({ tool }: { tool: ToolId }): ComponentChildren {
  const { state, actions } = useUi();
  const all = state.toolOptions.value;
  switch (tool) {
    case 'throw':
      return (
        <>
          <Field label="Speed" value={all.throw.speed} scale={SPEED_SCALE} unit="m/s" onChange={(speed) => actions.setToolOptions('throw', { speed })} />
          <Field label="Mass" value={all.throw.mass} scale={MASS_SCALE} unit="kg" onChange={(mass) => actions.setToolOptions('throw', { mass })} />
        </>
      );
    case 'spawn':
      return (
        <>
          <Choices look="tiles" label="Shape" value={all.spawn.copy ? null : all.spawn.shape} choices={shapes} onChange={(shape) => actions.setToolOptions('spawn', { shape, copy: null })} />
          <Choices label="Material" value={all.spawn.copy ? null : all.spawn.material} choices={materials} onChange={(material) => actions.setToolOptions('spawn', { material, density: SPAWN_MATERIALS[material].density, copy: null })} />
          <Field label="Size" value={all.spawn.size} scale={SIZE_SCALE} unit="m" onChange={(size) => actions.setToolOptions('spawn', { size })} />
          <Field label="Density" value={all.spawn.density} scale={DENSITY_SCALE} unit="kg/m³" onChange={(density) => actions.setToolOptions('spawn', { density })} />
          <div class="piece-row">
            <Check label="Fixed in place" checked={all.spawn.fixed} onChange={(fixed) => actions.setToolOptions('spawn', { fixed })} />
            <button type="button" class="link" onClick={() => actions.turnPiece(false)}>Turn <kbd>E</kbd></button>
            <button type="button" class="link" onClick={() => actions.turnPiece(true)}>Tip <kbd>Shift E</kbd></button>
          </div>
        </>
      );
    case 'blast':
      return (
        <>
          <Choices look="tiles" label="Field" value={all.blast.kind} choices={fields} onChange={(kind) => actions.setToolOptions('blast', { kind })} />
          <Field label="Radius" value={all.blast.radius} scale={RADIUS_SCALE} unit="m" onChange={(radius) => actions.setToolOptions('blast', { radius })} />
          <Field label="Strength" value={all.blast.strength} scale={STRENGTH_SCALE} unit="m/s" onChange={(strength) => actions.setToolOptions('blast', { strength })} />
        </>
      );
    case 'link':
      return <Choices look="tiles" label="Kind of link" value={all.link.kind} choices={links} onChange={(kind) => actions.setToolOptions('link', { kind })} />;
    case 'grab':
    case 'cut':
    case 'remove':
      return null;
  }
}
