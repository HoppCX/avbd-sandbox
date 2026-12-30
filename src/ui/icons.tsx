// One set of line icons on a 24-unit grid: 1.5 stroke, round joins.
// Filled dots mark bodies and points of contact; dashes mark motion or something that is about to go.
import type { ComponentChildren, JSX } from 'preact';

const art = {
  play: <path d="M8 5.2v13.6L19 12z" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.4" />,
  step: <><path d="M6 5.8v12.4L15 12z" /><path d="M18.2 5.5v13" stroke-width="2" /></>,
  rewind: <><path d="M12.4 6.2 5 12l7.4 5.8z" /><path d="M20 6.2 12.6 12l7.4 5.8z" /></>,
  reset: <><path d="M5.2 13.2a7 7 0 1 0 1.9-6" /><path d="M6.6 3.2 6.8 7.6l4.3-.4" /></>,

  sound: <><path d="M4 9.6h3.4L12 5.6v12.8l-4.6-4H4z" /><path d="M15.2 9.2a4 4 0 0 1 0 5.6M17.8 6.8a7.4 7.4 0 0 1 0 10.4" /></>,
  silence: <><path d="M4 9.6h3.4L12 5.6v12.8l-4.6-4H4z" /><path d="m15.6 9.6 4.8 4.8M20.4 9.6l-4.8 4.8" /></>,

  // An open hand, seen from the back.
  grab: <path d="M8.2 13.4V6.6a1.45 1.45 0 0 1 2.9 0v4.6M11.1 10.8V5a1.45 1.45 0 0 1 2.9 0v5.9M14 10.9V6.2a1.4 1.4 0 0 1 2.8 0v5.2M16.8 11V8.6a1.3 1.3 0 0 1 2.6 0v5.6c0 4-2.5 6.6-6.2 6.6-2.9 0-4.6-1.2-6-3.6l-2.6-4.6c-.9-1.6 1-2.9 2.2-1.5l1.4 1.7" />,
  throw: <><path d="M3.6 19.2C5.4 11.4 9.6 7 15.4 6.2" stroke-dasharray="2.6 2.6" /><circle cx="18.2" cy="6.8" r="2.9" /><path d="M3.6 19.2h5" /></>,
  spawn: <><path d="m10.4 7.2 6.2 3.4v6.8l-6.2 3.4-6.2-3.4v-6.8z" /><path d="m4.2 10.6 6.2 3.4 6.2-3.4M10.4 14v6.8" /><path d="M18.6 2.8v5.6M15.8 5.6h5.6" /></>,
  cut: <><circle cx="6.4" cy="7" r="2.6" /><circle cx="6.4" cy="17" r="2.6" /><path d="m8.6 8.4 11.6 8.2M8.6 15.6l11.6-8.2" /></>,
  link: <><circle cx="6" cy="17.4" r="2.8" /><circle cx="18" cy="6.6" r="2.8" /><path d="m8.2 15.5 7.6-7" /></>,
  remove: <><path d="M5 5h14v14H5z" stroke-dasharray="2.8 2.8" stroke-dashoffset="1.4" /><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6" /></>,

  blast: <><circle cx="12" cy="12" r="1.7" class="dot" /><path d="M12 7.6V3.2M12 20.8v-4.4M16.4 12h4.4M3.2 12h4.4M15.2 8.8l2.4-2.4M6.4 17.6l2.4-2.4M15.2 15.2l2.4 2.4M6.4 6.4l2.4 2.4" /></>,
  attract: <><circle cx="12" cy="12" r="1.7" class="dot" /><path d="M12 3v4.8M10.2 6.2 12 8l1.8-1.8M12 21v-4.8M10.2 17.8 12 16l1.8 1.8M3 12h4.8M6.2 10.2 8 12l-1.8 1.8M21 12h-4.8M17.8 10.2 16 12l1.8 1.8" /></>,
  vortex: <path d="M12 12c.2-1.5 2.6-1.4 2.8.5.2 2.3-2.2 3.6-4.2 3-2.8-.8-3.7-4-2.3-6.4 1.8-3 6-3.6 8.7-1.3 3.3 2.8 3.3 8-.2 11.2" />,
  wind: <path d="M3.4 9.2h10.2a2.4 2.4 0 1 0-2.3-3.1M3.4 13h14.2a2.5 2.5 0 1 1-2.4 3.3M3.4 16.8h7" />,

  box: <path d="m12 3.8 7.2 4v8.4l-7.2 4-7.2-4V7.8zM4.8 7.8l7.2 4 7.2-4M12 11.8v8.4" />,
  brick: <path d="m3.4 10.4 6.4-3.4 10.8 4.6v4.2l-6.4 3.4L3.4 14.6zM3.4 10.4l10.8 4.6 6.4-3.4M14.2 15v4.2" />,
  plank: <path d="m2.8 9.6 2.6-1.4 15.8 7v1.4l-2.6 1.4-15.8-7zM2.8 9.6l15.8 7 2.6-1.4M18.6 16.6V18" />,
  plate: <path d="M12 6.2 21 11v1.8l-9 4.8-9-4.8V11zM3 11l9 4.8 9-4.8M12 15.8v1.8" />,
  sphere: <><circle cx="12" cy="12" r="8" /><path d="M4.2 13.4c3.8 2.9 11.8 2.9 15.6 0" /></>,
  capsule: <><path d="M7.5 8.3a4.5 4.5 0 0 1 9 0v7.4a4.5 4.5 0 0 1-9 0z" /><path d="M7.5 9.4c2 1.5 7 1.5 9 0" /></>,
  wedge: <path d="M4.2 8.2 9 5.6l11 9.2-4.8 2.6zM4.2 8.2v9.2h11M15.2 17.4 4.2 8.2" />,
  pyramid: <path d="M12 4.2 3.6 14.8l9.6 4.8 7.2-6.2zM12 4.2l1.2 15.4" />,
  drum: <><ellipse cx="12" cy="6.4" rx="6" ry="2.6" /><path d="M6 6.4v11.2c0 1.4 2.7 2.6 6 2.6s6-1.2 6-2.6V6.4M6 12c0 1.4 2.7 2.6 6 2.6s6-1.2 6-2.6" /></>,
  coin: <><ellipse cx="12" cy="11" rx="8.6" ry="4.4" /><path d="M3.4 11v2.4c0 2.4 3.8 4.4 8.6 4.4s8.6-2 8.6-4.4V11" /></>,
  gem: <path d="M7.4 5.4h9.2l4.2 4.8L12 19.8 3.2 10.2zM3.2 10.2h17.6M8.6 10.2 12 19.8l3.4-9.6M7.4 5.4l1.2 4.8L12 5.4l3.4 4.8 1.2-4.8" />,
  rock: <path d="m8.6 5.8 6.2-.6 5.2 5-.6 6.4-6.2 2.6-7.8-1.6L3.4 12zM8.6 5.8l1.8 5.4 6-.8 3.6-.2M10.4 11.2l-7 .8M10.4 11.2l2.8 8M16.4 10.4l-1.6-5.2" />,

  ball: <><circle cx="5.6" cy="12" r="2.6" /><circle cx="18.4" cy="12" r="2.6" /><path d="M8.2 12h2M13.8 12h2" /><circle cx="12" cy="12" r="1.7" class="dot" /></>,
  weld: <><path d="M3.6 8h8.4v8H3.6zM12 8h8.4v8H12z" /><path d="m10.2 10 3.6 1.4-3.6 1.3 3.6 1.3" /></>,
  hinge: <><path d="M4 5v14M4 12h5.4" /><circle cx="12" cy="12" r="2.6" /><path d="m14.2 10.6 6-3.6M20.4 11.4a9 9 0 0 1-1.6 5" /></>,
  rope: <><circle cx="5" cy="7" r="1.7" class="dot" /><circle cx="19" cy="7" r="1.7" class="dot" /><path d="M5.6 8.4c2 9.4 10.8 9.4 12.8 0" /></>,
  spring: <path d="M3 12h2.6l1.5-4.2 3 8.4 3-8.4 3 8.4 1.6-4.2H21" />,

  grid: <path d="M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z" />,
  more: <><circle cx="5.6" cy="12" r="1.5" class="dot" /><circle cx="12" cy="12" r="1.5" class="dot" /><circle cx="18.4" cy="12" r="1.5" class="dot" /></>,
  day: <><circle cx="12" cy="12" r="4" /><path d="M12 3.4v2.2M12 18.4v2.2M3.4 12h2.2M18.4 12h2.2M5.9 5.9l1.6 1.6M16.5 16.5l1.6 1.6M18.1 5.9l-1.6 1.6M7.5 16.5l-1.6 1.6" /></>,
  night: <path d="M19.4 14.2A7.8 7.8 0 0 1 9.8 4.6a7.8 7.8 0 1 0 9.6 9.6z" />,
  hide: <><path d="M9.6 5.9A9.6 9.6 0 0 1 12 5.6c5 0 8 4 9 6.4a12 12 0 0 1-2.4 3.5M14.2 14.3a3.2 3.2 0 0 1-4.5-4.5M6.4 7.3A12.2 12.2 0 0 0 3 12c1 2.4 4 6.4 9 6.4a9 9 0 0 0 4.2-1M4 4l16 16" /></>,
  book: <path d="M12 6.8C10.4 5.4 7.600 5 4 5.200v12.600c3.600-.2 6.4.2 8 1.600 1.600-1.400 4.400-1.800 8-1.600V5.200c-3.600-.2-6.4.2-8 1.600zM12 6.8v12.600" />,
  info: <><circle cx="12" cy="12" r="8" /><path d="M12 11.2v5" /><circle cx="12" cy="8" r="1.1" class="dot" /></>,
  plot: <><path d="M4.4 4.6v14.8h15.2" /><path d="m7.4 15.4 3.6-5.2 3 2.6 5-7" /></>,
  tune: <><path d="M4 7.4h8.2M17 7.4h3M4 16.6h3M11.8 16.6H20" /><circle cx="14.6" cy="7.4" r="2.3" /><circle cx="9.4" cy="16.6" r="2.3" /></>,
  share: <><path d="M13 5.2h6v6M18.6 5.6l-8 8" /><path d="M10.4 6.6H5.2v12.2h12.2v-5.2" /></>,
  save: <path d="M12 3.6v11M7.8 10.6l4.2 4.2 4.2-4.2M4.4 16.4v3.8h15.2v-3.8" />,
  open: <path d="M12 15V4M7.8 8 12 3.8 16.2 8M4.4 16.4v3.8h15.2v-3.8" />,
  camera: <><path d="M3.6 7.8h4l1.6-2.4h5.6l1.6 2.4h4v11H3.6z" /><circle cx="12" cy="13" r="3.4" /></>,
  record: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.2" class="dot" /></>,
  replay: <><path d="M4.5 5.5h15v13h-15zM8 5.5v13M16 5.5v13M4.5 9.8H8M4.5 14.2H8M16 9.8h3.5M16 14.2h3.5" /></>,
  stop: <><circle cx="12" cy="12" r="8" /><path d="M9.2 9.2h5.6v5.6H9.2z" class="dot" /></>,
  home: <><path d="M4 8.4V4.6h3.8M20 8.4V4.6h-3.8M4 15.6v3.8h3.8M20 15.6v3.8h-3.8" /><circle cx="12" cy="12" r="3" /></>,
  help: <><path d="M8.8 9.2c0-4.3 6.6-4.1 6.6-.2 0 2.6-3.3 2.7-3.3 5.4" /><circle cx="12.1" cy="18" r="1.1" class="dot" /></>,
  // One picture, two versions of a body: solid on one side, dashed on the other.
  compare: <><path d="M12 3.2v17.6" /><path d="M12 7H4.6v10H12" /><path d="M12 7h7.4v10H12" stroke-dasharray="2.4 2.4" /></>,
  search: <><circle cx="10.6" cy="10.6" r="5.8" /><path d="m15 15 5 5" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  prev: <path d="m14.6 5.6-6.4 6.4 6.4 6.4" />,
  next: <path d="m9.4 5.6 6.4 6.4-6.4 6.4" />,
  up: <path d="m5.6 14.6 6.4-6.4 6.4 6.4" />,
  down: <path d="m5.6 9.4 6.4 6.4 6.4-6.4" />,
  expand: <path d="M13.6 5H19v5.4M19 5l-6.2 6.2M10.4 19H5v-5.4M5 19l6.2-6.2" />,
  shrink: <path d="M19 10.6h-5.6V5M13.4 10.6 19.4 4.6M5 13.4h5.6V19M10.6 13.4l-6 6" />,
} satisfies Record<string, ComponentChildren>;

export type IconName = keyof typeof art;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }): JSX.Element {
  return (
    <svg class="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      {art[name]}
    </svg>
  );
}
