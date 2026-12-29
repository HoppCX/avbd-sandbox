import type { JSX } from 'preact';
import { STOPS } from '../app/tour/stops.ts';
import { useUi } from './context.ts';
import { IconButton } from './controls.tsx';

/** While the tour leads: its caption, set below the picture as a journal does, and the few things one can want from it. */
export function TourCaption(): JSX.Element | null {
  const { state, actions } = useUi(), tour = state.tour.value;
  if (!tour || (tour.mode !== 'playing' && tour.mode !== 'paused')) return null;
  const paused = tour.mode === 'paused';
  return (
    <section class="tour" aria-label="Guided tour">
      <div class="tour-text" aria-live="polite">
        <p key={tour.text}>{tour.figure && <b>{tour.figure}. </b>}{tour.text}</p>
      </div>
      <div class="tour-controls">
        <IconButton icon="prev" label="Back" shortcut="ArrowLeft" onClick={() => actions.tour('back')} />
        <IconButton icon={paused ? 'play' : 'pause'} label={paused ? 'Go on' : 'Pause'} shortcut="Space" onClick={() => actions.tour('toggle')} />
        <IconButton icon="next" label="Forward" shortcut="ArrowRight" onClick={() => actions.tour('forward')} />
        <span class="tour-place" role="img" aria-label={`Stop ${tour.stop + 1} of ${tour.count}`}>
          {STOPS.map((s, i) => <i key={s.scene} class={i < tour.stop ? 'is-past' : i === tour.stop ? 'is-now' : ''} />)}
        </span>
        <IconButton icon="close" label="Leave the tour" shortcut="Escape" onClick={() => actions.tour('leave')} />
      </div>
    </section>
  );
}

/** Once the visitor has taken over, or has seen it all: the way back into the tour, or out of it. */
export function TourSlip(): JSX.Element | null {
  const { state, actions } = useUi(), tour = state.tour.value;
  if (!tour || !state.ui.visible.value || state.ui.toolOptionsOpen.value || (tour.mode !== 'aside' && tour.mode !== 'over')) return null;
  const over = tour.mode === 'over';
  return (
    <div class="welcome tour-slip slip">
      <p>
        {over ? 'That was the tour. ' : 'It is yours. The tour waits. '}
        {over
          ? <button type="button" class="link" onClick={() => { actions.tour('leave'); state.ui.overlay.value = 'plates'; }}>See all plates</button>
          : <button type="button" class="link" onClick={() => actions.tour('toggle')}>Go on with it</button>}
      </p>
      <IconButton icon="close" label="Leave the tour" onClick={() => actions.tour('leave')} />
    </div>
  );
}
