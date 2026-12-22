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
iteration never gets there. The multiplier of the last step already knows the load F, so a hard row starts at least at F / (a h^2).

- **Joints use a = 10 m/s^2.** With 50, the chain of Fig. 7 stretches 3.9% instead of 0.8% (20 iterations), and 25% instead of 9.6% (5).
- **Contacts use a = 100 m/s^2.** The load of an impact says nothing about the next step. With a = 10 a few contacts in a collapsing pile
  become far stiffer than their neighbours, 5 iterations do not converge, and cards leave at hundreds of m/s. In 15 collapses and drops
  (5 substeps of 5 iterations), 9 exploded with a = 10, 2 with 50, none with 100. The price is 13 mm instead of 4 mm of
  transient penetration in Fig. 10 with five boxes.
- **Springs get no load term.** It turned them into constant-extension elements: the bridge of Fig. 4 sagged 0.98 m instead of 0.06 m.
- **kMax** is a compromise. At 1e9 the lowest box of Fig. 10 sinks in by 75 mm with eight boxes, at 1e10 by 9 mm. At 1e11 and above the
  chain of Fig. 7 becomes erratic with 5 iterations and once tore in single precision.
- **A cap** (3 units for contacts, 10 for joints) forgets the stiffness of past events sooner than gamma does.

## Loaded chains

