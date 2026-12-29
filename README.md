# AVBD Sandbox

![A stone ball bursts through the letter B of a word built of bricks](docs/images/hero.webp)

A physics laboratory in the browser for *Augmented Vertex Block Descent*: rigid bodies, joints, contacts, cloth and soft bodies in one solver,
with collision detection, solving and rendering on your graphics card through WebGPU. It is laid out like a plate from a journal, and most
of its plates are the paper's own figures, running live.

**[Open the sandbox](https://hoppcx.github.io/avbd-sandbox/)**, take the **[tour](https://hoppcx.github.io/avbd-sandbox/#tour)** of a good two minutes, or read
**[how it works](https://hoppcx.github.io/avbd-sandbox/how-it-works.html)**, ten small figures to play with, in any browser.

This is an independent implementation written from the paper. It is not by the paper's authors and is not endorsed by them or their employers.

## What you can do

- Write a word in bricks and knock it down: that is the scene it opens with, and a link sends your word to somebody else.
- Pick a plate from the index (`P`): scenes from the paper, structures, machines, cloth and soft bodies, large piles.
- Write a word of up to ten letters. It is built in bricks and shot to pieces, and the link in the address bar shows it to whoever gets it.
- Get your hands in: grab, throw, spawn, blast, cut, link and remove bodies. Some scenes drive with `W A S D` or act on `Space`.
- Build a world of your own on the blank plate, from blocks, wedges, barrels, coins, gems and rocks: while time stands still, they snap together, a stroke sets a row or a tower, and links join
  what you point at. Save any scene as it is at this moment to a file, put a small one into a link, and find your last few in the index.
- Solve seven exercises with your hands: cut the one thread that lets a weight ring the bell, knock a slab out of a pile without the pile, build a rover
  its way over a wall. Each has up to three marks for an elegant way.
- Turn back time: hold `Z`, or drag the bar above the tools. Change the solver, let go, and the same moment ends differently. `Q` slows time
  down, `Ctrl+Z` takes back what a tool did, and the last ten seconds can be saved as a film.
- Change the solver while it runs: iterations, substeps, `alpha`, `beta`, `gamma`, and a switch from AVBD to plain VBD (`V`).
- Solve a scene twice at once (`Y`): as it is on the left, with plain VBD or another setting on the right. Drag the divider across the picture,
  and whatever you throw at one side hits both.
- Compare methods side by side in the Lab figures: AVBD, VBD, XPBD and sequential impulse on the same problem, with a plot of the error.
- Hear it (`U`): every blow is synthesised from what struck what, how hard and how large. Silent until you ask.
- Look inside: colour by solver colour, speed, load or constraint error, draw contacts, joints and the broadphase tree, read the time each
  pass of Algorithm 1 takes.
- Switch between day and night (`N`) and between raster and ray-traced lighting, save a picture or record a film, and share a link that
  restores the scene and its settings.

Press `?` in the application for all keys.

## Gallery

| | | |
| :---: | :---: | :---: |
| ![Card tower](public/plates/cards.webp) | ![Chain mail](public/plates/chainmail.webp) | ![Flag on a bending pole](public/plates/flag.webp) |
| Card tower, Fig. 6 | Chain mail, Fig. 12 | Flag on a bending pole, Fig. 5 |
| ![Wrecking ball](public/plates/demolition.webp) | ![Trebuchet](public/plates/trebuchet.webp) | ![Tensegrity](public/plates/tensegrity.webp) |
| Wrecking ball | Trebuchet | Tensegrity |
| ![Curtain to cut](public/plates/curtain.webp) | ![Jelly and crates](public/plates/jelly.webp) | ![Hopper](public/plates/avalanche.webp) |
| Curtain to cut | Jelly and crates | Hopper |
| ![Broken amphora](public/plates/amphora.webp) | ![The laid table](public/plates/table.webp) | ![Masonry arch](public/plates/arch.webp) |
| Broken amphora | The laid table | Masonry arch |

## How the solver works

A time step of implicit Euler can be written as one large minimisation: find the positions that are close to where inertia would carry
every body and that cost the constraints and forces little energy.

*Vertex Block Descent* (VBD) minimises it one body at a time. Each body looks at what touches it, solves a small 6 x 6 system (3 x 3 for a
particle) and moves. Bodies that do not touch are coloured alike and solved in parallel. This is very stable, but a finite stiffness has to
be chosen for every contact and joint, and stiff and soft things together converge badly.

*Augmented* VBD adds two things. Every hard constraint gets a multiplier that accumulates the force it has needed so far (an augmented
Lagrangian), so the error goes to zero without an infinite stiffness. And stiffness starts moderate and is raised only where the error
persists. Both are carried over to the next step, so a few iterations per step are enough.

- The paper: Chris Giles, Elie Diaz and Cem Yuksel, "Augmented Vertex Block Descent", *ACM Transactions on Graphics* 44(4), article 90,
  2025. [doi:10.1145/3731195](https://doi.org/10.1145/3731195), [project page](https://graphics.cs.utah.edu/research/projects/avbd/).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the formulation and the passes on the GPU.
- [docs/NUMERICS.md](docs/NUMERICS.md): the experiments behind the choices the paper leaves open, and the known limits.
- [docs/WORLDS.md](docs/WORLDS.md): saved worlds, byte by byte, and how pieces are placed.
- [docs/FIDELITY.md](docs/FIDELITY.md): Algorithm 1 and the equations checked line by line.

## What is and is not reproduced

Reproduced: Algorithm 1 for rigid bodies and particles with hard and soft constraints, contacts with Coulomb friction, joints that break,
and scenes after Figs. 1, 3 to 7 and 9 to 14, with comparisons for Figs. 2, 4, 7 to 11 and 15.

Not reproduced, or different on purpose:

- **Side by side with other methods.** The paper compares solvers in Figs. 5, 6, 12 and 13 as well. Here those are GPU scenes that can be
  compared with plain VBD only; the XPBD and sequential impulse baselines run on the processor in the Lab figures.
- **Fig. 15** (parameter tests): with `alpha = 0` the hanging ball leaps twice as far as in the paper, and with `gamma` between 0 and
  0.99 it sinks further.
- **Choices of our own** where the paper is silent or did not work for us: how large a starting stiffness is, the Hessian of sliding
  friction, `alpha = 0.99` for contacts, the colouring priority, a 4-ary tree for the broadphase. All are listed in
  [docs/FIDELITY.md](docs/FIDELITY.md#deliberate-deviations).
- **Speed.** The paper quotes times on an RTX 4090. This project makes no performance claims: it has not been measured on real graphics
  hardware. The application shows the times of your own card.

## Browser requirements

WebGPU is required; there is no fallback without it. The page *How it works* does without.

- Chrome or Edge 113 or later on Windows, macOS and ChromeOS; Chrome 121 or later on Android 12 and up.
- Safari 26 or later.
- Firefox 141 or later on Windows, 147 or later on Macs with Apple silicon (145 on macOS 26).
- Linux: Chrome 144 or later with recent Intel graphics, 147 or later with NVIDIA under Wayland; otherwise `chrome://flags/#enable-unsafe-webgpu`.

These are the versions in which the browsers ship WebGPU. The application has so far been run only with software renderers, mostly in
Chromium and briefly in Firefox on Linux: real graphics cards, Safari and touch devices are untested.

## Running it locally

Node 22 or later.

```sh
npm ci
npm run dev       # development server, prints its address
npm run build     # type check and build into dist/
npm run preview   # serve the build
```

The build uses relative paths, so `dist/` works from any static server. Pushes to `main` are published to GitHub Pages by
[.github/workflows/ci.yml](.github/workflows/ci.yml) (repository settings: Pages, source "GitHub Actions").

## Tests

```sh
npm test            # unit tests in Node: CPU solvers, scenes, mathematics, interface logic
npm run test:gpu    # shaders and engine in a headless Chromium; slow without a graphics card
npm run test:e2e    # a walk through the application the way a person would use it
npm run lint
node tools/tour.mjs            # loads every plate and runs it for a moment
node tools/exercises.mjs       # solves every exercise with the mouse
node tools/monkey.mjs 7 120    # clicks, types and changes scenes at random for two minutes, from seed 7
```

The browser tests need Playwright's Chromium (`npx playwright install chromium`). With `BUILT=1` the tools use the build in `dist/` instead of the
development server. [.github/workflows/gpu.yml](.github/workflows/gpu.yml) runs all of this for every pull request, on machines without a graphics card.

## Source

| Path | Contents |
| --- | --- |
| `src/scene` | what a scene is, the builder and the catalogue |
| `src/gpu` | the engine: broadphase, narrowphase, colouring and the AVBD passes, in WGSL |
| `src/cpu` | double-precision reference solver and the XPBD and sequential impulse baselines |
| `src/lab` | the side-by-side figures |
| `src/exercises` | exercises: goals, scenes and judges |
| `src/render` | renderer, raster and ray traced |
| `src/app`, `src/ui` | loop, input, tools and the Preact interface |
| `tests`, `tools` | tests; browser walk-through and thumbnail pictures (`node tools/plates.mjs`) |

No physics or 3D library is used.

## Credits and licence

The method is the work of Chris Giles (Roblox), Elie Diaz and Cem Yuksel (University of Utah). The paper is published under CC BY 4.0.
Mistakes in this implementation are its own.

The code is under the [MIT licence](LICENSE). Preact and the Libertinus fonts keep their own licences, see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
