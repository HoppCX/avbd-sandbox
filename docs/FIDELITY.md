# Fidelity

What the paper says (Giles, Diaz, Yuksel, *Augmented Vertex Block Descent*, SIGGRAPH 2025), where it is in the code, and where we differ on
purpose. CPU means `src/cpu/world.ts`, GPU the shaders in `src/gpu/wgsl`. "Same" means the same formula, checked by reading both and, where a test
is named, by running it. Formulas are in [ARCHITECTURE.md](ARCHITECTURE.md), the experiments behind the deviations in [NUMERICS.md](NUMERICS.md).

## Algorithm 1

| Line | Paper | CPU | GPU | Match |
| --- | --- | --- | --- | --- |
| 1 | collision detection once per step | `ContactSystem.update` | narrowphase passes | same; once per substep |
| 2 | incremental greedy colouring | `colorBodies` | `coloring.wgsl` | hashed priority instead of the index, see 6 |
| 3 | y = x + h v + h^2 a | `beginBodies` | `init.wgsl` | same for positions; rotation, see 1 |
| 4 | adaptive initial guess | `beginBodies` | `init.wgsl` | smoothstep of the paper's clamped ratio |
| 5 | lambda <- alpha gamma lambda | `beginConstraints` | `init_links`, `init_contacts` | same, with the alpha of the constraint type |
| 6 | k <- max(k_start, gamma k) | `warmHard`, `warmSoft` | `stiffness.wgsl` | normalised unit, load term and cap, see 2 |
| 8-13 | f and H from inertia | `solveBody` | `primal.wgsl` | same |
| 14 | hard force: clamp(k C + lambda) | `addJoint`, `addManifold` | `jointForce`, `contactForce` | same; friction bound, see 4 |
| 16 | soft force: k C | same functions | same functions | same |
| 18 | H += k J^T J + G', all rows | `addRow`, `addArmStiffness` | `addPoint`, `leverStiffness` | open rows, see 3; friction, see 4 |
| 20 | x <- x + H^-1 f | `solveLdlt` | `solve6.wgsl` | same, in the rotation vector of the step, see 1; the CPU skips a body with a pivot <= 0, the GPU floors it |
| 22-24 | double buffering | not needed, one body at a time | in place per colour; copy for the Jacobi bucket only | same result, see 6 |
| 28 | lambda <- clamp(k C + lambda) | `dual` | `dual_links`, `dual_contacts` | same |
| 29-31 | k += beta abs(C) only strictly inside the bounds | `ramp` | `rampHard` | same, times the unit S |
| 33 | soft: k <- min(k*, k + beta abs(C)) | `ramp` | `rampSoft` | springs, tets. Soft joint rows start at k* |
| 37 | v = (x - x^t) / h | `finishVelocities` | `finish.wgsl` | same; rotation, see 1 |

k is updated after every iteration, the last one included, and carried to the next step. The dual update never moves a body.

## Equations

| Eq. | Content | Match |
| --- | --- | --- |
| 1-6 | implicit Euler as a minimisation, local block, f and H | same |
| 7, 8 | E = 1/2 k C^2, + lambda C | same |
| 9 | f = -(k C + lambda) dC/dx | same. A force is always -lambda dC/dx, so on body A of a contact it points along -n |
| 10 | first step: k = k_start, lambda = 0 | k = kStart S. The paper does not state k_start |
| 11, 13 | lambda <- k C + lambda; the primal step already uses the updated value | same. The strength of a breakable link is a bound too, see 12 |
| 12, 16 | ramp, bounded by k* | same, k in units of S |
| 14 | rescaled stiffness of a clamped row, in H only | optional (`stiffnessRescaling`), except for friction, see 4. By default H ignores the clamp, the simple choice of Sec. 3.2 |
| 15 | contact rows, Coulomb cone | same with rows ordered n, t, b. n points from A to B, C_n > 0 is penetration, lambda_n >= 0. The cone is a circle |
| 17 | H = k J^T J + G | same |
| Sec. 3.5 | G replaced by the diagonal of its column norms, LDL^T | same, except that springs on the CPU use the diagonal of G (down to 0.68 of the norm) |
| 18 | C = C* - alpha C*(x^t) | same for equalities. One-sided rows, see 5 |
| 19 | warm start | see 2 |
| 20 | rotational difference 2 (q_i q_j^-1)_v | the exact rotation vector for the motion of a step, see 1; same for the errors of joints |
| 21 | q <- normalize(q + 1/2 (0, dw) q) | q = exp(r) q^t, see 1 |

Jacobians and geometric stiffness of the CPU code are checked against finite differences in `tests/unit/jacobians.test.ts`, near
0 and pi of swing, at the twist wrap and on both covers of the quaternion. Two rows are exact only at zero error: welds and hinge alignment
use the Jacobian of the closed joint, which is off by at most half the remaining rotation.

