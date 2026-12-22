# Numerics

How the parameters of the solver were chosen, what they achieve, and where they stop working. The exact formulas are in
[ARCHITECTURE.md](ARCHITECTURE.md), "Units of k and beta". All numbers below come from the CPU reference solver (`src/cpu`), 60 steps
per second, 10 iterations and the defaults of `src/sim/defaults.ts` unless stated otherwise. The tests
`tests/unit/{avbd-paper,avbd-features,numerics}.test.ts` assert most of them.

One set of parameters serves every scene: alpha 0.99, beta 10, gamma 0.99, kStart 1, kMax 1e10.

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

## alpha = 0.99 instead of 0.95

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
| Fig. 7, 50 links, 50,000 : 1, swung from horizontal | 20 iterations: 0.8% stretch in f64 and f32, no energy gain. 5 iterations: 9.6%. VBD with 20: 550% |
| Fig. 10, 8x per box, 20 iterations | six boxes (32,768 : 1): 19 mm while landing, then 4.3 mm; eight boxes (2 million : 1): 51 mm, then 9 mm |
| Fig. 11, v^2 / (2 mu g) | within 2.6%, all of it the time step; 0.05% from the discrete solution (4 iterations) |
| Slope, tan 0.55, mu 0.6 | creeps 1 micrometre in 20 s |
| Slope, tan 0.84, mu 0.6 | slides 400.0 m in 20 s, exact 400.2 m |
| Momentum in free flight | springs and tets 1e-13; joints and contacts up to 1e-3 to 1e-2 kg m/s at 10 iterations, better with more |

### Fig. 15: parameter sweeps

The chain of Fig. 7 hanging straight down, cold start, 20 iterations. Sag of the ball below its ideal height in metres (chain 10.5 m):

| beta | 1 | 10 | 100 | 1000 | | alpha | 0 | 0.75 | 0.95 | 0.99 | 1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 0.27 | 0.26 | 0.24 | 0.18 | | | explodes | 0.35 | 0.24 | 0.26 | 1.0, stays |

| gamma | 0 | 0.25 | 0.75 | 0.99 | | iterations | 2 | 5 | 10 | 20 | 40 | 60 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| largest sag | 1.1 | 0.82 | 0.34 | 0.26 | | | 2.5 | 1.3 | 0.57 | 0.26 | 0.14 | 0.09 |

As in the paper, alpha = 0 is violent, gamma = 0 lets the chain stretch (it ends 0.63 m too long), and few iterations oscillate. beta matters less here than in the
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

- **5 iterations are few for Fig. 7.** Swung from horizontal, the chain's energy exceeds its start by up to 0.25 m g L for a
  while. 20 iterations show none.
- **The hanging chain keeps bouncing** by a few centimetres with 20 iterations. It settles with 40.
- **Fig. 10 stands when aligned.** Give each box an offset of 2% of the smallest half width and it topples within 20 s. The lowest box
  carries 4,000 or more times its weight there, and the equilibrium is barely stable.
- **Many substeps with very few iterations can still throw bodies out of a collapse**: 2 of 15 scenes with 8 substeps of 3 iterations, 1 of 15 with 8 of
  4, none with 8 of 5.
- **A box that lands on a slope steeper than the dynamic friction angle** may start to slide although static friction would hold it: within the
  step of the impact its slip is that of a moving body.
- **Nearly incompressible tets** (lambda / mu = 100) are about 10% too soft with 10 iterations. At lambda / mu up to 6 the error is 0.5%.
- **Implicit Euler damps.** A free, soft, spinning bar loses about 8% of its angular momentum per second at 3 rad/s.

## Cost of the reference solver

Node 22, one core, per step: stack of 10 boxes 0.25 ms; 100 boxes in piles 2.1 ms; 50-link chain 0.6 ms; 57 cards with 5 x 5 iterations 4.3 ms.
