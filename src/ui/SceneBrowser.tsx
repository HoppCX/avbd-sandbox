import { useSignal } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { ShelfCard } from '../app/state.ts';
import type { SceneDef } from '../scene/types.ts';
import { useUi } from './context.ts';
import { Marks } from './Exercise.tsx';
import { IconButton, Modal } from './controls.tsx';
import { figureLabel, formatCount } from './format.ts';
import { Icon } from './icons.tsx';
import { coarsePointer, narrow, spacious } from './media.ts';
import { SECTIONS, filterKept, filterScenes, neighbourEntry } from './sections.ts';

/**
 * All scenes. In a large window the list stands beside the scene and stays, so that one can go from one to the next and look at each. On a small screen
 * it covers the scene, and makes way for whatever is chosen.
 */
export function SceneBrowser({ leaving = false }: { leaving?: boolean }): JSX.Element {
  const { state, actions } = useUi(), { browser } = state.ui;
  const query = useSignal('');
  const body = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const small = narrow.value;
  const found = filterScenes(state.catalog.value, query.value), kept = filterKept(state.shelf.value, query.value);
  const present = (state.coming.value ?? state.scene.value)?.id;
  const close = (): void => void (browser.value = false);
  const then = (act: () => void) => (): void => {
    if (!spacious.peek()) close();
    act();
  };
  const open = (def: SceneDef): void => then(() => actions.loadScene(def.id))();
  const openKept = (world: ShelfCard): void => then(() => actions.openKept(world.id))();

  // It opens at the scene that one is in, and the search is ready to be typed into.
  useLayoutEffect(() => {
    body.current!.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    if (!small && !coarsePointer.peek()) input.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent): void => {
    const entries = [...(body.current?.querySelectorAll<HTMLButtonElement>('.card') ?? [])], typing = e.target === input.current;
    if (e.key === 'Escape' && !small) {
      e.preventDefault();
      e.stopPropagation();
      if (query.value) query.value = '';
      else close();
    } else if (e.key.startsWith('Arrow') && entries.length > 0) {
      if (typing && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const from = entries.indexOf(document.activeElement as HTMLButtonElement);
      if (from < 0) return entries[0]!.focus();
      const to = neighbourEntry(entries.map((el) => el.getBoundingClientRect()), from, e.key);
      if (to === from && e.key === 'ArrowUp') input.current?.focus();
      else entries[to]!.focus();
    } else if (typing && e.key === 'Enter') {
      if (kept[0] && query.value) openKept(kept[0]);
      else if (found[0]) open(found[0]);
    }
  };

  const list = (
    <div class="browser-body" ref={body} onKeyDown={onKeyDown}>
      <header class="browser-head sheet-hold">
        <label class="filter">
          <Icon name="search" size={18} />
          <input ref={input} type="search" placeholder="Search scenes" aria-label="Search scenes" value={query.value} onInput={(e) => void (query.value = e.currentTarget.value)} />
        </label>
        <IconButton icon="close" label="Close" shortcut="P" tip="below" onClick={close} />
      </header>
      <p class="visually-hidden" role="status">{found.length + kept.length} scenes</p>
      <div class="browser-list scroll">
        {SECTIONS.map((section) => {
          const scenes = found.filter((d) => d.category === section.id), own = section.id === 'own';
          if (scenes.length === 0 && !(own && kept.length > 0)) return null;
          return (
            <section key={section.id}>
              <div class="browser-section">
                <h3>{section.title}</h3>
                {own && <button type="button" class="link" onClick={then(() => actions.openWorld())}>Open a file</button>}
              </div>
              {section.note && <p class="aside">{section.note}</p>}
              <ul>
                {scenes.map((def) => (
                  <li key={def.id}>
                    <Card
                      title={def.title} note={figureLabel(def)} about={def.caption} current={def.id === present} onOpen={() => open(def)} onNear={() => actions.prepareScene(def.id)}
                      picture={own ? <span class="thumb is-empty"><Icon name="spawn" size={30} /></span> : <Thumbnail id={def.id} />}
                    >
                      {state.results.value[def.id] && <Marks of={state.results.value[def.id]!.marks} />}
                    </Card>
                  </li>
                ))}
                {own && kept.map((world) => <Kept key={world.id} world={world} current={present === `mine-${world.id}`} onOpen={() => openKept(world)} onRemove={() => actions.removeKept(world.id)} />)}
              </ul>
            </section>
          );
        })}
        {found.length + kept.length === 0 && <p class="browser-empty">Nothing matches “{query.value}”.</p>}
      </div>
    </div>
  );
  return small
    ? <Modal label="Scenes" class="browser-sheet" onClose={close}>{list}</Modal>
    : <aside class={`browser slip${leaving ? ' is-leaving' : ''}`} aria-label="Scenes">{list}</aside>;
}

function Card({ title, note, about, picture, current, onOpen, onNear, children }: {
  title: string; note: string; about?: string; picture: JSX.Element; current: boolean; onOpen(): void; onNear?(): void; children?: ComponentChildren;
}): JSX.Element {
  return (
    <button type="button" class="card" title={about} aria-current={current ? 'true' : undefined} onPointerEnter={(e) => { if (e.pointerType !== 'touch') onNear?.(); }} onFocus={onNear} onClick={onOpen}>
      {picture}
      <span class="card-title">{title}</span>
      {note && <span class="card-note">{note}</span>}
      {children}
    </button>
  );
}

/** A world of the visitor. Taking it away needs a second press, because nobody else has it. */
function Kept({ world, current, onOpen, onRemove }: { world: ShelfCard; current: boolean; onOpen(): void; onRemove(): void }): JSX.Element {
  const asked = useSignal(false);
  const day = new Date(world.made).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return (
    <li class="kept">
      <Card title={world.title} note={`${day}, ${formatCount(world.bodies)} ${world.bodies === 1 ? 'body' : 'bodies'}`} current={current} onOpen={onOpen} picture={<span class="thumb">{world.picture && <img src={world.picture} alt="" class="is-loaded" />}</span>} />
      <button type="button" class={`link kept-remove${asked.value ? ' is-asked' : ''}`} aria-label={`Delete ${world.title}`} onClick={() => { if (asked.value) onRemove(); else asked.value = true; }} onBlur={() => void (asked.value = false)} onMouseLeave={() => void (asked.value = false)}>
        {asked.value ? 'Really delete?' : 'Delete'}
      </button>
    </li>
  );
}

/** Holds the place of the picture until that is there. */
export function Thumbnail({ id }: { id: string }): JSX.Element {
  const loaded = useSignal(false);
  return <span class="thumb"><img src={`${import.meta.env.BASE_URL}scenes/${id}.webp`} alt="" loading="lazy" decoding="async" class={loaded.value ? 'is-loaded' : ''} onLoad={() => void (loaded.value = true)} /></span>;
}