## Deliberate deviations

1. **Rotation.** Where Eq. 20 and 21 compare and update quaternions to first order, we solve for the rotation vector r of the step, q = exp(r) q^t, with
   the inertia of x^t. Both agree for small turns. For large ones the first-order forms lose spin (0.35% per step at 10 rad/s) and let hard
   impacts create energy, up to 99 times what there was. r is held within 1 rad of the free turn. Free bodies take an implicit gyroscopic step.
2. **Units of k.** k_start and beta multiply S = effective mass / h^2. The start of a step adds a share for what the row has to hold: for contacts the
   load of the last step, for joints, ropes and rods the mass that hangs on them, found from the links and corrected by a slow mean of their
   force. What gamma carries over is capped. None of this is in the paper, whose k_start is one number for the scene. A joint with three hard linear
   rows aligns them with its load and is softer across it; any basis of the same three constraints is allowed by the paper, the choice of k per direction is ours.
3. **Open one-sided rows** stay in H only if the way to the inertial target would close them. Algorithm 1 keeps all of them, which brakes
   bodies that separate (0.018 m/s at 10 iterations, 0.068 at 4).
4. **Friction.** While sliding, H gets the secant stiffness mu lambda_n / |C_tb| instead of k_t. With k_t a block on a slope slides 11% short of the
   discrete solution after 10 iterations. The primal cone uses lambda_n of the last dual update, except with Eq. 14. Static or dynamic friction is decided once per step, by the
   last dual update; the paper switches immediately. This costs one step at mu_s when a block starts to slide. Eq. 14 itself is not used for
   friction: it accelerated sliding bodies without bound.
5. **Regularisation.** Contacts regularise errors down to minus the slop band, real gaps never; limits and ropes only their violated part; motors not at all.
   alpha is 0.95 for joints, ropes and rods as in Table 2, and 0.99 for contacts, but 0.95 again for the part of a penetration beyond 10 mm. No error is
   repaired faster than at 1 m/s (contacts) or 5 m/s (links).
6. **Colouring.** Priority is a hash of the body index. What is left in conflict goes to one bucket solved by Jacobi with double buffering.
7. **Static friction anchor.** The accumulated slip is carried as a vector with fresh arms. Fixed body-local anchors made a rolling ball climb its
   own contact point.
8. **Cones** use one vector multiplier for the swing, clamped by projection. The paper has no cone joint.
9. **Broadphase**: a complete 4-ary tree over Morton order instead of a binary LBVH.
10. **Post-stabilisation** (Sec. 6): the second solve is a single sweep with alpha = 0 and no dual update.
11. **VBD mode** is our own baseline: fixed k, lambda = 0, alpha = 0.
12. **Breaking.** The paper only speaks of a "maximum force threshold" (Fig. 13). Here that force also bounds the multiplier in the step in which it breaks, for the
    vector as a whole and with a stiffness reduced to match. There is a second limit for the torque.
13. **Contacts of fast bodies** are found where the two will meet within the step and carried back to x^t by the linear law of the constraint. The paper finds all
    contacts at the start of the step.

## Where CPU and GPU differ

The stiffness rule is the same one: `tests/gpu/solverParity.test.ts` follows lambda, k and pose of single jointed bodies, ropes and a loaded chain step by step. These
differences were found by reading and are not covered by it:

| | CPU | GPU |
| --- | --- | --- |
| twist gradient near opposite axes | divisor at least 0.05 | at least 0.1 |
| geometric stiffness of hinge alignment | none | included |
| limits with two ends | end chosen at x^t | chosen in every iteration |
| springs | diagonal angular block | full block, capped sideways stiffness |
| tet damping, volume part | cof F : dF | exact change of det F |
| mouse grab | no geometric stiffness | included |

## The baselines of the Lab

XPBD (`src/cpu/xpbd.ts`) and sequential impulse (`src/cpu/si.ts`) should fail where their literature says they do, and by as much.
`tests/unit/xpbd-si.test.ts` runs them on ordinary scenes, `tests/unit/baselines.test.ts` against exact solutions:

| | Checked against | Result |
| --- | --- | --- |
| damped spring, both | the recurrence of implicit Euler | equal to 1e-9 m in every step |
| two bodies on a rod, both | common velocity, gap closed in one visit | equal to 1e-9 |
| momentum of two jointed bodies, both | conservation | linear 1e-9; angular error in proportion to the substep |
| energy of two jointed bodies, both | no gain | below 0.05% in any step |
| swing of a compound pendulum, both | Runge-Kutta | first order in the substep |
| hanging load, XPBD | N (M / m) g h^2 | within 1% |
| hanging load, n sweeps per step, both | N (M / m) g h^2 / n | up to 15% better |
| 20 particles at 1 : 100,000, XPBD | Macklin et al., *Small Steps* (2019), Sec. 6.1 | 100 substeps hold 99 times better than 100 iterations; published 101 |

