# Numerics

How the parameters of the solver were chosen, what they achieve, and where they stop working. The exact formulas are in
[ARCHITECTURE.md](ARCHITECTURE.md), "Units of k and beta". All numbers below come from the CPU reference solver (`src/cpu`), 60 steps
per second, 10 iterations and the defaults of `src/sim/defaults.ts` unless stated otherwise. The tests
`tests/unit/{avbd-paper,avbd-features,avbd-chains,avbd-impacts,numerics}.test.ts` assert most of them.

One set of parameters serves every scene: alpha 0.95 for joints, ropes and rods, contactAlpha 0.99, beta 10, gamma 0.99, kStart 1, kMax 1e10.

## The unit of stiffness

The paper's beta = 10 only means something together with the masses of its scenes, and it does not state its k_start. We measure
stiffness per row in units of S = effective mass / h^2, the stiffness at which one iteration moves two free bodies about as far as needed.
A stack in grams and a stack in tonnes then behave identically.

S alone is not enough. A link of a chain that carries 50,000 times its own weight has a tiny S, needs a huge k, and at beta S |C| per
iteration never gets there. A hard row therefore starts a step at a stiffness that suits what it has to hold.

- **Joints, ropes and rods start at m / h^2, where m is the mass that hangs on them** (next section).
- **Contacts start at F / (ac h^2)**, F being the force of the last step, with ac = 100 m/s^2. The load of an impact says nothing about the next step.
  With ac = 10 a few contacts in a collapsing pile become far stiffer than their neighbours, 5 iterations do not converge, and cards leave at
  hundreds of m/s. In 15 collapses and drops (5 substeps of 5 iterations), 9 exploded with 10, 2 with 50, none with 100. The price is
  13 mm instead of 4 mm of transient penetration in Fig. 10 with five boxes.
- **Springs get no load term.** It turned them into constant-extension elements: the bridge of Fig. 4 sagged 0.98 m instead of 0.06 m.
- **kMax** is a compromise. At 1e9 the lowest box of Fig. 10 sinks in by 75 mm with eight boxes, at 1e10 by 9 mm. At 1e11 and above the
  chain of Fig. 7 becomes erratic with 5 iterations and once tore in single precision.
- **A cap** (3 units for contacts, 10 for joints) forgets the stiffness of past events sooner than gamma does.

## Loaded chains

