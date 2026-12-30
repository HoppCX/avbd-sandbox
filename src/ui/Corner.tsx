import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';
import { scaleBar } from './format.ts';
import { Icon } from './icons.tsx';

/** Bottom right: how large things are and from where one looks at them. */
export function Corner(): JSX.Element {
  return (
    <div class="corner-view">
      <ScaleBar />
      <ReturnView />
      <Axes />
    </div>
  );
}

/** The way back to the opening view, offered once the person has left it. */
export function ReturnView({ named = false }: { named?: boolean }): JSX.Element | null {
  const { state, actions } = useUi();
  if (!state.strayed.value) return null;
  return named
    ? <button type="button" class="return-view slip" onClick={() => actions.resetCamera()}><Icon name="home" size={20} /> Reset view</button>
    : <IconButton icon="home" label="Reset view" shortcut="C" onClick={() => actions.resetCamera()} />;
}

function ScaleBar(): JSX.Element | null {
  const bar = scaleBar(useUi().state.pixelsPerMetre.value, 90);
  if (!bar) return null;
  return (
    <div class="scale-bar" role="img" aria-label={`Scale bar: ${bar.label}`}>
      <span>{bar.label}</span>
      <div style={{ width: `${bar.pixels.toFixed(1)}px` }} />
    </div>
  );
}

/** Pixels from the middle to the ends of the axes, and that a pointer moves before it turns the view instead of choosing one. */
const ARM = 27, SLOP = 4;
const TOP = 1.54;
/** The directions that one can look from. From below there is only the floor to see. */
const ENDS = [
  { axis: 'x', name: 'the right', at: [1, 0, 0], yaw: Math.PI / 2, pitch: 0 }, { axis: 'y', name: 'above', at: [0, 1, 0], yaw: null, pitch: TOP }, { axis: 'z', name: 'the front', at: [0, 0, 1], yaw: 0, pitch: 0 },
  { axis: 'x', name: 'the left', at: [-1, 0, 0], yaw: -Math.PI / 2, pitch: 0 }, { axis: 'z', name: 'behind', at: [0, 0, -1], yaw: Math.PI, pitch: 0 },
] as const;

/** The three axes as they lie in the picture. Dragging turns the view, a click on an end looks along that axis. */
function Axes(): JSX.Element {
  const { state, actions } = useUi(), { yaw, pitch } = state.heading.value;
  const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const ends = ENDS.map((end) => {
    const [x, y, z] = end.at;
    return { ...end, x: (x * cy - z * sy) * ARM, y: -(y * cp - (x * sy + z * cy) * sp) * ARM, near: (x * sy + z * cy) * cp + y * sp, positive: x + y + z > 0 };
  }).sort((a, b) => a.near - b.near);
  const look = (end: (typeof ENDS)[number]): void => actions.lookFrom(end.yaw, end.pitch);
  return (
    <svg
      class="axes" viewBox="-40 -40 80 80" width="80" height="80" role="group" aria-label="Look along an axis"
      onPointerDown={(e) => { if (e.button === 0) drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId || (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < SLOP)) return;
        if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
        actions.orbit(e.clientX - d.x, e.clientY - d.y);
        Object.assign(d, { x: e.clientX, y: e.clientY, moved: true });
      }}
      onLostPointerCapture={() => { drag.current = null; }}
    >
      <circle r="38" class="axes-ground" />
      {ends.map((end) => (
        <g
          key={end.name} class={`axis is-${end.axis}${end.positive ? '' : ' is-negative'}`} style={{ opacity: (0.72 + 0.28 * end.near).toFixed(2) }} role="button" tabIndex={0} aria-label={`From ${end.name}`}
          onClick={() => { if (!drag.current?.moved) look(end); drag.current = null; }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); look(end); } }}
        >
          <title>{`From ${end.name}`}</title>
          {end.positive && <line x2={(end.x * 0.72).toFixed(1)} y2={(end.y * 0.72).toFixed(1)} />}
          <circle cx={end.x.toFixed(1)} cy={end.y.toFixed(1)} r={end.positive ? 8 : 4.5} />
          {end.positive && <text x={end.x.toFixed(1)} y={(end.y + 3.4).toFixed(1)}>{end.axis}</text>}
        </g>
      ))}
    </svg>
  );
}