XPBD follows Müller et al. (2020): contacts found in every substep, one sweep, no memory of the multipliers, no compliance in hard joints, static friction in
the position solve and dynamic friction in one velocity pass. It is better than published in two places: contacts of a manifold are swept three times,
and the bound of dynamic friction includes the impulse of the velocity pass. Sequential impulse follows Catto (2006), with accumulated impulses, warm
starting, a friction cone, joints as 3 x 3 blocks and a separate nonlinear position pass, as in Box2D. Both run in double precision. The order in which
a chain is swept makes no difference to either.

### Figs. 7 and 8: why the chain is 100 m long

The paper does not say how large its pendulum is, and the result depends on it. In a substep h XPBD starts without tension, and one sweep lets every light
link be pulled out of place by F h^2 / m. A chain of N links of mass m under a load M therefore hangs lower by

    N (M / m) g h^2 = 17 m     for N = 50, M / m = 50,000, h = 1/1200 s

whatever the length of the links, and a load that is let go drops twice as far. With links of 10 cm that is three times the length of the chain, and the ball falls to
the floor. In the paper's Fig. 7 the chain of XPBD with 20 substeps has grown by about a quarter, so its links must be metres long. With 2 m it peaks
at 34%. With n iterations instead of substeps the chain hangs lower by N (M / m) g h^2 / n with h = 1/60 s, that of sequential impulse as well. For n = 50
that is 136 m, so these two balls reach the floor at this size too, as the paper says. The height above the floor is taken from the drawing.

VBD stretches by F / k per joint, and the paper does not give its k. At 20 MN/m (0.03 M / h^2) the chain gives way by 5%, by 10% when let go. With twenty times more it would
stretch by half a per cent and still swing, with two hundred times more the ball hardly swings at all. So the distance of VBD from AVBD is one of settings.
In the paper's Fig. 8 the error of XPBD is about that of VBD and three times that of AVBD. Here they are 2.3 m, 0.2 m and 0.9 mm. Its ball starts
from horizontal, ours at 45 degrees.

### Fig. 9

The mass ratio is ours, 1 : 1,000. Both dual methods drop the balls within two seconds, because light links under load are pulled through the bar. With a bar five times longer they fall
all the same.

### Fig. 15: the paper's own rule for the stiffness

Here a joint normally starts with a stiffness that suits its load (deviation 2), which hides most of what beta, gamma and the iterations do. So
this figure counts k_start and beta in one unit for all joints, as Eq. 12 and 19 are written (`stiffnessUnit` in `src/cpu/world.ts`). beta = 10 means
something only together with the masses, which the paper does not state: the unit, 5e5 N/m for links of 4 kg, is fitted by eye to its curves,
one number for all of them. Deepest point of the ball in per cent of the chain, the paper's read off its plot:

| | beta 1 | beta 10 | alpha 1, at the end | gamma 0 | gamma 0.25 | gamma 0.75 | 2 iterations | 5 | 10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| paper | 9 | 1.6 | 3 | floor | 11 | 1.6 | 14 | 6 | 3 |
| Lab | 8 | 2.8 | 9 | floor | floor, then bobs | 13 | 22 | 10 | 5 |

k_start = 0.1 of these units. With ten times more or less only the curves of beta = 1 and gamma = 0 change visibly; in the paper k_start makes no difference. What remains of this program are the order of the bodies, the contacts and the exact rotations.

## Not reproduced

- **Side by side comparisons** of Figs. 5, 6, 12 and 13. Those are GPU scenes here, with a switch between AVBD and VBD only; XPBD and sequential
  impulse exist on the CPU and appear in the Lab figures.
- **alpha = 0 on the hanging chain** (Fig. 15). In the paper the ball swings by half the length of the chain to either side of its start, here it leaps twice as far, mostly
  upward. The stiffness is bounded by kMax = 5e6 N/m in this one figure. With 1e10 the ball jumps by 40 m from one tick to the next. The other three curves hardly change.
- **gamma = 0.25 and 0.75** (Fig. 15) hold the ball higher in the paper.
- **The bridge of Fig. 4 in the Lab** follows the drawing. Gap, rest length and damping are our choice, since the paper does not state them, and the reference
  is AVBD with 300 iterations, which agrees with VBD at 10,000.

With this program's defaults the chain of Fig. 7b (50,000 : 1, 5 iterations, links of 10 cm) holds: hanging it stretches by up to 2.8%, swung from horizontal by 7%
(4% with links of 20 cm), and it gains no energy. Like the paper's, it bows (by up to 11% of its length, 3% with 20 iterations) and is out of step with the true swing.