A ball of 100 to 500 kg on links of 10 g to 1 kg is what the paper is about, and stretch alone is a bad judge of it. A chain whose joints
are stiff in every direction is short because it is *locked*: with few iterations the ball cannot swing. We therefore also compare the ball with an
independent solution (Lagrange's equations in the joint angles, RK4) and watch the energy, for at least 6 s: gains often start late.

**Stiffness that follows the force pumps energy.** An earlier version started a joint at |lambda| / (a h^2). lambda is noisy from step to step, so k
jumped with it, and a spring that is stiffer on the way back than on the way out does work. Rows along the load or in world axes, a smaller or
larger a, k that rises fast and falls slowly: every rule driven by the momentary force gained energy in some chains. The order of the bodies, the
initial guess, the cold start, the cap, alpha, beta and gamma were not the cause.

**So the stiffness comes from the mass** (`src/sim/carried-mass.ts`, used by both solvers). Bodies are ranked by their distance from the nearest fixed
body, counted in links. From the outside in, each hands its mass and all it has received to the links that lead one rank closer, in equal shares. A link
between two free parts gets their reduced mass. Along its load a joint then starts at S + m / h^2.

**A slow mean of the force corrects m**, since links do not know everything. F is a running mean of |lambda| with a time constant of 0.2 s, and m
is kept between F / 30 and F / 3 (m/s^2):

- *Too small.* A load that rests on jointed bodies has no link. For a ball of 1 t set down on a bridge of ten 2 kg planks, m alone leaves
  20 mm of gap for good. With the mean it is 1 mm after a second. With F / 10 or F / 15 instead of F / 30 up to 6 of 20 chains gain energy again.
- *Too large*, in loops and in ropes that hang slack. A net of ropes with a load of 1 : 10,000 keeps bouncing without the lower bound.

Three more findings:

- **A joint must be softer across its load**, by a factor of 20. In the linearised chain of 50 links at 5 iterations, equal stiffness in all
  directions lowers the swing frequency to 0.54 of the true one. Shares of 0.03, 0.05 and 0.1 all gain nothing; the smaller, the freer the swing.
- **The rows must not turn with a link.** In the axes of body A the stored tension turns with every jitter of a 10 g link and pushes it sideways.
- **The mass changes when a link breaks.** With the old masses the light rest of a torn chain is held like the ball that is gone, and climbs
  instead of falling. The CPU solver weighs the links again at once, the GPU a few frames later, when the count of broken links arrives.

The rule was chosen on three sets of chains and then run once on 24 new ones (5 to 60 links, ratio 10 to 100,000, released at 11 to 86 degrees,
6 s, no damping). "Before" starts at |lambda| / (10 h^2) along the load. Median / worst, % of the length:

| 24 chains | largest stretch | off the true swing within 2 s | gain over 2% of m g L |
| --- | --- | --- | --- |
| 3 iterations, before | 6.9 / 25 | 37 / 122 | 14 of 24, worst 1.33 |
| **3 iterations** | 2.7 / 6.1 | 19 / 37 | none |
| 5 iterations, before | 4.1 / 16 | 22 / 63 | 4 of 24, worst 0.41 |
| **5 iterations** | 1.2 / 2.7 | 13 / 40 | none |
| 10 iterations, before | 2.1 / 9.2 | 13 / 40 | none (3 of 16 in another set) |
| **10 iterations** | 0.5 / 1.1 | 10 / 41 | none |
| 8 substeps of 3, before | 0.14 / 2.7 | 18 / 33 | 8 of 24, worst 20 |
| **8 substeps of 3** | 0.04 / 0.11 | 5 / 11 | 1 of 24, by 0.06 |

Single precision, `postStabilize` and `stiffnessRescaling` give the same picture. Other jointed scenes, also on new random cases:

| | before | now |
| --- | --- | --- |
| 96 piles of jacks with tight cones, 8 substeps of 3: energy rose by over 5% | 4 | 0 |
| 60 double pendulums of rope, thrown, 8 substeps of 3: more energy than at the start | 9, worst 36% | 0 |
| the same at 5 iterations: worst stretch | 63 mm | 14 mm |

Angular rows had the same flaw. Hard ones now start at Sa + m r^2 / h^2 + a share for the mean torque, r being half the arms of the joint. A
beam of five welded pieces with 100 kg at its end is 12 cm off the converged motion instead of 18 (10 iterations), a chain of 25 hinges at
1 : 10,000 no longer gains 0.46 m g L at 8 substeps of 3. Arms count only on bodies that can turn: a joint that hangs in the air has its other anchor in
world coordinates, and with those as an arm the wall of Fig. 13 broke under its own weight.

What got worse: a joint that suddenly carries a load no link announces opens further at first. The bridge above opens by 20 mm for a moment
instead of 3, the shoulders of a ragdoll by 12 instead of 3 as it lands. Both close to 1 mm or less. On the other hand the old rule threw the
ball off that bridge, 3.5 m up, at 8 substeps of 3 iterations. Swung from horizontal with 5 iterations, the chain of Fig. 7 stretches 4.0%
instead of 1.9%, and no longer gains 0.08 m g L.

## Breaking

A link that breaks must not hold against anything for the rest of the step. An earlier version compared the multiplier with the strength after the
solve and left it unbounded until then. An impact is over within a few steps, so the intact wall took nearly the whole momentum of a ball (its
speed fell from 30 to 7 to 2 m/s), and every weld loaded beyond its strength on the way to the supports snapped at once. It was not a lack of
convergence: with more iterations more welds broke. Now the strength bounds the multiplier (ARCHITECTURE.md, "Breaking"). A wall of 40 x 20 bricks
with 2,390 welds of 40 kN that is hit by three balls of 1.2 t at 30 m/s, CPU solver, 20 iterations, after one second:

| | welds broken | bricks displaced |
| --- | --- | --- |
| tested after the solve | 652 | 112, the upper courses come down |
| **strength as a bound** | 345 | 40, three separate holes |

In the step in which it breaks, a single joint, rope, rod or spring now passes on its strength times h. Breaking links after every iteration
instead of after the last one was tried and changed little.

The rest is up to the scene. The same wall with balls of twice the density loses 648 welds and its upper two thirds come down, and with 25 kN per
weld 676. A smaller wall hit by the same balls comes down as well.

## alpha = 0.99 for contacts

Joints do not rock and pay for 0.99 with a stretch that takes seconds to disappear, so they use 0.95. In A's axes that was not
safe: 3 of 24 piles of tightly jointed jacks (8 substeps of 3 iterations) blew up.

alpha decides how much of the old error a step may repair, so 1 - alpha is the gain of an integrator: penalty plus accumulated multiplier
is a PI controller. A slow mode of effective mass M is damped only if roughly k h^2 > M (1 - alpha) / alpha^2. Rocking is such a mode, and
under a heavy load M is hundreds of times what the lowest contact feels. Perfectly aligned stacks hide this, so the bodies below start with
offsets of 0.1 mm. Largest speed in the 20th second (m/s), single precision:

| Scene | alpha 0.95 | 0.98 | **0.99** |
| --- | --- | --- | --- |
| 10 boxes | 6e-5 | 6e-5 | 6e-5 |
| 15 small boxes | 2e-3 | 8e-5 | 3e-5 |
| 100 kg box on five 1 kg boxes | 5e-1, displaced 35 cm | 1e-2 | 1e-4 |
| card tower, 6 storeys, 5 x 5 | 2e-3 | 7e-5 | 7e-5 |
| 5 boxes, each 8x the one below | fell | 7e-1 | 1e-1 |

The price: penetration is repaired by 1% per step, a time constant of 1.7 s. `postStabilize` repairs it within a few steps instead, but
leaves a residual speed of about 3 mm/s in a stack of ten.

At rest even the lowest contact of Fig. 10 is no deeper than 9 mm, so what lies beyond 10 mm (`deepPenetration`) is taken for what an impact has
left. It is repaired with alpha = 0.95, by at most 0.15 m/s more (`repairSpeed`; without that limit a box spawned 20 cm deep in the ground came
out too fast). Contacts per tick that are deeper than 30 mm, 10 iterations, before and after: hopper with 1,000 blocks 6.8 and 2.4, drum 0.19 and
0.05, wrecking ball 0.67 and 0.07. The deepest contact of all is as deep as before. The energy that 20 random drops gain is unchanged, whether
with 1 substep of 10 iterations, 5 of 5 or 8 of 3.

## Impacts

A ball, cube, chip, rod or capsule of 5 to 20 cm flies, spinning, at a plate of 2 x 2 m that is 2 to 10 cm thick, tilted at random and fixed, heavy (0.4 to 2 t) or light (24 to 120 kg).
Nothing may come out on the other side, and there is no more energy afterwards than before. 300 throws per number (before: 200), 1 substep of 10 iterations:

| | 20 m/s | 40 | 60 | 100 |
| --- | --- | --- | --- | --- |
| through a fixed plate, before | 2.0% | 7.5% | 10.5% | 13.5% |
| **now** | 0 | 0.3% | 0.7% | 0 |
| through a heavy one, before | 2.0% | 8.0% | 11.5% | 15.5% |
| **now** | 0 | 0.3% | 0.7% | 0 |
| through a light one, before | 3.0% | 7.5% | 16.5% | 25.0% |
| **now** | 1.0% | 3.3% | 8.0% | 10.0% |
| more energy than at the start (heavy plate), before | | 6% of throws, up to 18 times | 7%, 88 times | 12%, 99 times |
| **now** | none | none | none | none |

Four changes did this; the formulas are in ARCHITECTURE.md, "Rotations" and "Contacts".

- **The turn of a step is a rotation vector, with the inertia of x^t.** Measured by 2 sin(theta / 2), a turn has less energy the larger it is, and the
  minimiser finds that out: the light body took on spin that nobody had paid for. Now the step minimises the true kinetic energy under
  constraints that are linear in the unknown.
- **A turn of at most 1 rad beside the free one.** The rows know four points of a body as they were; they are satisfied by turns that wrap it around the plate.
  Without a bound a light hinged box between its anchor and a ball of 265 kg gained 143,000 times its energy. Bounds between 0.5 and 1.5 rad do about the same.
  A resisting torque from 0.5 rad on in place of the bound was no better and is one more constant.
- **Contacts where the bodies meet**, not where they are when the step begins. Without this one, all else equal, 5.7% pass a fixed plate at 100 m/s.
- **Two contacts for a capsule over a face at any tilt.** With the nearest point alone it lands on its tip and swings the other end through.

The light plates move and spin within the step of the hit, which the pair knows nothing of when its contacts are found. At 5 and 10 m/s 1 of 1,800 throws passes.

A player of random scenes (`tests/unit/fuzz.ts`: stacks, chains, ropes, cloth, spawns inside other bodies, a grab, blasts, gravity from -30 to 5, all parameters
to their ends) found three more causes:

- **Eq. 14 for friction.** With `stiffnessRescaling` a contact that kept sliding had no stiffness at all, since the force at its bound does not change. Friction pushed
  the body past rest and on, and its energy grew without limit, once 1e21 times. Friction now takes the secant stiffness in both modes.
  Bounding it by lambda_n+ in this mode helps as well, and neither is enough: of 260 scenes with parameters at their ends, 74 of which rescale, the worst gains 6e16
  times its energy with the bound alone, 750 times with the stiffness alone, 10 times with both.
- **The speed of a repair.** A share of the error per step is a speed that grows with the number of substeps. With 8 of them a box spawned 0.6 m deep in the ground came
  out at 2.9 m/s, now 1.2, and two bodies linked half a metre apart met at 8.4 m/s, now 5.
- **Corners out of reach.** Of a thin box on the ground all eight corners can be within reach of the contacts, and the CPU solver, which chose four by distance from each
  other, could leave out one it stood on and rocked for ever. It now takes those of the lowest face, as the GPU did.

Tried and left out: contacts that start stiffer or softer (ac = 300 or 1,000 lets stacks sink in two and four times as far); stiffness that rises within a step with
the load; dropping the multiplier of a contact that opens during the iterations, which cured small gains in piles but blew up one scene in 300.

What feeds the gains that are left (see "Known limits") is the multiplier that an impact hands to the next step. If it may at most double per step, plus 3 g for the
lighter body, all are gone: no drop of 16 mixed bodies at 8 substeps of 3 iterations gains more than 1%, and a ball at 100 m/s that pins a crate to the ground no longer
leaves with 2.4 times the energy. But loads that do last arrive late, and the deepest contact of a drop goes from 60 to 90 mm (1 of 10) and from 8 to 28 (8 of 3).
Forgetting it only for contacts that were open when the step began cures the same two and costs less, 58 to 67 mm and 9 to 14, but three more of 600 random scenes then jitter at rest. Since it is depth
that a visitor sees, and no scene runs at 8 of 3, both are left out.

## Cloth

A sheet of 1.4 x 1.4 m and 0.6 kg, 21 x 21 vertices, threads of 4,000 N/m, held along its rim, 1 substep of 10 iterations. A vertex weighs 1.4 g.

- **The threads are firm.** By Eq. 16 a spring starts with the stiffness S of the masses at its ends, here 5 N/m, and reaches its own while it is stretched. So it is stiffer on the
  way back than on the way out, and that does work. A ball of 14 kg thrown at 5 m/s came back at 172% of its speed, now 65%. A box of 10 kg laid on the sheet
  sank by 0.88 m and was thrown 0.18 m higher than it had been, now it sinks by 0.25 m at most and comes to rest at 0.17 m. Heights of the bounces of a ball of 80 kg that is dropped from 3.5 m onto a
  sheet of 5 x 5 m (lower than 1.6 m at rest):

  | Substeps x iterations | 1 x 10 | 2 x 8 | 4 x 5 |
  | --- | --- | --- | --- |
  | stiffness that grows | none, falls to the floor | | 4.31, 5.35 and on up |
  | **firm** | 2.47, 2.02 | 2.81, 2.38, 2.11, 1.93 | 3.08, 2.73, 2.46, 2.29 |

  The ramp stays for all other springs, because Figs. 2 and 4 of the paper need it. It also stays for the laid table, whose cloth is pulled by its ropes at 8 m/s: firm threads are not
  solved to the end there and take 9 of 30 dishes along, the others none.
- **Contacts feel the threads.** The unit of stiffness of a contact comes from the masses, and those of the vertices are next to nothing. 0.3 of the stiffness of the threads is
  added to it (`THREAD_SHARE`). Throws out of 8 that go through:

  | | 14 kg (15 cm), 10 m/s | 20 | 40 | 0.5 kg (5 cm), 10 m/s | 20 | 40 |
  | --- | --- | --- | --- | --- | --- | --- |
  | masses alone | 0 | 5 | 8 | 2 | 4 | 8 |
  | **with 0.3 of the threads** | 0 | 0 | 0 | 0 | 1 | 5 |
  | the same, threads not firm | 0 | 0 | 7 | 0 | 3 | 8 |

- **Folds keep 0.35 of a cell between them** (`OWN_GAP`), however thin the cloth is. Only vertices look for triangles, so between them the ridges of two folds can slip through each
  other, and are held on the wrong side from then on. Pairs of triangles of the flag that pass through each other, after 5 s in a wind of 14 m/s and with threads that were
  not firm yet: 304 at the thickness of the cloth, 41 so. With the settings the scene has now there are none, in any wind it offers. Rigidity helps as much: folds tighter than a cell cannot be shown.
- **The price of light, stiff threads** is that a few iterations do not solve them to the end. The free sheet, hit by a box of 0.8 kg at 3 m/s, gains or loses 9% of the momentum with 10 iterations, 6% with
  30 and 2.5% with 100 (2%, 0.4% and 0.1% with threads that are not firm). In a storm the flag stretches by more than it should. Substeps help more than iterations: 5 x 5 for the flag.

## Friction

Three things were needed for accurate stopping distances. Worst error against the exact solution of the time-stepped problem, 5 m/s,
mu 0.1 to 0.8:

| | 1 iteration | 4 | 10 |
| --- | --- | --- | --- |
| **as implemented** | 11% | 0.05% | 0.002% |
| full k_t in the Hessian while sliding (the paper's simple choice) | 437% | 79% | 13% |
| cone from lambda_n+ instead of the last dual lambda_n | 20% | 21% | 12% |

The third is that static or dynamic friction is decided by the last iteration only.

**Rolling.** A contact that sticks remembers how far its two anchors have been pulled apart, and what has rolled on gets the arms of where it touches now. The distance has to be counted as
the solver counts, linear in the turn of the step. When the old arms were turned exactly, the anchor of a rolling ball fell behind by r t^3 / 6 for a turn t: 0.07 mm a step at
2 m/s and r = 0.3 m. That added up and braked every ball, capsule and barrel on the graphics card, 19 mm over 3 m against the reference solver, which now differs by 0.1 mm.

## Results

| Claim | Result |
| --- | --- |
| Box at rest | sinks to the 2 mm slop, residual speed 3e-13 m/s (f64) |
| Stack of 10 | 3.3 mm deepest penetration, 9e-8 m/s (f64), 3e-5 m/s (f32) |
| Fig. 2, springs 1 : 10,000, 5 iterations | within 8 mm of the converged motion (range 0.35 m); VBD is off by 0.3 m with 5 iterations, by up to 0.2 m with 100 |
| Fig. 4, bridge 1 : 10,000, 5 iterations | sag after 1 s 1.818 m, converged 1.826 m; stiff springs open 4 to 8 mm. VBD (5) has sagged 11.4 m after 20 s, converged 1.05 m |
| Fig. 6, card tower, 5 x 5 | stands from mu = 0.5, 6 storeys settle by 15 mm, 1e-13 m/s; collapses at 0.4 |
| Fig. 7, 50 links, 50,000 : 1, swung from horizontal, 8 s | stretch 0.11% with 20 iterations (0.13% in f32), 0.8% with 10, 4.0% with 5, no energy gain with any. VBD tears it to several times its length |
| Fig. 10, 8x per box, 20 iterations | six boxes (32,768 : 1): 19 mm while landing, then 4.3 mm; eight boxes (2 million : 1): 31 mm, then 5 mm |
| Fig. 11, v^2 / (2 mu g) | within 2.6%, all of it the time step; 0.05% from the discrete solution (4 iterations) |
| Slope, tan 0.55, mu 0.6 | creeps 1 micrometre in 20 s |
| Slope, tan 0.84, mu 0.6 | slides 400.0 m in 20 s, exact 400.2 m |
| Momentum in free flight | springs and tets 1e-13; joints and contacts up to 1e-3 to 1e-2 kg m/s at 10 iterations, better with more |

### Fig. 15: parameter sweeps

The chain of Fig. 7 hanging straight down, cold start, 20 iterations. Sag of the ball below its ideal height in metres (chain 10.5 m):

| beta | 1 | 10 | 100 | 1000 | | alpha | 0 | 0.75 | 0.95 | 0.99 | 1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 0.017 | 0.017 | 0.017 | 0.017 | | | explodes | 0.017 | 0.017 | 0.017 | 0.027, stays |

| gamma | 0 | 0.25 | 0.75 | 0.99 | | iterations | 2 | 5 | 10 | 20 | 40 | 60 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 0.29 | 0.12 | 0.039 | 0.017 | | | 0.54 | 0.12 | 0.053 | 0.017 | 0.007 | 0.004 |

The order of the curves is that of the paper's Fig. 15, but all of them lie closer together, because a joint starts near the stiffness it needs. With
gamma = 0 the paper's ball sinks to the ground, ours by 0.29 m. With alpha = 0 its ball swings wildly within bounds, ours is thrown 90 m.
The Lab's Fig. 15 therefore runs with one unit of stiffness for all joints (`stiffnessUnit` of the CPU solver), and with a chain of 100 m, see
[FIDELITY.md](FIDELITY.md), "Fig. 15".
k_start hardly matters, as the paper says: at 20 iterations the sag is 0.017 m with 1 and 0.010 with 10; 0.1 is too soft (0.13 m).

## Single precision

Rounding does not limit the mass ratio; iterations do. The 50,000 : 1 chain and Fig. 10 behave alike in f32 and f64. Two habits keep it so:
constraints are evaluated from x - x^t, never from world positions, and all stiffness is bounded by kMax.

## Smaller departures from the paper

- Exponential and logarithm for the inertial target and the final angular velocity. The first-order forms lose 0.35% of the spin per step
  at 10 rad/s.
- An implicit gyroscopic step, so that plates tumble and tops precess. It never adds energy, keeps |L| within 3%, and
  costs 6% of the energy in 50 s for a plate tumbling at 6 rad/s.
- Tet damping acts on the strain rate. VBD's per-vertex damping also brakes falling bodies.

## Known limits

- **8 substeps of 3 iterations can still feed a chain a little energy**: 1 of 24 random chains gained 6%, the 50 links of Fig. 7 gain 1.2%.
- **5 iterations are few for 50 links.** Nothing is gained, but the ball lags the true swing by up to 40% of the length within 2 s, as in the
  paper's Fig. 7b, and with 5 or 10 iterations a hanging chain keeps bouncing by 3 to 6 cm. With 20 it comes to rest.
- **Loads that arrive through contacts** open the joints below them for a moment, see "Loaded chains".
- **Light bodies still go deep when they are thrown into others.** Contacts are found once per step. A light block that is hit hard moves farther than its own size
  within that step, into neighbours it had no contact with. Substeps help, iterations hardly. Contacts deeper than 30 mm per tick,
  measured on the true shapes: 48 blocks of 1 to 8 kg under a ball of 1.3 t at 20 m/s 5.5 with 1 substep of 10 iterations, 2.4 with 1 of 200, 2.2 with 2 of 5, 0.5 with
  4 of 5. In the hopper with 500 blocks 0.8 (1.1 before "Impacts") and 0.17 (0.07 before, a handful of contacts either way); that scene uses 2 of 5. In a wall of 12 x 8 bricks none
  (1.0 before).
- **Fig. 10 stands when aligned.** Give each box an offset of 2% of the smallest half width and it topples within 20 s. The lowest box
  carries 4,000 or more times its weight there, and the equilibrium is barely stable.
- **Many substeps with very few iterations can still feed energy into a collapse.** Of 60 drops of 16 mixed bodies 3 rose by more than 5% with 8 substeps of
  3 iterations, by 19% at worst (4 before "Impacts", 90%), none with 1 of 10 or 5 of 5. What is left is a light body pinched between two that weigh tonnes: three
  iterations do not settle who carries it. The load term of the contacts has part in this, for the same reason as that of the joints had. Of 160 drops at 8 substeps
  of 3, 5 rose by over 5% with ac = 100, 1 with 300 or 1,000. But without any load term it was 8 of 40, and with 300 loaded stacks sink in twice as far
  (1 : 10,000 at 10 iterations 17 mm instead of 7), so it stays. The mass on a contact cannot be read from the scene like that on a link.
- **kStart = 1,000 together with `stiffnessRescaling`** can blow up a pile: 3 of 200 random scenes with parameters at their ends. So can alpha = 0 for joints, as the paper
  says. With beta = 0 and a small kStart a body sinks through the ground.
- **A box that lands on a slope steeper than the dynamic friction angle** may start to slide although static friction would hold it: within the
  step of the impact its slip is that of a moving body.
- **Nearly incompressible tets** (lambda / mu = 100) are about 10% too soft with 10 iterations. At lambda / mu up to 6 the error is 0.5%.
- **Implicit Euler damps.** A free, soft, spinning bar loses about 8% of its angular momentum per second at 3 rad/s.

## Cost of the reference solver

Node 22, one core, per step: stack of 10 boxes 0.25 ms; 100 boxes in piles 2.1 ms; 50-link chain 0.6 ms; 57 cards with 5 x 5 iterations 4.3 ms.
