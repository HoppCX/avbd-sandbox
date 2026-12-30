import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { ShelfCard } from '../app/state.ts';
import type { SceneDef } from '../scene/types.ts';
import { EXERCISES } from '../exercises/list.ts';
import { useUi } from './context.ts';
import { Marks } from './Exercise.tsx';
import { IconButton, Modal } from './controls.tsx';
import { figureLabel, formatCount } from './format.ts';
import { Icon } from './icons.tsx';
import { calm, coarsePointer } from './media.ts';
import { SECTIONS, filterKept, filterScenes, neighbourEntry } from './plates.ts';

/** Milliseconds. */
const LAUNCH = 420;

/** The scene gallery, laid out as a journal's list of figures. */
export function PlateIndex(): JSX.Element {
  const { state, actions } = useUi();
  const query = useSignal('');
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const catalog = state.catalog.value;
  const results = state.results.value, solved = EXERCISES.filter((e) => results[e.id]).length;
  const found = filterScenes(catalog, query.value), kept = filterKept(state.shelf.value, query.value);
  const close = () => void (state.ui.overlay.value = null);
  const present = state.scene.value?.id;
  const open = (def: SceneDef, from?: Element | null) => {
    if (from) launch(from);
    close();
    actions.loadScene(def.id);
  };
  // Leafing through the plates ends up here: at the place one has come from.
  useLayoutEffect(() => {
    const here = body.current!.querySelector('[aria-current]');
    if (here && here.getBoundingClientRect().bottom > window.innerHeight) here.scrollIntoView({ block: 'center' });
  }, []);

  const openKept = (world: ShelfCard) => {
    close();
    actions.openKept(world.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const entries = [...(body.current?.querySelectorAll<HTMLButtonElement>('.plate') ?? [])];
    const inInput = e.target === input.current;
    if (e.key.startsWith('Arrow') && entries.length > 0) {
      if (inInput && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const from = entries.indexOf(document.activeElement as HTMLButtonElement);
      if (from < 0) return entries[0]!.focus();
      const to = neighbourEntry(entries.map((el) => el.getBoundingClientRect()), from, e.key);
      if (to === from && e.key === 'ArrowUp') input.current?.focus();
      else entries[to]!.focus();
    } else if (inInput && e.key === 'Enter') {
      if (kept[0] && query.value) openKept(kept[0]);
      else if (found[0]) open(found[0]);
    } else if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Backspace' || (e.key.length === 1 && e.key !== ' '))) {
      // Typing anywhere goes to the filter; the key itself lands there because focus moves before it is inserted.
      input.current?.focus();
    }
  };

  return (
    <Modal label="Index of plates" class="index" onClose={close}>
      <div class="page" ref={body} onKeyDown={onKeyDown}>
        <header class="index-head sheet-hold">
          <h2>Index of plates</h2>
          <label class="filter">
            <Icon name="search" size={20} />
            <input ref={input} type="search" placeholder="Filter by name, number or subject" aria-label="Filter plates" autofocus={!coarsePointer.value} value={query.value} onInput={(e) => void (query.value = e.currentTarget.value)} />
          </label>
          <IconButton icon="close" label="Close" shortcut="Esc" tip="below" onClick={close} />
        </header>
        <p class="visually-hidden" role="status">{found.length + kept.length} plates</p>
        {SECTIONS.map((section) => {
          const scenes = found.filter((d) => d.category === section.id);
          const own = section.id === 'own';
          if (scenes.length === 0 && !(own && kept.length > 0)) return null;
          return (
            <section key={section.id} class="index-section">
              <div class="index-section-head">
                <h3>{section.title}</h3>
                {section.note && <p>{section.note}</p>}
                {section.id === 'exercises' && solved > 0 && <p class="index-tally">{solved} of {EXERCISES.length} solved</p>}
                {own && <button type="button" class="link" onClick={() => { close(); actions.openWorld(); }}>Open a file</button>}
              </div>
              <ul>
                {scenes.map((def) => (
                  <li key={def.id}>
                    <button type="button" class="plate" aria-current={def.id === present ? 'true' : undefined}
                      onPointerEnter={(e) => { if (e.pointerType !== 'touch') actions.prepareScene(def.id); }} onFocus={() => actions.prepareScene(def.id)}
                      onClick={(e) => open(def, e.currentTarget.querySelector('.thumb'))}
                    >
                      {own ? <span class="thumb"><span class="thumb-blank" aria-hidden="true"><Icon name="spawn" size={44} /></span></span> : <Thumbnail id={def.id} label={figureLabel(def, catalog)} />}
                      <span class="plate-text">
                        <span class="plate-title">{!own && <b>{figureLabel(def, catalog)}. </b>}<i>{def.title}</i>{results[def.id] && <Marks of={results[def.id]!.marks} />}</span>
                        <span class="plate-caption">{def.caption}</span>
                      </span>
                    </button>
                  </li>
                ))}
                {own && kept.map((world) => <Kept key={world.id} world={world} current={present === `mine-${world.id}`} onOpen={() => openKept(world)} onRemove={() => actions.removeKept(world.id)} />)}
              </ul>
            </section>
          );
        })}
        {found.length + kept.length === 0 && <p class="index-empty">No plate matches “{query.value}”.</p>}
      </div>
    </Modal>
  );
}

/** A world of the visitor. Taking it away needs a second press, because nobody else has it. */
function Kept({ world, current, onOpen, onRemove }: { world: ShelfCard; current: boolean; onOpen(): void; onRemove(): void }): JSX.Element {
  const asked = useSignal(false);
  const day = new Date(world.made).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  return (
    <li class="kept">
      <button type="button" class="plate" aria-current={current ? 'true' : undefined} onClick={onOpen}>
        <span class="thumb">{world.picture && <img src={world.picture} alt="" class="is-loaded" />}</span>
        <span class="plate-text">
          <span class="plate-title"><i>{world.title}</i></span>
          <span class="plate-caption">{day}, {formatCount(world.bodies)} {world.bodies === 1 ? 'body' : 'bodies'}</span>
        </span>
      </button>
      <button type="button" class={`link kept-remove${asked.value ? ' is-asked' : ''}`} aria-label={`Delete ${world.title}`} onClick={() => { if (asked.value) onRemove(); else asked.value = true; }} onBlur={() => void (asked.value = false)} onMouseLeave={() => void (asked.value = false)}>
        {asked.value ? 'Really delete?' : 'Delete'}
      </button>
    </li>
  );
}

/** An unprinted plate, with corner marks and its number, until the picture arrives over it. */
export function Thumbnail({ id, label }: { id: string; label: string }): JSX.Element {
  const loaded = useSignal(false);
  return (
    <span class="thumb">
      <span class="thumb-blank" aria-hidden="true">{label.replace(/^\D+/, '')}</span>
      <img src={`${import.meta.env.BASE_URL}plates/${id}.webp`} alt="" loading="lazy" decoding="async" class={loaded.value ? 'is-loaded' : ''} onLoad={() => void (loaded.value = true)} />
    </span>
  );
}

/** The picture that was chosen rises towards the stage and dissolves, while the index makes way for the scene. */
function launch(thumb: Element): void {
  if (calm.peek()) return;
  const box = thumb.getBoundingClientRect(), copy = thumb.cloneNode(true) as HTMLElement;
  copy.classList.add('is-launched');
  Object.assign(copy.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px` });
  document.body.append(copy);
  const dx = (window.innerWidth - box.left - box.right) / 2, dy = (window.innerHeight - box.top - box.bottom) / 2;
  const grown = Math.min(window.innerWidth / box.width, window.innerHeight / box.height) * 0.8;
  copy.animate([{ opacity: 1 }, { translate: `${dx}px ${dy}px`, scale: String(grown), opacity: 0 }], { duration: LAUNCH, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' }).onfinish = () => copy.remove();
}
