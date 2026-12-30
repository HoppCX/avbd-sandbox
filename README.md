# AVBD Sandbox

![The sandbox: a painted amphora breaks open beside its plinth, and glass marbles spill out](docs/images/hero.webp)

A real-time physics laboratory for **Augmented Vertex Block Descent** (Giles, Diaz and Yuksel, SIGGRAPH 2025), in the browser. Rigid bodies, joints,
contacts with friction, cloth and soft bodies share one solver. Collision detection, solving and rendering all run on the graphics card through WebGPU,
without a physics or 3D library.

**[Open the sandbox](https://hoppcx.github.io/avbd-sandbox/)** · [Two-minute tour](https://hoppcx.github.io/avbd-sandbox/#tour) ·
[How the method works](https://hoppcx.github.io/avbd-sandbox/how-it-works.html), an article with ten interactive figures that runs in any browser

This is an independent implementation, written from the paper. It is not by the paper's authors and not endorsed by them or their employers.

## Scenes

| | | |
| :---: | :---: | :---: |
| [![Chain mail](public/scenes/chainmail.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=chainmail) | [![Broken amphora](public/scenes/amphora.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=amphora) | [![Siege](public/scenes/siege.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=siege) |
| Chain mail, Fig. 12 | Broken amphora | Siege |
| [![Card tower](public/scenes/cards.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=cards) | [![Ragdolls on cloth](public/scenes/clothrain.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=clothrain) | [![Tower crane](public/scenes/crane.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=crane) |
| Card tower, Fig. 6 | Ragdolls on cloth, Fig. 14 | Tower crane |
| [![Suspension bridge](public/scenes/suspension.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=suspension) | [![Walking linkages](public/scenes/walker.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=walker) | [![Tablecloth pull](public/scenes/table.webp)](https://hoppcx.github.io/avbd-sandbox/#scene=table) |
| Suspension bridge | Walking linkages | Tablecloth pull |

Twenty-three scenes in five groups (fracture, stacking and contact, cloth and soft bodies, machines, scale), an empty one to build in, and nine figures
of the paper in which several solvers work on the same problem side by side.

## What you can do in it

- **Take part.** Grab, throw, blast and cut. Some machines are driven with the keyboard or with sticks on a touch screen.
- **Question the solver.** Change iterations, substeps, α, β and γ while it runs, or switch from AVBD to plain VBD. Compare solves the scene twice
  at once and shows both sides of a divider that you can drag.
- **Go back.** Drag the timeline above the controls, or hold `Z`. Change a setting, let go, and the same moment ends differently.
- **Measure.** Colour bodies by speed, load, constraint error or solver colour; draw contacts, joints and the broadphase tree; read the GPU time of
  every pass of Algorithm 1.
- **Build.** Set blocks, wedges, barrels and stones that snap together while time stands still, and join them with hinges, springs and ropes.
- **Keep and share.** A link restores a scene with its settings. Worlds of your own go into a file or, if they are small, into a link. Pictures and
  films are saved from the menu.

| | |
| --- | --- |
| Turn the view | drag empty space, or the right button anywhere |
| Move it | the same with `Shift`, or the middle button |
| Zoom | wheel, or pinch on a trackpad |
| Look at a point | double click it, or `F`; `C` resets the view |
| Fly | `W` `A` `S` `D`, `Q` and `E` for down and up |
| Pause, reset, single step | `Space`, `R`, `.` |
| Scenes, previous and next | `P`, `[` and `]` |
| Everything else | `?` |

On a touch screen one finger turns the view, two move and zoom it.

## The method in brief

A time step of implicit Euler can be written as one large minimisation: find the positions that are close to where inertia would carry
every body and that cost the constraints and forces little energy.

*Vertex Block Descent* (VBD) minimises it one body at a time. Each body looks at what touches it, solves a small 6 × 6 system (3 × 3 for a
particle) and moves. Bodies that do not touch are coloured alike and solved in parallel. This is very stable, but a finite stiffness has to
be chosen for every contact and joint, and stiff and soft things together converge badly.

*Augmented* VBD adds two things. Every hard constraint gets a multiplier that accumulates the force it has needed so far (an augmented
Lagrangian), so the error goes to zero without an infinite stiffness. And stiffness starts moderate and is raised only where the error
persists. Both are carried over to the next step, so a few iterations per step are enough.

> Chris Giles, Elie Diaz and Cem Yuksel. "Augmented Vertex Block Descent". *ACM Transactions on Graphics* 44(4), article 90, 2025.
> [doi:10.1145/3731195](https://doi.org/10.1145/3731195) · [project page](https://graphics.cs.utah.edu/research/projects/avbd/)

| Document | |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | the formulation, the passes on the GPU, the renderer and the interface |
| [Fidelity](docs/FIDELITY.md) | Algorithm 1 and every equation checked line by line, and where this program differs on purpose |
| [Numerics](docs/NUMERICS.md) | the experiments behind the choices that the paper leaves open, and the known limits |
| [Saved worlds](docs/WORLDS.md) | the file format, byte by byte, and how pieces are placed |

## What is and is not reproduced

Reproduced: Algorithm 1 for rigid bodies and particles with hard and soft constraints, contacts with Coulomb friction, joints that break,
scenes after Figs. 1, 3, 5 to 7 and 12 to 14, and comparisons after Figs. 4, 7 to 10 and 15.

- **Other methods.** The paper compares solvers in Figs. 5, 6, 12 and 13 as well. Here those scenes run on the GPU and can be compared with plain VBD
  only. XPBD and sequential impulses run on the processor, in the comparisons.
- **Fig. 15.** With α = 0 the hanging ball leaps twice as far as in the paper, and with γ between 0 and 0.99 it sinks further.
- **Our own choices**, where the paper is silent or did not work for us: the size of a starting stiffness, the Hessian of sliding friction,
  α = 0.99 for contacts, the colouring priority, a 4-ary tree for the broadphase.
  [All of them are listed](docs/FIDELITY.md#deliberate-deviations).
- **Speed.** The paper quotes times on an RTX 4090. This project makes no such claims, because it has not been measured on real graphics hardware.
  The program shows the times of your own card.

## Browsers

The sandbox needs WebGPU; the article does not.

| | |
| --- | --- |
| Chrome, Edge | 113 on Windows, macOS and ChromeOS; Chrome 121 on Android 12 |
| Safari | 26 |
| Firefox | 141 on Windows; 147 on Macs with Apple silicon (145 on macOS 26) |
| Linux | Chrome 144 with recent Intel graphics, 147 with NVIDIA under Wayland; otherwise `chrome://flags/#enable-unsafe-webgpu` |

These are the versions in which the browsers ship WebGPU. The program itself has so far been tested with software renderers only, mostly in Chromium
and briefly in Firefox on Linux. Reports from real graphics cards, from Safari and from touch devices are welcome.

## Development

Node 22 or later.

```sh
npm ci
npm run dev        # development server
npm run build      # type check, and build into dist/
npm run preview    # serve the build
```

`dist/` uses relative paths and works from any static server. Pushes to `main` are published to GitHub Pages by [ci.yml](.github/workflows/ci.yml).

```sh
npm run lint
npm test           # Node: the reference solver, scenes, mathematics, interface logic
npm run test:gpu   # shaders and engine in a headless Chromium
npm run test:e2e   # a walk through the finished application
```

The browser tests need `npx playwright install chromium` and are slow without a graphics card. [gpu.yml](.github/workflows/gpu.yml) runs them for every
pull request; [Testing](docs/ARCHITECTURE.md#testing) describes the other checks.

| Path | |
| --- | --- |
| `src/scene` | what a scene is, the builder and the catalogue |
| `src/gpu` | the engine in WGSL: broadphase, narrowphase, colouring, the AVBD passes |
| `src/cpu` | double-precision reference solver, and the XPBD and sequential impulse baselines |
| `src/lab` | the comparisons |
| `src/render` | renderer, raster and ray traced |
| `src/app`, `src/ui` | loop, input, tools; the interface, in Preact |
| `src/essay` | the figures of the article |
| `src/exercises` | seven small puzzles, at the end of the list of scenes |
| `tests`, `tools` | tests; checks in the browser, and `tools/thumbnails.mjs` for the pictures above |

## Licence

[MIT](LICENSE). Preact and the typefaces Geist and Libertinus keep their own licences, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The method is the work of Chris Giles (Roblox), Elie Diaz and Cem Yuksel (University of Utah), whose paper is published under CC BY 4.0. Mistakes in this
implementation are its own.
