import type { JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { SPAWN_MATERIALS, SPEEDS, type ConfigurableTool, type SpawnMaterialId, type Speed, type ToolId, type ToolOptions, usableTools } from '../app/state.ts';
import { useUi } from './context.ts';
import { Check, Choices, IconButton, NumberField, Slider, type Choice } from './controls.tsx';
import type { IconName } from './icons.tsx';
import { useLinger } from './linger.ts';
import { narrow } from './media.ts';
import { SheetGrip, useSheet } from './sheet.tsx';
import { RewindButton, TimeBar } from './TimeBar.tsx';
import { linearScale, logScale, type Scale } from './scales.ts';
import { chooseTool, hasOptions, instruction, TOOLS } from './tools.ts';

/** 1/8 as a proper case fraction: the fonts have no single glyph for it. */
export function SpeedLabel({ speed }: { speed: Speed }): JSX.Element {
  if (speed >= 1) return <>{speed}<span class="times">×</span></>;
  return <><span class="fraction"><sup>1</sup>⁄<sub>{1 / speed}</sub></span><span class="times">×</span></>;
}

/** What builds a scene rather than plays with it. In a large window these tools wait behind a button of their own. */
const BUILDING: readonly ToolId[] = ['spawn', 'link', 'remove'];

export function Transport(): JSX.Element {
  const { state, actions } = useUi();
  const { ui } = state;
  const playing = state.playing.value, small = narrow.value;
  const usable = usableTools(state), tool = state.tool.value;
  /** A figure of the Lab has only the tools that work in it, and an exercise those that it may be solved with, used up or not. */
  const given = state.exercise.value?.info.tools, offered = given ? TOOLS.filter((t) => t.id in given) : usable ? TOOLS.filter((t) => usable.includes(t.id)) : TOOLS;
  const folded = !small && !usable && !ui.building.value && !BUILDING.includes(tool);
  const tools = folded ? offered.filter((t) => !BUILDING.includes(t.id)) : offered;
  const open = ui.toolOptionsOpen.value;
  const [options, leaving] = useLinger(open && hasOptions(state, tool) ? tool : null);
  const dock = useRef<HTMLDivElement>(null);
  const build = (): void => {
    ui.building.value = true;
    chooseTool(state, actions, 'spawn');
    ui.toolOptionsOpen.value = true;
    state.notice.value = null;
  };

  return (
    <div class="transport slip" ref={dock}>
      <TimeBar />
      <div class="transport-time" role="group" aria-label="Time">
        {small && <RewindButton />}
        <IconButton icon="reset" label="Reset" shortcut="R" onClick={() => actions.reset()} />
        <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} shortcut={state.sceneKeys.value.includes(' ') ? 'K' : 'Space'} class="is-primary" onClick={() => actions.togglePlay()} />
        {/* A thumb asks for the way back rather than for a sixtieth of a second. */}
        {!small && <IconButton icon="step" label="Single step" shortcut="." onClick={() => actions.step()} />}
        <SpeedControl />
      </div>
      {small && <PanelButtons />}
      <div class="transport-tools" role="group" aria-label="Tools">
        {tools.map((t) => (
          <IconButton
            key={t.id} icon={t.id === 'blast' ? state.toolOptions.value.blast.kind : t.id} label={t.name} shortcut={t.shortcut} hint={t.id === tool && hasOptions(state, t.id) ? `${t.name} options` : undefined}
            class={BUILDING.includes(t.id) ? 'is-building' : ''} disabled={usable?.includes(t.id) === false} pressed={t.id === tool} expanded={t.id === tool && hasOptions(state, t.id) ? open : undefined} onClick={() => chooseTool(state, actions, t.id)}
          >
            <span class="tool-name">{t.name}</span>
          </IconButton>
        ))}
        {folded && <IconButton icon="spawn" label="Build" hint="Set, link and remove bodies" class="is-building" onClick={build}><span class="tool-name">Build</span></IconButton>}
      </div>
      {options && <ToolSlip key={options} tool={options} leaving={leaving} dock={dock} />}
    </div>
  );
}

/** Small screens: the ways to everything that is not on the page, where the thumb is. */
function PanelButtons(): JSX.Element {
  const { ui } = useUi().state;
  return (
    <nav class="transport-panels" aria-label="Panels">
      <IconButton icon="grid" label="Scenes" onClick={() => void (ui.browser.value = true)}><span class="tool-name">Scenes</span></IconButton>
      <IconButton icon="plot" label="Measurements" expanded={ui.instrumentsOpen.value} onClick={() => void (ui.instrumentsOpen.value = !ui.instrumentsOpen.value)}><span class="tool-name">Plots</span></IconButton>
      <IconButton icon="tune" label="Scene, solver and view" expanded={ui.inspector.value !== null} onClick={() => void (ui.inspector.value = ui.inspector.value ? null : 'scene')}><span class="tool-name">Adjust</span></IconButton>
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

function ToolSlip({ tool, leaving, dock }: { tool: ConfigurableTool; leaving: boolean; dock: { current: HTMLDivElement | null } }): JSX.Element {
  const info = TOOLS.find((t) => t.id === tool)!;
  const { state } = useUi();
  const ref = useSheet<HTMLDivElement>(true, () => void (state.ui.toolOptionsOpen.value = false));
  // Above the tool's own button, and never off the window.
  useLayoutEffect(() => {
    const place = (): void => {
      const button = dock.current?.querySelector<HTMLElement>('.transport-tools [aria-pressed="true"]'), slip = ref.current;
      if (!button || !slip || !dock.current) return;
      const box = dock.current.getBoundingClientRect(), target = button.getBoundingClientRect(), width = slip.offsetWidth;
      const margin = window.innerHeight - box.bottom, centred = target.left + target.width / 2 - width / 2;
      slip.style.left = `${Math.max(margin, Math.min(centred, window.innerWidth - margin - width)) - box.left}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);
  return (
    <div class={`tool-slip slip${leaving ? ' is-leaving' : ''}`} ref={ref} role="group" aria-label={`${info.name} options`}>
      <SheetGrip />
      <h3 class="sheet-hold">{info.name}</h3>
      <p>{instruction(info, state.playing.value)}</p>
      <ToolForm tool={tool} />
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

function ToolForm({ tool }: { tool: ConfigurableTool }): JSX.Element {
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
            <Check label="Fixed" checked={all.spawn.fixed} onChange={(fixed) => actions.setToolOptions('spawn', { fixed })} />
            <button type="button" class="link" onClick={() => actions.turnPiece(false)}>Turn <kbd>E</kbd></button>
            <button type="button" class="link" onClick={() => actions.turnPiece(true)}>Tip <kbd>Q</kbd></button>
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
  }
}
