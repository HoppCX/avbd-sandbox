// The stops of the tour: what is on, where the camera looks, what is said and what happens when. tests/unit/tour.test.ts checks them against the scenes
// and works out the numbers that the captions give.
//
// The story: what a solver has to do, why that is hard, what the paper changed, what this makes possible, and now you. What is said about the method is
// in the paper (Giles, Diaz and Yuksel 2025): Figs. 1, 6, 7 and 13, sections 3.1, 3.2 and 3.7.
import type { CameraDesc, SolverParams } from '../../scene/types.ts';

/** A view measured from the scene's own opening view, for scenes that come in several sizes. `closer` divides the distance. */
export interface Relative { closer: number; turn: number; tilt?: number }

export interface Beat {
  /** The caption from here on. {blocks} becomes the number of moving bodies without the ball. */
  say?: string;
  /** Where the camera goes, and in how many seconds. Without it, the scene leads the camera. */
  view?: CameraDesc | Relative;
  over?: number;
  /** The move begins here, with a cut. */
  from?: CameraDesc | Relative;
  /** Simulated seconds per second. 1 if nothing is said. */
  pace?: number;
  /** Time first runs backwards to this tick, and the solver changes there. */
  back?: number;
  method?: SolverParams['method'];
  /** The beat lasts until this tick of the scene, and in any case until its caption can have been read. */
  until?: number;
  /** Seconds it lasts at least. */
  seconds?: number;
}

export interface Stop {
  scene: string;
  /** "Fig. 13", where it is one of the paper's. */
  figure?: string;
  options?: Readonly<Record<string, number>>;
  /** What is different on phones and slow computers. */
  light?: Readonly<Record<string, number>>;
  beats: readonly Beat[];
}

export const STOPS: readonly Stop[] = [
  {
    scene: 'wall',
    figure: 'Fig. 13',
    beats: [
      {
        say: 'A wall of 810 bricks, each welded to its neighbours. Time stands still: three stone balls hang in the air before it.',
        from: { target: [0, 1.6, 5], distance: 15, yaw: 0.35, pitch: 0.1 }, view: { target: [0, 1.7, 4.5], distance: 13, yaw: 0.22, pitch: 0.08 }, over: 9, pace: 0,
      },
      {
        say: 'Sixty times a second, a solver has to find a place for every brick at which all the welds hold and no two bricks overlap.',
        // From behind, where the balls come out.
        from: { target: [-1.2, 1.8, 0], distance: 10.5, yaw: 2.45, pitch: 0.08 }, view: { target: [-1.8, 1.7, 0], distance: 8.2, yaw: 2.65, pitch: 0.06 }, over: 9, pace: 0.07, until: 36,
      },
      {
        say: 'Where the force is too great, a weld breaks. Everywhere else the wall must not give at all, and that is the hard part.',
        view: { target: [0, 1.6, 0], distance: 15, yaw: 2.3, pitch: 0.16 }, over: 6, until: 200,
      },
    ],
  },
  {
    scene: 'cards',
    figure: 'Fig. 6',
    beats: [
      {
        say: 'A tower of 126 cards. No glue and no hidden joints: friction alone keeps it up.',
        from: { target: [1.1, 0.7, 0], distance: 4.2, yaw: -0.95, pitch: 0.1 }, view: { target: [0, 2.7, 0], distance: 13, yaw: -0.45, pitch: 0.1 }, over: 6, until: 300,
      },
      {
        say: 'Time turns back, and the same cards meet the older method that this one grew from. It holds them apart with stiff springs, and unless those are tuned with care \u2026',
        view: { target: [0, 2.5, 0], distance: 13, yaw: -0.3, pitch: 0.12 }, over: 5, back: 0, method: 'vbd', pace: 0.5, until: 250,
      },
      {
        say: 'Back once more. The augmented method remembers how much force each contact needed and starts the next step from there. A few passes are enough, and nothing has to be tuned.',
        view: { target: [0, 2.7, 0], distance: 12.5, yaw: -0.7, pitch: 0.12 }, over: 7, back: 0, method: 'avbd', pace: 0.5, until: 300,
      },
      {
        say: 'It stands until something really hits it.',
        view: { target: [0.4, 2.2, 0], distance: 11.5, yaw: -0.5, pitch: 0.14 }, over: 4, until: 470,
      },
    ],
  },
  {
    scene: 'pendulum',
    figure: 'Fig. 7',
    beats: [
      {
        say: 'This ball weighs half a tonne. Every link of the chain that holds it weighs ten grams.',
        from: { target: [4.35, 3.6, 0], distance: 2.6, yaw: 0.45, pitch: 0.05 }, view: { target: [3.7, 3.45, 0], distance: 5.2, yaw: 0.3, pitch: 0.05 }, over: 7, pace: 0.06,
      },
      {
        say: 'That is 50,000 to one. Of all the methods the paper compares, only this one keeps such a chain from stretching.',
        view: { target: [0, 3.2, 0], distance: 13, yaw: 0.12, pitch: 0.05 }, over: 2, until: 400,
      },
    ],
  },
  {
    scene: 'contraption',
    light: { count: 120 },
    beats: [
      { say: 'Now everything at once: contacts, joints, ropes, springs and soft bodies in a single solver. One push on a marble \u2026', until: 590 },
      { say: '\u2026 and from here on nobody touches anything. Dominoes, a lift, a trampoline and a wheel hand the push on.', until: 1200 },
      { say: 'Whatever one stage does wrong, the next one pays for. There is no script: only weight, contact and joints.', until: 1550 },
      { say: 'The trebuchet has the last word.', until: 1880 },
    ],
  },
  {
    scene: 'walker',
    options: { herd: 3 },
    light: { herd: 1 },
    beats: [
      {
        say: 'A beach animal after Theo Jansen. Two cranks drive it; 110 hinges turn their circles into steps.',
        from: { target: [0.2, 1, 0.4], distance: 4, yaw: 1.35, pitch: 0.06 }, view: { target: [0, 1.7, 0.3], distance: 6.5, yaw: 0.9, pitch: 0.08 }, over: 7, until: 420,
      },
      {
        say: 'Nothing moves its feet for it. They push against the sand, slip a little, and climb over driftwood.',
        view: { target: [0, 1.9, 0], distance: 11, yaw: 0.45, pitch: 0.2 }, over: 7, until: 760,
      },
    ],
  },
  {
    scene: 'pile',
    figure: 'Fig. 1',
    options: { count: 10_000 },
    light: { count: 2500 },
    beats: [
      { say: '{blocks} blocks, and nothing between them but contact and friction.', from: { closer: 1.35, turn: -0.35, tilt: -0.2 }, view: { closer: 1.2, turn: -0.2, tilt: -0.14 }, over: 5, pace: 0.12 },
      {
        say: 'Four passes over all of them for every sixtieth of a second, on your own graphics card. The paper does the same with 110,000.',
        view: { closer: 1, turn: 0.15 }, over: 7, until: 260,
      },
      { say: 'Now you. Everything in this picture is real to the solver: pull a block out, throw a ball, or hold Z and turn back time.', seconds: 1 },
    ],
  },
];

export const sceneOf = (stop: Stop, light: boolean): Readonly<Record<string, number>> => ({ ...stop.options, ...(light && stop.light) });

/** A view of the tour as the camera takes it. */
export function viewOf(view: CameraDesc | Relative, opening: CameraDesc): CameraDesc {
  if (!('closer' in view)) return view;
  return { target: opening.target, distance: opening.distance / view.closer, yaw: opening.yaw + view.turn, pitch: opening.pitch + (view.tilt ?? 0) };
}