A ball of 100 to 500 kg on links of 10 g to 1 kg is what the paper is about, and stretch alone is a bad judge of it. A chain whose joints
are stiff in every direction is short because it is *locked*: with few iterations the ball cannot swing. We therefore also compare the ball with an
independent solution (Lagrange's equations in the joint angles, RK4) and watch the energy. Three findings:

- **The load term must not make a joint stiff across its load.** In the linearised chain of 50 links at 5 iterations, equal stiffness in all
  directions lowers the swing frequency to 0.54 of the true one; with |lambda| / arm across the load it is 0.93.
- **The rows must not turn with a link.** In the axes of body A the stored tension turns with every jitter of a 10 g link and pushes it sideways.
- **The stiffness across must scale with 1 / h^2 too.** With |lambda| / arm alone the ratio of the two grows from 12 to 768 at 8 substeps, and
  piles of jointed bodies explode. |lambda| / (ac h^2) keeps it fixed.

About ten variants were compared on one set of random chains. The chosen one was then run once on 24 new ones (5 to 24 links, ratio 10 to 100,000,
released at 11 to 86 degrees, 2 s) and on 48 new piles of jacks. Median / worst, % of the length:

| 24 chains | largest stretch | last second | off the true swing | gain over 2% of m g L |
| --- | --- | --- | --- | --- |
| rows in A's axes, alpha 0.99, 5 iterations | 6.4 / 23 | 3.9 / 15 | 43 / 95 | 10 of 24 |
| **as implemented**, 5 iterations | 4.4 / 16 | 0.5 / 2.7 | 20 / 65 | 1 of 24, by 0.49 |
| rows in A's axes, alpha 0.99, 10 iterations | 2.9 / 11 | 1.4 / 8.2 | 19 / 58 | 1 of 24 |
| **as implemented**, 10 iterations | 2.2 / 7.9 | 0.2 / 0.8 | 10 / 38 | none |
| VBD, 10 iterations | 1.9 / 311 | 0.9 / 215 | 68 / 320 | none |

**The cold start** makes the largest stretch. In the first step lambda is 0, and the load term can only raise k by a factor of about
1 + iterations g / a per step. A first step of 200 iterations lowers the peak of an 8-link chain from 3.4% to 0.5% and that of a 50-link chain from
8.5% to 4.9%, and does not change what follows, so it is not worth a special case. kStart = 10 shortens the peak as well (Fig. 7 in the lab uses
it), but doubles the error of the swing at 5 iterations.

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

## Friction

Three things were needed for accurate stopping distances. Worst error against the exact solution of the time-stepped problem, 5 m/s,
mu 0.1 to 0.8:

| | 1 iteration | 4 | 10 |
| --- | --- | --- | --- |
| **as implemented** | 11% | 0.05% | 0.002% |
| full k_t in the Hessian while sliding (the paper's simple choice) | 437% | 79% | 13% |
| cone from lambda_n+ instead of the last dual lambda_n | 20% | 21% | 12% |

The third is that static or dynamic friction is decided by the last iteration only.

## Results

| Claim | Result |
| --- | --- |
| Box at rest | sinks to the 2 mm slop, residual speed 3e-13 m/s (f64) |
| Stack of 10 | 3.3 mm deepest penetration, 9e-8 m/s (f64), 3e-5 m/s (f32) |
| Fig. 2, springs 1 : 10,000, 5 iterations | within 8 mm of the converged motion (range 0.35 m); VBD is off by 0.3 m with 5 iterations, by up to 0.2 m with 100 |
| Fig. 4, bridge 1 : 10,000, 5 iterations | sag after 1 s 1.818 m, converged 1.826 m; stiff springs open 4 to 8 mm. VBD (5) has sagged 11.4 m after 20 s, converged 1.05 m |
| Fig. 6, card tower, 5 x 5 | stands from mu = 0.5, 6 storeys settle by 15 mm, 1e-13 m/s; collapses at 0.4 |
| Fig. 7, 50 links, 50,000 : 1, swung from horizontal, 6 s | 20 iterations: 1.3% stretch in f64 and f32, no energy gain. 10: 3.2%, gain 0.02 m g L. 5: see the limits. VBD with 20: 21% |
| Fig. 10, 8x per box, 20 iterations | six boxes (32,768 : 1): 19 mm while landing, then 4.3 mm; eight boxes (2 million : 1): 51 mm, then 9 mm |
| Fig. 11, v^2 / (2 mu g) | within 2.6%, all of it the time step; 0.05% from the discrete solution (4 iterations) |
| Slope, tan 0.55, mu 0.6 | creeps 1 micrometre in 20 s |
| Slope, tan 0.84, mu 0.6 | slides 400.0 m in 20 s, exact 400.2 m |
| Momentum in free flight | springs and tets 1e-13; joints and contacts up to 1e-3 to 1e-2 kg m/s at 10 iterations, better with more |

### Fig. 15: parameter sweeps

The chain of Fig. 7 hanging straight down, cold start, 20 iterations. Sag of the ball below its ideal height in metres (chain 10.5 m):

| beta | 1 | 10 | 100 | 1000 | | alpha | 0 | 0.75 | 0.95 | 0.99 | 1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 0.24 | 0.24 | 0.21 | 0.16 | | | explodes | 0.22 | 0.24 | 0.26 | 0.35, stays |

| gamma | 0 | 0.25 | 0.75 | 0.99 | | iterations | 2 | 5 | 10 | 20 | 40 | 60 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 0.31 | 0.26 | 0.24 | 0.24 | | | 1.3 | 1.2 | 0.51 | 0.24 | 0.12 | 0.09 |

Few iterations oscillate, as in the paper. Two curves differ from its Fig. 15. With gamma = 0 its ball sinks to the ground, ours only by 0.31 m,
because the load term still knows the last multiplier. With alpha = 0 its ball swings wildly within bounds, ours is thrown 70 m. The paper also finds
that k_start makes no visible difference here; for us kStart = 10 instead of 1 shortens the first stretch at 5 iterations from 25% to 5%. beta matters less here than in the
paper because the load term does most of its work.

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

- **5 iterations are not enough for 50 links at 50,000 : 1**, which the paper shows. The first stretch reaches 18 to 25%, more than VBD's 15%, and
  the energy depends on details: released at 45 degrees it gains 0.04 m g L with a ball of 0.25 m and 1.07 with one of 0.4 m, from horizontal 0.09 to
  1.96. With 10 iterations or more no chain released at 45 degrees gained any, at ratios from 500 to 50,000. 8 substeps of 3 keep
  the chain within 1% but gain up to 0.4 m g L in 4 s.
- **Ropes thrown to their end** can gain energy with 8 substeps of 3 iterations: a double pendulum at worst ended with twice what it had.
- **The hanging chain keeps bouncing** by a few centimetres with 20 iterations. It settles with 40.
- **Fig. 10 stands when aligned.** Give each box an offset of 2% of the smallest half width and it topples within 20 s. The lowest box
  carries 4,000 or more times its weight there, and the equilibrium is barely stable.
- **Many substeps with very few iterations can still feed energy into a collapse.** Of 20 drops of 16 mixed bodies, the energy rose by more than 5% in 3
  with 8 substeps of 3 iterations, in 3 with 8 of 4 and in 1 with 5 of 5; at worst a pile had 44% more than at the start.
- **A box that lands on a slope steeper than the dynamic friction angle** may start to slide although static friction would hold it: within the
  step of the impact its slip is that of a moving body.
- **Nearly incompressible tets** (lambda / mu = 100) are about 10% too soft with 10 iterations. At lambda / mu up to 6 the error is 0.5%.
- **Implicit Euler damps.** A free, soft, spinning bar loses about 8% of its angular momentum per second at 3 rad/s.

## Cost of the reference solver

Node 22, one core, per step: stack of 10 boxes 0.25 ms; 100 boxes in piles 2.1 ms; 50-link chain 0.6 ms; 57 cards with 5 x 5 iterations 4.3 ms.
